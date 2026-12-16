import { assert } from "chai";
import { keccak_512 } from "js-sha3";

import {
  KorythosNode,
  QrlNodeRuntime,
} from "../../../../src/internal/buidler-evm/provider/node";

const bigint = (value: string | number): bigint =>
  (global as any).BigInt(value);
const keccak512 = (bytes: Uint8Array): Uint8Array =>
  new Uint8Array(keccak_512.arrayBuffer(bytes));
const bytesToBigInt = (bytes: Uint8Array): bigint =>
  bigint(`0x${Buffer.from(bytes).toString("hex")}`);

describe("Korythos QRL node calls", function () {
  it("Runs a call as a transaction in the latest block and keeps nothing of it", async function () {
    let received: any;
    const runtime = createRuntime(async (options, callStateManager) => {
      received = options;
      await callStateManager.addBalance("receiver", bigint(5));
      return executionResult(42);
    });
    const node = await KorythosNode.create(runtime, {
      context: { chainId: bigint(7) },
      genesisHeader: {
        timestamp: bigint(10),
        gasLimit: bigint(1_000_000),
        baseFee: bigint(3),
        coinbase: "coinbase",
      },
    });
    const stateManager = (node as any)._stateManager;
    await stateManager.setBalance("sender", bigint(100));
    await stateManager.setBalance("receiver", bigint(0));
    const transaction = callTransaction();

    const result = await node.runCall(transaction, "sender");

    assert.deepEqual(result, {
      returnValue: new Uint8Array([42]),
      gasUsed: bigint(1),
      exceptionError: undefined,
      createdAddress: undefined,
    });
    assert.equal(await stateManager.getBalance("sender"), bigint(100));
    assert.equal(await stateManager.getBalance("receiver"), bigint(0));
    assert.strictEqual(received.tx, transaction);
    assert.equal(received.sender, "sender");
    // As in go-qrl, a call is spared the nonce and that its sender has no
    // code, and nothing else: its sender has to hold what it spends.
    assert.isTrue(received.skipNonce);
    assert.isUndefined(received.skipBalance);
    assert.equal(received.context.blockNumber, bigint(0));
    assert.equal(received.context.timestamp, bigint(10));
    assert.equal(received.context.gasLimit, bigint(1_000_000));
    assert.equal(received.context.chainId, bigint(7));
    assert.equal(received.context.baseFee, bigint(3));
    assert.equal(received.context.coinbase, "coinbase");
    // A call that names no fee pays none.
    assert.isTrue(received.context.noBaseFee);
    assert.equal(await node.getCallBaseFee(false), bigint(3));
  });

  it("Runs pending calls against the pending state", async function () {
    let usedStateManager: StateManager | undefined;
    let received: any;
    const runtime = createRuntime(async (options, callStateManager) => {
      received = options;
      usedStateManager = callStateManager;
      return executionResult(7);
    });
    const node = await KorythosNode.create(runtime, {
      genesisHeader: { timestamp: bigint(10) },
    });
    const pendingStateManager = new StateManager({});
    const internalNode = node as any;
    internalNode._pendingStateManager = pendingStateManager;
    internalNode._pendingVm = internalNode._createVm(pendingStateManager);
    await node.setNextBlockTimestamp(bigint(100));

    const result = await node.runCall(callTransaction(), "sender", {
      usePendingState: true,
    });

    assert.deepEqual(result.returnValue, new Uint8Array([7]));
    assert.strictEqual(usedStateManager, pendingStateManager);
    assert.equal(received.context.blockNumber, bigint(1));
    assert.equal(received.context.timestamp, bigint(100));
  });

  it("Runs a call with the random of the block it runs in", async function () {
    const contexts: any[] = [];
    const runtime = createRuntime(async (options) => {
      contexts.push(options.context);
      return executionResult(1);
    });
    const node = await KorythosNode.create(runtime);
    const genesis = await node.getLatestBlock();

    await node.runCall(callTransaction(), "sender");
    await node.runCall(callTransaction(), "sender", { usePendingState: true });

    // The latest block is the genesis block, the pending one comes after it.
    assert.equal(contexts[0].prevRandao, bigint(0));
    assert.equal(
      contexts[1].prevRandao,
      bytesToBigInt(keccak512(genesis.header.random))
    );
  });

  it("Runs a call with the hashes of the blocks before the one it runs in", async function () {
    const contexts: any[] = [];
    const runtime = createRuntime(async (options) => {
      contexts.push(options.context);
      return executionResult(1);
    });
    const node = await KorythosNode.create(runtime);
    const genesis = await node.getLatestBlock();

    await node.runCall(callTransaction(), "sender");
    await node.runCall(callTransaction(), "sender", { usePendingState: true });

    // No block comes before the genesis block.
    assert.equal(contexts[0].blockHashes.size, 0);
    assert.equal(contexts[1].blockHashes.size, 1);
    assert.deepEqual(contexts[1].blockHashes.get(bigint(0)), genesis.hash());
  });

  it("Returns call failures without preserving their state changes", async function () {
    const failure = new Error("execution reverted");
    const runtime = createRuntime(async (_options, callStateManager) => {
      await callStateManager.addBalance("receiver", bigint(9));
      return {
        ...executionResult(42),
        status: 0,
        executionError: failure,
      };
    });
    const node = await KorythosNode.create(runtime);
    const stateManager = (node as any)._stateManager;
    await stateManager.setBalance("sender", bigint(100));

    const result = await node.runCall(callTransaction(), "sender");

    assert.strictEqual(result.exceptionError, failure);
    assert.deepEqual(result.returnValue, new Uint8Array([42]));
    assert.equal(await stateManager.getBalance("sender"), bigint(100));
    assert.equal(await stateManager.getBalance("receiver"), bigint(0));
  });

  it("Returns the address of a contract a call creates, and keeps nothing of it", async function () {
    const runtime = createRuntime(async () => ({
      ...executionResult(42),
      createdAddress: "created",
    }));
    const node = await KorythosNode.create(runtime);

    const result = await node.runCall(
      { ...callTransaction(), to: undefined },
      "sender"
    );
    assert.equal(result.createdAddress, "created");

    const frame = await node.traceCallFrames(
      { ...callTransaction(), to: undefined },
      "sender"
    );
    assert.equal(frame.kind, "create");
    assert.isUndefined(frame.target);
    assert.deepEqual(frame.code, new Uint8Array([1, 2, 3]));
    assert.equal(frame.createdAddress, "created");
  });

  it("Builds call frames and struct-log traces without preserving state", async function () {
    const listeners: any[] = [];
    const runtime = createRuntime(
      async (_options, callStateManager, evmOptions) => {
        listeners.push(evmOptions.traceListener);
        await callStateManager.addBalance("receiver", bigint(9));
        return {
          ...executionResult(42),
          status: 0,
          executionError: new Error("execution reverted"),
        };
      }
    );
    const node = await KorythosNode.create(runtime);
    const stateManager = (node as any)._stateManager;
    await stateManager.setBalance("sender", bigint(100));

    const frame = await node.traceCallFrames(callTransaction(), "sender");
    assert.equal(frame.kind, "call");
    assert.equal(frame.target, "receiver");
    assert.equal(frame.from, "sender");
    assert.equal(frame.gasLimit, bigint(100_000));
    assert.equal(frame.errorMessage, "execution reverted");
    assert.deepEqual(frame.returnValue, new Uint8Array([42]));

    // The steps are logged by the account that is called, which is known
    // by the bytes of its address.
    const trace = await node.debugTraceCall(
      { ...callTransaction(), to: { bytes: new Uint8Array(64).fill(2) } },
      "sender",
      { disableStack: true, limit: 2 }
    );
    assert.isTrue(trace.failed);
    assert.equal(trace.gas, 1);
    assert.deepEqual(trace.structLogs, []);
    assert.isDefined(listeners[0]);
    assert.isDefined(listeners[1]);
    assert.equal(await stateManager.getBalance("sender"), bigint(100));
    assert.equal(await stateManager.getBalance("receiver"), bigint(0));
  });

  it("Reverts state when a call is refused or its execution throws", async function () {
    const runtime = createRuntime(async (_options, callStateManager) => {
      await callStateManager.addBalance("receiver", bigint(9));
      throw new Error("call failed");
    });
    const node = await KorythosNode.create(runtime);
    const stateManager = (node as any)._stateManager;
    await stateManager.setBalance("sender", bigint(100));

    await assertRejects(
      () => node.runCall(callTransaction(), "sender"),
      "call failed"
    );

    assert.equal(await stateManager.getBalance("sender"), bigint(100));
    assert.equal(await stateManager.getBalance("receiver"), bigint(0));
  });
});

