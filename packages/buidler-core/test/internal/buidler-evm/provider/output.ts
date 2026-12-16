import { assert } from "chai";

import {
  bufferToRpcData,
  getRpcBlock,
  getRpcDebugTrace,
  getRpcHeader,
  getRpcLog,
  getRpcTransaction,
  getRpcTransactionReceipt,
  numberToRpcQuantity,
} from "../../../../src/internal/buidler-evm/provider/output";

const bigint = (value: string | number): bigint =>
  (global as any).BigInt(value);
const bytes = (byte: number, length = 64): Uint8Array =>
  new Uint8Array(length).fill(byte);
const address = (byte: number) => ({
  toString: () => `Q${byte.toString(16).padStart(2, "0").repeat(64)}`,
});

function fixture() {
  const tx = {
    hash: () => bytes(1),
    type: 2,
    chainId: bigint(1),
    nonce: bigint(2),
    to: address(2),
    gasLimit: bigint(3),
    gasFeeCap: bigint(4),
    gasTipCap: bigint(5),
    value: bigint(6),
    data: new Uint8Array([0x60, 0x2a]),
    accessList: [{ address: address(6), storageKeys: [bytes(7)] }],
    descriptor: new Uint8Array([1, 0, 0]),
    extraParams: new Uint8Array(0),
    signature: bytes(0xaa, 4627),
    publicKey: bytes(0xbb, 2592),
  };
  const log = {
    address: address(3),
    topics: [bytes(4, 64)],
    data: new Uint8Array([1, 2]),
    blockNumber: bigint(7),
    txHash: tx.hash(),
    txIndex: 0,
    blockHash: bytes(8),
    index: 0,
    removed: false,
  };
  const receipt = {
    txHash: tx.hash(),
    blockHash: bytes(8),
    blockNumber: bigint(7),
    transactionIndex: 0,
    from: address(1),
    to: address(2),
    status: 1 as 0 | 1,
    gasUsed: bigint(9),
    cumulativeGasUsed: bigint(9),
    effectiveGasPrice: bigint(4),
    logs: [log],
    logsBloom: bytes(0, 256),
  };
  const block = {
    hash: () => bytes(8),
    header: {
      parentHash: bytes(9),
      number: bigint(7),
      timestamp: bigint(10),
      gasLimit: bigint(11),
      gasUsed: bigint(9),
      baseFee: bigint(12),
      coinbase: address(5),
      stateRoot: bytes(13),
      transactionsRoot: bytes(14),
      receiptsRoot: bytes(15),
      logsBloom: bytes(0, 256),
      random: bytes(16),
      extraData: new Uint8Array([0xca, 0xfe]),
      withdrawalsRoot: bytes(17),
    },
    transactions: [tx],
    withdrawals: [
      {
        index: bigint(1),
        validatorIndex: bigint(2),
        address: address(9),
        amount: bigint(3),
      },
    ],
    receipts: [receipt],
    size: () => 1234,
  };

  return { block, log, receipt, tx };
}

