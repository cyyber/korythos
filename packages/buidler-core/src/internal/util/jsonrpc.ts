import { KorythosError } from "../core/errors";
import { ERRORS } from "../core/errors-list";

export interface JsonRpcRequest {
  jsonrpc: string;
  method: string;
  params: any[];
  id: number | string;
}

interface SuccessfulJsonRpcResponse {
  jsonrpc: string;
  id: number | string;
  result: any;
}

export interface FailedJsonRpcResponse {
  jsonrpc: string;
  id: number | string | null;
  error: {
    code: number;
    message: string;
    data?: any;
  };
}

export type JsonRpcResponse = SuccessfulJsonRpcResponse | FailedJsonRpcResponse;

export function parseJsonResponse(text: string): JsonRpcResponse {
  try {
    const json = JSON.parse(text);

    if (!isValidJsonResponse(json)) {
      // We are sending the proper error inside the catch part of the statement.
      // We just need to raise anything here.
      // tslint:disable-next-line only-korythos-error
      throw new Error();
    }

    return json;
  } catch (error) {
    throw new KorythosError(ERRORS.NETWORK.INVALID_JSON_RESPONSE, {
      response: text,
    });
  }
}

/** What a call is known by: go-qrl takes anything but an object or a list. */
export type JsonRpcId = number | string | boolean | null;

/** A call of a method, with or without an id to answer it by. */
export interface JsonRpcCall {
  kind: "call";
  id: JsonRpcId;
  method: string;
  params: unknown;
  answered: boolean;
}

export type JsonRpcMessage =
  | JsonRpcCall
  // What is said nothing of: an answer that was sent as if it were a
  // request.
  | { kind: "ignored" }
  // What is no request, with the id it is refused by.
  | { kind: "invalid"; id: JsonRpcId };

/**
 * Reads what a client sent as go-qrl reads it.
 *
 * A message of version "2.0" that names a method is a call: one to answer
 * if it has an id, which may be a null, and one to make without an answer
 * if it has none. Anything else is no request, and is refused by its id if
 * it has one that can be sent back. The parameters are not looked at here:
 * what they are to be depends on the method.
 */
export function readJsonRpcMessage(payload: unknown): JsonRpcMessage {
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return { kind: "invalid", id: null };
  }

  const message: any = payload;
  const hasVersion = message.jsonrpc === "2.0";
  const hasId = message.id !== undefined;
  const hasValidId =
    hasId && (typeof message.id !== "object" || message.id === null);
  const method: string =
    typeof message.method === "string" ? message.method : "";
  // A result may be a null, and an error is an object.
  const hasError =
    typeof message.error === "object" &&
    message.error !== null &&
    !Array.isArray(message.error);

  if (hasVersion && method !== "" && (hasValidId || !hasId)) {
    return {
      kind: "call",
      id: hasId ? message.id : null,
      method,
      params: message.params,
      answered: hasId,
    };
  }

  if (
    hasVersion &&
    hasValidId &&
    method === "" &&
    message.params === undefined &&
    (message.result !== undefined || hasError)
  ) {
    return { kind: "ignored" };
  }

  return { kind: "invalid", id: hasValidId ? message.id : null };
}

export function isValidJsonResponse(payload: any) {
  if (typeof payload !== "object" || payload === null) {
    return false;
  }

  if (payload.jsonrpc !== "2.0") {
    return false;
  }

  if (
    typeof payload.id !== "number" &&
    typeof payload.id !== "string" &&
    payload.id !== null
  ) {
    return false;
  }

  if (payload.id === null && payload.error === undefined) {
    return false;
  }

  if (payload.result === undefined && payload.error === undefined) {
    return false;
  }

  if (payload.error !== undefined) {
    if (typeof payload.error.code !== "number") {
      return false;
    }

    if (typeof payload.error.message !== "string") {
      return false;
    }
  }

  return true;
}

export function isSuccessfulJsonResponse(
  payload: JsonRpcResponse
): payload is SuccessfulJsonRpcResponse {
  return "response" in payload;
}