// The transaction a call is run as.
function callTransaction(): any {
  return {
    to: "receiver",
    gasLimit: bigint(100_000),
    gasFeeCap: bigint(0),
    gasTipCap: bigint(0),
    value: bigint(10),
    data: new Uint8Array([1, 2, 3]),
  };
}

function executionResult(value: number): any {
  return {
    returnValue: new Uint8Array([value]),
    gasUsed: bigint(1),
    gasRemaining: bigint(99_999),
    gasRefund: bigint(0),
    status: 1,
  };
}

function createRuntime(
  runTx: (
    options: any,
    stateManager: StateManager,
    evmOptions?: any
  ) => Promise<any>
): QrlNodeRuntime {
  class TestStateManager extends StateManager {}

  class QRVM {
    public constructor(public readonly options: any) {}
  }

  class VM {
    public readonly stateManager: any;
    public readonly qrvm: any;

    public constructor(public readonly options: any) {
      this.stateManager = options.stateManager;
      this.qrvm = options.qrvm;
    }

    // A call is run as a transaction.
    public async runTx(options: any): Promise<any> {
      return runTx(options, this.stateManager, this.qrvm.options);
    }
  }

  class Block {
    public readonly header: any;

    public constructor(data: any) {
      this.header = {
        coinbase: "zero",
        timestamp: bigint(0),
        gasLimit: bigint(0),
        baseFee: bigint(0),
        random: new Uint8Array(64),
        ...data.header,
      };
    }

    public hash(): Uint8Array {
      return new Uint8Array(64).fill(11);
    }
  }

  return {
    stateQrl: { StateManager: TestStateManager },
    qrvmQrl: { QRVM },
    vmQrl: {
      VM,
      createReceiptFromRunTxResult: (options: any) => options,
      createFrameCollector: (root: any) => ({
        root,
        listener: { type: "frame" },
      }),
      opcodeName: (opcode: number) => `OP_${opcode}`,
    },
    blockQrl: {
      Block,
      genTransactionsRoot: async () => new Uint8Array(64),
      genReceiptsRoot: async () => new Uint8Array(64),
    },
  };
}

