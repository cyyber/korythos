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

describe("Korythos QRL node empty block mining", function () {
  it("Mines an empty child block without changing the state root", async function () {
    const generatedRoots: any[][] = [];
    const runtime = createRuntime(generatedRoots);
    const node = await KorythosNode.create(runtime, {
      genesisHeader: {
        timestamp: bigint(10),
        gasLimit: bigint(1_000_000),
        baseFee: bigint(3),
        coinbase: "genesis-coinbase",
      },
    });
    const genesis = await node.getLatestBlock();

    const block = await node.mineEmptyBlock();

    assert.equal(block.header.number, bigint(1));
    assert.equal(block.header.timestamp, bigint(11));
    assert.equal(block.header.gasLimit, bigint(1_000_000));
    assert.equal(block.header.baseFee, bigint(3));
    assert.equal(block.header.coinbase, "genesis-coinbase");
    assert.deepEqual(block.header.parentHash, genesis.hash());
    assert.deepEqual(block.header.stateRoot, genesis.header.stateRoot);
    assert.deepEqual(block.header.transactionsRoot, root(20));
    assert.deepEqual(block.header.receiptsRoot, root(21));
    assert.lengthOf(block.transactions, 0);
    assert.lengthOf(block.receipts, 0);
    assert.deepEqual(generatedRoots, [[], []]);
    assert.strictEqual(await node.getLatestBlock(), block);
  });

  it("Moves the base fee only on a chain that has one", async function () {
    const genesisHeader = {
      timestamp: bigint(10),
      gasLimit: bigint(1_000_000),
      baseFee: bigint(80),
      calcNextBaseFee: () => bigint(70),
    };

    // Without a base fee the block has the base fee of its parent.
    const free = await KorythosNode.create(createRuntime(), { genesisHeader });
    assert.equal((await free.mineEmptyBlock()).header.baseFee, bigint(80));
    assert.equal(await free.getBaseFee(), bigint(0));
    assert.equal(await free.getMaxPriorityFeePerGas(), bigint(0));
    assert.equal(await free.getGasPrice(), bigint(0));

    // With one it has the base fee the header of its parent works out.
    const priced = await KorythosNode.create(createRuntime(), {
      genesisHeader,
      context: { noBaseFee: false },
    });
    assert.equal(await priced.getBaseFee(), bigint(80));
    assert.equal(await priced.getMaxPriorityFeePerGas(), bigint(1));
    assert.equal(await priced.getGasPrice(), bigint(81));
    assert.equal((await priced.mineEmptyBlock()).header.baseFee, bigint(70));

    // A base fee that is given outright still wins.
    assert.equal(
      (await priced.mineEmptyBlock({ baseFee: bigint(4) })).header.baseFee,
      bigint(4)
    );
  });

  it("Applies explicit QRL header overrides", async function () {
    const node = await KorythosNode.create(createRuntime(), {
      genesisHeader: {
        timestamp: bigint(10),
        gasLimit: bigint(100),
        baseFee: bigint(1),
        coinbase: "old",
      },
    });

    const block = await node.mineEmptyBlock({
      timestamp: bigint(25),
      gasLimit: bigint(200),
      baseFee: bigint(4),
      coinbase: "new",
    });

    assert.equal(block.header.timestamp, bigint(25));
    assert.equal(block.header.gasLimit, bigint(200));
    assert.equal(block.header.baseFee, bigint(4));
    assert.equal(block.header.coinbase, "new");
  });

  it("Mines sequential blocks using monotonically increasing timestamps", async function () {
    const node = await KorythosNode.create(createRuntime(), {
      genesisHeader: { timestamp: bigint(5) },
    });

    const first = await node.mineEmptyBlock();
    const second = await node.mineEmptyBlock();

    assert.equal(first.header.number, bigint(1));
    assert.equal(first.header.timestamp, bigint(6));
    assert.equal(second.header.number, bigint(2));
    assert.equal(second.header.timestamp, bigint(7));
    assert.deepEqual(second.header.parentHash, first.hash());
  });

  it("Derives the random of each block from the block before it", async function () {
    const node = await KorythosNode.create(createRuntime());
    const genesis = await node.getLatestBlock();

    const first = await node.mineEmptyBlock();
    const second = await node.mineEmptyBlock();

    assert.deepEqual(genesis.header.random, new Uint8Array(64));
    assert.deepEqual(first.header.random, keccak512(genesis.header.random));
    assert.deepEqual(second.header.random, keccak512(first.header.random));
    assert.notDeepEqual(second.header.random, first.header.random);
  });

  it("Rejects a timestamp that is not newer than the latest block", async function () {
    const node = await KorythosNode.create(createRuntime(), {
      genesisHeader: { timestamp: bigint(10) },
    });

    await assertRejects(
      () => node.mineEmptyBlock({ timestamp: bigint(10) }),
      "timestamp 10 is not greater than the latest block timestamp 10"
    );

    assert.equal(await node.getLatestBlockNumber(), bigint(0));
  });
});

function createRuntime(generatedRoots: any[][] = []): QrlNodeRuntime {
  class StateManager {
    public constructor(_options: any) {}

    public shallowCopy(): this {
      return this;
    }

    public async getStateRoot(): Promise<Uint8Array> {
      return root(7);
    }
  }

  class QRVM {
    public constructor(_options: any) {}
  }

  class VM {
    public readonly stateManager: any;
    public readonly qrvm: any;

    public constructor(options: any) {
      this.stateManager = options.stateManager;
      this.qrvm = options.qrvm;
    }
  }

  class Block {
    public readonly header: any;
    public readonly transactions: any[];
    public readonly receipts: any[];

    public constructor(data: any) {
      this.header = {
        timestamp: bigint(0),
        gasLimit: bigint(0),
        baseFee: bigint(0),
        coinbase: "zero",
        random: new Uint8Array(64),
        ...data.header,
      };
      this.transactions = data.transactions ?? [];
      this.receipts = data.receipts ?? [];
    }

    public hash(): Uint8Array {
      return root(Number(this.header.number) + 1);
    }
  }

  return {
    stateQrl: { StateManager },
    qrvmQrl: { QRVM },
    vmQrl: {
      VM,
      createReceiptFromRunTxResult: (options: any) => options,
    },
    blockQrl: {
      Block,
      genTransactionsRoot: async (items: readonly any[]) => {
        generatedRoots.push([...items]);
        return root(20);
      },
      genReceiptsRoot: async (items: readonly any[]) => {
        generatedRoots.push([...items]);
        return root(21);
      },
    },
  };
}

function root(value: number): Uint8Array {
  return new Uint8Array(64).fill(value);
}

async function assertRejects(
  action: () => Promise<unknown>,
  expectedMessage: string
): Promise<void> {
  try {
    await action();
    assert.fail("Expected action to reject");
  } catch (error) {
    assert.include((error as Error).message, expectedMessage);
  }
}
