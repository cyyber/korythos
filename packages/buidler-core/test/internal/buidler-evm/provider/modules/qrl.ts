import { assert } from "chai";

import {
  InvalidArgumentsError,
  InvalidInputError,
  MethodNotFoundError,
  QrlExecutionError,
} from "../../../../../src/internal/buidler-evm/provider/errors";
import {
  QrlModule,
  QrlModuleConfig,
} from "../../../../../src/internal/buidler-evm/provider/modules/qrl";
import { KorythosNode } from "../../../../../src/internal/buidler-evm/provider/node";
import { toQrlChecksumAddress } from "../../../../../src/internal/qrl/address";

const bigint = (value: string | number): bigint =>
  (global as any).BigInt(value);

const ADDRESS = `Q${"01".repeat(64)}`;
const COINBASE = `Q${"02".repeat(64)}`;
const BLOCK_HASH = "0x".concat("08".repeat(64));
const TRANSACTION_HASH = "0x".concat("04".repeat(64));
const UNKNOWN_HASH = "0x".concat("ff".repeat(64));
const STORAGE_KEY = "0x".concat("03".repeat(64));
const TOPIC = "0x".concat("07".repeat(64));

const bytes = (byte: number, length: number = 64): Uint8Array =>
  new Uint8Array(length).fill(byte);
const qrlAddress = (byte: number) => ({
  toString: () => "Q".concat(byte.toString(16).padStart(2, "0").repeat(64)),
});

function fixture() {
  const transaction = {
    hash: () => bytes(4),
    serialize: () => new Uint8Array([0x02, 0xc0, 0xff]),
    type: 2,
    chainId: bigint(1337),
    nonce: bigint(1),
    to: qrlAddress(2),
    gasLimit: bigint(100),
    gasFeeCap: bigint(0),
    gasTipCap: bigint(0),
    value: bigint(5),
    data: new Uint8Array([0x60, 0x00]),
    accessList: [],
    descriptor: new Uint8Array([1, 0, 0]),
    extraParams: new Uint8Array(0),
    signature: bytes(0, 4627),
    publicKey: bytes(0, 2592),
  };
  const receipt = {
    txHash: transaction.hash(),
    blockHash: bytes(8),
    blockNumber: bigint(7),
    transactionIndex: 0,
    from: qrlAddress(1),
    to: qrlAddress(2),
    status: 1 as 0 | 1,
    gasUsed: bigint(21),
    cumulativeGasUsed: bigint(21),
    effectiveGasPrice: bigint(0),
    logs: [],
    logsBloom: bytes(0, 256),
  };
  const block = {
    hash: () => bytes(8),
    header: {
      parentHash: bytes(7),
      number: bigint(7),
      timestamp: bigint(10),
      gasLimit: bigint(1000),
      gasUsed: bigint(21),
      baseFee: bigint(0),
      coinbase: qrlAddress(2),
      stateRoot: bytes(5),
      transactionsRoot: bytes(6),
      receiptsRoot: bytes(7),
      logsBloom: bytes(0, 256),
      random: bytes(0),
      extraData: new Uint8Array(0),
      withdrawalsRoot: bytes(4),
    },
    transactions: [transaction],
    withdrawals: [],
    receipts: [receipt],
    size: () => 600,
  };
  const pendingBlock = {
    ...block,
    hash: () => bytes(9),
    header: { ...block.header, number: bigint(8) },
  };
  return { block, pendingBlock, receipt, transaction };
}