class StateManager {
  private _balances = new Map<any, bigint>();
  private _checkpoints: Array<Map<any, bigint>> = [];

  public constructor(_options: any) {}

  public shallowCopy(): this {
    return this;
  }

  public async getStateRoot(): Promise<Uint8Array> {
    return new Uint8Array(64).fill(7);
  }

  public async checkpoint(): Promise<void> {
    this._checkpoints.push(new Map(this._balances));
  }

  public async revert(): Promise<void> {
    this._balances = this._checkpoints.pop()!;
  }

  public async getBalance(address: any): Promise<bigint> {
    return this._balances.get(address) ?? bigint(0);
  }

  public async setBalance(address: any, balance: bigint): Promise<void> {
    this._balances.set(address, balance);
  }

  public async addBalance(address: any, amount: bigint): Promise<void> {
    await this.setBalance(address, (await this.getBalance(address)) + amount);
  }

  public async subBalance(address: any, amount: bigint): Promise<void> {
    await this.setBalance(address, (await this.getBalance(address)) - amount);
  }
}

async function assertRejects(
  action: () => Promise<unknown>,
  message: string
): Promise<void> {
  try {
    await action();
    assert.fail("Expected promise to reject");
  } catch (error) {
    assert.equal((error as Error).message, message);
  }
}
