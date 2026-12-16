import { assert } from "chai";

import {
  InvalidArgumentsError,
  MethodNotFoundError,
} from "../../../../../src/internal/buidler-evm/provider/errors";
import { TxPoolModule } from "../../../../../src/internal/buidler-evm/provider/modules/txpool";
import { KorythosNode } from "../../../../../src/internal/buidler-evm/provider/node";

const bigint = (value: number | string): bigint =>
  (global as any).BigInt(value);
const bytes = (byte: number, length: number = 64): Uint8Array =>
  new Uint8Array(length).fill(byte);
const address = (byte: number) => ({
  toString: () => "Q".concat(byte.toString(16).padStart(2, "0").repeat(64)),
});
const FIRST = address(0xa1).toString();
const SECOND = address(0xb2).toString();
const RECEIVER = address(2).toString();

function transaction(hash: number, nonce: number, fields: any = {}) {
  return {
    hash: () => bytes(hash),
    type: 2,
    chainId: bigint(1337),
    nonce: bigint(nonce),
    to: address(2),
    gasLimit: bigint(21000),
    gasFeeCap: bigint("200000000001"),
    gasTipCap: bigint(1),
    value: bigint(1),
    data: new Uint8Array(0),
    accessList: [],
    descriptor: new Uint8Array([1, 0, 0]),
    extraParams: new Uint8Array(0),
    signature: bytes(0, 4),
    publicKey: bytes(0, 4),
    ...fields,
  };
}

// A pool of three: two of the first account, one of them a creation, and
// one of the second.
function createModule(empty = false): TxPoolModule {
  const pool = empty
    ? []
    : [
        { transaction: transaction(4, 7), sender: address(0xa1) },
        {
          transaction: transaction(5, 8, {
            to: undefined,
            value: bigint(0),
            gasLimit: bigint(200000),
          }),
          sender: address(0xa1),
        },
        { transaction: transaction(6, 0), sender: address(0xb2) },
      ];
  const node: KorythosNode = Object.assign(
    Object.create(KorythosNode.prototype),
    {
      getPendingTransactions: async () =>
        pool.map((entry) => entry.transaction),
      getIndexedTransactionByHash: async (hash: Uint8Array) =>
        pool.find((entry) =>
          Buffer.from(entry.transaction.hash()).equals(Buffer.from(hash))
        ),
    }
  );
  return new TxPoolModule(node);
}

describe("Transaction pool module", function () {
  it("counts the transactions that wait, and never queues one", async function () {
    assert.deepEqual(await createModule().processRequest("txpool_status"), {
      pending: "0x3",
      queued: "0x0",
    });
    assert.deepEqual(await createModule(true).processRequest("txpool_status"), {
      pending: "0x0",
      queued: "0x0",
    });
  });

  it("shows the transactions that wait by their sender and their nonce", async function () {
    const content = await createModule().processRequest("txpool_content");

    assert.deepEqual(content.queued, {});
    assert.deepEqual(Object.keys(content.pending).sort(), [FIRST, SECOND]);
    assert.deepEqual(Object.keys(content.pending[FIRST]), ["7", "8"]);
    assert.deepEqual(Object.keys(content.pending[SECOND]), ["0"]);

    // A transaction is shown as qrl_getTransactionByHash shows one that is
    // not mined: in no block, and with the most it pays as its gas price.
    const first = content.pending[FIRST]["7"];
    assert.equal(first.hash, `0x${"04".repeat(64)}`);
    assert.equal(first.from, FIRST);
    assert.equal(first.to, RECEIVER);
    assert.equal(first.nonce, "0x7");
    assert.equal(first.gasPrice, "0x2e90edd001");
    assert.equal(first.maxFeePerGas, "0x2e90edd001");
    assert.isNull(first.blockHash);
    assert.isNull(first.blockNumber);
    assert.isNull(first.transactionIndex);
    assert.isNull(content.pending[FIRST]["8"].to);
    assert.equal(content.pending[SECOND]["0"].from, SECOND);

    assert.deepEqual(
      await createModule(true).processRequest("txpool_content"),
      {
        pending: {},
        queued: {},
      }
    );
  });

  it("shows the transactions of one account", async function () {
    const module = createModule();
    const content = await module.processRequest("txpool_content");

    assert.deepEqual(
      await module.processRequest("txpool_contentFrom", [FIRST]),
      {
        pending: content.pending[FIRST],
        queued: {},
      }
    );
    // An address is the same in any case of its letters.
    assert.deepEqual(
      await module.processRequest("txpool_contentFrom", [
        `Q${SECOND.slice(1).toUpperCase()}`,
      ]),
      { pending: content.pending[SECOND], queued: {} }
    );
    assert.deepEqual(
      await module.processRequest("txpool_contentFrom", [RECEIVER]),
      { pending: {}, queued: {} }
    );
  });

  it("describes each transaction in a line, as go-qrl does", async function () {
    assert.deepEqual(await createModule().processRequest("txpool_inspect"), {
      pending: {
        [FIRST]: {
          "7": `${RECEIVER}: 1 planck + 21000 gas × 200000000001 planck`,
          "8": "contract creation: 0 planck + 200000 gas × 200000000001 planck",
        },
        [SECOND]: {
          "0": `${RECEIVER}: 1 planck + 21000 gas × 200000000001 planck`,
        },
      },
      queued: {},
    });
    assert.deepEqual(
      await createModule(true).processRequest("txpool_inspect"),
      {
        pending: {},
        queued: {},
      }
    );
  });

  it("validates parameters and rejects unknown methods", async function () {
    const module = createModule();
    for (const [method, params] of [
      ["txpool_status", [1]],
      ["txpool_content", [1]],
      ["txpool_inspect", [1]],
      ["txpool_contentFrom", []],
      ["txpool_contentFrom", ["0x1234"]],
    ] as Array<[string, any[]]>) {
      await assertRejects(
        () => module.processRequest(method, params),
        InvalidArgumentsError
      );
    }
    await assertRejects(
      () => module.processRequest("txpool_unknown"),
      MethodNotFoundError
    );
  });
});

async function assertRejects(
  action: () => Promise<unknown>,
  errorType: new (...args: any[]) => Error
): Promise<void> {
  try {
    await action();
    assert.fail("Expected action to reject");
  } catch (error) {
    assert.instanceOf(error, errorType);
  }
}
