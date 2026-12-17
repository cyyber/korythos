import { assert } from "chai";
import fsExtra from "fs-extra";
import path from "path";

import { KorythosQrvmProvider } from "../../../../src/internal/buidler-evm/provider/provider";

const SENDER = `Q${"01".repeat(64)}`;
const RICH_BALANCE = "1000000000000000000000000";
const PACKAGE_ROOT = path.join(__dirname, "..", "..", "..", "..");
const QRLJS_MONOREPO_PATH =
  process.env.QRLJS_MONOREPO_PATH ??
  path.join(PACKAGE_ROOT, "..", "..", "..", "..", "qrljs-monorepo");

// The address and the hash that most of the requests name, which the file
// has a name for in their place.
const ADDRESS = `Q${"0b".repeat(64)}`;
const HASH = `0x${"00".repeat(64)}`;

/**
 * What a go-qrl node (7fc5375) said of the parameters it refused, method by
 * method: each of them given what cannot be read as what it is to be, one
 * parameter too many, or one too few. Every one is a request and the words
 * it was refused in, with the code -32602.
 */
const GO_QRL: { [method: string]: Array<[any[], string]> } = JSON.parse(
  fsExtra
    .readFileSync(
      path.join(__dirname, "fixtures", "go-qrl-refusals.json"),
      "utf8"
    )
    .split('"<address>"')
    .join(JSON.stringify(ADDRESS))
    .split('"<hash>"')
    .join(JSON.stringify(HASH))
);

function hasQrlJsMonorepoDist(): boolean {
  return fsExtra.pathExistsSync(
    path.join(QRLJS_MONOREPO_PATH, "packages", "vm", "dist", "cjs", "index.js")
  );
}