describe("QRL module", function () {
  it("serves basic network and account methods", async function () {
    const module = createModule();

    assert.deepEqual(await module.processRequest("qrl_accounts"), [ADDRESS]);
    assert.equal(await module.processRequest("qrl_blockNumber"), "0x7");
    assert.equal(await module.processRequest("qrl_chainId"), "0x539");
    assert.equal(await module.processRequest("qrl_coinbase"), COINBASE);
    assert.equal(await module.processRequest("qrl_gasPrice"), "0x0");
    assert.isFalse(await module.processRequest("qrl_mining"));
    assert.isFalse(await module.processRequest("qrl_syncing"));
  });

  it("reads latest and pending account state separately", async function () {
    const seenAddresses: string[] = [];
    const module = createModule({ seenAddresses });

    assert.equal(
      await module.processRequest("qrl_getBalance", [ADDRESS]),
      "0xa"
    );
    assert.equal(
      await module.processRequest("qrl_getBalance", [ADDRESS, "pending"]),
      "0x14"
    );
    assert.equal(
      await module.processRequest("qrl_getTransactionCount", [
        ADDRESS,
        "latest",
      ]),
      "0x2"
    );
    assert.equal(
      await module.processRequest("qrl_getTransactionCount", [
        ADDRESS,
        "pending",
      ]),
      "0x3"
    );
    assert.deepEqual(seenAddresses, [ADDRESS, ADDRESS, ADDRESS, ADDRESS]);
  });

  it("answers for the state of the latest block by its number, as go-qrl does", async function () {
    // The latest block of the fake chain is block 7.
    const calls: any[] = [];
    const module = createModule({ calls });

    assert.equal(
      await module.processRequest("qrl_getBalance", [ADDRESS, "0x7"]),
      "0xa"
    );
    assert.equal(
      await module.processRequest("qrl_getTransactionCount", [ADDRESS, "0x7"]),
      "0x2"
    );
    await module.processRequest("qrl_getCode", [ADDRESS, "0x7"]);
    await module.processRequest("qrl_getStorageAt", [ADDRESS, "0x0", "0x7"]);
    await module.processRequest("qrl_estimateGas", [
      { from: ADDRESS, to: COINBASE },
      "0x7",
    ]);
    await module.processRequest("qrl_call", [
      { from: ADDRESS, to: COINBASE },
      "0x7",
    ]);
    assert.isFalse(calls[0].options.usePendingState);

    // A block that does not exist yet, in the words of go-qrl.
    for (const [method, params] of [
      ["qrl_getBalance", [ADDRESS, "0x8"]],
      ["qrl_getTransactionCount", [ADDRESS, "0xffffff"]],
      ["qrl_getCode", [ADDRESS, "0x8"]],
      ["qrl_getStorageAt", [ADDRESS, "0x0", "0x8"]],
      ["qrl_call", [{ from: ADDRESS, to: COINBASE }, "0x8"]],
      ["qrl_estimateGas", [{ from: ADDRESS, to: COINBASE }, "0x8"]],
    ] as Array<[string, any[]]>) {
      const error = await captureError(() =>
        module.processRequest(method, params)
      );
      assert.instanceOf(error, InvalidInputError);
      assert.equal(error.message, "header not found");
    }
  });

  it("answers for the state of an older block, as go-qrl does", async function () {
    // The latest block of the fake chain is block 7, and it has the blocks
    // before it. The state an older block left is asked of the node.
    const calls: any[] = [];
    const estimates: any[] = [];
    const stateBlocks: any[] = [];
    const module = createModule({ calls, estimates, stateBlocks });
    const numberOf = (state: any) => state?.header.number.toString();

    for (const [blockTag, number] of [
      ["0x6", "6"],
      ["0x0", "0"],
      ["earliest", "0"],
      // As on a go-qrl chain that mines by itself, the block before the
      // first of an epoch of 32 is the finalized one: here, the genesis.
      ["finalized", "0"],
      [{ blockNumber: "0x3" }, "3"],
      // A block may be named by its hash, as it is or as EIP-1898 has it.
      [`0x${"06".repeat(64)}`, "6"],
      [{ blockHash: `0x${"06".repeat(64)}` }, "6"],
      [{ blockHash: `0x${"06".repeat(64)}`, requireCanonical: true }, "6"],
    ] as Array<[any, string]>) {
      stateBlocks.length = 0;
      calls.length = 0;
      estimates.length = 0;
      await module.processRequest("qrl_getBalance", [ADDRESS, blockTag]);
      await module.processRequest("qrl_getTransactionCount", [
        ADDRESS,
        blockTag,
      ]);
      await module.processRequest("qrl_getCode", [ADDRESS, blockTag]);
      await module.processRequest("qrl_getStorageAt", [
        ADDRESS,
        "0x0",
        blockTag,
      ]);
      // The balance, the nonce, the code and the storage, each of that block.
      assert.deepEqual(stateBlocks.map(numberOf), [
        number,
        number,
        number,
        number,
      ]);

      await module.processRequest("qrl_call", [
        { from: ADDRESS, to: COINBASE },
        blockTag,
      ]);
      await module.processRequest("qrl_estimateGas", [
        { from: ADDRESS, to: COINBASE },
        blockTag,
      ]);
      assert.isFalse(calls[0].options.usePendingState);
      assert.equal(numberOf(calls[0].options.block), number);
      assert.isFalse(estimates[0].options.usePendingState);
      assert.equal(numberOf(estimates[0].options.block), number);
    }

    // The latest block is not an older one, however it is named.
    for (const blockTag of [
      "latest",
      "safe",
      "0x7",
      `0x${"08".repeat(64)}`,
      { blockHash: `0x${"08".repeat(64)}` },
      { blockNumber: "latest" },
      undefined,
    ]) {
      stateBlocks.length = 0;
      calls.length = 0;
      await module.processRequest(
        "qrl_getBalance",
        blockTag === undefined ? [ADDRESS] : [ADDRESS, blockTag]
      );
      assert.deepEqual(stateBlocks, [undefined]);
      await module.processRequest("qrl_call", [
        { from: ADDRESS, to: COINBASE },
        blockTag,
      ]);
      assert.deepEqual(calls[0].options, { usePendingState: false });
    }

    for (const [blockTag, message, errorType] of [
      [`0x${"ab".repeat(64)}`, "header for hash not found", InvalidInputError],
      [
        { blockHash: `0x${"ab".repeat(64)}` },
        "header for hash not found",
        InvalidInputError,
      ],
      [{ blockNumber: "0x8" }, "header not found", InvalidInputError],
      [
        { blockHash: `0x${"06".repeat(64)}`, blockNumber: "0x6" },
        "invalid argument 1: cannot specify both BlockHash and BlockNumber, choose one or the other",
        InvalidArgumentsError,
      ],
      [
        {},
        "invalid argument 1: must specify either BlockHash or BlockNumber",
        InvalidArgumentsError,
      ],
    ] as Array<[any, string, any]>) {
      const error = await captureError(() =>
        module.processRequest("qrl_getBalance", [ADDRESS, blockTag])
      );
      assert.instanceOf(error, errorType);
      assert.equal(error.message, message);
    }
  });

  it("reads latest and pending code and storage", async function () {
    const module = createModule();

    assert.equal(
      await module.processRequest("qrl_getCode", [ADDRESS]),
      "0x6001"
    );
    assert.equal(
      await module.processRequest("qrl_getCode", [ADDRESS, "pending"]),
      "0x6002"
    );
    assert.equal(
      await module.processRequest("qrl_getStorageAt", [ADDRESS, STORAGE_KEY]),
      "0x".concat("05".repeat(64))
    );
    assert.equal(
      await module.processRequest("qrl_getStorageAt", [
        ADDRESS,
        STORAGE_KEY,
        "pending",
      ]),
      "0x".concat("06".repeat(64))
    );
    assert.equal(
      await module.processRequest("qrl_getStorageAt", [ADDRESS, "0x01"]),
      "0x".concat("05".repeat(64))
    );
    // As go-qrl reads a slot: hex digits, with 0x or without, an odd count
    // of them too, and none for slot 0.
    for (const slot of ["0x1", "1", "0X01", "", "0x", "0x0", null]) {
      assert.equal(
        await module.processRequest("qrl_getStorageAt", [ADDRESS, slot]),
        "0x".concat("05".repeat(64))
      );
    }
    // A slot that is none is refused once the block is found, as an error
    // of the request and not of its parameters.
    for (const [slot, words] of [
      [
        "0x".concat("03".repeat(65)),
        "hex string too long, want at most 64 bytes",
      ],
      ["0xzz", "hex string invalid"],
      ["nope", "hex string invalid"],
    ]) {
      const refusal = await captureError(() =>
        module.processRequest("qrl_getStorageAt", [ADDRESS, slot])
      );
      assert.instanceOf(refusal, InvalidInputError);
      assert.equal(refusal.message, `unable to decode storage key: ${words}`);
    }
    const unread = await captureError(() =>
      module.processRequest("qrl_getStorageAt", [ADDRESS, 5])
    );
    assert.instanceOf(unread, InvalidArgumentsError);
    assert.equal(
      unread.message,
      "invalid argument 1: json: cannot unmarshal number into Go value of type string"
    );
  });

  it("answers with the receipts of a block, as go-qrl does", async function () {
    const module = createModule();
    const receipt = await module.processRequest("qrl_getTransactionReceipt", [
      TRANSACTION_HASH,
    ]);
    assert.isNotNull(receipt);

    // The block by its number, by a tag and by its hash.
    for (const block of ["0x7", "latest", BLOCK_HASH]) {
      assert.deepEqual(
        await module.processRequest("qrl_getBlockReceipts", [block]),
        [receipt]
      );
    }
    // A block that does not exist.
    assert.isNull(await module.processRequest("qrl_getBlockReceipts", ["0x9"]));
    assert.isNull(
      await module.processRequest("qrl_getBlockReceipts", [
        `0x${"ee".repeat(64)}`,
      ])
    );
    await assertRejects(
      () => module.processRequest("qrl_getBlockReceipts", []),
      InvalidArgumentsError
    );
  });

  it("formats blocks and block transaction counts", async function () {
    const module = createModule();
    const latest = await module.processRequest("qrl_getBlockByNumber", [
      "latest",
      false,
    ]);
    const expanded = await module.processRequest("qrl_getBlockByHash", [
      BLOCK_HASH,
      true,
    ]);

    assert.equal(latest.number, "0x7");
    assert.equal(latest.size, "0x258");
    assert.deepEqual(latest.withdrawals, []);
    assert.deepEqual(latest.transactions, [TRANSACTION_HASH]);
    assert.equal(expanded.transactions[0].hash, TRANSACTION_HASH);
    const pending = await module.processRequest("qrl_getBlockByNumber", [
      "pending",
      false,
    ]);
    assert.equal(pending.number, "0x8");
    // As from go-qrl: the pending block has no hash and no miner yet.
    assert.isNull(pending.hash);
    assert.isNull(pending.miner);
    assert.isNotNull(latest.hash);
    assert.isNotNull(latest.miner);
    assert.equal(
      await module.processRequest("qrl_getBlockTransactionCountByNumber", [
        "latest",
      ]),
      "0x1"
    );
    assert.equal(
      await module.processRequest("qrl_getBlockTransactionCountByHash", [
        BLOCK_HASH,
      ]),
      "0x1"
    );
    assert.isNull(
      await module.processRequest("qrl_getBlockByHash", [UNKNOWN_HASH, false])
    );
  });

  it("answers with the header of a block, as go-qrl does", async function () {
    const module = createModule();
    const {
      size,
      transactions,
      withdrawals,
      ...header
    } = await module.processRequest("qrl_getBlockByNumber", ["latest", false]);

    assert.deepEqual(
      await module.processRequest("qrl_getHeaderByNumber", ["latest"]),
      header
    );
    assert.deepEqual(
      await module.processRequest("qrl_getHeaderByNumber", ["0x7"]),
      header
    );
    assert.deepEqual(
      await module.processRequest("qrl_getHeaderByHash", [BLOCK_HASH]),
      header
    );
    assert.deepEqual(Object.keys(header).sort(), [
      "baseFeePerGas",
      "extraData",
      "gasLimit",
      "gasUsed",
      "hash",
      "logsBloom",
      "miner",
      "number",
      "parentHash",
      "prevRandao",
      "receiptsRoot",
      "stateRoot",
      "timestamp",
      "transactionsRoot",
      "withdrawalsRoot",
    ]);

    const pending = await module.processRequest("qrl_getHeaderByNumber", [
      "pending",
    ]);
    assert.equal(pending.number, "0x8");
    assert.isNull(pending.hash);
    assert.isNull(pending.miner);

    // No header of a block that is not there.
    assert.isNull(
      await module.processRequest("qrl_getHeaderByNumber", ["0x99"])
    );
    assert.isNull(
      await module.processRequest("qrl_getHeaderByHash", [UNKNOWN_HASH])
    );
    for (const [method, params] of [
      ["qrl_getHeaderByNumber", []],
      ["qrl_getHeaderByNumber", ["latest", true]],
      ["qrl_getHeaderByNumber", ["soon"]],
      ["qrl_getHeaderByHash", []],
      ["qrl_getHeaderByHash", ["0x1234"]],
    ] as Array<[string, any[]]>) {
      await assertRejects(
        () => module.processRequest(method, params),
        InvalidArgumentsError
      );
    }
  });

  it("formats transaction lookups and receipts", async function () {
    const module = createModule();
    const byHash = await module.processRequest("qrl_getTransactionByHash", [
      TRANSACTION_HASH,
    ]);
    const byNumber = await module.processRequest(
      "qrl_getTransactionByBlockNumberAndIndex",
      ["latest", "0x0"]
    );
    const byBlockHash = await module.processRequest(
      "qrl_getTransactionByBlockHashAndIndex",
      [BLOCK_HASH, "0x0"]
    );
    const receipt = await module.processRequest("qrl_getTransactionReceipt", [
      TRANSACTION_HASH,
    ]);

    assert.equal(byHash.hash, TRANSACTION_HASH);
    assert.equal(byHash.from, ADDRESS);
    assert.equal(byNumber.hash, TRANSACTION_HASH);
    assert.equal(byBlockHash.hash, TRANSACTION_HASH);
    assert.equal(receipt.transactionHash, TRANSACTION_HASH);
    assert.equal(receipt.status, "0x1");
    assert.equal(receipt.type, "0x2");
    assert.isNull(receipt.contractAddress);
    assert.equal(byHash.gasPrice, "0x0");
    assert.deepEqual(byHash.accessList, []);
    assert.equal(byHash.descriptor, "0x010000");
    assert.isNull(
      await module.processRequest("qrl_getTransactionByBlockNumberAndIndex", [
        "latest",
        "0x1",
      ])
    );
    assert.isNull(
      await module.processRequest("qrl_getTransactionByHash", [UNKNOWN_HASH])
    );
    assert.isNull(
      await module.processRequest("qrl_getTransactionReceipt", [UNKNOWN_HASH])
    );
  });

  it("answers with the bytes of a transaction, as go-qrl does", async function () {
    const module = createModule();
    const RAW = "0x02c0ff";

    assert.equal(
      await module.processRequest("qrl_getRawTransactionByHash", [
        TRANSACTION_HASH,
      ]),
      RAW
    );
    assert.equal(
      await module.processRequest(
        "qrl_getRawTransactionByBlockNumberAndIndex",
        ["latest", "0x0"]
      ),
      RAW
    );
    assert.equal(
      await module.processRequest("qrl_getRawTransactionByBlockHashAndIndex", [
        BLOCK_HASH,
        "0x0",
      ]),
      RAW
    );

    // No bytes of a transaction that is not there: not null, and no error.
    for (const [method, params] of [
      ["qrl_getRawTransactionByHash", [UNKNOWN_HASH]],
      ["qrl_getRawTransactionByBlockNumberAndIndex", ["latest", "0x1"]],
      ["qrl_getRawTransactionByBlockNumberAndIndex", ["0x99", "0x0"]],
      ["qrl_getRawTransactionByBlockHashAndIndex", [BLOCK_HASH, "0x1"]],
      ["qrl_getRawTransactionByBlockHashAndIndex", [UNKNOWN_HASH, "0x0"]],
    ] as Array<[string, any[]]>) {
      assert.equal(await module.processRequest(method, params), "0x");
    }
    for (const [method, params] of [
      ["qrl_getRawTransactionByHash", []],
      ["qrl_getRawTransactionByHash", ["0x1234"]],
      ["qrl_getRawTransactionByBlockNumberAndIndex", ["latest"]],
      ["qrl_getRawTransactionByBlockHashAndIndex", [BLOCK_HASH]],
    ] as Array<[string, any[]]>) {
      await assertRejects(
        () => module.processRequest(method, params),
        InvalidArgumentsError
      );
    }
  });

  it("calls contracts against the pending state", async function () {
    const createdTransactions: Array<Record<string, any>> = [];
    const calls: any[] = [];
    const module = createModule({ createdTransactions, calls });

    assert.equal(
      await module.processRequest("qrl_call", [
        {
          from: ADDRESS,
          to: COINBASE,
          gas: "0x64",
          maxFeePerGas: "0x5",
          maxPriorityFeePerGas: "0x1",
          value: "0x2",
          data: "0x1234",
        },
        "pending",
      ]),
      "0x2a"
    );
    assert.equal(createdTransactions[0].nonce, bigint(3));
    assert.equal(createdTransactions[0].gasLimit, bigint(100));
    assert.equal(createdTransactions[0].gasFeeCap, bigint(5));
    assert.equal(createdTransactions[0].gasTipCap, bigint(1));
    assert.equal(createdTransactions[0].value, bigint(2));
    assert.deepEqual(createdTransactions[0].data, new Uint8Array([0x12, 0x34]));
    // The node is given the transaction the call is run as, and its sender.
    assert.equal(calls[0].tx.gasLimit, bigint(100));
    assert.equal(calls[0].sender.toString(), ADDRESS);
    assert.isTrue(calls[0].options.usePendingState);
  });

  it("runs a call as go-qrl runs one", async function () {
    const createdTransactions: Array<Record<string, any>> = [];
    const calls: any[] = [];
    const module = createModule({ createdTransactions, calls });

    // A call that names no gas has the gas go-qrl gives one, and no more
    // than that if it names more.
    await module.processRequest("qrl_call", [{ from: ADDRESS, to: COINBASE }]);
    await module.processRequest("qrl_call", [
      { from: ADDRESS, to: COINBASE, gas: "0x5f5e100" },
    ]);
    assert.equal(createdTransactions[0].gasLimit, bigint(50000000));
    assert.equal(createdTransactions[1].gasLimit, bigint(50000000));
    // It names no fee, and so pays none.
    assert.equal(createdTransactions[0].gasFeeCap, bigint(0));
    assert.equal(createdTransactions[0].gasTipCap, bigint(0));
    assert.isFalse(calls[0].options.usePendingState);

    // Without a sender it comes from the zero address, and without a
    // receiver it is the creation of a contract that is not kept.
    await module.processRequest("qrl_call", [
      {
        input: "0x6000",
        accessList: [{ address: COINBASE, storageKeys: [] }],
      },
    ]);
    assert.equal(calls[2].sender.toString(), `Q${"00".repeat(64)}`);
    assert.isUndefined(createdTransactions[2].to);
    assert.deepEqual(createdTransactions[2].data, new Uint8Array([0x60, 0]));
    assert.lengthOf(createdTransactions[2].accessList, 1);
    assert.equal(
      createdTransactions[2].accessList[0].address.toString(),
      COINBASE
    );
  });

  it("refuses a call go-qrl refuses before it runs, in its words", async function () {
    const refusal = (code: string) =>
      Object.assign(new Error("refused by the runtime"), { code });
    const refusalOf = async (
      code: string,
      request: Record<string, any>,
      options: ModuleTestOptions = {}
    ) => {
      const error = await captureError(() =>
        createModule({
          callError: refusal(code),
          intrinsicGas: bigint(21000),
          ...options,
        }).processRequest("qrl_call", [
          { from: ADDRESS, to: COINBASE, ...request },
        ])
      );
      assert.instanceOf(error, QrlExecutionError);
      assert.equal((error as QrlExecutionError).code, -32000);
      return error.message;
    };
    const address = toQrlChecksumAddress(ADDRESS);

    assert.equal(
      await refusalOf("INSUFFICIENT_FUNDS", { value: "0x15" }),
      `err: insufficient funds for gas * price + value: address ${address} have 10 want 21 (supplied gas 50000000)`
    );
    assert.equal(
      await refusalOf("INSUFFICIENT_FUNDS", {
        gas: "0x64",
        maxFeePerGas: "0x2",
        value: "0x1",
      }),
      `err: insufficient funds for gas * price + value: address ${address} have 10 want 201 (supplied gas 100)`
    );
    assert.equal(
      await refusalOf("INTRINSIC_GAS_TOO_LOW", { gas: "0x1" }),
      "err: intrinsic gas too low: have 1, want 21000 (supplied gas 1)"
    );
    assert.equal(
      await refusalOf("FEE_CAP_BELOW_TIP", {
        maxFeePerGas: "0x1",
        maxPriorityFeePerGas: "0x2",
      }),
      `err: max priority fee per gas higher than max fee per gas: address ${address}, maxPriorityFeePerGas: 2, maxFeePerGas: 1 (supplied gas 50000000)`
    );
    assert.equal(
      await refusalOf(
        "FEE_CAP_BELOW_BASE_FEE",
        { maxFeePerGas: "0x1", maxPriorityFeePerGas: "0x1" },
        { callBaseFee: bigint(7) }
      ),
      `err: max fee per gas less than block base fee: address ${address}, maxFeePerGas: 1 baseFee: 7 (supplied gas 50000000)`
    );
    assert.equal(
      await refusalOf("INIT_CODE_SIZE_EXCEEDED", { data: "0x010203" }),
      "err: max initcode size exceeded: code size 3 limit 49152 (supplied gas 50000000)"
    );

    // It is refused whatever the network does with a call that fails.
    const quiet = await captureError(() =>
      createModule({
        callError: refusal("INTRINSIC_GAS_TOO_LOW"),
        throwOnCallFailures: false,
      }).processRequest("qrl_call", [
        { from: ADDRESS, to: COINBASE, gas: "0x1" },
      ])
    );
    assert.equal(quiet.message, "err: intrinsic gas too low (supplied gas 1)");

    // An error that is no refusal is not worded as one.
    const other = new Error("the runtime broke");
    const thrown = await captureError(() =>
      createModule({ callError: other }).processRequest("qrl_call", [
        { from: ADDRESS, to: COINBASE },
      ])
    );
    assert.strictEqual(thrown, other);
  });

  it("refuses an estimation go-qrl refuses before it runs, in its words", async function () {
    const error = await captureError(() =>
      createModule({
        estimateResult: {
          estimation: bigint(1000),
          error: Object.assign(new Error("refused by the runtime"), {
            code: "INSUFFICIENT_FUNDS",
          }),
        },
      }).processRequest("qrl_estimateGas", [
        { from: ADDRESS, to: COINBASE, value: "0x15" },
      ])
    );
    assert.instanceOf(error, QrlExecutionError);
    assert.equal(
      error.message,
      `err: insufficient funds for gas * price + value: address ${toQrlChecksumAddress(
        ADDRESS
      )} have 10 want 21 (supplied gas 1000)`
    );

    // Without a sender it is estimated from the zero address.
    const estimates: any[] = [];
    await createModule({ estimates }).processRequest("qrl_estimateGas", [
      { to: COINBASE },
    ]);
    assert.equal(estimates[0].sender.toString(), `Q${"00".repeat(64)}`);
  });

  it("reports call failures with return data", async function () {
    const callResult = {
      returnValue: new Uint8Array([0xde, 0xad]),
      exceptionError: new Error("execution reverted"),
    };
    const error = await captureError(() =>
      createModule({ callResult }).processRequest("qrl_call", [
        { from: ADDRESS, to: COINBASE },
      ])
    );

    assert.instanceOf(error, QrlExecutionError);
    assert.equal(error.message, "execution reverted");
    assert.equal((error as QrlExecutionError).code, 3);
    assert.equal((error as QrlExecutionError).data, "0xdead");

    // Without data a revert is a plain error, and so is any other failure.
    const bare = await captureError(() =>
      createModule({
        callResult: {
          returnValue: new Uint8Array(0),
          exceptionError: new Error("QRL execution reverted"),
        },
      }).processRequest("qrl_call", [{ from: ADDRESS, to: COINBASE }])
    );
    assert.equal(bare.message, "execution reverted");
    assert.equal((bare as QrlExecutionError).code, -32000);
    assert.isUndefined((bare as QrlExecutionError).data);

    const invalid = await captureError(() =>
      createModule({
        callResult: {
          returnValue: new Uint8Array(0),
          exceptionError: new Error("QRL invalid opcode"),
        },
      }).processRequest("qrl_call", [{ from: ADDRESS, to: COINBASE }])
    );
    assert.equal(invalid.message, "invalid opcode: INVALID");
    assert.equal((invalid as QrlExecutionError).code, -32000);
    assert.isUndefined((invalid as QrlExecutionError).data);

    // What go-qrl says of an execution that failed, for what the QRL runtime
    // says of it.
    const oversized = new Uint8Array(24577);
    const startsWithEf = new Uint8Array([0xef, 0x00]);
    for (const [runtimeMessage, returnValue, message] of [
      ["Unsupported QRL opcode=0xfe", undefined, "invalid opcode: INVALID"],
      [
        "Unsupported QRL opcode=0x0c",
        undefined,
        "invalid opcode: opcode 0xc not defined",
      ],
      ["QRL out of gas", undefined, "out of gas"],
      ["QRL stack underflow", undefined, "stack underflow"],
      ["Invalid QRL jump destination=4", undefined, "invalid jump destination"],
      [
        "QRL static execution cannot write storage",
        undefined,
        "write protection",
      ],
      [
        "QRL contract creation code storage out of gas",
        undefined,
        "contract creation code storage out of gas",
      ],
      [
        "QRL contract address collision",
        undefined,
        "contract address collision",
      ],
      [
        "QRL init code size exceeds limit",
        undefined,
        "max initcode size exceeded",
      ],
      ["QRL invalid deployed code", oversized, "max code size exceeded"],
      [
        "QRL invalid deployed code",
        startsWithEf,
        "invalid code: must not begin with 0xef",
      ],
      ["QRL nonce overflow", undefined, "nonce uint64 overflow"],
    ] as Array<[string, Uint8Array | undefined, string]>) {
      const failure = await captureError(() =>
        createModule({
          callResult: {
            returnValue: returnValue ?? new Uint8Array(0),
            exceptionError: new Error(runtimeMessage),
          },
        }).processRequest("qrl_call", [{ from: ADDRESS, to: COINBASE }])
      );
      assert.equal(failure.message, message);
      assert.equal((failure as QrlExecutionError).code, -32000);
      assert.isUndefined((failure as QrlExecutionError).data);
    }
    assert.equal(
      await createModule({
        callResult,
        throwOnCallFailures: false,
      }).processRequest("qrl_call", [{ from: ADDRESS, to: COINBASE }]),
      "0xdead"
    );
  });

  it("estimates gas against the selected state", async function () {
    const estimates: any[] = [];
    const module = createModule({ estimates });

    assert.equal(
      await module.processRequest("qrl_estimateGas", [
        { from: ADDRESS, to: COINBASE },
        "pending",
      ]),
      "0x2a"
    );
    assert.equal(estimates[0].tx.nonce, bigint(3));
    assert.equal(estimates[0].tx.gasLimit, bigint(1000));
    assert.equal(estimates[0].sender.toString(), ADDRESS);
    assert.isTrue(estimates[0].options.usePendingState);
  });

  it("reports gas estimation failures as go-qrl does", async function () {
    const error = await captureError(() =>
      createModule({
        estimateResult: {
          estimation: bigint(1000),
          error: new Error("execution reverted"),
          runTxResult: {
            status: 0,
            executionError: new Error("execution reverted"),
            returnValue: new Uint8Array([0x01]),
          },
        },
      }).processRequest("qrl_estimateGas", [{ from: ADDRESS, to: COINBASE }])
    );

    assert.instanceOf(error, QrlExecutionError);
    assert.equal(error.message, "execution reverted");
    assert.equal((error as QrlExecutionError).code, 3);
    assert.equal((error as QrlExecutionError).data, "0x01");

    const outOfGas = await captureError(() =>
      createModule({
        estimateResult: {
          estimation: bigint(1000),
          error: new Error("QRL out of gas"),
          runTxResult: {
            status: 0,
            executionError: new Error("QRL out of gas"),
            returnValue: new Uint8Array(0),
          },
        },
      }).processRequest("qrl_estimateGas", [{ from: ADDRESS, to: COINBASE }])
    );

    assert.instanceOf(outOfGas, QrlExecutionError);
    assert.equal(outOfGas.message, "gas required exceeds allowance (1000)");
    assert.equal((outOfGas as QrlExecutionError).code, -32000);
    assert.isUndefined((outOfGas as QrlExecutionError).data);

    const preExecutionError = await captureError(() =>
      createModule({
        estimateResult: {
          estimation: bigint(1000),
          error: new Error("invalid transaction"),
        },
      }).processRequest("qrl_estimateGas", [{ from: ADDRESS, to: COINBASE }])
    );
    assert.instanceOf(preExecutionError, QrlExecutionError);
    assert.equal(preExecutionError.message, "invalid transaction");
  });

  it("attaches failure frames when stack traces are enabled", async function () {
    const traceFrames: any[] = [];
    const callError = await captureError(() =>
      createModule({
        callResult: {
          returnValue: new Uint8Array([0xde, 0xad]),
          exceptionError: new Error("execution reverted"),
        },
        stackTracesEnabled: true,
        traceFrames,
      }).processRequest("qrl_call", [
        { from: ADDRESS, to: COINBASE },
        "pending",
      ])
    );
    assert.strictEqual(
      (callError as QrlExecutionError).traceFrame,
      traceFrames[0]
    );
    assert.isTrue(traceFrames[0].options.usePendingState);

    const estimateError = await captureError(() =>
      createModule({
        estimateResult: {
          estimation: bigint(1000),
          runTxResult: {
            status: 0,
            executionError: new Error("out of gas"),
            returnValue: new Uint8Array([0x01]),
          },
        },
        stackTracesEnabled: true,
        traceFrames,
      }).processRequest("qrl_estimateGas", [{ from: ADDRESS, data: "0x6000" }])
    );
    assert.strictEqual(
      (estimateError as QrlExecutionError).traceFrame,
      traceFrames[1]
    );
    assert.equal(traceFrames[1].kind, "create");
  });

  it("creates and submits QRL transactions", async function () {
    const createdTransactions: Array<Record<string, any>> = [];
    const sentTransactions: any[] = [];
    const module = createModule({ createdTransactions, sentTransactions });

    assert.equal(
      await module.processRequest("qrl_sendTransaction", [
        { from: ADDRESS, to: COINBASE, value: "0x5", data: "0x1234" },
      ]),
      TRANSACTION_HASH
    );
    // It names no gas limit, so it is estimated first, up to the gas limit
    // of a block, and sent with what the estimation found.
    assert.lengthOf(createdTransactions, 2);
    assert.equal(createdTransactions[0].gasLimit, bigint(1000));
    assert.equal(createdTransactions[1].nonce, bigint(3));
    assert.equal(createdTransactions[1].gasLimit, bigint(42));
    assert.equal(createdTransactions[1].value, bigint(5));
    assert.lengthOf(sentTransactions, 1);
    assert.equal(sentTransactions[0].tx.gasLimit, bigint(42));
    assert.equal(sentTransactions[0].sender.toString(), ADDRESS);
    assert.isFalse(sentTransactions[0].raw);

    // One that names its gas limit is sent with it, and not estimated.
    await module.processRequest("qrl_sendTransaction", [
      { from: ADDRESS, to: COINBASE, gas: "0x64" },
    ]);
    assert.lengthOf(createdTransactions, 3);
    assert.equal(createdTransactions[2].gasLimit, bigint(100));
  });

  it("reads a transaction request as go-qrl reads it", async function () {
    const createdTransactions: Array<Record<string, any>> = [];
    const module = createModule({ createdTransactions });
    const send = (request: Record<string, any>) =>
      module.processRequest("qrl_sendTransaction", [
        { from: ADDRESS, gas: "0x64", ...request },
      ]);
    const last = () => createdTransactions[createdTransactions.length - 1];
    const refusal = async (request: Record<string, any>) => {
      const error = await captureError(() => send(request));
      assert.instanceOf(error, InvalidInputError);
      return error.message;
    };

    // The call data is `input`, or `data` for older clients.
    await send({ to: COINBASE, data: "0x1234" });
    assert.deepEqual(last().data, new Uint8Array([0x12, 0x34]));
    await send({ to: COINBASE, input: "0x5678" });
    assert.deepEqual(last().data, new Uint8Array([0x56, 0x78]));
    await send({ to: COINBASE, input: "0x5678", data: "0x5678" });
    assert.deepEqual(last().data, new Uint8Array([0x56, 0x78]));
    assert.equal(
      await refusal({ to: COINBASE, input: "0x5678", data: "0x1234" }),
      'both "data" and "input" are set and not equal. Please use "input" to pass transaction call data'
    );

    // A call and an estimation take `input` where they are given both.
    await module.processRequest("qrl_call", [
      { from: ADDRESS, to: COINBASE, input: "0x5678", data: "0x1234" },
    ]);
    assert.deepEqual(last().data, new Uint8Array([0x56, 0x78]));
    await module.processRequest("qrl_estimateGas", [
      { from: ADDRESS, to: COINBASE, input: "0x5678", data: "0x1234" },
    ]);
    assert.deepEqual(last().data, new Uint8Array([0x56, 0x78]));

    // The access list.
    const key = `0x${"ab".repeat(64)}`;
    await send({
      to: COINBASE,
      accessList: [{ address: COINBASE, storageKeys: [key] }],
    });
    assert.lengthOf(last().accessList, 1);
    assert.equal(last().accessList[0].address.toString(), COINBASE);
    assert.deepEqual(last().accessList[0].storageKeys, [
      new Uint8Array(64).fill(0xab),
    ]);
    await send({ to: COINBASE });
    assert.deepEqual(last().accessList, []);

    // `gasLimit` is not a field go-qrl knows: the gas limit is `gas`, and
    // without it the transaction is estimated.
    await module.processRequest("qrl_sendTransaction", [
      { from: ADDRESS, to: COINBASE, gasLimit: "0x2" },
    ]);
    assert.equal(last().gasLimit, bigint(42));
    await send({ to: COINBASE, gasLimit: "0x2" });
    assert.equal(last().gasLimit, bigint(100));

    // What it refuses before it runs anything.
    const created = createdTransactions.length;
    assert.equal(
      await refusal({}),
      "contract creation without any data provided"
    );
    assert.equal(
      await refusal({ to: COINBASE, chainId: "0x5" }),
      "chainId does not match node's (have=5, want=1337)"
    );
    assert.equal(
      await refusal({
        to: COINBASE,
        maxFeePerGas: "0x1",
        maxPriorityFeePerGas: "0x2",
      }),
      "maxFeePerGas (0x1) < maxPriorityFeePerGas (0x2)"
    );
    assert.lengthOf(createdTransactions, created);
    await send({ to: COINBASE, chainId: "0x539" });
    await send({ data: "0x6000" });
    assert.lengthOf(createdTransactions, created + 2);

    const stranger = await captureError(() =>
      createModule({
        localAccount: false,
      }).processRequest("qrl_sendTransaction", [
        { from: ADDRESS, to: COINBASE, gas: "0x64" },
      ])
    );
    assert.instanceOf(stranger, InvalidInputError);
    assert.equal(stranger.message, "unknown account");
  });

  it("deserializes and submits raw QRL transactions", async function () {
    const sentTransactions: any[] = [];
    const rawTransaction = rawTransactionOf({});
    const module = createModule({ sentTransactions, rawTransaction });

    assert.equal(
      await module.processRequest("qrl_sendRawTransaction", ["0x0102"]),
      TRANSACTION_HASH
    );
    assert.strictEqual(sentTransactions[0].tx, rawTransaction);
    assert.isTrue(sentTransactions[0].raw);
    // The account that signed it is found once, and the node is told.
    assert.equal(sentTransactions[0].sender.toString(), ADDRESS);

    // As from go-qrl, bytes that are not a transaction are an error of the
    // transaction (-32000), not of the parameters of the request.
    const undecodable = await captureError(() =>
      createModule({
        rawTransactionError: new Error("invalid encoding"),
      }).processRequest("qrl_sendRawTransaction", ["0x0102"])
    );
    assert.instanceOf(undecodable, InvalidInputError);
    assert.equal(
      undecodable.message,
      "Invalid raw QRL transaction: invalid encoding"
    );

    const unknownType = await captureError(() =>
      createModule({
        rawTransactionError: new Error("Invalid QRL transaction type=18"),
      }).processRequest("qrl_sendRawTransaction", ["0x1234"])
    );
    assert.instanceOf(unknownType, InvalidInputError);
    assert.equal(unknownType.message, "transaction type not supported");

    // Bytes too few to be a type and anything after it.
    for (const tooFew of ["0x", "0x02", "0xc0"]) {
      const tooShort = await captureError(() =>
        createModule().processRequest("qrl_sendRawTransaction", [tooFew])
      );
      assert.instanceOf(tooShort, InvalidInputError);
      assert.equal(tooShort.message, "typed transaction too short");
    }
  });

  it("refuses a transaction go-qrl does not take, in its words", async function () {
    // The fake chain: a block gas limit of 1000, an account whose next nonce
    // is 3 and that holds 20, and a transaction that needs 10 gas to start.
    const refusalOf = async (
      fields: Record<string, any>,
      options: ModuleTestOptions = {}
    ) => {
      const sentTransactions: any[] = [];
      const error = await captureError(() =>
        createModule({
          sentTransactions,
          intrinsicGas: bigint(10),
          rawTransaction: rawTransactionOf(fields),
          ...options,
        }).processRequest("qrl_sendRawTransaction", ["0x0102"])
      );
      assert.instanceOf(error, InvalidInputError);
      assert.equal((error as InvalidInputError).code, -32000);
      assert.lengthOf(sentTransactions, 0);
      return error.message;
    };

    assert.equal(
      await refusalOf({ gasLimit: bigint(1001), gasFeeCap: bigint(0) }),
      "exceeds block gas limit"
    );
    assert.equal(
      await refusalOf({ gasFeeCap: bigint(1), gasTipCap: bigint(2) }),
      "max priority fee per gas higher than max fee per gas"
    );
    assert.equal(
      await refusalOf({ gasLimit: bigint(9) }),
      "intrinsic gas too low: gas 9, minimum needed 10"
    );
    assert.equal(
      await refusalOf({ nonce: bigint(2) }),
      "nonce too low: next nonce 3, tx nonce 2"
    );
    assert.equal(
      await refusalOf({ value: bigint(11) }),
      "insufficient funds for gas * price + value: balance 20, tx cost 21, overshot 1"
    );

    // What a node lets a transaction pay in fees comes before all of them.
    const quanta = bigint("1000000000000000000");
    assert.equal(
      await refusalOf(
        { gasLimit: bigint(1500), gasFeeCap: quanta / bigint(1000) },
        { txFeeCap: 1 }
      ),
      "tx fee (1.50 quanta) exceeds the configured cap (1.00 quanta)"
    );
    assert.equal(
      await refusalOf(
        { gasLimit: bigint(1500), gasFeeCap: quanta / bigint(1000) },
        { txFeeCap: 0.25 }
      ),
      "tx fee (1.50 quanta) exceeds the configured cap (0.25 quanta)"
    );
    // Without a cap, the next check is the one that refuses it.
    assert.equal(
      await refusalOf(
        { gasLimit: bigint(1500), gasFeeCap: quanta / bigint(1000) },
        { txFeeCap: 0 }
      ),
      "exceeds block gas limit"
    );

    // A transaction sent by the node is refused the same way.
    const sent = await captureError(() =>
      createModule({
        intrinsicGas: bigint(10),
      }).processRequest("qrl_sendTransaction", [
        { from: ADDRESS, to: COINBASE, gas: "0x9" },
      ])
    );
    assert.equal(
      sent.message,
      "intrinsic gas too low: gas 9, minimum needed 10"
    );

    // Too many bytes, and too many of the code a contract is made from.
    const tooLarge = { serialize: () => new Uint8Array(131073) };
    assert.equal(
      await refusalOf(tooLarge),
      "oversized data: transaction size 131073, limit 131072"
    );
    const tooMuchCode = { to: undefined, data: new Uint8Array(49153) };
    assert.equal(
      await refusalOf(tooMuchCode),
      "max initcode size exceeded: code size 49153, limit 49152"
    );
    // As many as there may be are not refused for it, nor is that much
    // data sent to an account.
    assert.equal(
      await refusalOf({
        serialize: () => new Uint8Array(131072),
        to: undefined,
        data: new Uint8Array(49152),
        gasLimit: bigint(9),
      }),
      "intrinsic gas too low: gas 9, minimum needed 10"
    );
    assert.equal(
      await refusalOf({ data: new Uint8Array(49153), gasLimit: bigint(9) }),
      "intrinsic gas too low: gas 9, minimum needed 10"
    );

    // A tip below the least the node takes.
    assert.equal(
      await refusalOf({ gasTipCap: bigint(0) }, { leastTip: bigint(1) }),
      "transaction underpriced: gas tip cap 0, minimum needed 1"
    );
  });

  it("refuses a transaction in the order go-qrl looks at it", async function () {
    // Each transaction has two things wrong, and is refused for the one a
    // go-qrl node looks at first. The fake chain is that of the test above.
    const quanta = bigint("1000000000000000000");
    const wrong: Array<[string, Record<string, any>, string]> = [
      [
        "fee",
        { gasFeeCap: quanta, gasTipCap: bigint(1) },
        "tx fee (… quanta) exceeds the configured cap (1.00 quanta)",
      ],
      [
        "size",
        { serialize: () => new Uint8Array(131073) },
        "oversized data: transaction size 131073, limit 131072",
      ],
      [
        "code",
        { to: undefined, data: new Uint8Array(49153) },
        "max initcode size exceeded: code size 49153, limit 49152",
      ],
      ["gas limit", { gasLimit: bigint(1001) }, "exceeds block gas limit"],
      [
        "tip above cap",
        { gasFeeCap: bigint(1), gasTipCap: bigint(2) },
        "max priority fee per gas higher than max fee per gas",
      ],
      [
        "intrinsic gas",
        { gasLimit: bigint(9) },
        "intrinsic gas too low: gas 9, minimum needed 10",
      ],
      [
        "tip",
        { gasTipCap: bigint(0) },
        "transaction underpriced: gas tip cap 0, minimum needed 1",
      ],
      ["sender", {}, "invalid sender: not signed by it"],
      [
        "nonce",
        { nonce: bigint(2) },
        "nonce too low: next nonce 3, tx nonce 2",
      ],
      [
        "balance",
        { value: bigint(11) },
        "insufficient funds for gas * price + value: balance 20, tx cost 21, overshot 1",
      ],
    ];
    const notSigned = new InvalidInputError("invalid sender: not signed by it");

    for (let first = 0; first < wrong.length; first++) {
      for (let second = first + 1; second < wrong.length; second++) {
        const fields = { ...wrong[second][1], ...wrong[first][1] };
        // Two things wrong of one field are one thing wrong.
        const both = Object.keys(wrong[first][1]).every(
          (name) => !(name in wrong[second][1])
        );
        if (!both) {
          continue;
        }
        const names = [wrong[first][0], wrong[second][0]];
        const error = await captureError(() =>
          createModule({
            intrinsicGas: bigint(10),
            txFeeCap: 1,
            leastTip: bigint(1),
            rawTransaction: rawTransactionOf(fields),
            rawSenderError: names.includes("sender") ? notSigned : undefined,
          }).processRequest("qrl_sendRawTransaction", ["0x0102"])
        );
        assert.equal(
          // The fee is that of all the gas, which is not always the same.
          error.message.replace(
            /\(\d+\.00 quanta\) exceeds/,
            "(… quanta) exceeds"
          ),
          wrong[first][2],
          names.join(" and ")
        );
      }
    }
  });

  it("reports mined transaction failures and preserves their hash", async function () {
    const failedTransaction = { hash: () => bytes(4) };
    const transactionResult = {
      transaction: failedTransaction,
      runTxResult: {
        status: 0,
        executionError: new Error("execution reverted"),
        returnValue: new Uint8Array([0xaa]),
      },
      block: {},
    };
    // As on a go-qrl node, the hash is the answer unless the network is told
    // to throw.
    assert.equal(
      await createModule({
        transactionResult,
      }).processRequest("qrl_sendTransaction", [
        { from: ADDRESS, to: COINBASE },
      ]),
      TRANSACTION_HASH
    );

    const error = await captureError(() =>
      createModule({
        transactionResult,
        throwOnTransactionFailures: true,
      }).processRequest("qrl_sendTransaction", [
        { from: ADDRESS, to: COINBASE },
      ])
    );

    assert.instanceOf(error, QrlExecutionError);
    assert.equal(error.message, "execution reverted");
    assert.equal((error as QrlExecutionError).code, 3);
    assert.equal((error as QrlExecutionError).data, "0xaa");
    assert.equal(
      (error as QrlExecutionError).transactionHash,
      TRANSACTION_HASH
    );
  });

  it("manages polling filters and normalizes log criteria", async function () {
    const filterOperations: any[] = [];
    const log = {
      address: ADDRESS,
      topics: [TOPIC],
      data: "0x2a",
      removed: false,
    };
    const module = createModule({
      filterOperations,
      filterChanges: [TRANSACTION_HASH],
      filterLogs: [log],
      logs: [log],
    });

    assert.equal(await module.processRequest("qrl_newBlockFilter"), "0xa");
    assert.equal(
      await module.processRequest("qrl_newFilter", [
        { fromBlock: "0x2", address: ADDRESS, topics: [TOPIC] },
      ]),
      "0xb"
    );
    assert.equal(
      await module.processRequest("qrl_newPendingTransactionFilter"),
      "0xc"
    );
    assert.deepEqual(
      await module.processRequest("qrl_getFilterChanges", ["0x1"]),
      [TRANSACTION_HASH]
    );
    assert.deepEqual(
      await module.processRequest("qrl_getFilterLogs", ["0x1"]),
      [log]
    );
    assert.deepEqual(
      await module.processRequest("qrl_getLogs", [
        { address: ADDRESS, topics: [TOPIC] },
      ]),
      [log]
    );
    assert.isTrue(await module.processRequest("qrl_uninstallFilter", ["0x1"]));

    assert.equal(filterOperations[1].type, "newFilter");
    assert.equal(filterOperations[1].criteria.fromBlock, bigint(2));
    assert.deepEqual(filterOperations[1].criteria.addresses, [ADDRESS]);
    assert.deepEqual(Array.from(filterOperations[1].criteria.topics[0]), [
      TOPIC,
    ]);
    assert.equal(filterOperations[5].type, "getLogs");

    await assertRejects(
      () => module.processRequest("qrl_getFilterChanges", ["0xff"]),
      InvalidInputError
    );
  });

  it("formats pending transactions with their sender and null block fields", async function () {
    const pendingTransaction = fixture().transaction;
    const pending = await createModule({
      pendingTransactions: [pendingTransaction],
    }).processRequest("qrl_pendingTransactions");

    assert.lengthOf(pending, 1);
    assert.equal(pending[0].hash, TRANSACTION_HASH);
    assert.equal(pending[0].from, ADDRESS);
    assert.isNull(pending[0].blockHash);
    assert.isNull(pending[0].blockNumber);
    assert.isNull(pending[0].transactionIndex);
  });

  it("registers and removes QRL subscriptions", async function () {
    const subscriptionOperations: any[] = [];
    const module = createModule({ subscriptionOperations });

    assert.equal(
      await module.processRequest("qrl_subscribe", ["newHeads"]),
      "0x14"
    );
    assert.equal(
      await module.processRequest("qrl_subscribe", [
        "newPendingTransactions",
        true,
      ]),
      "0x15"
    );
    assert.equal(
      await module.processRequest("qrl_subscribe", [
        "logs",
        { address: ADDRESS, topics: [TOPIC] },
      ]),
      "0x16"
    );
    assert.isTrue(await module.processRequest("qrl_unsubscribe", ["0x16"]));

    assert.deepInclude(subscriptionOperations[1], {
      type: "newPendingTransactions",
      fullObjects: true,
    });
    assert.deepEqual(subscriptionOperations[2].criteria.addresses, [ADDRESS]);

    await assertRejects(
      () => module.processRequest("qrl_subscribe", ["newHeads", true]),
      InvalidArgumentsError
    );
    await assertRejects(
      () =>
        module.processRequest("qrl_subscribe", ["newPendingTransactions", {}]),
      InvalidArgumentsError
    );
  });

  it("rejects malformed parameters", async function () {
    const module = createModule();

    await assertRejects(
      () => module.processRequest("qrl_getBalance", [ADDRESS, "soon"]),
      InvalidArgumentsError
    );
    await assertRejects(
      () => module.processRequest("qrl_getBalance", []),
      InvalidArgumentsError
    );
    await assertRejects(
      () => module.processRequest("qrl_getBalance", ["Q1234"]),
      InvalidArgumentsError
    );
  });

  it("fills a transaction without sending it, as go-qrl does", async function () {
    const createdTransactions: Array<Record<string, any>> = [];
    const sentTransactions: any[] = [];
    const estimates: any[] = [];
    const seenAddresses: string[] = [];
    // Any account may be named: it need not be one of the node.
    const module = createModule({
      createdTransactions,
      sentTransactions,
      estimates,
      seenAddresses,
      localAccount: false,
      baseFee: bigint(10),
      suggestedTip: bigint(1),
      pendingBalance: bigint(1000000),
    });
    const fill = (request: Record<string, any>) =>
      module.processRequest("qrl_fillTransaction", [request]);

    // What the request leaves out: the fees, the nonce the sender has next,
    // the gas it is estimated to need, and the chain id.
    const filled = await fill({ from: ADDRESS, to: COINBASE, value: "0x1" });
    assert.deepEqual(filled, {
      raw: "0x02c0ff",
      tx: {
        hash: TRANSACTION_HASH,
        type: "0x2",
        chainId: "0x539",
        nonce: "0x3",
        to: COINBASE,
        gas: "0x2a",
        maxFeePerGas: "0x15",
        maxPriorityFeePerGas: "0x1",
        value: "0x1",
        input: "0x",
        accessList: [],
        descriptor: "0x000000",
        extraParams: "0x",
        publicKey: "0x0000",
        signature: "0x00000000",
      },
    });
    assert.lengthOf(estimates, 1);
    // It is not sent.
    assert.lengthOf(sentTransactions, 0);

    // What the request names is kept, and nothing is estimated.
    const named = await fill({
      from: ADDRESS,
      input: "0x0102",
      gas: "0x0",
      maxFeePerGas: "0x64",
      maxPriorityFeePerGas: "0x2",
      nonce: "0x7",
      chainId: "0x539",
      value: "0x0",
      accessList: [{ address: COINBASE, storageKeys: [STORAGE_KEY] }],
    });
    assert.isNull(named.tx.to);
    assert.equal(named.tx.gas, "0x0");
    assert.equal(named.tx.nonce, "0x7");
    assert.equal(named.tx.maxFeePerGas, "0x64");
    assert.equal(named.tx.maxPriorityFeePerGas, "0x2");
    assert.equal(named.tx.input, "0x0102");
    assert.deepEqual(named.tx.accessList, [
      { address: COINBASE, storageKeys: [STORAGE_KEY] },
    ]);
    assert.lengthOf(estimates, 1);

    // No sender is the account of the zero address.
    seenAddresses.length = 0;
    await fill({ to: COINBASE, gas: "0x5208" });
    assert.include(seenAddresses, `Q${"00".repeat(64)}`);

    for (const [request, message] of [
      [{ from: ADDRESS }, "contract creation without any data provided"],
      [
        { from: ADDRESS, to: COINBASE, chainId: "0x1" },
        "chainId does not match node's (have=1, want=1337)",
      ],
      [
        {
          from: ADDRESS,
          to: COINBASE,
          maxFeePerGas: "0x1",
          maxPriorityFeePerGas: "0x2",
        },
        "maxFeePerGas (0x1) < maxPriorityFeePerGas (0x2)",
      ],
      [
        { from: ADDRESS, to: COINBASE, data: "0x01", input: "0x02" },
        `both "data" and "input" are set and not equal. Please use "input" to pass transaction call data`,
      ],
    ] as Array<[Record<string, any>, string]>) {
      try {
        await fill(request);
        assert.fail(`${message}: the request was filled`);
      } catch (error) {
        assert.instanceOf(error, InvalidInputError);
        assert.equal((error as Error).message, message);
      }
    }
    await assertRejects(
      () => module.processRequest("qrl_fillTransaction", []),
      InvalidArgumentsError
    );
  });

  it("fills the fees a transaction leaves out, as go-qrl does", async function () {
    const createdTransactions: Array<Record<string, any>> = [];
    const module = createModule({
      createdTransactions,
      baseFee: bigint(10),
      suggestedTip: bigint(1),
      pendingBalance: bigint(1000000),
    });
    const send = (fees: Record<string, string>) =>
      module.processRequest("qrl_sendTransaction", [
        { from: ADDRESS, to: COINBASE, gas: "0x64", ...fees },
      ]);

    assert.equal(
      await module.processRequest("qrl_maxPriorityFeePerGas"),
      "0x1"
    );

    // Neither: the suggested tip, over twice the base fee.
    await send({});
    assert.equal(createdTransactions[0].gasTipCap, bigint(1));
    assert.equal(createdTransactions[0].gasFeeCap, bigint(21));

    // Its own tip, over twice the base fee.
    await send({ maxPriorityFeePerGas: "0x5" });
    assert.equal(createdTransactions[1].gasTipCap, bigint(5));
    assert.equal(createdTransactions[1].gasFeeCap, bigint(25));

    // Its own fee cap is kept.
    await send({ maxFeePerGas: "0x7" });
    assert.equal(createdTransactions[2].gasTipCap, bigint(1));
    assert.equal(createdTransactions[2].gasFeeCap, bigint(7));

    // A call and an estimation that name no fee pay none.
    await module.processRequest("qrl_call", [{ from: ADDRESS, to: COINBASE }]);
    await module.processRequest("qrl_estimateGas", [
      { from: ADDRESS, to: COINBASE },
    ]);
    for (const index of [3, 4]) {
      assert.equal(createdTransactions[index].gasTipCap, bigint(0));
      assert.equal(createdTransactions[index].gasFeeCap, bigint(0));
    }
  });

  it("rejects unknown methods in the words of go-qrl", async function () {
    const error = await captureError(() =>
      createModule().processRequest("qrl_unknown")
    );
    assert.instanceOf(error, MethodNotFoundError);
    assert.equal(
      error.message,
      "the method qrl_unknown does not exist/is not available"
    );
    assert.equal((error as MethodNotFoundError).code, -32601);
  });

  it("refuses a range of logs that ends before it starts, as go-qrl does", async function () {
    const logs: any[] = [];
    const module = createModule({ logs });
    const error = await captureError(() =>
      module.processRequest("qrl_getLogs", [
        { fromBlock: "0x5", toBlock: "0x1" },
      ])
    );
    assert.instanceOf(error, InvalidInputError);
    assert.equal(error.message, "invalid block range params");

    // Not a range of two numbers: go-qrl answers these.
    for (const filter of [
      { fromBlock: "0x1", toBlock: "0x5" },
      { fromBlock: "0x5", toBlock: "latest" },
      { fromBlock: "0x5" },
      { fromBlock: "0x5", toBlock: "0x0" },
    ]) {
      assert.isArray(await module.processRequest("qrl_getLogs", [filter]));
    }
  });
});

