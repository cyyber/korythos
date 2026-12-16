import { assert } from "chai";
import fsExtra from "fs-extra";
import path from "path";

import { KorythosQrvmProvider } from "../../../../src/internal/buidler-evm/provider/provider";

const SENDER = `Q${"01".repeat(64)}`;
// An account that is not there, which one of the calls pays.
const FRESH = `Q${"07".repeat(64)}`;
const RICH_BALANCE = "1000000000000000000000000";
const PACKAGE_ROOT = path.join(__dirname, "..", "..", "..", "..");
const QRLJS_MONOREPO_PATH =
  process.env.QRLJS_MONOREPO_PATH ??
  path.join(PACKAGE_ROOT, "..", "..", "..", "..", "qrljs-monorepo");

/**
 * What a go-qrl node (b3ab086) answered when it was asked for the steps of
 * the same transactions, without the addresses of its chain: each value
 * that is too long to be a count is named by the order it is first seen in.
 *
 * The contract that calls does a call of every kind: it calls a contract
 * that stores, reads one that reverts, lets it revert and reads it again,
 * runs the one that stores as its own code, pays an account that is not
 * there, tries to pay more than it has, makes two contracts that store
 * while they are made and calls the first, calls the contract that copies
 * what it is given, and stores to a slot of its own four times.
 */
const GO_QRL = fsExtra.readJsonSync(
  path.join(__dirname, "fixtures", "go-qrl-struct-logs.json")
);

function hasQrlJsMonorepoDist(): boolean {
  return fsExtra.pathExistsSync(
    path.join(QRLJS_MONOREPO_PATH, "packages", "vm", "dist", "cjs", "index.js")
  );
}

const strip = (hex: string) => hex.replace(/^0x/, "").replace(/^0+(?=.)/, "");

// A trace in the form of the answers of go-qrl that are kept.
function plain(trace: any) {
  const names = new Map<string, string>();
  const short = (hex: string) => {
    const digits = strip(hex);
    if (digits.length <= 16) {
      return digits;
    }
    if (!names.has(digits)) {
      names.set(digits, `<${names.size}>`);
    }
    return names.get(digits);
  };
  return {
    gas: trace.gas,
    failed: trace.failed,
    returnValue: short(trace.returnValue),
    steps: trace.structLogs.map((log: any) => {
      const step: any = {
        pc: log.pc,
        op: log.op,
        gas: log.gas,
        gasCost: log.gasCost,
        depth: log.depth,
      };
      if (log.stack !== undefined) {
        step.stack = log.stack.map(short);
      }
      if (log.returnData !== undefined) {
        step.returnData = short(log.returnData);
      }
      if (log.memory !== undefined) {
        step.memory = log.memory.map(short);
      }
      if (log.storage !== undefined) {
        step.storage = {};
        for (const slot of Object.keys(log.storage)) {
          // A slot is written as its 128 digits, and its value as the hex
          // of the text of its hex.
          const text = Buffer.from(log.storage[slot], "hex").toString("ascii");
          assert.match(slot, /^[0-9a-f]{128}$/);
          assert.match(text, /^0x[0-9a-f]{128}$/);
          step.storage[strip(slot)] = strip(text);
        }
      }
      if (log.refund !== undefined) {
        step.refund = log.refund;
      }
      for (const key of Object.keys(log)) {
        assert.include(
          [
            "pc",
            "op",
            "gas",
            "gasCost",
            "depth",
            "stack",
            "returnData",
            "memory",
            "storage",
            "refund",
          ],
          key
        );
      }
      return step;
    }),
  };
}

async function createChain() {
  const provider = new KorythosQrvmProvider({
    chainId: 1337,
    qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
    accounts: [{ address: SENDER, balance: RICH_BALANCE }],
  });
  const ask = (method: string, ...params: any[]) =>
    provider.send(method, params);
  const send = async (request: Record<string, any>) =>
    ask(
      "qrl_getTransactionReceipt",
      await ask("qrl_sendTransaction", {
        from: SENDER,
        gas: "0xf4240",
        ...request,
      })
    );
  const make = async (code: string): Promise<string> =>
    (await send({ data: code })).contractAddress;
  const word = (address: string) => address.slice(1).toLowerCase();

  const store = await make(GO_QRL.code.store);
  const reverts = await make(GO_QRL.code.reverts);
  const calls = await make(
    GO_QRL.code.calls
      .replace(/\{T\}/g, word(store))
      .replace(/\{V\}/g, word(reverts))
      .replace(/\{F\}/g, word(FRESH))
  );
  const invalid = await make(GO_QRL.code.invalid);
  const refunds = await make(GO_QRL.code.refunds);

  // The steps of a transaction, and what its receipt says, as kept of
  // go-qrl.
  const run = async (request: Record<string, any>, config?: any) => {
    const receipt = await send(request);
    const trace = await ask(
      "debug_traceTransaction",
      receipt.transactionHash,
      ...(config === undefined ? [] : [config])
    );
    return {
      receipt,
      trace,
      kept: {
        status: receipt.status,
        gasUsed: receipt.gasUsed,
        ...plain(trace),
      },
    };
  };
  return { ask, send, run, store, reverts, calls, invalid, refunds };
}