describe("Korythos QRVM provider, the parameters go-qrl refuses", function () {
  this.timeout(120000);

  before(function () {
    if (!hasQrlJsMonorepoDist()) {
      this.skip();
    }
  });

  const provider = new KorythosQrvmProvider({
    chainId: 1337,
    qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
    accounts: [{ address: SENDER, balance: RICH_BALANCE }],
  });

  for (const method of Object.keys(GO_QRL)) {
    it(`refuses the parameters of ${method} in the words of go-qrl`, async () => {
      const differing: string[] = [];
      for (const [params, words] of GO_QRL[method]) {
        // A request is changed by nothing that reads it: a copy is sent all
        // the same, so that the next one is what the file has.
        const sent = JSON.parse(JSON.stringify(params));
        let said: string;
        try {
          await provider.send(method, sent);
          said = "an answer";
        } catch (error) {
          said = `${error.code} ${error.message}`;
        }
        if (said !== `-32602 ${words}`) {
          differing.push(
            `${JSON.stringify(params).slice(0, 200)}: ${said}, and not ${words}`
          );
        }
      }
      assert.deepEqual(differing, []);
    });
  }

  // What the same node said over a WebSocket of what was subscribed to and
  // of what was unsubscribed: the request, and its code and words, or what
  // it was answered with. A subscription is its kind and then what the kind
  // takes, and the kind counts as a parameter.
  const UNREAD = "expected subscription name as first argument";
  const NOT_FOUND = "-32000 subscription not found";
  const SUBSCRIPTIONS: Array<[string, any[], string]> = [
    ["qrl_subscribe", [], `-32602 ${UNREAD}`],
    ["qrl_subscribe", [5], `-32602 ${UNREAD}`],
    ["qrl_subscribe", [null], `-32602 ${UNREAD}`],
    ["qrl_subscribe", [["logs"]], `-32602 ${UNREAD}`],
    [
      "qrl_subscribe",
      ["nope"],
      '-32601 no "nope" subscription in qrl namespace',
    ],
    [
      "qrl_subscribe",
      ["LOGS"],
      '-32601 no "LOGS" subscription in qrl namespace',
    ],
    ["qrl_subscribe", [""], '-32601 no "" subscription in qrl namespace'],
    ["qrl_subscribe", ["newHeads"], "an id"],
    [
      "qrl_subscribe",
      ["newHeads", {}],
      "-32602 too many arguments, want at most 1",
    ],
    [
      "qrl_subscribe",
      ["newHeads", null],
      "-32602 too many arguments, want at most 1",
    ],
    ["qrl_subscribe", ["syncing"], "an id"],
    [
      "qrl_subscribe",
      ["syncing", true],
      "-32602 too many arguments, want at most 1",
    ],
    ["qrl_subscribe", ["newPendingTransactions"], "an id"],
    ["qrl_subscribe", ["newPendingTransactions", true], "an id"],
    ["qrl_subscribe", ["newPendingTransactions", false], "an id"],
    ["qrl_subscribe", ["newPendingTransactions", null], "an id"],
    [
      "qrl_subscribe",
      ["newPendingTransactions", "true"],
      "-32602 invalid argument 1: json: cannot unmarshal string into Go value of type bool",
    ],
    [
      "qrl_subscribe",
      ["newPendingTransactions", 1],
      "-32602 invalid argument 1: json: cannot unmarshal number into Go value of type bool",
    ],
    [
      "qrl_subscribe",
      ["newPendingTransactions", {}],
      "-32602 invalid argument 1: json: cannot unmarshal object into Go value of type bool",
    ],
    [
      "qrl_subscribe",
      ["newPendingTransactions", true, 1],
      "-32602 too many arguments, want at most 2",
    ],
    ["qrl_subscribe", ["logs"], "-32602 missing value for required argument 1"],
    ["qrl_subscribe", ["logs", null], "an id"],
    ["qrl_subscribe", ["logs", {}], "an id"],
    [
      "qrl_subscribe",
      ["logs", "nope"],
      "-32602 invalid argument 1: json: cannot unmarshal string into Go value of type filters.input",
    ],
    [
      "qrl_subscribe",
      ["logs", 5],
      "-32602 invalid argument 1: json: cannot unmarshal number into Go value of type filters.input",
    ],
    [
      "qrl_subscribe",
      ["logs", []],
      "-32602 invalid argument 1: json: cannot unmarshal array into Go value of type filters.input",
    ],
    [
      "qrl_subscribe",
      ["logs", { fromBlock: "nope" }],
      "-32602 invalid argument 1: hex string without 0x prefix",
    ],
    [
      "qrl_subscribe",
      ["logs", { toBlock: 5 }],
      "-32602 invalid argument 1: hex string without 0x prefix",
    ],
    [
      "qrl_subscribe",
      ["logs", { address: 5 }],
      "-32602 invalid argument 1: invalid addresses in query",
    ],
    [
      "qrl_subscribe",
      ["logs", { topics: 5 }],
      "-32602 invalid argument 1: json: cannot unmarshal number into Go struct field input.topics of type []interface {}",
    ],
    [
      "qrl_subscribe",
      ["logs", { blockHash: "0x12" }],
      "-32602 invalid argument 1: hex string has length 2, want 128 for common.Hash512",
    ],
    [
      "qrl_subscribe",
      ["logs", { blockHash: HASH, fromBlock: "latest" }],
      "-32602 invalid argument 1: cannot specify both BlockHash and FromBlock/ToBlock, choose one or the other",
    ],
    // What cannot be read comes before what is too many.
    [
      "qrl_subscribe",
      ["logs", "nope", 1],
      "-32602 invalid argument 1: json: cannot unmarshal string into Go value of type filters.input",
    ],
    [
      "qrl_subscribe",
      ["logs", {}, 1],
      "-32602 too many arguments, want at most 2",
    ],
    [
      "qrl_subscribe",
      ["logs", {}, null],
      "-32602 too many arguments, want at most 2",
    ],
    [
      "qrl_subscribe",
      ["logs", { fromBlock: "pending" }],
      "-32000 pending logs are not supported",
    ],
    [
      "qrl_subscribe",
      ["logs", { fromBlock: "safe" }],
      "-32000 invalid block range params",
    ],
    [
      "qrl_subscribe",
      ["logs", { toBlock: "0x3" }],
      "-32000 invalid block range params",
    ],
    ["qrl_unsubscribe", [], "-32602 missing value for required argument 0"],
    [
      "qrl_unsubscribe",
      [5],
      "-32602 invalid argument 0: json: cannot unmarshal number into Go value of type rpc.ID",
    ],
    [
      "qrl_unsubscribe",
      [true],
      "-32602 invalid argument 0: json: cannot unmarshal bool into Go value of type rpc.ID",
    ],
    [
      "qrl_unsubscribe",
      [{}],
      "-32602 invalid argument 0: json: cannot unmarshal object into Go value of type rpc.ID",
    ],
    [
      "qrl_unsubscribe",
      [["0x1"]],
      "-32602 invalid argument 0: json: cannot unmarshal array into Go value of type rpc.ID",
    ],
    [
      "qrl_unsubscribe",
      ["0x1", 1],
      "-32602 too many arguments, want at most 1",
    ],
    // A name that is of nothing is of a subscription that is not found, and
    // not a "false".
    ["qrl_unsubscribe", [null], NOT_FOUND],
    ["qrl_unsubscribe", [""], NOT_FOUND],
    ["qrl_unsubscribe", ["nope"], NOT_FOUND],
    ["qrl_unsubscribe", ["0x"], NOT_FOUND],
    ["qrl_unsubscribe", ["0x1234567890abcdef"], NOT_FOUND],
  ];

  it("reads what is subscribed to and unsubscribed in the words of go-qrl", async () => {
    const differing: string[] = [];
    for (const [method, params, words] of SUBSCRIPTIONS) {
      let said: string;
      try {
        const answer = await provider.send(
          method,
          JSON.parse(JSON.stringify(params))
        );
        said =
          typeof answer === "string" && /^0x[0-9a-f]+$/.test(answer)
            ? "an id"
            : JSON.stringify(answer);
      } catch (error) {
        said = `${error.code} ${error.message}`;
      }
      if (said !== words) {
        differing.push(
          `${method} ${JSON.stringify(params)}: ${said}, and not ${words}`
        );
      }
    }
    assert.deepEqual(differing, []);

    // A subscription that is there is ended once, and then is not found.
    const subscription = await provider.send("qrl_subscribe", ["syncing"]);
    assert.isTrue(await provider.send("qrl_unsubscribe", [subscription]));
    try {
      await provider.send("qrl_unsubscribe", [subscription]);
      assert.fail("a subscription that is gone should not be found");
    } catch (error) {
      assert.equal(`${error.code} ${error.message}`, NOT_FOUND);
    }
  });
});