interface ModuleTestOptions {
  localAccount?: boolean;
  pendingBalance?: bigint;
  txFeeCap?: number;
  intrinsicGas?: bigint;
  baseFee?: bigint;
  suggestedTip?: bigint;
  leastTip?: bigint;
  /** Why the chain does not know who signed a raw transaction. */
  rawSenderError?: Error;
  seenAddresses?: string[];
  createdTransactions?: Array<Record<string, any>>;
  calls?: any[];
  /** The older blocks the state was asked of, or undefined for the latest. */
  stateBlocks?: any[];
  callError?: Error;
  callBaseFee?: bigint;
  estimates?: any[];
  sentTransactions?: any[];
  filterOperations?: any[];
  filterChanges?: any[];
  filterLogs?: any[];
  logs?: any[];
  pendingTransactions?: any[];
  subscriptionOperations?: any[];
  callResult?: any;
  estimateResult?: any;
  transactionResult?: any;
  rawTransaction?: any;
  rawTransactionError?: Error;
  throwOnTransactionFailures?: boolean;
  throwOnCallFailures?: boolean;
  stackTracesEnabled?: boolean;
  traceFrames?: any[];
}

// A raw transaction the fake chain takes: see the test of what is refused.
function rawTransactionOf(fields: Record<string, any>): any {
  return {
    hash: () => bytes(4),
    serialize: () => new Uint8Array(100),
    to: qrlAddress(2),
    data: new Uint8Array(0),
    nonce: bigint(3),
    gasLimit: bigint(10),
    gasFeeCap: bigint(1),
    gasTipCap: bigint(1),
    value: bigint(0),
    ...fields,
  };
}