describe("QRL RPC output", function () {
  it("Formats quantities and data", function () {
    assert.equal(numberToRpcQuantity(0), "0x0");
    assert.equal(numberToRpcQuantity(bigint(15)), "0xf");
    assert.equal(bufferToRpcData(new Uint8Array([0, 15])), "0x000f");
    assert.equal(bufferToRpcData(new Uint8Array([15]), 4), "0x000f");
    assert.throws(() => numberToRpcQuantity(-1));
  });

  it("Formats transactions and blocks", function () {
    const { block, tx } = fixture();
    const transaction = getRpcTransaction(
      tx,
      block,
      0,
      false,
      block.receipts[0].from
    );

    assert.equal(transaction.hash, `0x${"01".repeat(64)}`);
    assert.equal(transaction.type, "0x2");
    assert.equal(transaction.from, address(1).toString());
    assert.equal(transaction.to, address(2).toString());
    assert.equal(transaction.input, "0x602a");
    assert.equal(transaction.blockHash, `0x${"08".repeat(64)}`);
    assert.equal(transaction.blockNumber, "0x7");
    assert.equal(transaction.transactionIndex, "0x0");
    assert.deepEqual(transaction.accessList, [
      { address: address(6).toString(), storageKeys: [`0x${"07".repeat(64)}`] },
    ]);
    assert.equal(transaction.descriptor, "0x010000");
    assert.equal(transaction.extraParams, "0x");
    assert.equal(transaction.signature, `0x${"aa".repeat(4627)}`);
    assert.equal(transaction.publicKey, `0x${"bb".repeat(2592)}`);

    const hashesOnly = getRpcBlock(block, false);
    assert.deepEqual(hashesOnly.transactions, [`0x${"01".repeat(64)}`]);

    // A header is the block without its size, transactions and withdrawals.
    const { size, transactions, withdrawals, ...header } = hashesOnly;
    assert.deepEqual(getRpcHeader(block), header);
    assert.equal(header.hash, `0x${"08".repeat(64)}`);
    assert.equal(header.miner, address(5).toString());

    // The pending block is not sealed: it has no hash and no miner yet.
    assert.deepEqual(getRpcHeader(block, true), {
      ...header,
      hash: null,
      miner: null,
    });
    assert.deepEqual(getRpcBlock(block, false, true), {
      ...hashesOnly,
      hash: null,
      miner: null,
    });

    const withTransactions = getRpcBlock(block, true);
    assert.equal(withTransactions.number, "0x7");
    assert.equal(withTransactions.miner, address(5).toString());
    assert.equal(withTransactions.prevRandao, `0x${"10".repeat(64)}`);
    assert.equal(withTransactions.extraData, "0xcafe");
    assert.equal(withTransactions.withdrawalsRoot, `0x${"11".repeat(64)}`);
    assert.equal(withTransactions.size, "0x4d2");
    assert.deepEqual(withTransactions.withdrawals, [
      {
        index: "0x1",
        validatorIndex: "0x2",
        address: address(9).toString(),
        amount: "0x3",
      },
    ]);
    assert.equal(
      (withTransactions.transactions[0] as any).from,
      address(1).toString()
    );

    // Only what go-qrl gives a block and a transaction is given.
    assert.notProperty(withTransactions, "receipts");
    for (const field of ["data", "gasLimit", "gasFeeCap", "gasTipCap"]) {
      assert.notProperty(transaction, field);
    }
  });

  it("Gives a transaction the gas price go-qrl gives it", function () {
    const { block, receipt, tx } = fixture();
    const priced = {
      ...tx,
      gasFeeCap: bigint(100),
      gasTipCap: bigint(5),
    };

    // In a block: what the receipt says was paid.
    assert.equal(getRpcTransaction(priced, block, 0).gasPrice, "0x4");

    // In a block whose receipt has no price: the tip over the base fee, and
    // no more than the fee cap.
    const { effectiveGasPrice, ...unpricedReceipt } = receipt;
    const unpricedBlock = { ...block, receipts: [unpricedReceipt] };
    assert.equal(getRpcTransaction(priced, unpricedBlock, 0).gasPrice, "0x11");
    assert.equal(
      getRpcTransaction({ ...priced, gasFeeCap: bigint(9) }, unpricedBlock, 0)
        .gasPrice,
      "0x9"
    );

    // Pending: the fee cap.
    assert.equal(getRpcTransaction(priced).gasPrice, "0x64");
  });

  it("Answers null where go-qrl answers null", function () {
    const { receipt, tx } = fixture();
    const { to: _to, ...creation } = tx;

    const pending = getRpcTransaction(creation);
    assert.isNull(pending.to);
    assert.isNull(pending.blockHash);
    assert.isNull(pending.blockNumber);
    assert.isNull(pending.transactionIndex);

    const call = getRpcTransactionReceipt(receipt);
    assert.equal(call.to, address(2).toString());
    assert.isNull(call.contractAddress);

    const { to: _receiptTo, ...creationReceipt } = receipt;
    const created = getRpcTransactionReceipt({
      ...creationReceipt,
      createdAddress: address(7),
    });
    assert.isNull(created.to);
    assert.equal(created.contractAddress, address(7).toString());
  });

  it("Formats receipts and 64-byte QRL log topics", function () {
    const { log, receipt } = fixture();
    const rpcLog = getRpcLog(log);
    const rpcReceipt = getRpcTransactionReceipt(receipt);

    assert.equal(rpcLog.topics[0], `0x${"04".repeat(64)}`);
    assert.equal(rpcLog.blockNumber, "0x7");
    assert.equal(rpcLog.transactionIndex, "0x0");
    assert.equal(rpcReceipt.transactionHash, `0x${"01".repeat(64)}`);
    assert.equal(rpcReceipt.type, "0x2");
    assert.equal(rpcReceipt.effectiveGasPrice, "0x4");
    assert.deepEqual(rpcReceipt.logs, [rpcLog]);
  });

  it("Formats raw VM steps as go-qrl debug trace output", function () {
    const trace = getRpcDebugTrace(
      {
        gasUsed: bigint(7),
        returnValue: new Uint8Array([0xab]),
        failed: false,
      },
      [
        {
          pc: 2,
          opcode: 1,
          depth: 0,
          gas: 100,
          gasCost: 3,
          stack: [bigint(42)],
          memory: new Uint8Array([1, 2]),
          refund: 0,
        },
      ],
      (opcode) => (opcode === 1 ? "ADD" : "UNKNOWN")
    );

    assert.deepEqual(trace, {
      gas: 7,
      failed: false,
      returnValue: "0xab",
      structLogs: [
        {
          pc: 2,
          op: "ADD",
          gas: 100,
          gasCost: 3,
          depth: 1,
          stack: ["0x2a"],
          memory: ["0102".padEnd(128, "0")],
        },
      ],
    });
  });

  it("Formats what go-qrl says of storage, return data and the refund", function () {
    const slot = "1".padStart(128, "0");
    const value = "2a".padStart(128, "0");
    const run = (failed: boolean, errorMessage?: string) =>
      getRpcDebugTrace(
        {
          gasUsed: bigint(7),
          returnValue: new Uint8Array([0xab]),
          failed,
          errorMessage,
        },
        [
          {
            pc: 4,
            opcode: 2,
            depth: 1,
            gas: 50,
            gasCost: 100,
            returnData: new Uint8Array([0xcd]),
            storage: [[slot, value]],
            refund: 4800,
          },
        ],
        () => "SSTORE"
      );

    // The value of a slot is written as go-qrl writes it: the hex of the
    // text "0x" and its 128 digits.
    const written = `3078${"30".repeat(126)}3261`;
    assert.lengthOf(written, 260);
    assert.deepEqual(run(false).structLogs, [
      {
        pc: 4,
        op: "SSTORE",
        gas: 50,
        gasCost: 100,
        depth: 2,
        returnData: "0xcd",
        storage: { [slot]: written },
        refund: 4800,
      },
    ]);
    assert.deepEqual(Object.keys(run(false).structLogs[0]), [
      "pc",
      "op",
      "gas",
      "gasCost",
      "depth",
      "returnData",
      "storage",
      "refund",
    ]);

    // What a run returned is kept of one that reverted, and of no other
    // that failed.
    assert.equal(run(false).returnValue, "0xab");
    assert.equal(run(true, "QRL execution reverted").returnValue, "0xab");
    assert.equal(run(true, "QRL out of gas").returnValue, "0x");
    assert.equal(run(true).returnValue, "0x");
  });

  it("Formats what go-qrl says of the step a run fails at", function () {
    const trace = getRpcDebugTrace(
      {
        gasUsed: bigint(1000),
        returnValue: new Uint8Array(0),
        failed: true,
        errorMessage: "QRL out of gas",
      },
      [
        {
          pc: 0,
          opcode: 0x0c,
          depth: 1,
          gas: 900,
          gasCost: 0,
          stack: [],
          refund: 0,
        },
        {
          pc: 4,
          opcode: 0x55,
          depth: 0,
          gas: 5094,
          gasCost: 22100,
          error: "out of gas",
          stack: [bigint(42), bigint(1)],
          refund: 0,
        },
      ],
      (opcode) => (opcode === 0x55 ? "SSTORE" : "UNKNOWN(0x0c)")
    );

    assert.deepEqual(trace.structLogs, [
      // A byte that is no instruction has the name go-qrl gives it.
      {
        pc: 0,
        op: "opcode 0xc not defined",
        gas: 900,
        gasCost: 0,
        depth: 2,
        stack: [],
      },
      {
        pc: 4,
        op: "SSTORE",
        gas: 5094,
        gasCost: 22100,
        depth: 1,
        error: "out of gas",
        stack: ["0x2a", "0x1"],
      },
    ]);
    // Why the run failed comes where go-qrl has it: before the stack.
    assert.deepEqual(Object.keys(trace.structLogs[1]), [
      "pc",
      "op",
      "gas",
      "gasCost",
      "depth",
      "error",
      "stack",
    ]);
  });
});
