import { assert } from "chai";
import fsExtra from "fs-extra";
import path from "path";

import { InvalidInputError } from "../../../../src/internal/buidler-evm/provider/errors";
import { KorythosQrvmProvider } from "../../../../src/internal/buidler-evm/provider/provider";
import { tracerOf } from "../../../../src/internal/buidler-evm/provider/tracers";
import { releasedQrlJsPath } from "../../../helpers/qrljs";

import { tracerAnswers } from "./tracer-answers";

const SENDER = `Q${"01".repeat(64)}`;
const RICH_BALANCE = "1000000000000000000000000";
const PACKAGE_ROOT = path.join(__dirname, "..", "..", "..", "..");
const QRLJS_MONOREPO_PATH =
  process.env.QRLJS_MONOREPO_PATH ?? releasedQrlJsPath();

/**
 * What a go-qrl node (7fc5375) answered when it was sent the same
 * transactions and asked for the same traces, with a name in place of what
 * differs from chain to chain: see ./tracer-answers.
 */
const GO_QRL: { [title: string]: any } = fsExtra.readJsonSync(
  path.join(__dirname, "fixtures", "go-qrl-tracers.json")
);

function hasQrlJsMonorepoDist(): boolean {
  return fsExtra.pathExistsSync(
    path.join(QRLJS_MONOREPO_PATH, "packages", "vm", "dist", "cjs", "index.js")
  );
}

function createProvider() {
  return new KorythosQrvmProvider({
    chainId: 1337,
    qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
    accounts: [{ address: SENDER, balance: RICH_BALANCE }],
  });
}

