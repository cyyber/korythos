import { assert } from "chai";
import fsExtra from "fs-extra";
import http from "http";
import path from "path";

import { JsonRpcServer } from "../../../../src/internal/buidler-evm/jsonrpc/server";
import { KorythosQrvmProvider } from "../../../../src/internal/buidler-evm/provider/provider";

const SENDER = `Q${"01".repeat(64)}`;
const RICH_BALANCE = "1000000000000000000000000";
const PACKAGE_ROOT = path.join(__dirname, "..", "..", "..", "..");
const QRLJS_MONOREPO_PATH =
  process.env.QRLJS_MONOREPO_PATH ??
  path.join(PACKAGE_ROOT, "..", "..", "..", "..", "qrljs-monorepo");

function fixture(name: string): any {
  return JSON.parse(
    fsExtra.readFileSync(path.join(__dirname, "fixtures", name), "utf8")
  );
}

/**
 * What a go-qrl node (7fc5375) on the chain 1337 answered to messages whose
 * shape, and not whose parameters, is what is off: each with its name, the
 * body that was sent, the status and the body of the answer over HTTP, and
 * what came back for it as a frame of a WebSocket. An answer is null where
 * the local network has one of its own, which the guide to the node tells
 * of.
 */
const REQUESTS: Array<[string, string, string | null, string | null]> = fixture(
  "go-qrl-requests.json"
);

/**
 * What the same node answered to one call sent in different ways: each with
 * its name, the method, the headers, the body if it had one, the path, and
 * the status, the type and the body of the answer. Null as above.
 */
const TRANSPORT: Array<[
  string,
  string,
  { [name: string]: string },
  string | null,
  string,
  string | null
]> = fixture("go-qrl-transport.json");

const CALL = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "qrl_chainId" });
const CALL_RESULT = '{"jsonrpc":"2.0","id":1,"result":"0x539"}';
const CALL_ANSWER = `HTTP 200 ${CALL_RESULT}`;
const SENTINEL = JSON.stringify({
  jsonrpc: "2.0",
  id: "the one after",
  method: "qrl_chainId",
});
const SENTINEL_ANSWER = JSON.stringify({
  jsonrpc: "2.0",
  id: "the one after",
  result: "0x539",
});

function hasQrlJsMonorepoDist(): boolean {
  return fsExtra.pathExistsSync(
    path.join(QRLJS_MONOREPO_PATH, "packages", "vm", "dist", "cjs", "index.js")
  );
}

/** An answer as the files have it: JSON without its spaces, or the words. */
function show(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  try {
    return JSON.stringify(JSON.parse(flat));
  } catch (error) {
    return flat.slice(0, 160);
  }
}

interface Said {
  status: number;
  type: string;
  body: string;
}

function send(
  port: number,
  method: string,
  headers: { [name: string]: string },
  body: string | null,
  urlPath: string = "/"
): Promise<Said> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method,
        path: urlPath,
        agent: false,
        // The length is said: a body that is not POSTed is otherwise sent
        // without one, and is taken for the start of the next request.
        headers:
          body === null
            ? headers
            : { ...headers, "Content-Length": Buffer.byteLength(body) },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            type: res.headers["content-type"] ?? "no type",
            body: show(data),
          })
        );
      }
    );
    req.on("error", reject);
    req.end(body === null ? undefined : body);
  });
}

async function post(port: number, body: string): Promise<string> {
  const said = await send(
    port,
    "POST",
    { "Content-Type": "application/json" },
    body
  );

  return `HTTP ${said.status} ${said.body}`;
}

async function blockNumber(port: number): Promise<number> {
  const said = await send(
    port,
    "POST",
    { "Content-Type": "application/json" },
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "qrl_blockNumber" })
  );

  return parseInt(JSON.parse(said.body).result, 16);
}

function calls(count: number, firstId: number = 1): any[] {
  const batch: any[] = [];
  for (let i = 0; i < count; i++) {
    batch.push({ jsonrpc: "2.0", id: firstId + i, method: "qrl_chainId" });
  }

  return batch;
}

