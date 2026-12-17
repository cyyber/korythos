import { assert } from "chai";

import {
  InvalidArgumentsError,
  InvalidInputError,
  MethodNotFoundError,
} from "../../../../../src/internal/buidler-evm/provider/errors";
import {
  DebugModule,
  DebugModuleConfig,
} from "../../../../../src/internal/buidler-evm/provider/modules/debug";
import { KorythosNode } from "../../../../../src/internal/buidler-evm/provider/node";

const bigint = (value: string | number): bigint =>
  (global as any).BigInt(value);

const FROM = `Q${"01".repeat(64)}`;
const TO = `Q${"02".repeat(64)}`;
const TRANSACTION_HASH = `0x${"03".repeat(64)}`;

describe("Debug module", function () {
  it("traces a transaction by hash with the requested config", async function () {
    const calls: any[] = [];
    const module = createModule(calls);

    const result = await module.processRequest("debug_traceTransaction", [
      TRANSACTION_HASH,
      { disableStack: true, enableMemory: true, limit: 2 },
    ]);

    assert.deepEqual(result, { kind: "transaction-trace" });
    assert.deepEqual(calls, [
      {
        method: "transaction",
        hash: new Uint8Array(64).fill(3),
        config: {
          disableStack: true,
          enableMemory: true,
          disableStorage: false,
          enableReturnData: false,
          limit: 2,
        },
      },
    ]);
  });

  it("builds a call and delegates its trace to the node", async function () {
    const calls: any[] = [];
    const module = createModule(calls);

    const result = await module.processRequest("debug_traceCall", [
      {
        from: FROM,
        to: TO,
        gas: "0x64",
        maxFeePerGas: "0x5",
        maxPriorityFeePerGas: "0x1",
        value: "0x2",
        data: "0x1234",
      },
      "latest",
      { limit: 3 },
    ]);

    assert.deepEqual(result, { kind: "call-trace" });
    assert.equal(calls[0].method, "createTransaction");
    assert.equal(calls[0].data.nonce, bigint(8));
    assert.equal(calls[0].data.gasLimit, bigint(100));
    assert.equal(calls[0].data.gasFeeCap, bigint(5));
    assert.equal(calls[0].data.gasTipCap, bigint(1));
    assert.equal(calls[1].method, "call");
    assert.deepEqual(calls[1].transaction.data, new Uint8Array([0x12, 0x34]));
    assert.deepEqual(calls[1].sender, { id: "from" });
    assert.deepEqual(calls[1].config, {
      disableStack: false,
      enableMemory: false,
      disableStorage: false,
      enableReturnData: false,
      limit: 3,
    });
    assert.deepEqual(calls[1].options, { usePendingState: false });
  });

  it("traces no call on the block that is being made, as go-qrl", async function () {
    const calls: any[] = [];
    const module = createModule(calls);

    for (const block of ["pending", { blockNumber: "pending" }]) {
      try {
        await module.processRequest("debug_traceCall", [
          { from: FROM, to: TO },
          block,
          { stateOverrides: { [TO]: { balance: "0x1" } } },
        ]);
        assert.fail("a call on the pending block should be refused");
      } catch (error) {
        assert.instanceOf(error, InvalidInputError);
        assert.equal(
          (error as Error).message,
          "tracing on top of pending is not supported"
        );
      }
    }
    assert.deepEqual(calls, []);

    // What cannot be read is refused first, as when go-qrl reads a request.
    try {
      await module.processRequest("debug_traceCall", [
        { from: FROM, to: TO },
        "pending",
        { limit: "3" },
      ]);
      assert.fail("an option that cannot be read should be refused");
    } catch (error) {
      assert.instanceOf(error, InvalidArgumentsError);
    }
  });

  it("traces a call as go-qrl runs one", async function () {
    const calls: any[] = [];
    const module = createModule(calls);

    // No gas: the gas go-qrl gives a call. No sender: the zero address. No
    // receiver: the creation of a contract.
    await module.processRequest("debug_traceCall", [{ input: "0x6000" }]);
    assert.equal(calls[0].data.gasLimit, bigint(50000000));
    assert.equal(calls[0].data.nonce, bigint(8));
    assert.isUndefined(calls[0].data.to);
    assert.deepEqual(calls[0].data.data, new Uint8Array([0x60, 0]));
    assert.deepEqual(calls[1].sender, { id: "zero" });
    assert.deepEqual(calls[1].options, { usePendingState: false });

    // One that is refused before it runs is refused in the words of go-qrl.
    const refused = createModule(
      [],
      Object.assign(new Error("refused by the runtime"), {
        code: "INTRINSIC_GAS_TOO_LOW",
      })
    );
    try {
      await refused.processRequest("debug_traceCall", [
        { from: FROM, to: TO, gas: "0x1" },
      ]);
      assert.fail("a refused call should not be traced");
    } catch (error) {
      assert.instanceOf(error, InvalidInputError);
      assert.equal(
        (error as Error).message,
        "tracing failed: intrinsic gas too low: have 1, want 21000"
      );
    }
  });

  it("reads the options of a trace as go-qrl does, and refuses what it refuses", async function () {
    const calls: any[] = [];
    const module = createModule(calls);
    const request = { from: FROM, to: TO };

    // An option that cannot be read is refused in the words of go-qrl, which
    // name the field of Go it was for: the first, where there are several.
    const refused: Array<[any, string]> = [
      [
        { enableReturnData: "yes" },
        "string into @.Config.EnableReturnData of type bool",
      ],
      [{ disableStack: 1 }, "number into @.Config.DisableStack of type bool"],
      [
        { DISABLESTORAGE: [] },
        "array into @.Config.DisableStorage of type bool",
      ],
      [{ enableMemory: {} }, "object into @.Config.EnableMemory of type bool"],
      [{ debug: "yes" }, "string into @.Config.Debug of type bool"],
      [{ limit: "0x2" }, "string into @.Config.Limit of type int"],
      [{ limit: 1.5 }, "number 1.5 into @.Config.Limit of type int"],
      [{ limit: 1e30 }, "number 1e+30 into @.Config.Limit of type int"],
      [{ limit: true }, "bool into @.Config.Limit of type int"],
      [{ reexec: -1 }, "number -1 into @.Reexec of type uint64"],
      [{ reexec: "5" }, "string into @.Reexec of type uint64"],
      [{ tracer: 5 }, "number into @.Tracer of type string"],
      [{ timeout: 5 }, "number into @.Timeout of type string"],
      [
        { limit: "5", disableStack: "yes" },
        "string into @.Config.Limit of type int",
      ],
      [
        { disableStack: "yes", limit: "5" },
        "string into @.Config.DisableStack of type bool",
      ],
    ];
    for (const [options, words] of refused) {
      for (const [params, argument, struct] of [
        [[request, "latest", options], 2, "TraceCallConfig.TraceConfig"],
        [[TRANSACTION_HASH, options], 1, "TraceConfig"],
      ] as Array<[any[], number, string]>) {
        try {
          await module.processRequest(
            argument === 2 ? "debug_traceCall" : "debug_traceTransaction",
            params
          );
          assert.fail(`${JSON.stringify(options)} was taken`);
        } catch (error) {
          assert.instanceOf(error, InvalidArgumentsError);
          assert.equal(
            (error as Error).message,
            `invalid argument ${argument}: json: cannot unmarshal ${words.replace(
              "@",
              `Go struct field ${struct}`
            )}`
          );
        }
      }
    }

    // The tracer a trace names goes to the node with its options, and so
    // does the time the trace may take: they are read when there is a
    // transaction to trace. An option may be named in any case, null is
    // none, and a limit below 0 is one.
    calls.length = 0;
    await module.processRequest("debug_traceTransaction", [
      TRANSACTION_HASH,
      {
        Tracer: "callTracer",
        TRACERCONFIG: { onlyTopCall: "yes" },
        timeout: "soon",
        limit: -1,
        disableStack: null,
        reexec: 5,
        debug: true,
        nope: 1,
      },
    ]);
    assert.deepEqual(calls[0].config, {
      disableStack: false,
      enableMemory: false,
      disableStorage: false,
      enableReturnData: false,
      limit: -1,
      tracer: "callTracer",
      tracerConfig: { onlyTopCall: "yes" },
      timeout: "soon",
    });
    // The options of a tracer are nothing without a tracer.
    calls.length = 0;
    await module.processRequest("debug_traceTransaction", [
      TRANSACTION_HASH,
      { tracer: null, tracerConfig: 5, timeout: null },
    ]);
    assert.deepEqual(calls[0].config, {
      disableStack: false,
      enableMemory: false,
      disableStorage: false,
      enableReturnData: false,
      limit: undefined,
    });
    calls.length = 0;
    // The latest block may be named by its number, and one that does not
    // exist yet is refused in the words of go-qrl.
    assert.deepEqual(
      await module.processRequest("debug_traceCall", [request, "0x4"]),
      { kind: "call-trace" }
    );
    // An older block is traced in, on the state it left.
    calls.length = 0;
    await module.processRequest("debug_traceCall", [request, "0x2"]);
    const traced = calls.find((call) => call.method === "call");
    assert.isFalse(traced.options.usePendingState);
    assert.equal(traced.options.block.header.number.toString(), "2");
    try {
      await module.processRequest("debug_traceCall", [request, "0x5"]);
      assert.fail("a block that does not exist should be refused");
    } catch (error) {
      // In the words go-qrl has for a trace, which are not those of a call.
      assert.equal((error as Error).message, "block #5 not found");
    }
    await assertRejects(
      () => module.processRequest("debug_unknown"),
      MethodNotFoundError
    );
  });
});

