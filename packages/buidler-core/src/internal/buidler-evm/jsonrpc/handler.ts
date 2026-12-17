import debug from "debug";
import { IncomingMessage, ServerResponse } from "http";
import getRawBody from "raw-body";
import WebSocket from "ws";

import { IQrlProvider } from "../../../types";
import {
  JsonRpcCall,
  JsonRpcResponse,
  readJsonRpcMessage,
} from "../../util/jsonrpc";
import {
  InternalError,
  InvalidArgumentsError,
  InvalidInputError,
  InvalidJsonInputError,
  InvalidRequestError,
  MethodNotFoundError,
} from "../provider/errors";

// tslint:disable only-korythos-error

const log = debug("buidler:core:qrl:jsonrpc");

/**
 * What a connection that can be pushed to has: the subscriptions that were
 * made through it. A request over HTTP has no such connection.
 */
interface Connection {
  subscriptions: Set<string>;
  isClosed: () => boolean;
}

/** What is sent back for one message, or for a batch of them. */
type Answer = JsonRpcResponse | JsonRpcResponse[];

// How many messages a go-qrl node reads in one batch, as it is set up when
// nothing is said about it.
const BATCH_LIMIT = 1000;

// The types of content go-qrl reads a request from.
const JSON_CONTENT_TYPES = [
  "application/json",
  "application/json-rpc",
  "application/jsonrequest",
];

export default class JsonRpcHandler {
  constructor(private readonly _provider: IQrlProvider) {}

  public handleHttp = async (req: IncomingMessage, res: ServerResponse) => {
    this._setCorsHeaders(res);
    if (req.method === "OPTIONS") {
      this._sendEmptyResponse(res);
      return;
    }

    // What go-qrl looks at before it reads anything: a GET that asks
    // nothing is answered with nothing, which is how a node is checked to
    // be there. Nothing is PUT or DELETEd, and a request is JSON that says
    // it is.
    if (req.method === "GET" && hasNoBody(req) && !hasQuery(req)) {
      this._sendEmptyResponse(res);
      return;
    }
    if (req.method === "PUT" || req.method === "DELETE") {
      this._sendRefusal(req, res, 405, "method not allowed");
      return;
    }
    if (!isJsonContentType(req.headers["content-type"])) {
      this._sendRefusal(
        req,
        res,
        415,
        "invalid content type, only application/json is supported"
      );
      return;
    }

    let answer: Answer | undefined;
    try {
      answer = await this._answerText((await getRawBody(req)).toString());
    } catch (error) {
      answer = _handleError(error);
    }

    // What wants no answer gets none: a notification, or an answer that
    // was sent as if it were a request.
    if (answer === undefined) {
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.end();
      return;
    }

    this._sendResponse(res, answer);
  };