function createModule(options: ModuleTestOptions = {}): QrlModule {
  const { block, pendingBlock, receipt, transaction } = fixture();
  const node: KorythosNode = Object.assign(
    Object.create(KorythosNode.prototype),
    {
      getLocalAccountAddresses: async () => [ADDRESS],
      hasLocalAccount: () => options.localAccount ?? true,
      getLatestBlockNumber: async () => bigint(7),
      getLatestBlock: async () => block,
      getPendingBlock: async () => pendingBlock,
      // The chain has blocks 0 to 7. Block 7 is the fixture; an older one is
      // only its number and its hash, which is its number in every byte.
      getBlockByNumber: async (number: bigint) =>
        number === bigint(7)
          ? block
          : // tslint:disable-next-line:strict-comparisons
          number < bigint(7)
          ? { header: { number }, hash: () => bytes(Number(number), 64) }
          : undefined,
      getBlockByHash: async (hash: Uint8Array) =>
        Buffer.from(hash).equals(Buffer.from(bytes(8)))
          ? block
          : hash[0] < 7 && hash.every((byte) => byte === hash[0])
          ? { header: { number: bigint(hash[0]) }, hash: () => hash }
          : undefined,
      getBlockByTransactionHash: async (hash: Uint8Array) =>
        Buffer.from(hash).equals(Buffer.from(bytes(4))) ? block : undefined,
      getIndexedTransactionByHash: async (hash: Uint8Array) =>
        Buffer.from(hash).equals(Buffer.from(bytes(4)))
          ? { transaction, sender: qrlAddress(1) }
          : undefined,
      getTransactionReceipt: async (hash: Uint8Array) =>
        Buffer.from(hash).equals(Buffer.from(bytes(4))) ? receipt : undefined,
      getCoinbaseAddress: async () => ({ toString: () => COINBASE }),
      getGasPrice: async () => bigint(0),
      getBaseFee: async () => options.baseFee ?? bigint(0),
      getMaxPriorityFeePerGas: async () => options.suggestedTip ?? bigint(0),
      getMinimumTip: async () => options.leastTip ?? bigint(0),
      getBlockGasLimit: async () => bigint(1000),
      getCode: async (_address: any, stateBlock?: any) => {
        options.stateBlocks?.push(stateBlock);
        return new Uint8Array([0x60, 0x01]);
      },
      getPendingCode: async () => new Uint8Array([0x60, 0x02]),
      getStorageAt: async (_address: any, _key: any, stateBlock?: any) => {
        options.stateBlocks?.push(stateBlock);
        return bytes(5, 64);
      },
      getPendingStorageAt: async () => bytes(6, 64),
      newBlockFilter: async () => {
        options.filterOperations?.push({ type: "newBlockFilter" });
        return bigint(10);
      },
      newFilter: async (criteria: any) => {
        options.filterOperations?.push({ type: "newFilter", criteria });
        return bigint(11);
      },
      newPendingTransactionFilter: async () => {
        options.filterOperations?.push({
          type: "newPendingTransactionFilter",
        });
        return bigint(12);
      },
      getFilterChanges: async (filterId: bigint) => {
        options.filterOperations?.push({ type: "getFilterChanges", filterId });
        return filterId === bigint(255)
          ? undefined
          : options.filterChanges ?? [];
      },
      getFilterLogs: async (filterId: bigint) => {
        options.filterOperations?.push({ type: "getFilterLogs", filterId });
        return filterId === bigint(255) ? undefined : options.filterLogs ?? [];
      },
      getLogs: async (criteria: any) => {
        options.filterOperations?.push({ type: "getLogs", criteria });
        return options.logs ?? [];
      },
      uninstallFilter: (filterId: bigint) => {
        options.filterOperations?.push({ type: "uninstallFilter", filterId });
        return filterId === bigint(1);
      },
      getPendingTransactions: async () => options.pendingTransactions ?? [],
      newHeadsSubscription: () => {
        options.subscriptionOperations?.push({ type: "newHeads" });
        return bigint(20);
      },
      newPendingTransactionsSubscription: (fullObjects: boolean) => {
        options.subscriptionOperations?.push({
          type: "newPendingTransactions",
          fullObjects,
        });
        return bigint(21);
      },
      newLogsSubscription: (criteria: any) => {
        options.subscriptionOperations?.push({ type: "logs", criteria });
        return bigint(22);
      },
      unsubscribe: (subscriptionId: bigint) => {
        options.subscriptionOperations?.push({
          type: "unsubscribe",
          subscriptionId,
        });
        return subscriptionId === bigint(22);
      },
      traceCallFrames: async (tx: any, sender: any, traceOptions: any) => {
        const frame = { kind: "call", tx, sender, options: traceOptions };
        options.traceFrames?.push(frame);
        return frame;
      },
      getCallBaseFee: async () => options.callBaseFee ?? bigint(0),
      traceEstimateGasFrames: async (
        tx: any,
        sender: any,
        traceOptions: any
      ) => {
        const frame = {
          kind: tx.to === undefined ? "create" : "call",
          tx,
          sender,
          options: traceOptions,
        };
        options.traceFrames?.push(frame);
        return frame;
      },
      recordStackTraceFailure: () => undefined,
      runCall: async (tx: any, sender: any, callOptions: any) => {
        options.calls?.push({ tx, sender, options: callOptions });
        if (options.callError !== undefined) {
          throw options.callError;
        }
        return (
          options.callResult ?? {
            returnValue: new Uint8Array([0x2a]),
            gasUsed: bigint(1),
          }
        );
      },
      estimateGas: async (tx: any, sender: any, estimateOptions: any) => {
        options.estimates?.push({ tx, sender, options: estimateOptions });
        return options.estimateResult ?? { estimation: bigint(42) };
      },
      runTransaction: async (tx: any, sender: any) => {
        options.sentTransactions?.push({ tx, sender, raw: false });
        return (
          options.transactionResult ?? {
            transaction: tx,
            runTxResult: {
              status: 1,
              returnValue: new Uint8Array(0),
            },
            block,
          }
        );
      },
      getRawTransactionSender: async () => {
        if (options.rawSenderError !== undefined) {
          throw options.rawSenderError;
        }
        return qrlAddress(1);
      },
      runRawTransaction: async (tx: any, sender: any) => {
        options.sentTransactions?.push({ tx, sender, raw: true });
        return (
          options.transactionResult ?? {
            transaction: tx,
            runTxResult: {
              status: 1,
              returnValue: new Uint8Array(0),
            },
            block,
          }
        );
      },
      getAccountBalance: async (address: any, stateBlock?: any) => {
        options.seenAddresses?.push(address.toString());
        options.stateBlocks?.push(stateBlock);
        return bigint(10);
      },
      getPendingAccountBalance: async (address: any) => {
        options.seenAddresses?.push(address.toString());
        return options.pendingBalance ?? bigint(20);
      },
      getAccountNonce: async (address: any, stateBlock?: any) => {
        options.seenAddresses?.push(address.toString());
        options.stateBlocks?.push(stateBlock);
        return bigint(2);
      },
      getPendingAccountNonce: async (address: any) => {
        options.seenAddresses?.push(address.toString());
        return bigint(3);
      },
    }
  );
  const config: QrlModuleConfig = {
    chainId: bigint(1337),
    addressFromBytes: (value) => ({
      toString: () => `Q${Buffer.from(value).toString("hex")}`,
    }),
    defaultGasLimit: bigint(1000),
    txFeeCap: options.txFeeCap,
    intrinsicGas:
      options.intrinsicGas === undefined
        ? undefined
        : () => options.intrinsicGas!,
    createTransaction: (data) => {
      options.createdTransactions?.push(data);
      // As the QRL runtime makes one that is not signed.
      return {
        type: 2,
        descriptor: new Uint8Array(3),
        extraParams: new Uint8Array(0),
        signature: new Uint8Array(4),
        publicKey: new Uint8Array(2),
        ...data,
        hash: () => bytes(4),
        serialize: () => new Uint8Array([0x02, 0xc0, 0xff]),
      };
    },
    transactionFromSerialized: (_data) => {
      if (options.rawTransactionError !== undefined) {
        throw options.rawTransactionError;
      }
      return options.rawTransaction ?? { hash: () => bytes(4) };
    },
  };
  return new QrlModule(
    config,
    node,
    options.throwOnTransactionFailures,
    options.throwOnCallFailures,
    undefined,
    options.stackTracesEnabled ?? false
  );
}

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

async function captureError(action: () => Promise<unknown>): Promise<Error> {
  try {
    await action();
    assert.fail("Expected action to reject");
  } catch (error) {
    return error as Error;
  }
}