function createModule(calls: any[], callError?: Error): DebugModule {
  const fromAddress = { id: "from", toString: () => FROM };
  const toAddress = { id: "to", toString: () => TO };
  const zeroAddress = { id: "zero", toString: () => `Q${"00".repeat(64)}` };
  const node = ({
    getPendingAccountNonce: async () => bigint(9),
    getAccountNonce: async () => bigint(8),
    getLatestBlock: async () => ({
      header: {
        baseFee: bigint(0),
        number: bigint(4),
        timestamp: bigint(5),
      },
    }),
    getCoinbaseAddress: async () => ({ id: "coinbase" }),
    getBlockGasLimit: async () => bigint(1000),
    getLatestBlockNumber: async () => bigint(4),
    // The chain has blocks 0 to 4.
    getBlockByNumber: async (number: bigint) =>
      // tslint:disable-next-line:strict-comparisons
      number <= bigint(4) ? { header: { number } } : undefined,
    getBlockByHash: async () => undefined,
    getAccountBalance: async () => bigint(0),
    getPendingAccountBalance: async () => bigint(0),
    getCallBaseFee: async () => bigint(0),
    debugTraceCall: async (
      transaction: any,
      sender: any,
      traceConfig: any,
      options: any
    ) => {
      if (callError !== undefined) {
        throw callError;
      }
      calls.push({
        method: "call",
        transaction,
        sender: { id: sender.id },
        config: traceConfig,
        options,
      });
      return { kind: "call-trace" };
    },
    debugTraceTransaction: async (hash: any, traceConfig: any) => {
      calls.push({ method: "transaction", hash, config: traceConfig });
      return { kind: "transaction-trace" };
    },
  } as any) as KorythosNode;
  const config: DebugModuleConfig = {
    chainId: bigint(1337),
    addressFromBytes: (value) =>
      value[0] === 1 ? fromAddress : value[0] === 2 ? toAddress : zeroAddress,
    intrinsicGas: () => bigint(21000),
    createTransaction: (data) => {
      calls.push({ method: "createTransaction", data });
      return {
        ...data,
        gasFeeCap: data.gasFeeCap,
        gasTipCap: data.gasTipCap,
      };
    },
  };
  return new DebugModule(config, node);
}

async function assertRejects(
  action: () => Promise<any>,
  expectedError: new (...args: any[]) => Error
): Promise<void> {
  try {
    await action();
    assert.fail("Expected request to be rejected");
  } catch (error) {
    assert.instanceOf(error, expectedError);
  }
}