  public handleWs = async (ws: WebSocket) => {
    const subscriptions = new Set<string>();
    let isClosed = false;
    const connection: Connection = {
      subscriptions,
      isClosed: () => isClosed,
    };

    const listener = (payload: { subscription: string; result: any }) => {
      // Only forward notifications for subscriptions created through this
      // websocket connection, and never after it closed.
      if (isClosed || !subscriptions.has(payload.subscription)) {
        return;
      }

      try {
        ws.send(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "qrl_subscription",
            params: payload,
          })
        );
      } catch (error) {
        _handleError(error);
      }
    };

    // Forward notifications owned by this WebSocket connection.
    this._provider.addListener("notification", listener);

    ws.on("message", async (msg) => {
      let answer: Answer | undefined;
      try {
        answer = await this._answerText(`${msg}`, connection);
      } catch (error) {
        answer = _handleError(error);
      }

      if (answer === undefined) {
        return;
      }

      try {
        ws.send(JSON.stringify(answer));
      } catch (error) {
        // The connection went away while the answer was made.
        _handleError(error);
      }
    });

    ws.on("close", () => {
      this._provider.removeListener("notification", listener);

      isClosed = true;
      subscriptions.forEach(async (subscriptionId) => {
        try {
          await this._provider.send("qrl_unsubscribe", [subscriptionId]);
        } catch {
          // The provider may not support subscriptions yet.
        }
      });
    });
  };

  /**
   * The answer to what a client sent, as go-qrl answers it: to one message,
   * or to a batch of them, each on its own and in their order. A batch of
   * nothing is refused, and one whose messages all want no answer gets
   * none.
   */
  private async _answerText(
    text: string,
    connection?: Connection
  ): Promise<Answer | undefined> {
    if (text.trim() === "") {
      return undefined;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch (error) {
      return _handleError(new InvalidJsonInputError("parse error"));
    }

    if (!Array.isArray(payload)) {
      return this._answerMessage(payload, connection);
    }

    if (payload.length === 0) {
      return _handleError(new InvalidRequestError("empty batch"));
    }

    // A batch that is too large is not read: it is refused once, by the id
    // of the first call in it that wants an answer.
    if (payload.length > BATCH_LIMIT) {
      const refusal = _handleError(new InvalidRequestError("batch too large"));
      for (const entry of payload) {
        const message = readJsonRpcMessage(entry);
        if (message.kind === "call" && message.answered) {
          refusal.id = message.id as any;
          break;
        }
      }
      return [refusal];
    }

    const answers: JsonRpcResponse[] = [];
    for (const message of payload) {
      const answer = await this._answerMessage(message, connection);
      if (answer !== undefined) {
        answers.push(answer);
      }
    }

    return answers.length > 0 ? answers : undefined;
  }

  private async _answerMessage(
    payload: unknown,
    connection?: Connection
  ): Promise<JsonRpcResponse | undefined> {
    const message = readJsonRpcMessage(payload);

    if (message.kind === "ignored") {
      return undefined;
    }

    if (message.kind === "invalid") {
      return {
        ..._handleError(new InvalidRequestError("invalid request")),
        id: message.id as any,
      };
    }

    let answer: JsonRpcResponse;
    try {
      const result = await this._call(message, connection);
      // A provider that answers with nothing has gone wrong: an answer has
      // a result.
      answer =
        result === undefined
          ? _handleError(new InternalError("Internal error"))
          : { jsonrpc: "2.0", id: message.id as any, result };
    } catch (error) {
      answer = _handleError(error);
    }
    answer.id = message.id as any;

    // A call that came without an id is made, and not answered.
    return message.answered ? answer : undefined;
  }

  private async _call(
    message: JsonRpcCall,
    connection?: Connection
  ): Promise<any> {
    const { method } = message;

    // Subscriptions need a push channel; over plain HTTP they are refused
    // in the words of go-qrl, whatever is asked for.
    if (connection === undefined && method === "qrl_subscribe") {
      throw new MethodNotFoundError("notifications not supported");
    }

    // The parameters are a list. A request may leave them out, or send a
    // null for them, and then has none; a subscription names its kind in
    // them, and so cannot.
    let params: any[];
    if (message.params === undefined || message.params === null) {
      if (method === "qrl_subscribe") {
        throw new InvalidArgumentsError("non-array args");
      }
      params = [];
    } else if (Array.isArray(message.params)) {
      params = message.params;
    } else {
      throw new InvalidArgumentsError("non-array args");
    }

    // Subscriptions belong to the connection that created them: an
    // unsubscribe for a foreign (or unknown) id is answered as go-qrl
    // answers it, "subscription not found", WITHOUT reaching the provider,
    // so one client can never remove another client's subscription — ids
    // are sequential and guessable — and a request over HTTP, which has no
    // subscription, none at all. The shortcut applies ONLY to well-formed
    // requests (exactly one string parameter); malformed ones fall through
    // to standard validation.
    if (
      method === "qrl_unsubscribe" &&
      params.length === 1 &&
      typeof params[0] === "string" &&
      (connection === undefined || !connection.subscriptions.has(params[0]))
    ) {
      throw new InvalidInputError("subscription not found");
    }

    const result = await this._provider.send(method, params);

    if (connection !== undefined && method === "qrl_subscribe") {
      // Track successful qrl_subscribe calls so notifications can be
      // routed and cleaned up per connection. When the provider finishes
      // AFTER the socket closed, the close handler has already run — the
      // subscription must be released immediately instead of leaking.
      if (connection.isClosed()) {
        try {
          await this._provider.send("qrl_unsubscribe", [result]);
        } catch {
          // Nothing to clean up if the provider dropped it already.
        }
      } else {
        connection.subscriptions.add(result);
      }
    }

    // A successful own unsubscribe releases the id.
    if (
      connection !== undefined &&
      method === "qrl_unsubscribe" &&
      result === true
    ) {
      connection.subscriptions.delete(params[0]);
    }

    return result;
  }

  private _sendEmptyResponse(res: ServerResponse) {
    res.writeHead(200);
    res.end();
  }

  /** What is refused before it is read as a request, in plain words. */
  private _sendRefusal(
    req: IncomingMessage,
    res: ServerResponse,
    status: number,
    words: string
  ) {
    // What was sent is not read, and is not left on the connection either,
    // where it would be taken for the start of the next request.
    req.resume();
    res.statusCode = status;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(`${words}\n`);
  }

  private _setCorsHeaders(res: ServerResponse) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Request-Method", "*");
    res.setHeader("Access-Control-Allow-Methods", "OPTIONS, GET, POST");
    res.setHeader("Access-Control-Allow-Headers", "*");
  }

  private _sendResponse(res: ServerResponse, answer: Answer) {
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(answer));
  }
}

function hasNoBody(req: IncomingMessage): boolean {
  const length = req.headers["content-length"];

  return (
    (length === undefined || Number(length) === 0) &&
    req.headers["transfer-encoding"] === undefined
  );
}

function hasQuery(req: IncomingMessage): boolean {
  const url = req.url ?? "";
  const mark = url.indexOf("?");

  return mark !== -1 && mark < url.length - 1;
}

function isJsonContentType(header: string | undefined): boolean {
  if (header === undefined) {
    return false;
  }

  return JSON_CONTENT_TYPES.includes(header.split(";")[0].trim().toLowerCase());
}

const _handleError = (error: any): JsonRpcResponse => {
  log(`${error.message ?? error}`);

  // Provider errors carry their own numeric codes; anything else is
  // internal. Unlike the upstream handler, `data` (revert payloads) and
  // `transactionHash` (failed mined transactions) are forwarded so clients
  // behind the HTTP layer keep the full error information.
  if (typeof error?.code !== "number") {
    error = new InternalError(
      typeof error?.message === "string" ? error.message : "Internal error"
    );
  }

  const jsonError: any = {
    code: error.code,
    message: error.message,
  };
  if (error.data !== undefined) {
    jsonError.data = error.data;
  }
  if (typeof error.transactionHash === "string") {
    jsonError.transactionHash = error.transactionHash;
  }

  return {
    jsonrpc: "2.0",
    id: null,
    error: jsonError,
  };
};