describe("Korythos QRVM provider, the tracers of go-qrl", function () {
  this.timeout(120000);

  beforeEach(function () {
    if (!hasQrlJsMonorepoDist()) {
      this.skip();
    }
  });

  it("answers a trace with a tracer as go-qrl does", async () => {
    const provider = createProvider();
    const answers = await tracerAnswers(
      (method, params) => provider.send(method, params),
      SENDER
    );

    assert.deepEqual(Object.keys(answers), Object.keys(GO_QRL));
    for (const title of Object.keys(GO_QRL)) {
      assert.deepEqual(answers[title], GO_QRL[title], title);
      // What it names is in the order go-qrl has it in.
      assert.equal(
        JSON.stringify(answers[title]),
        JSON.stringify(GO_QRL[title]),
        title
      );
    }
  });

  it("uses the runtime's precompiles for access lists and traces", async () => {
    const provider = createProvider();
    const caller = `Q${"ab".repeat(64)}`;
    const sha512 = `Q${"00".repeat(63)}08`;
    const other = `Q${"00".repeat(63)}09`;
    // Older runtimes treat 0x08 as an empty account.
    const digest = await provider.send("qrl_call", [{ to: sha512 }, "latest"]);
    const expected = digest === "0x" ? [sha512, other] : [other];
    const request = { from: SENDER, to: caller };
    const { accessList } = await provider.send("qrl_createAccessList", [
      {
        ...request,
        accessList: [sha512, other].map((address) => ({
          address,
          storageKeys: [],
        })),
      },
    ]);
    assert.sameMembers(
      accessList.map((item: any) => item.address),
      expected
    );

    // STATICCALL 0x08 and 0x09, each with four zero bytes of input.
    const code = "0x5f5f60045f60085afa505f5f60045f60095afa5000";
    const trace = (tracer: string, tracerConfig = {}) =>
      provider.send("debug_traceCall", [
        request,
        "latest",
        { tracer, tracerConfig, stateOverrides: { [caller]: { code } } },
      ]);
    const flat = await trace("flatCallTracer");
    assert.deepEqual(
      flat.slice(1).map((call: any) => call.action.to),
      expected
    );
    const all = await trace("flatCallTracer", { includePrecompiles: true });
    assert.lengthOf(all, 3);
    assert.deepEqual(await trace("4byteTracer"), {
      "0x00000000-0": expected.length,
    });
  });

  it("refuses a tracer that is not one of them", async () => {
    const provider = createProvider();
    const ask = (method: string, ...params: any[]) =>
      provider.send(method, params);
    const refusal = async (method: string, ...params: any[]) => {
      try {
        await provider.send(method, params);
      } catch (error) {
        return error as any;
      }
      assert.fail(`${method} was answered`);
    };
    const hash = await ask("qrl_sendTransaction", {
      from: SENDER,
      to: `Q${"02".repeat(64)}`,
      value: "0x1",
    });

    // go-qrl runs what is none of its own tracers as JavaScript.
    for (const tracer of [
      "nopeTracer",
      "",
      "opcountTracer",
      "{result: function() { return 7; }, fault: function() {}}",
    ]) {
      const words = `tracer ${JSON.stringify(
        tracer
      )} is not supported: korythosqrvm has the native tracers of go-qrl only, which are 4byteTracer, callTracer, flatCallTracer, muxTracer, noopTracer, prestateTracer`;
      for (const refused of [
        await refusal("debug_traceTransaction", hash, { tracer }),
        await refusal("debug_traceBlockByNumber", "0x1", { tracer }),
        await refusal("debug_traceCall", { to: SENDER }, "latest", { tracer }),
        await refusal("debug_traceTransaction", hash, {
          tracer: "muxTracer",
          tracerConfig: { noopTracer: null, [tracer]: {} },
        }),
      ]) {
        assert.equal(refused.code, InvalidInputError.CODE);
        assert.equal(refused.message, words);
      }
    }

    // As in go-qrl, a tracer is made for a transaction: where there is
    // none to trace, what would not make one is not looked at.
    assert.equal(
      (
        await refusal("debug_traceTransaction", `0x${"ab".repeat(64)}`, {
          tracer: "nopeTracer",
        })
      ).code,
      InvalidInputError.CODE
    );
    assert.equal(
      (
        await refusal("debug_traceTransaction", `0x${"ab".repeat(64)}`, {
          tracer: "nopeTracer",
        })
      ).message,
      "transaction not found"
    );
    await ask("qrl_mine");
    assert.deepEqual(
      await ask("debug_traceBlockByNumber", "0x2", {
        tracer: "nopeTracer",
        timeout: "soon",
      }),
      []
    );
  });

  it("reads the time a trace may take as Go reads it", () => {
    const taken = [
      "0",
      "+0",
      "-0",
      "5s",
      "1.5s",
      ".5s",
      "5.s",
      "1h1.5m",
      "-1s",
      "+3ms",
      "2us",
      "2µs",
      "2μs",
      "7ns",
      "2562047h",
      "9223372036s",
      "-9223372036854775808ns",
      "1h2m3s4ms5us6ns",
    ];
    for (const timeout of taken) {
      assert.isUndefined(tracerOf({ timeout }), timeout);
    }

    const refused: Array<[string, string]> = [
      ["", 'time: invalid duration ""'],
      ["soon", 'time: invalid duration "soon"'],
      ["5", 'time: missing unit in duration "5"'],
      ["00", 'time: missing unit in duration "00"'],
      ["5x", 'time: unknown unit "x" in duration "5x"'],
      ["5 s", 'time: unknown unit " s" in duration "5 s"'],
      ["5S", 'time: unknown unit "S" in duration "5S"'],
      [".s", 'time: invalid duration ".s"'],
      ["-", 'time: invalid duration "-"'],
      ["s", 'time: invalid duration "s"'],
      ["1s-2s", 'time: unknown unit "s-" in duration "1s-2s"'],
      ["2562048h", 'time: invalid duration "2562048h"'],
      ["9223372037s", 'time: invalid duration "9223372037s"'],
      [
        "9223372036854775808ns",
        'time: invalid duration "9223372036854775808ns"',
      ],
      ['"', 'time: invalid duration "\\""'],
      ["é", 'time: invalid duration "\\xc3\\xa9"'],
      ["5é", 'time: unknown unit "\\xc3\\xa9" in duration "5\\xc3\\xa9"'],
    ];
    for (const [timeout, words] of refused) {
      try {
        tracerOf({ timeout });
        assert.fail(`${timeout} was taken`);
      } catch (error) {
        assert.instanceOf(error, InvalidInputError, timeout);
        assert.equal(error.message, words);
      }
    }
  });
});