describe("Korythos QRVM provider, the steps of a run as go-qrl logs them", function () {
  this.timeout(60000);

  beforeEach(function () {
    if (!hasQrlJsMonorepoDist()) {
      this.skip();
    }
  });

  it("logs calls of every kind as go-qrl does", async () => {
    const { ask, run, calls } = await createChain();
    const { receipt, trace, kept } = await run({ to: calls, value: "0x5" });
    assert.deepEqual(kept, GO_QRL.calls);

    // An instruction that calls costs the gas it hands over, and one that
    // makes a contract does not cost what the making takes.
    const costs = (op: string) =>
      trace.structLogs
        .filter((log: any) => log.op === op)
        .map((log: any) => log.gasCost);
    assert.deepEqual(costs("CALL"), [963729, 932498, 36600, 13196, 793684]);
    assert.deepEqual(costs("STATICCALL"), [937200, 912660, 739373]);
    assert.deepEqual(costs("DELEGATECALL"), [912429]);
    assert.deepEqual(costs("CREATE"), [32002]);
    assert.deepEqual(costs("CREATE2"), [32014]);
    // The instruction that ends the making of a contract does not cost
    // what it takes to keep its code.
    assert.deepEqual(
      trace.structLogs
        .filter((log: any) => log.op === "RETURN" && log.depth === 2)
        .map((log: any) => log.gasCost),
      [0, 0, 0, 0]
    );

    // What a step has stored and loaded is written as go-qrl writes it.
    const stored = trace.structLogs.find((log: any) => log.op === "SSTORE");
    assert.deepEqual(stored.storage, {
      [`${"0".repeat(127)}1`]: `3078${"30".repeat(126)}3261`,
    });

    // The same steps, with the memory and with what the last call
    // returned, and without the stack and the storage.
    const full = await ask("debug_traceTransaction", receipt.transactionHash, {
      enableMemory: true,
      enableReturnData: true,
      disableStorage: true,
      disableStack: true,
    });
    assert.isTrue(
      full.structLogs.every(
        (log: any) => log.stack === undefined && log.storage === undefined
      )
    );
    assert.deepEqual(
      plain(full).steps.map((step: any) => [
        step.memory,
        step.returnData ?? "",
      ]),
      GO_QRL.callsMemoryAndReturnData
    );
    assert.deepEqual(
      full.structLogs.map((log: any) => [log.gasCost, log.refund]),
      trace.structLogs.map((log: any) => [log.gasCost, log.refund])
    );

    // No more steps than are asked for, each the same as without a limit.
    const first = await ask("debug_traceTransaction", receipt.transactionHash, {
      limit: 20,
    });
    assert.deepEqual(plain(first), GO_QRL.callsFirst20);
    assert.deepEqual(first.structLogs, trace.structLogs.slice(0, 20));

    // Storage is kept unless it is asked not to be: to ask for it is no
    // more than that.
    assert.deepEqual(
      await ask("debug_traceTransaction", receipt.transactionHash, {
        disableStorage: false,
      }),
      trace
    );

    // The block of the transaction is traced the same, and so is the call
    // of it on the state before it.
    const [inBlock] = await ask(
      "debug_traceBlockByNumber",
      receipt.blockNumber
    );
    assert.deepEqual(inBlock.result, trace);
    const before = `0x${(parseInt(receipt.blockNumber, 16) - 1).toString(16)}`;
    const asCall = await ask(
      "debug_traceCall",
      { from: SENDER, to: calls, value: "0x5", gas: "0xf4240" },
      before
    );
    assert.deepEqual(asCall, trace);
  });

  it("counts what is given back for a slot as go-qrl does", async () => {
    const { run, refunds } = await createChain();
    const { trace, kept } = await run({ to: refunds });
    assert.deepEqual(kept, GO_QRL.refunds);
    // A slot that had 7 is cleared, set to 6, set back to 7, set to 1 and
    // cleared: each store has what it gives back on its own step.
    assert.deepEqual(
      trace.structLogs
        .filter((log: any) => log.op === "SSTORE")
        .map((log: any) => [log.gasCost, log.refund]),
      [
        [5000, 4800],
        [100, undefined],
        [100, 2800],
        [2900, 2800],
        [100, 7600],
      ]
    );
  });

  it("logs a run that fails as go-qrl does", async () => {
    const { run, reverts, invalid } = await createChain();
    assert.deepEqual((await run({ to: reverts })).kept, GO_QRL.reverts);
    assert.deepEqual((await run({ to: invalid })).kept, GO_QRL.invalid);
  });

  it("logs the making of a contract as go-qrl does", async () => {
    const { run } = await createChain();
    assert.deepEqual(
      (await run({ data: GO_QRL.code.store })).kept,
      GO_QRL.creation
    );
    assert.deepEqual(
      (await run({ data: GO_QRL.code.creationReverts })).kept,
      GO_QRL.creationReverts
    );
    // One that cannot pay for keeping its code fails and returns nothing.
    const poor = await run({ data: GO_QRL.code.store, gas: "0xd6d8" });
    assert.deepEqual(poor.kept, GO_QRL.creationOutOfGasForItsCode);
    assert.equal(poor.trace.returnValue, "0x");
  });

  it("says all the gas that was left of the step a run fails at", async () => {
    // go-qrl says of such a step what its instruction would have cost, and
    // why it failed. The runtime does not say what an instruction that
    // fails would have cost, so this is the one difference that is left.
    const { ask, send, store } = await createChain();
    const receipt = await send({ to: store, gas: "0x65f4" });
    assert.equal(receipt.status, "0x0");
    const trace = await ask("debug_traceTransaction", receipt.transactionHash);
    assert.equal(trace.failed, true);
    assert.equal(trace.gas, 26100);
    const last = trace.structLogs[trace.structLogs.length - 1];
    // go-qrl: gasCost 22100 and error "out of gas".
    assert.deepEqual(
      [last.op, last.gas, last.gasCost, last.error],
      ["SSTORE", 5094, 5094, undefined]
    );
    // What the step would have stored is logged all the same.
    assert.deepEqual(Object.keys(last.storage), [`${"0".repeat(127)}1`]);
  });
});