describe("JSON-RPC server, the requests go-qrl answers", function () {
  this.timeout(120000);

  let server: JsonRpcServer;
  let port: number;

  before(async function () {
    if (!hasQrlJsMonorepoDist()) {
      this.skip();
      return;
    }

    server = new JsonRpcServer({
      hostname: "127.0.0.1",
      port: 0,
      provider: new KorythosQrvmProvider({
        chainId: 1337,
        qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
        accounts: [{ address: SENDER, balance: RICH_BALANCE }],
      }) as any,
    });
    port = (await server.listen()).port;
  });

  after(async function () {
    if (server !== undefined) {
      await server.close();
    }
  });

  it("answers what is sent over HTTP as go-qrl does", async function () {
    const differing: string[] = [];
    let held = 0;
    for (const [name, body, answer] of REQUESTS) {
      if (answer === null) {
        continue;
      }
      held += 1;
      const said = await post(port, body);
      if (said !== answer) {
        differing.push(`${name}: ${said}, and not ${answer}`);
      }
    }
    assert.deepEqual(differing, []);
    assert.equal(held, 53);
  });

  it("answers what is sent over a WebSocket as go-qrl does", async function () {
    // tslint:disable-next-line: no-implicit-dependencies no-var-requires
    const WebSocketClient = require("ws");
    const ws = new WebSocketClient(`ws://127.0.0.1:${port}`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });

    // What comes is kept until it is asked for: an answer may be there
    // before it is waited for.
    const came: string[] = [];
    const waiting: Array<(frame: string) => void> = [];
    ws.on("message", (raw: any) => {
      const frame = show(`${raw}`);
      const waiter = waiting.shift();
      if (waiter !== undefined) {
        waiter(frame);
      } else {
        came.push(frame);
      }
    });
    const next = () =>
      new Promise<string>((resolve) => {
        const frame = came.shift();
        if (frame !== undefined) {
          resolve(frame);
        } else {
          waiting.push(resolve);
        }
      });

    // Answers come as they are ready, and not in the order of what was
    // asked. So what is said nothing of is known by this: the answer to
    // what was sent after it has come, and nothing else has. An answer
    // that came late all the same would be taken for the answer to the
    // next message, which it is not.
    const answerTo = async (body: string, isAnswered: boolean) => {
      ws.send(body);
      ws.send(SENTINEL);
      let said: string | undefined;
      let isOver = false;
      while (!isOver || (isAnswered && said === undefined)) {
        const frame = await next();
        if (frame === SENTINEL_ANSWER) {
          isOver = true;
        } else if (said === undefined) {
          said = frame;
        } else {
          return `${said} and ${frame}`;
        }
      }

      return said ?? "nothing";
    };

    const differing: string[] = [];
    let held = 0;
    try {
      for (const [name, body, , answer] of REQUESTS) {
        if (answer === null) {
          continue;
        }
        held += 1;
        const said = await answerTo(body, answer !== "nothing");
        if (said !== answer) {
          differing.push(`${name}: ${said}, and not ${answer}`);
        }
      }

      // Nothing was still to come.
      assert.equal(await answerTo(CALL, true), CALL_RESULT);
      assert.deepEqual(came, []);
    } finally {
      ws.close();
    }
    assert.deepEqual(differing, []);
    assert.equal(held, 50);
  });

  it("looks at how a request is sent before it reads it, as go-qrl does", async function () {
    const differing: string[] = [];
    let held = 0;
    for (const [name, method, headers, body, urlPath, answer] of TRANSPORT) {
      if (answer === null) {
        continue;
      }
      held += 1;
      const said = await send(port, method, headers, body, urlPath);
      const shown = `HTTP ${said.status} [${said.type}] ${said.body}`;
      if (shown !== answer) {
        differing.push(`${name}: ${shown}, and not ${answer}`);
      }
    }
    assert.deepEqual(differing, []);
    assert.equal(held, 29);
  });

  it("reads a batch of a thousand, and not one more, as go-qrl does", async function () {
    const thousand = JSON.parse(
      (await post(port, JSON.stringify(calls(1000)))).slice("HTTP 200 ".length)
    );
    assert.lengthOf(thousand, 1000);
    assert.deepEqual(thousand[999], {
      jsonrpc: "2.0",
      id: 1000,
      result: "0x539",
    });

    assert.equal(
      await post(port, JSON.stringify(calls(1001))),
      'HTTP 200 [{"jsonrpc":"2.0","id":1,"error":{"code":-32600,"message":"batch too large"}}]'
    );

    // It is refused by the id of the first call in it that wants an answer,
    // and nothing in it is done.
    const mixed = [
      null,
      { jsonrpc: "2.0", method: "qrl_mine" },
      ...calls(1000, 77),
    ];
    const before = await blockNumber(port);
    assert.equal(
      await post(port, JSON.stringify(mixed)),
      'HTTP 200 [{"jsonrpc":"2.0","id":77,"error":{"code":-32600,"message":"batch too large"}}]'
    );
    assert.equal(await blockNumber(port), before);
  });

  it("is still there after what is no request at all", async function () {
    // A null, alone or in a batch, used to end the process that served.
    for (const body of ["null", "[null]", "[null,null]", "[[null]]", "{"]) {
      await post(port, body);
    }
    assert.equal(await post(port, CALL), CALL_ANSWER);
  });

  it("makes a call that has no id, and does not answer it", async function () {
    const mine = { jsonrpc: "2.0", method: "qrl_mine" };
    const number = { jsonrpc: "2.0", id: 1, method: "qrl_blockNumber" };
    const before = await blockNumber(port);

    assert.equal(await post(port, JSON.stringify(mine)), "HTTP 200 ");
    assert.equal(await blockNumber(port), before + 1);

    // In a batch it is made too, in its turn, and the answers are those of
    // the others.
    assert.equal(
      await post(port, JSON.stringify([mine, number, mine])),
      `HTTP 200 [{"jsonrpc":"2.0","id":1,"result":"0x${(before + 2).toString(
        16
      )}"}]`
    );
    assert.equal(await blockNumber(port), before + 3);
  });
});
