import { assert } from "chai";
import fsExtra from "fs-extra";
import { keccak_512 } from "js-sha3";
import path from "path";

import { rlpEncode } from "../../../../src/internal/buidler-evm/provider/proof";
import { KorythosQrvmProvider } from "../../../../src/internal/buidler-evm/provider/provider";
import { QRL_CONSOLE_LOG_ADDRESS } from "../../../../src/internal/buidler-evm/stack-traces/consoleLogger";
import { ERRORS } from "../../../../src/internal/core/errors-list";
import { createProvider } from "../../../../src/internal/core/providers/construction";
import { toQrlChecksumAddress } from "../../../../src/internal/qrl/address";
import { expectKorythosErrorAsync } from "../../../helpers/errors";

const SENDER = `Q${"01".repeat(64)}`;
const RECEIVER = `Q${"02".repeat(64)}`;
// Enough to pay the fees of a chain that has the base fee of go-qrl.
const RICH_BALANCE = "1000000000000000000000000";
const PACKAGE_ROOT = path.join(__dirname, "..", "..", "..", "..");
const KORYTHOS_ROOT = path.join(PACKAGE_ROOT, "..", "..");
const ZOND_ROOT = path.dirname(KORYTHOS_ROOT);
const LOCAL_QRLJS_MONOREPO_PATH = path.join(
  path.dirname(ZOND_ROOT),
  "qrljs-monorepo"
);
const QRLJS_MONOREPO_PATH =
  process.env.QRLJS_MONOREPO_PATH ?? LOCAL_QRLJS_MONOREPO_PATH;

// The base fee go-qrl gives the block after `parent`: it stays where the parent
// used half of its gas limit, and moves by an eighth at most with what it used
// above or below that.
function baseFeeAfter(parent: any): bigint {
  const big = (value: string | number): bigint => (global as any).BigInt(value);
  const baseFee = big(parent.baseFeePerGas);
  const gasUsed = big(parent.gasUsed);
  const target = big(parent.gasLimit) / big(2);
  // tslint:disable-next-line:strict-comparisons
  if (gasUsed === target) {
    return baseFee;
  }
  // tslint:disable-next-line:strict-comparisons
  if (gasUsed > target) {
    const increase = ((gasUsed - target) * baseFee) / target / big(8);
    // tslint:disable-next-line:strict-comparisons
    return baseFee + (increase < big(1) ? big(1) : increase);
  }
  return baseFee - ((target - gasUsed) * baseFee) / target / big(8);
}

function hasQrlJsMonorepoDist(): boolean {
  return fsExtra.pathExistsSync(
    path.join(QRLJS_MONOREPO_PATH, "packages", "vm", "dist", "cjs", "index.js")
  );
}

// A chain without a base fee, for the tests that count every planck of an
// account that holds a thousand of them.
function createLocalProvider() {
  return new KorythosQrvmProvider({
    chainId: 1337,
    blockGasLimit: 30000,
    initialBaseFeePerGas: 0,
    qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
    accounts: [
      {
        address: SENDER,
        balance: "1000",
      },
    ],
  });
}

function createLocalProviderWithReverter(
  overrides: Partial<{
    throwOnTransactionFailures: boolean;
    throwOnCallFailures: boolean;
    allowUnlimitedContractSize: boolean;
    txFeeCap: number;
  }> = {}
) {
  return new KorythosQrvmProvider({
    chainId: 1337,
    blockGasLimit: 20000000,
    qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
    accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    ...overrides,
  });
}

// Runtime: MSTORE(0, 42); REVERT(args=[0..64)) — reverts with a 64-byte
// payload ending in 0x2a.
const REVERTER_RUNTIME = [0x60, 0x2a, 0x5f, 0x52, 0x60, 0x40, 0x5f, 0xfd];

// Runtime: SSTORE(0, PREVRANDAO); MSTORE(0, PREVRANDAO); RETURN([0..64)).
const PREVRANDAO_RUNTIME = [
  0x44,
  0x5f,
  0x55,
  0x44,
  0x5f,
  0x52,
  0x60,
  0x40,
  0x5f,
  0xf3,
];

// Runtime: hash = BLOCKHASH(CALLDATALOAD(0)); SSTORE(0, hash);
// MSTORE(0, hash); RETURN([0..64)). DUP1 is 0xa0: PUSH1-64 take 0x60-0x9f.
const BLOCKHASH_RUNTIME = [
  0x5f,
  0x35,
  0x40,
  0xa0,
  0x5f,
  0x55,
  0x5f,
  0x52,
  0x60,
  0x40,
  0x5f,
  0xf3,
];

const ZERO_WORD = `0x${"00".repeat(64)}`;

// Runtime: MSTORE(0, 42); STATICCALL(gas, CONSOLE, args=[0..64), ret=[]); STOP.
const CONSOLE_PROBE_RUNTIME = [
  0x60,
  0x2a,
  0x5f,
  0x52,
  0x5f,
  0x5f,
  0x60,
  0x40,
  0x5f,
  0x9f,
  ...Buffer.from(QRL_CONSOLE_LOG_ADDRESS.slice(1), "hex"),
  0x61,
  0x10,
  0x00,
  0xfa,
  0x00,
];

// Runtime: CODECOPY the trailing payload into memory, then REVERT with it.
function revertWithPayloadRuntime(payloadHex: string): number[] {
  const payload = Buffer.from(payloadHex, "hex");
  const lengthHi = Math.floor(payload.length / 256);
  const lengthLo = payload.length % 256;
  return [
    0x61,
    lengthHi,
    lengthLo,
    0x60,
    0x0c,
    0x5f,
    0x39,
    0x61,
    lengthHi,
    lengthLo,
    0x5f,
    0xfd,
    ...payload,
  ];
}

// Init code: CODECOPY the trailing runtime into memory and RETURN it.
async function deployRuntime(
  provider: KorythosQrvmProvider,
  runtime: number[]
): Promise<string> {
  const data = runtimeDeploymentData(runtime);

  const txHash = await provider.send("qrl_sendTransaction", [
    { from: SENDER, data, gas: "0x30d40" },
  ]);
  const receipt = await provider.send("qrl_getTransactionReceipt", [txHash]);
  assert.equal(receipt.status, "0x1");
  return receipt.contractAddress;
}

function runtimeDeploymentData(runtime: number[]): string {
  const lengthHi = Math.floor(runtime.length / 256);
  const lengthLo = runtime.length % 256;
  const init = [
    0x61,
    lengthHi,
    lengthLo,
    0x60,
    0x0c,
    0x5f,
    0x39,
    0x61,
    lengthHi,
    lengthLo,
    0x5f,
    0xf3,
  ];
  return `0x${[...init, ...runtime]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
}

function createConsoleProvider(
  automine: boolean = true
): {
  provider: KorythosQrvmProvider;
  received: Uint8Array[];
} {
  const provider = new KorythosQrvmProvider({
    chainId: 1337,
    blockGasLimit: 20000000,
    qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
    accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    automine,
    loggingEnabled: true,
  });
  const received: Uint8Array[] = [];
  (provider as any)._logConsoleLog = (data: Uint8Array) => {
    received.push(new Uint8Array(data));
  };
  return { provider, received };
}

async function captureConsoleLogs(
  action: () => Promise<void>
): Promise<string[]> {
  const output: string[] = [];
  const originalLog = console.log;
  (console as any).log = (...args: any[]) => {
    output.push(args.map(String).join(" "));
  };

  try {
    await action();
    return output;
  } finally {
    console.log = originalLog;
  }
}

async function deployReverter(provider: KorythosQrvmProvider): Promise<string> {
  return deployRuntime(provider, REVERTER_RUNTIME);
}

describe("Korythos QRVM provider", function () {
  beforeEach(function () {
    const testTitle =
      this.currentTest === undefined ? "" : this.currentTest.title;

    if (testTitle.includes("fails with a Korythos error")) {
      return;
    }

    if (!hasQrlJsMonorepoDist()) {
      this.skip();
    }
  });

  it("serializes concurrent requests and releases the lock after errors", async () => {
    const provider = createLocalProvider();
    let activeRequests = 0;
    let maximumActiveRequests = 0;

    (provider as any)._send = async (method: string) => {
      activeRequests += 1;
      maximumActiveRequests = Math.max(maximumActiveRequests, activeRequests);
      await new Promise((resolve) => setTimeout(resolve, 5));
      activeRequests -= 1;

      if (method === "qrl_fail") {
        throw new Error("expected failure");
      }

      return method;
    };

    const results = await Promise.all([
      provider.send("qrl_first"),
      provider.send("qrl_second"),
    ]);

    assert.deepEqual(results, ["qrl_first", "qrl_second"]);
    assert.equal(maximumActiveRequests, 1);

    try {
      await provider.send("qrl_fail");
      assert.fail("the delegated request should fail");
    } catch (error) {
      assert.equal((error as Error).message, "expected failure");
    }

    assert.equal(await provider.send("qrl_after_failure"), "qrl_after_failure");
  });

  it("initializes the node and modules lazily exactly once", async () => {
    const provider = createLocalProvider();
    const internalProvider = provider as any;

    for (const field of [
      "_node",
      "_qrlModule",
      "_netModule",
      "_web3Module",
      "_evmModule",
      "_buidlerModule",
      "_debugModule",
    ]) {
      assert.isUndefined(internalProvider[field]);
    }

    await provider.send("qrl_chainId");

    const initialized = [
      internalProvider._node,
      internalProvider._qrlModule,
      internalProvider._netModule,
      internalProvider._web3Module,
      internalProvider._evmModule,
      internalProvider._buidlerModule,
      internalProvider._debugModule,
    ];
    initialized.forEach((value) => assert.isDefined(value));
    assert.deepEqual(
      await internalProvider._qrlModule.processRequest("qrl_accounts"),
      [SENDER]
    );
    assert.equal(
      await internalProvider._qrlModule.processRequest("qrl_chainId"),
      "0x539"
    );

    await provider.send("qrl_chainId");

    assert.deepEqual(
      [
        internalProvider._node,
        internalProvider._qrlModule,
        internalProvider._netModule,
        internalProvider._web3Module,
        internalProvider._evmModule,
        internalProvider._buidlerModule,
        internalProvider._debugModule,
      ],
      initialized
    );
  });

  it("routes supported namespaces and rejects unknown methods", async () => {
    const provider = createLocalProvider();

    assert.equal(await provider.send("net_version"), "1337");
    assert.equal(
      await provider.send("web3_clientVersion"),
      "QRLLocalProvider/qrljs"
    );

    for (const method of ["qrl_unknown", "unknown_method"]) {
      try {
        await provider.send(method);
        assert.fail("unknown method should be rejected");
      } catch (error) {
        assert.equal((error as any).code, -32601);
      }
    }
  });

  it("does not log methods when provider logging is disabled", async () => {
    const output = await captureConsoleLogs(async () => {
      await createLocalProvider().send("qrl_chainId");
    });

    assert.deepEqual(output, []);
  });

  it("logs QRL calls, transactions, and method errors", async () => {
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      blockGasLimit: 30000,
      initialBaseFeePerGas: 0,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      loggingEnabled: true,
      accounts: [{ address: SENDER, balance: "1000" }],
    });

    const transactionOutput = await captureConsoleLogs(async () => {
      await provider.send("qrl_sendTransaction", [
        {
          from: SENDER,
          to: RECEIVER,
          gas: "0x5208",
          maxFeePerGas: "0x0",
          maxPriorityFeePerGas: "0x0",
          value: "0x2a",
        },
      ]);
    });
    const transactionLog = transactionOutput.join("\n");
    assert.include(transactionLog, "qrl_sendTransaction");
    assert.include(transactionLog, "Transaction:");
    assert.include(transactionLog, "From:");
    assert.include(transactionLog, "To:");
    assert.include(transactionLog, "Value:");
    assert.include(transactionLog, "Gas used:");
    assert.include(transactionLog, "Block #1:");

    const callOutput = await captureConsoleLogs(async () => {
      await provider.send("qrl_call", [
        { from: SENDER, to: RECEIVER, gas: "0x5208" },
      ]);
    });
    const callLog = callOutput.join("\n");
    assert.include(callLog, "qrl_call");
    assert.include(callLog, "Contract call:");
    assert.include(callLog, "Gas limit:");

    const privateOutput = await captureConsoleLogs(async () => {
      await provider.send("qrl_getStackTraceFailuresCount");
    });
    assert.deepEqual(privateOutput, []);

    const errorOutput = await captureConsoleLogs(async () => {
      try {
        await provider.send("unknown_method");
        assert.fail("unknown method should be rejected");
      } catch (error) {
        assert.equal((error as any).code, -32601);
      }
    });
    assert.include(
      errorOutput.join("\n"),
      "unknown_method - Method not supported"
    );
  });

  it("owns console logging for transactions and calls, but not estimation", async () => {
    const { provider, received } = createConsoleProvider();

    await captureConsoleLogs(async () => {
      const contractAddress = await deployRuntime(
        provider,
        CONSOLE_PROBE_RUNTIME
      );
      received.length = 0;

      await provider.send("qrl_sendTransaction", [
        { from: SENDER, to: contractAddress, gas: "0x186a0" },
      ]);
      assert.lengthOf(received, 1);

      await provider.send("qrl_call", [
        { from: SENDER, to: contractAddress, gas: "0x186a0" },
      ]);
      assert.lengthOf(received, 2);

      await provider.send("qrl_estimateGas", [
        { from: SENDER, to: contractAddress },
      ]);
      assert.lengthOf(received, 2);
    });

    for (const payload of received) {
      assert.lengthOf(payload, 64);
      assert.equal(payload[63], 0x2a);
    }
  });

  it("emits pending console logs once across mining and snapshot revert", async () => {
    const { provider, received } = createConsoleProvider(false);

    await captureConsoleLogs(async () => {
      const deployHash = await provider.send("qrl_sendTransaction", [
        {
          from: SENDER,
          data: runtimeDeploymentData(CONSOLE_PROBE_RUNTIME),
          gas: "0x30d40",
        },
      ]);
      await provider.send("qrl_mine");
      const deployReceipt = await provider.send("qrl_getTransactionReceipt", [
        deployHash,
      ]);
      assert.equal(deployReceipt.status, "0x1");
      received.length = 0;

      const snapshot = await provider.send("qrl_snapshot");
      await provider.send("qrl_sendTransaction", [
        {
          from: SENDER,
          to: deployReceipt.contractAddress,
          gas: "0x186a0",
        },
      ]);
      assert.lengthOf(received, 1);

      await provider.send("qrl_mine");
      assert.lengthOf(received, 1);
      assert.isTrue(await provider.send("qrl_revert", [snapshot]));
      assert.lengthOf(received, 1);

      await provider.send("qrl_sendTransaction", [
        {
          from: SENDER,
          to: deployReceipt.contractAddress,
          gas: "0x186a0",
        },
      ]);
      assert.lengthOf(received, 2);
    });
  });

  it("exposes local chain, account, gas, and transaction methods", async () => {
    const provider = createLocalProvider();

    assert.equal(await provider.send("qrl_chainId"), "0x539");
    assert.deepEqual(await provider.send("qrl_accounts"), [SENDER]);
    assert.deepEqual(await provider.send("qrl_requestAccounts"), [SENDER]);
    assert.equal(await provider.send("qrl_gasPrice"), "0x0");
    assert.equal(
      await provider.send("qrl_estimateGas", [
        {
          from: SENDER,
          to: RECEIVER,
          value: "0x1",
          maxFeePerGas: "0x0",
          maxPriorityFeePerGas: "0x0",
        },
      ]),
      "0x5208"
    );
    assert.equal(
      await provider.send("qrl_getBalance", [SENDER, "latest"]),
      "0x3e8"
    );
    assert.equal(await provider.send("qrl_blockNumber"), "0x0");

    const txHash = await provider.send("qrl_sendTransaction", [
      {
        from: SENDER,
        to: RECEIVER,
        gas: "0x5208",
        maxFeePerGas: "0x0",
        maxPriorityFeePerGas: "0x0",
        value: "0x2a",
      },
    ]);

    assert.match(txHash, /^0x[0-9a-f]{128}$/i);
    assert.equal(await provider.send("qrl_blockNumber"), "0x1");
    assert.equal(await provider.send("qrl_getBalance", [RECEIVER]), "0x2a");

    const receipt = await provider.send("qrl_getTransactionReceipt", [txHash]);
    assert.equal(receipt.status, "0x1");
    assert.equal(receipt.blockNumber, "0x1");
  });

  it("starts at the base fee of go-qrl and moves it as go-qrl does", async () => {
    const provider = createLocalProviderWithReverter();
    const big = (value: string | number): bigint =>
      (global as any).BigInt(value);
    const latestBlock = () =>
      provider.send("qrl_getBlockByNumber", ["latest", false]);
    const balanceOf = async (address: string): Promise<bigint> =>
      big(await provider.send("qrl_getBalance", [address]));

    // 100 Shor, in a block that may hold what the network was given.
    const genesis = await latestBlock();
    assert.equal(genesis.baseFeePerGas, "0x174876e800");
    assert.equal(genesis.gasLimit, "0x1312d00");
    assert.equal(await provider.send("qrl_maxPriorityFeePerGas"), "0x1");
    assert.equal(await provider.send("qrl_gasPrice"), "0x174876e801");

    const coinbase = await provider.send("qrl_coinbase");
    const senderBefore = await balanceOf(SENDER);
    const coinbaseBefore = await balanceOf(coinbase);
    const txHash = await provider.send("qrl_sendTransaction", [
      { from: SENDER, to: RECEIVER, value: "0x7", gas: "0x5208" },
    ]);

    // The fees it left out: the suggested tip, over twice the base fee of
    // the latest block.
    const sent = await provider.send("qrl_getTransactionByHash", [txHash]);
    assert.equal(sent.maxPriorityFeePerGas, "0x1");
    assert.equal(sent.maxFeePerGas, "0x2e90edd001");

    // The genesis block used no gas, so the base fee fell by an eighth.
    const first = await latestBlock();
    assert.equal(first.baseFeePerGas, "0x145f680b00");
    assert.equal(first.gasUsed, "0x5208");
    const receipt = await provider.send("qrl_getTransactionReceipt", [txHash]);
    assert.equal(receipt.effectiveGasPrice, "0x145f680b01");
    assert.equal(sent.gasPrice, "0x145f680b01");

    // The sender paid the base fee and the tip; the coinbase got the tip.
    const gasUsed = big(21000);
    assert.equal(
      (await balanceOf(SENDER)).toString(),
      (senderBefore - big(7) - gasUsed * big("87500000001")).toString()
    );
    assert.equal(
      (await balanceOf(coinbase)).toString(),
      (coinbaseBefore + gasUsed).toString()
    );

    await provider.send("qrl_mine", []);
    const second = await latestBlock();
    assert.equal(
      big(second.baseFeePerGas).toString(),
      baseFeeAfter(first).toString()
    );
    assert.equal(
      big(await provider.send("qrl_gasPrice")).toString(),
      (big(second.baseFeePerGas) + big(1)).toString()
    );
  });

  it("raises the base fee after a block that is more than half full", async () => {
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      blockGasLimit: 40000,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    });
    const big = (value: string | number): bigint =>
      (global as any).BigInt(value);

    await provider.send("qrl_sendTransaction", [
      { from: SENDER, to: RECEIVER, value: "0x1", gas: "0x5208" },
    ]);
    const full = await provider.send("qrl_getBlockByNumber", ["latest", false]);
    await provider.send("qrl_mine", []);
    const next = await provider.send("qrl_getBlockByNumber", ["latest", false]);

    assert.equal(full.gasUsed, "0x5208");
    // tslint:disable-next-line:strict-comparisons
    assert.isTrue(big(next.baseFeePerGas) > big(full.baseFeePerGas));
    assert.equal(
      big(next.baseFeePerGas).toString(),
      baseFeeAfter(full).toString()
    );
  });

  it("refuses a transaction that offers less than the base fee", async () => {
    const provider = createLocalProviderWithReverter();

    let caught: any;
    try {
      await provider.send("qrl_sendTransaction", [
        {
          from: SENDER,
          to: RECEIVER,
          value: "0x1",
          gas: "0x5208",
          maxFeePerGas: "0x1",
          maxPriorityFeePerGas: "0x1",
        },
      ]);
    } catch (error) {
      caught = error;
    }

    assert.isDefined(caught);
    assert.equal(caught.message, "max fee per gas less than block base fee");
    assert.equal(caught.code, -32000);
    assert.equal(await provider.send("qrl_blockNumber"), "0x0");

    // A call or an estimation that names no fee pays none, as in go-qrl.
    assert.equal(
      await provider.send("qrl_estimateGas", [
        { from: SENDER, to: RECEIVER, value: "0x1" },
      ]),
      "0x5208"
    );
  });

  it("answers for a block hash the chain does not have as go-qrl does", async () => {
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    });
    const NO_BLOCK = `0x${"ab".repeat(64)}`;
    const genesis = await provider.send("qrl_getBlockByNumber", ["0x0", false]);
    assert.equal(
      (await provider.send("qrl_getBlockByHash", [genesis.hash, false])).number,
      "0x0"
    );

    // There is no such block, which is not an error.
    assert.isNull(await provider.send("qrl_getBlockByHash", [NO_BLOCK, false]));
    assert.isNull(
      await provider.send("qrl_getBlockTransactionCountByHash", [NO_BLOCK])
    );
    assert.isNull(
      await provider.send("qrl_getTransactionByBlockHashAndIndex", [
        NO_BLOCK,
        "0x0",
      ])
    );
    assert.isNull(await provider.send("qrl_getBlockReceipts", [NO_BLOCK]));

    // The logs of a block that is not there are an error.
    try {
      await provider.send("qrl_getLogs", [{ blockHash: NO_BLOCK }]);
      assert.fail("the logs of an unknown block were answered");
    } catch (error) {
      assert.equal((error as any).message, "unknown block");
      assert.equal((error as any).code, -32000);
    }
    assert.deepEqual(
      await provider.send("qrl_getLogs", [{ blockHash: genesis.hash }]),
      []
    );
  });

  it("answers qrl_feeHistory as a go-qrl node does", async () => {
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    });
    const history = (...params: any[]) =>
      provider.send("qrl_feeHistory", params);
    const refusal = async (...params: any[]) => {
      try {
        await history(...params);
      } catch (error) {
        return error as any;
      }
      assert.fail("qrl_feeHistory was not refused");
    };

    // The transactions of four blocks, and the answers a go-qrl node gave
    // after it mined the same four on a new chain: a transfer a block, each
    // with its own tip, and the creation of a contract in the third.
    const FEE_CAP = "0x2e90edd001";
    for (const send of [
      {
        to: RECEIVER,
        value: "0x1",
        gas: "0x5208",
        maxPriorityFeePerGas: "0x1",
      },
      {
        to: RECEIVER,
        value: "0x1",
        gas: "0x5208",
        maxPriorityFeePerGas: "0x3b9aca00",
      },
      {
        data: "0x610007600c5f396100075ff35a5f5260405ff3",
        gas: "0x186a0",
        maxPriorityFeePerGas: "0x5",
      },
      {
        to: RECEIVER,
        value: "0x1",
        gas: "0x5208",
        maxPriorityFeePerGas: "0x2",
      },
    ]) {
      await provider.send("qrl_sendTransaction", [
        { from: SENDER, maxFeePerGas: FEE_CAP, ...send },
      ]);
    }
    const BASE_FEES = [
      "0x174876e800",
      "0x145f680b00",
      "0x11d4d9834e",
      "0xf9b7114ea",
      "0xdaabe5c19",
      "0xbf651ae2c",
    ];
    const RATIOS = [0, 0.00105, 0.00105, 0.0027352, 0.00105];

    assert.deepEqual(await history(4, "latest", [25, 50, 75]), {
      oldestBlock: "0x1",
      reward: [
        ["0x1", "0x1", "0x1"],
        ["0x3b9aca00", "0x3b9aca00", "0x3b9aca00"],
        ["0x5", "0x5", "0x5"],
        ["0x2", "0x2", "0x2"],
      ],
      baseFeePerGas: BASE_FEES.slice(1),
      gasUsedRatio: RATIOS.slice(1),
    });
    // Without percentiles there are no rewards; the number of blocks may be
    // hex or decimal digits, and the percentiles null.
    for (const count of ["0x4", "4", 4]) {
      assert.deepEqual(
        await history(count, "latest", count === 4 ? null : []),
        {
          oldestBlock: "0x1",
          baseFeePerGas: BASE_FEES.slice(1),
          gasUsedRatio: RATIOS.slice(1),
        }
      );
    }
    assert.deepEqual(await history(2, "0x2", [50]), {
      oldestBlock: "0x1",
      reward: [["0x1"], ["0x3b9aca00"]],
      baseFeePerGas: BASE_FEES.slice(1, 4),
      gasUsedRatio: RATIOS.slice(1, 3),
    });
    // More blocks than there are: all there are, from the first.
    for (const count of [10, 2000]) {
      assert.deepEqual(await history(count, "latest", [50]), {
        oldestBlock: "0x0",
        reward: [["0x0"], ["0x1"], ["0x3b9aca00"], ["0x5"], ["0x2"]],
        baseFeePerGas: BASE_FEES,
        gasUsedRatio: RATIOS,
      });
    }
    assert.deepEqual(await history(3, "earliest", []), {
      oldestBlock: "0x0",
      baseFeePerGas: BASE_FEES.slice(0, 2),
      gasUsedRatio: [0],
    });
    // The pending block is the block after the latest one, here an empty one.
    assert.deepEqual(await history(3, "pending", [10, 90]), {
      oldestBlock: "0x3",
      reward: [
        ["0x5", "0x5"],
        ["0x2", "0x2"],
        ["0x0", "0x0"],
      ],
      baseFeePerGas: [...BASE_FEES.slice(3), "0xa77877867"],
      gasUsedRatio: [0.0027352, 0.00105, 0],
    });
    // No blocks asked for: nothing, whatever else is asked.
    for (const params of [
      [0, "latest", [50]],
      ["", "latest", []],
      [0, "latest", [101]],
    ]) {
      assert.deepEqual(await history(...params), {
        oldestBlock: "0x0",
        gasUsedRatio: null,
      });
    }

    for (const [params, message, code] of [
      [
        [1, "0x99", []],
        "request beyond head block: requested 153, head 4",
        -32000,
      ],
      [[1, "latest", [101]], "invalid reward percentile: 101.000000", -32000],
      // The percentiles are looked at before the block.
      [[1, "0x99", [101]], "invalid reward percentile: 101.000000", -32000],
      [
        [1, "latest", [50, 50]],
        "invalid reward percentile: #0:50.000000 >= #1:50.000000",
        -32000,
      ],
      [[1, "latest"], "missing value for required argument 2", -32602],
      [[1], "missing value for required argument 1", -32602],
      [[], "missing value for required argument 0", -32602],
      [
        ["abc", "latest", []],
        'invalid argument 0: invalid hex or decimal integer "abc"',
        -32602,
      ],
      [
        [1, "soon", []],
        "invalid argument 1: hex string without 0x prefix",
        -32602,
      ],
      [
        [1, "latest", 50],
        "invalid argument 2: json: cannot unmarshal number into Go value of type []float64",
        -32602,
      ],
      [[1, "latest", [], 1], "too many arguments, want at most 3", -32602],
    ] as Array<[any[], string, number]>) {
      const error = await refusal(...params);
      assert.equal(error.message, message);
      assert.equal(error.code, code);
    }
  });

  it("weighs the rewards of qrl_feeHistory by the gas of each transaction", async () => {
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      automine: false,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    });
    // Three transfers in one block, not in the order of what they pay.
    for (const tip of ["0x9", "0x1", "0x5"]) {
      await provider.send("qrl_sendTransaction", [
        {
          from: SENDER,
          to: RECEIVER,
          value: "0x1",
          gas: "0x5208",
          maxFeePerGas: "0x2e90edd001",
          maxPriorityFeePerGas: tip,
        },
      ]);
    }
    const expected = {
      oldestBlock: "0x1",
      reward: [["0x1", "0x1", "0x5", "0x9", "0x9"]],
      gasUsedRatio: [0.00315],
    };

    // They are in the pending block before they are mined.
    const pending = await provider.send("qrl_feeHistory", [
      1,
      "pending",
      [0, 33, 50, 67, 100],
    ]);
    assert.deepEqual(pending.reward, expected.reward);
    assert.deepEqual(pending.gasUsedRatio, expected.gasUsedRatio);
    assert.equal(pending.oldestBlock, "0x1");
    assert.equal(pending.baseFeePerGas[0], "0x145f680b00");

    await provider.send("qrl_mine");
    const mined = await provider.send("qrl_feeHistory", [
      1,
      "latest",
      [0, 33, 50, 67, 100],
    ]);
    assert.deepEqual(mined.reward, expected.reward);
    assert.deepEqual(mined.gasUsedRatio, expected.gasUsedRatio);
    assert.deepEqual(mined.baseFeePerGas, pending.baseFeePerGas);
  });

  it("shows the transactions that wait as a go-qrl node shows its pool", async () => {
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      automine: false,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    });
    const EMPTY = { pending: {}, queued: {} };
    assert.deepEqual(await provider.send("txpool_status"), {
      pending: "0x0",
      queued: "0x0",
    });
    assert.deepEqual(await provider.send("txpool_content"), EMPTY);
    assert.deepEqual(await provider.send("txpool_inspect"), EMPTY);
    assert.deepEqual(
      await provider.send("txpool_contentFrom", [SENDER]),
      EMPTY
    );

    // The two transactions a go-qrl node was sent, and what it then showed.
    const fees = { maxFeePerGas: "0x2e90edd001", maxPriorityFeePerGas: "0x1" };
    const transfer = await provider.send("qrl_sendTransaction", [
      { from: SENDER, to: RECEIVER, value: "0x1", gas: "0x5208", ...fees },
    ]);
    const creation = await provider.send("qrl_sendTransaction", [
      {
        from: SENDER,
        data:
          "0x60075f55611234600555600c60145f39600c5ff3602a6001555f545f5260405ff3",
        gas: "0x30d40",
        value: "0x0",
        ...fees,
      },
    ]);

    assert.deepEqual(await provider.send("txpool_status"), {
      pending: "0x2",
      queued: "0x0",
    });
    assert.deepEqual(await provider.send("txpool_inspect"), {
      pending: {
        [SENDER]: {
          "0": `${RECEIVER}: 1 planck + 21000 gas × 200000000001 planck`,
          "1": "contract creation: 0 planck + 200000 gas × 200000000001 planck",
        },
      },
      queued: {},
    });
    const content = await provider.send("txpool_content");
    assert.deepEqual(content.queued, {});
    assert.deepEqual(Object.keys(content.pending), [SENDER]);
    assert.deepEqual(Object.keys(content.pending[SENDER]), ["0", "1"]);
    // A transaction of the pool is what qrl_getTransactionByHash gives.
    assert.deepEqual(
      content.pending[SENDER]["0"],
      await provider.send("qrl_getTransactionByHash", [transfer])
    );
    assert.deepEqual(
      content.pending[SENDER]["1"],
      await provider.send("qrl_getTransactionByHash", [creation])
    );
    assert.equal(content.pending[SENDER]["0"].gasPrice, "0x2e90edd001");
    assert.isNull(content.pending[SENDER]["0"].blockHash);
    assert.isNull(content.pending[SENDER]["1"].to);
    assert.deepEqual(await provider.send("txpool_contentFrom", [SENDER]), {
      pending: content.pending[SENDER],
      queued: {},
    });
    assert.deepEqual(
      await provider.send("txpool_contentFrom", [RECEIVER]),
      EMPTY
    );
    // The bytes of a transaction that waits are there too.
    assert.match(
      await provider.send("qrl_getRawTransactionByHash", [transfer]),
      /^0x02f9/
    );
    assert.equal(
      await provider.send("qrl_getRawTransactionByBlockNumberAndIndex", [
        "pending",
        "0x0",
      ]),
      await provider.send("qrl_getRawTransactionByHash", [transfer])
    );

    // Once they are mined, nothing waits.
    await provider.send("qrl_mine");
    assert.deepEqual(await provider.send("txpool_status"), {
      pending: "0x0",
      queued: "0x0",
    });
    assert.deepEqual(await provider.send("txpool_content"), EMPTY);
    assert.deepEqual(await provider.send("txpool_inspect"), EMPTY);
    assert.deepEqual(
      await provider.send("txpool_contentFrom", [SENDER]),
      EMPTY
    );

    try {
      await provider.send("txpool_unknown");
      assert.fail("an unknown method was answered");
    } catch (error) {
      assert.equal(
        (error as any).message,
        "the method txpool_unknown does not exist/is not available"
      );
      assert.equal((error as any).code, -32601);
    }
  });

  it("fills a transaction as go-qrl fills one", async () => {
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    });
    const fill = (request: Record<string, any>) =>
      provider.send("qrl_fillTransaction", [request]);
    const refusal = async (request: Record<string, any>) => {
      try {
        await fill(request);
      } catch (error) {
        return error as any;
      }
      assert.fail("the transaction was filled");
    };
    const ZEROS = (bytes: number) => "00".repeat(bytes);

    // The bytes and the hash a go-qrl node gave for the same request: a
    // transaction that is not signed has a signature and a public key of
    // zeros.
    const named = await fill({
      from: SENDER,
      to: RECEIVER,
      value: "0x1",
      gas: "0x5208",
      maxFeePerGas: "0x64",
      maxPriorityFeePerGas: "0x2",
      nonce: "0x7",
    });
    assert.equal(
      named.raw,
      `0x02f91c8c820539070264825208b840${"02".repeat(64)}0180c08300000080` +
        `b91213${ZEROS(4627)}b90a20${ZEROS(2592)}`
    );
    assert.deepEqual(named.tx, {
      type: "0x2",
      chainId: "0x539",
      nonce: "0x7",
      to: RECEIVER,
      gas: "0x5208",
      maxPriorityFeePerGas: "0x2",
      maxFeePerGas: "0x64",
      value: "0x1",
      input: "0x",
      accessList: [],
      descriptor: "0x000000",
      extraParams: "0x",
      signature: `0x${ZEROS(4627)}`,
      publicKey: `0x${ZEROS(2592)}`,
      hash:
        "0x63095731c815e3a3cfe8ef3702c441e736ddd8038f1a832a97f982eb06d6b06d" +
        "f1edc14a67e0c955dac1c38afc3a66af65c3c011935a69fa0e2cb459d78498d7",
    });

    // What a request leaves out is what qrl_sendTransaction would send: the
    // tip the node suggests over twice the base fee, the next nonce of the
    // sender, and the gas the transaction is estimated to need.
    const big = (value: string | number): bigint =>
      (global as any).BigInt(value);
    const baseFee = big(
      (await provider.send("qrl_getBlockByNumber", ["latest", false]))
        .baseFeePerGas
    );
    const transfer = await fill({ from: SENDER, to: RECEIVER, value: "0x1" });
    assert.equal(transfer.tx.gas, "0x5208");
    assert.equal(transfer.tx.nonce, "0x0");
    assert.equal(transfer.tx.chainId, "0x539");
    assert.equal(transfer.tx.maxPriorityFeePerGas, "0x1");
    assert.equal(
      big(transfer.tx.maxFeePerGas).toString(),
      (big(2) * baseFee + big(1)).toString()
    );
    const creation = await fill({
      from: SENDER,
      data:
        "0x60075f55611234600555600c60145f39600c5ff3602a6001555f545f5260405ff3",
    });
    assert.isNull(creation.tx.to);
    assert.equal(creation.tx.value, "0x0");
    // The gas a go-qrl node estimated the same creation to need.
    assert.equal(creation.tx.gas, "0x18743");
    // Without a sender it is the transaction of the zero address.
    assert.equal(
      (await fill({ to: RECEIVER, value: "0x0", gas: "0x5208" })).tx.nonce,
      "0x0"
    );
    assert.equal(
      (await fill({ from: SENDER, to: RECEIVER, gas: "0x0" })).tx.gas,
      "0x0"
    );

    // Nothing was sent, so nothing was mined and no nonce was used.
    assert.equal(await provider.send("qrl_blockNumber"), "0x0");
    assert.equal(
      await provider.send("qrl_getTransactionCount", [SENDER, "pending"]),
      "0x0"
    );
    // The next nonce is the one after those that were sent.
    await provider.send("qrl_sendTransaction", [
      { from: SENDER, to: RECEIVER, value: "0x1" },
    ]);
    assert.equal((await fill({ from: SENDER, to: RECEIVER })).tx.nonce, "0x1");

    for (const [request, message] of [
      [{ from: SENDER }, "contract creation without any data provided"],
      [
        { from: SENDER, to: RECEIVER, chainId: "0x1" },
        "chainId does not match node's (have=1, want=1337)",
      ],
      [
        {
          from: SENDER,
          to: RECEIVER,
          maxFeePerGas: "0x1",
          maxPriorityFeePerGas: "0x2",
        },
        "maxFeePerGas (0x1) < maxPriorityFeePerGas (0x2)",
      ],
      [
        { from: SENDER, to: RECEIVER, data: "0x01", input: "0x02" },
        `both "data" and "input" are set and not equal. Please use "input" to pass transaction call data`,
      ],
      // What the estimation of its gas says, where it fails.
      [
        { from: `Q${"09".repeat(64)}`, to: RECEIVER, value: "0x1" },
        "insufficient funds for transfer",
      ],
      // By then it has a value, of nothing if it named none: a sender that
      // has nothing is told so of that one too.
      [
        { from: `Q${"09".repeat(64)}`, to: RECEIVER },
        "insufficient funds for transfer",
      ],
      [{ from: SENDER, data: "0x5f5ffd" }, "execution reverted"],
    ] as Array<[Record<string, any>, string]>) {
      const error = await refusal(request);
      assert.equal(error.message, message);
      assert.equal(error.code, -32000);
    }
  });

  it("creates the access list a go-qrl node creates", async () => {
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    });
    const OTHER = `Q${"03".repeat(64)}`;
    const NOBODY = `Q${"09".repeat(64)}`;
    const word = (value: number) =>
      `0x${value.toString(16).padStart(128, "0")}`;
    // A contract that keeps 7 in its slot 0 and 0x1234 in its slot 5, and
    // when called writes its slot 1 and reads its slot 0; and one that calls
    // the contract it is given, asks the balance of the account it is given,
    // and reads its own slot 3. As on the go-qrl node these were run on.
    const STORE =
      "0x60075f55611234600555600c60145f39600c5ff3602a6001555f545f5260405ff3";
    const CALLER =
      "0x6014600a5f3960145ff35f5f5f5f5f5f355af1506040353150600354500";
    const deploy = async (data: string) =>
      (
        await provider.send("qrl_getTransactionReceipt", [
          await provider.send("qrl_sendTransaction", [
            { from: SENDER, data, gas: "0x30d40" },
          ]),
        ])
      ).contractAddress;
    const store = await deploy(STORE);
    const caller = await deploy(`${CALLER}0`);
    const callData = `0x${store.slice(1).toLowerCase()}${OTHER.slice(1)}`;
    // The second is called once, which makes the first write its slot 1.
    await provider.send("qrl_sendTransaction", [
      { from: SENDER, to: caller, data: callData, gas: "0x30d40" },
    ]);

    // An access list has no order: compared with its accounts and slots
    // sorted.
    const create = async (request: Record<string, any>, ...block: any[]) => {
      const result = await provider.send("qrl_createAccessList", [
        request,
        ...block,
      ]);
      return {
        ...result,
        accessList: result.accessList
          .map((tuple: any) => ({
            address: tuple.address,
            storageKeys: [...tuple.storageKeys].sort(),
          }))
          .sort((left: any, right: any) =>
            left.address.localeCompare(right.address)
          ),
      };
    };
    const sorted = (...tuples: Array<[string, number[]]>) =>
      tuples
        .map(([address, slots]) => ({ address, storageKeys: slots.map(word) }))
        .sort((left, right) => left.address.localeCompare(right.address));
    const refusal = async (request: Record<string, any>, ...block: any[]) => {
      try {
        await create(request, ...block);
      } catch (error) {
        return error as any;
      }
      assert.fail("an access list was created");
    };

    // A transfer touches nothing but its sender and its receiver.
    assert.deepEqual(
      await create({ from: SENDER, to: RECEIVER, value: "0x1" }),
      { accessList: [], gasUsed: "0x5208" }
    );

    // The receiver is listed with the slots of its own that it touches, and
    // the gas is what the call uses with the list: what go-qrl answered.
    assert.deepEqual(await create({ from: SENDER, to: store }), {
      accessList: sorted([store, [0, 1]]),
      gasUsed: "0x6b1d",
    });
    // The contract a transaction creates is its receiver.
    const created = await create({ from: SENDER, data: STORE });
    assert.equal(created.gasUsed, "0x18f13");
    assert.lengthOf(created.accessList, 1);
    assert.deepEqual(created.accessList[0].storageKeys, [word(0), word(5)]);
    assert.equal(
      created.accessList[0].address,
      // The address it would have, with the next nonce of the sender.
      await deploy(STORE)
    );

    // What the receiver calls and asks about is listed, with its storage.
    const expected = sorted([OTHER, []], [caller, [3]], [store, [0, 1]]);
    const called = await create({ from: SENDER, to: caller, data: callData });
    assert.deepEqual(called.accessList, expected);
    for (const block of ["latest", "pending"]) {
      assert.deepEqual(
        await create({ from: SENDER, to: caller, data: callData }, block),
        called
      );
    }
    const latest = await provider.send("qrl_getBlockByNumber", [
      "latest",
      false,
    ]);
    assert.deepEqual(
      await create({ from: SENDER, to: caller, data: callData }, latest.hash),
      called
    );
    assert.deepEqual(
      await create({ from: SENDER, to: caller, data: callData }, latest.number),
      called
    );
    // The gas is that of the transaction sent with the list.
    const receipt = await provider.send("qrl_getTransactionReceipt", [
      await provider.send("qrl_sendTransaction", [
        {
          from: SENDER,
          to: caller,
          data: callData,
          gas: "0x30d40",
          accessList: called.accessList,
        },
      ]),
    ]);
    assert.equal(receipt.status, "0x1");
    assert.equal(receipt.gasUsed, called.gasUsed);

    // What the request lists is kept, but for the sender and the receiver.
    assert.deepEqual(
      (
        await create({
          from: SENDER,
          to: caller,
          data: callData,
          accessList: [{ address: NOBODY, storageKeys: [word(9)] }],
        })
      ).accessList,
      sorted([OTHER, []], [NOBODY, [9]], [caller, [3]], [store, [0, 1]])
    );
    assert.deepEqual(
      await create({
        from: SENDER,
        to: store,
        accessList: [
          { address: SENDER, storageKeys: [] },
          { address: store, storageKeys: [word(8)] },
        ],
      }),
      { accessList: sorted([store, [0, 1]]), gasUsed: "0x6b1d" }
    );
    // A precompile is warm as it is.
    assert.deepEqual(
      await create({
        from: SENDER,
        to: `Q${"00".repeat(63)}04`,
        data: "0x01",
      }),
      { accessList: [], gasUsed: "0x522a" }
    );

    // A transaction that fails has an access list, and its failure with it.
    assert.deepEqual(await create({ from: SENDER, data: "0x5f5ffd" }), {
      accessList: [],
      error: "execution reverted",
      gasUsed: "0xcf3e",
    });
    assert.deepEqual(await create({ from: SENDER, data: "0xfe" }), {
      accessList: [],
      error: "invalid opcode: INVALID",
      gasUsed: "0x2faf080",
    });

    // One that is refused before it runs has none.
    // It is run in the pending block, with the base fee of that block.
    const baseFee = parseInt(
      (await provider.send("qrl_getHeaderByNumber", ["pending"])).baseFeePerGas,
      16
    );
    const hash = "0x[0-9a-f]{128}";
    for (const [request, message] of [
      [
        { from: SENDER, to: store, gas: "0x1" },
        `^failed to apply transaction: ${hash} err: intrinsic gas too low: have 1, want 21000$`,
      ],
      [
        { from: NOBODY, to: RECEIVER, value: "0x1" },
        `^failed to apply transaction: ${hash} err: insufficient funds for gas \\* price \\+ value: address ${NOBODY} have 0 want [0-9]+$`,
      ],
      // No sender is the zero address, which holds the tips of the blocks
      // and no more.
      [
        { to: store },
        `^failed to apply transaction: ${hash} err: insufficient funds for gas \\* price \\+ value: address Q0{128} have [0-9]+ want [0-9]+$`,
      ],
      [
        {
          from: SENDER,
          to: store,
          maxFeePerGas: "0x1",
          maxPriorityFeePerGas: "0x1",
        },
        `^failed to apply transaction: ${hash} err: max fee per gas less than block base fee: address ${SENDER}, maxFeePerGas: 1 baseFee: ${baseFee}$`,
      ],
      [{ from: SENDER }, "^contract creation without any data provided$"],
    ] as Array<[Record<string, any>, string]>) {
      const error = await refusal(request);
      assert.match(error.message, new RegExp(message));
      assert.equal(error.code, -32000);
    }
    assert.equal(
      (await refusal({ from: SENDER, to: store }, "0x99")).message,
      "header not found"
    );
    assert.equal(
      (await refusal({ from: SENDER, to: store }, `0x${"ab".repeat(64)}`))
        .message,
      "header for hash not found"
    );
  });

  it("proves an account and its storage as a go-qrl node does", async () => {
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    });
    const OTHER = `Q${"03".repeat(64)}`;
    const NOBODY = `Q${"09".repeat(64)}`;
    const word = (value: number) =>
      `0x${value.toString(16).padStart(128, "0")}`;
    const hash = (data: string) =>
      `0x${keccak_512(Buffer.from(data.slice(2), "hex"))}`;
    const toBytes = (data: string) =>
      new Uint8Array(Buffer.from(data.slice(2), "hex"));
    const EMPTY_ROOT = hash("0x80");
    const EMPTY_CODE_HASH = hash("0x");
    const NO_HASH = `0x${"00".repeat(64)}`;

    // The transactions a go-qrl node was sent before it was asked for the
    // same proofs: a transfer, a contract that keeps 7 in its slot 0 and
    // 0x1234 in its slot 5, one that calls it, and a call of that one, which
    // makes the first write 42 to its slot 1.
    const send = async (request: Record<string, any>) =>
      provider.send("qrl_getTransactionReceipt", [
        await provider.send("qrl_sendTransaction", [
          { from: SENDER, gas: "0x30d40", ...request },
        ]),
      ]);
    await send({ to: RECEIVER, value: "0x5", gas: "0x5208" });
    const store = (
      await send({
        data:
          "0x60075f55611234600555600c60145f39600c5ff3602a6001555f545f5260405ff3",
      })
    ).contractAddress;
    const caller = (
      await send({
        data:
          "0x6014600a5f3960145ff35f5f5f5f5f5f355af150604035315060035450" + "00",
      })
    ).contractAddress;
    await send({
      to: caller,
      data: `0x${store.slice(1).toLowerCase()}${OTHER.slice(1)}`,
    });

    const prove = (...params: any[]) => provider.send("qrl_getProof", params);
    const refusal = async (...params: any[]) => {
      try {
        await prove(...params);
      } catch (error) {
        return error as any;
      }
      assert.fail("a proof was given");
    };
    const head = await provider.send("qrl_getHeaderByNumber", ["latest"]);

    // A proof is the nodes of a trie from its root to what is proven: the
    // first is the root, and each of the others is named by its hash in the
    // one before it.
    const assertLeadsFrom = (root: string, nodes: string[]) => {
      assert.isAbove(nodes.length, 0);
      assert.equal(hash(nodes[0]), root);
      for (let index = 1; index < nodes.length; index++) {
        assert.include(nodes[index - 1], hash(nodes[index]).slice(2));
      }
    };
    // The last node of the proof of an account holds the account: its nonce,
    // its balance, the root of its storage and the hash of its code.
    const assertProvesAccount = (proof: any) => {
      assertLeadsFrom(head.stateRoot, proof.accountProof);
      const quantity = (value: string) =>
        value === "0x0"
          ? new Uint8Array(0)
          : toBytes(value.length % 2 === 0 ? value : `0x0${value.slice(2)}`);
      const account = Buffer.from(
        rlpEncode([
          quantity(proof.nonce),
          quantity(proof.balance),
          toBytes(proof.storageHash),
          toBytes(proof.codeHash),
        ])
      ).toString("hex");
      assert.isTrue(
        proof.accountProof[proof.accountProof.length - 1].endsWith(account)
      );
    };

    // The contract and its storage: the hashes and the storage proofs are
    // those go-qrl gave, since the same code keeps the same slots.
    const GO_QRL_STORAGE = fsExtra
      .readJsonSync(path.join(__dirname, "fixtures", "go-qrl-trie-proofs.json"))
      .find((one: any) => one.name === "storage");
    const contract = await prove(store, ["0x0", "0x1", "0x5", "0x2"], "latest");
    assert.deepEqual(Object.keys(contract), [
      "address",
      "accountProof",
      "balance",
      "codeHash",
      "nonce",
      "storageHash",
      "storageProof",
    ]);
    assert.equal(contract.address, store);
    assert.equal(contract.balance, "0x0");
    assert.equal(contract.nonce, "0x1");
    assert.equal(
      contract.codeHash,
      "0x3241eb425a8677685affa1550e3718b1e6badcfb324e5ffcc7fba3934896042c" +
        "4bd7c7544d9022e60c444562171cb7d0dc38acaa493a5c6078b9bb2567e01386"
    );
    assert.equal(contract.storageHash, GO_QRL_STORAGE.root);
    assert.deepEqual(contract.storageProof, [
      { key: "0x0", value: "0x7", proof: GO_QRL_STORAGE.proofs[0].proof },
      { key: "0x1", value: "0x2a", proof: GO_QRL_STORAGE.proofs[1].proof },
      { key: "0x5", value: "0x1234", proof: GO_QRL_STORAGE.proofs[2].proof },
      // A slot that holds nothing is proven to hold nothing.
      { key: "0x2", value: "0x0", proof: GO_QRL_STORAGE.proofs[3].proof },
    ]);
    for (const slot of contract.storageProof) {
      assertLeadsFrom(contract.storageHash, slot.proof);
    }
    assertProvesAccount(contract);

    // A slot is named in the answer as it was asked for: one given whole as
    // it was given, any other as a number.
    const named = async (...slots: Array<string | null>) =>
      (await prove(store, slots, "latest")).storageProof.map((slot: any) => [
        slot.key,
        slot.value,
      ]);
    assert.deepEqual(await named(word(0), word(5)), [
      [word(0), "0x7"],
      [word(5), "0x1234"],
    ]);
    assert.deepEqual(await named("5", "0X005", "0x"), [
      ["0x5", "0x1234"],
      ["0x5", "0x1234"],
      ["0x0", "0x7"],
    ]);
    assert.deepEqual((await prove(store, null, "latest")).storageProof, []);
    // A null where a slot goes is a slot of no digits, as go-qrl reads it.
    assert.deepEqual(await named(null, "0x1"), [
      ["0x0", "0x7"],
      ["0x1", "0x2a"],
    ]);
    for (const params of [
      [store, null],
      [store, null, "latest"],
      [store, null, null],
    ]) {
      assert.equal(
        parseInt(await provider.send("qrl_getStorageAt", params), 16),
        7
      );
    }

    // Without a block, or with null for it, the proof is of the latest one.
    assert.deepEqual(await prove(store, ["0x0"]), {
      ...contract,
      storageProof: [contract.storageProof[0]],
    });
    assert.deepEqual(await prove(store, ["0x0"], null), {
      ...contract,
      storageProof: [contract.storageProof[0]],
    });

    // The block may be named by its number, its hash or as the pending one.
    for (const block of [head.number, head.hash, "pending"]) {
      assert.deepEqual(await prove(store, ["0x0"], block), {
        ...contract,
        storageProof: [contract.storageProof[0]],
      });
    }

    // Accounts without storage: the root of an empty trie, and no proof of a
    // slot.
    const sender = await prove(SENDER, [], "latest");
    assert.equal(sender.nonce, "0x4");
    assert.equal(
      sender.balance,
      await provider.send("qrl_getBalance", [SENDER, "latest"])
    );
    assert.equal(sender.codeHash, EMPTY_CODE_HASH);
    assert.equal(sender.storageHash, EMPTY_ROOT);
    assert.deepEqual(sender.storageProof, []);
    assertProvesAccount(sender);
    const receiver = await prove(RECEIVER, [], "latest");
    assert.equal(receiver.balance, "0x5");
    assert.equal(receiver.nonce, "0x0");
    assertProvesAccount(receiver);
    const calling = await prove(caller, ["0x3"], "latest");
    assert.equal(calling.storageHash, EMPTY_ROOT);
    assert.deepEqual(calling.storageProof, [
      { key: "0x3", value: "0x0", proof: [] },
    ]);
    assertProvesAccount(calling);

    // An account the state does not have: no hashes, and the nodes that
    // prove it is not there.
    const nobody = await prove(NOBODY, ["0x1"], "latest");
    assert.deepEqual(
      { ...nobody, accountProof: [] },
      {
        address: NOBODY,
        accountProof: [],
        balance: "0x0",
        codeHash: NO_HASH,
        nonce: "0x0",
        storageHash: NO_HASH,
        storageProof: [{ key: "0x1", value: "0x0", proof: [] }],
      }
    );
    assertLeadsFrom(head.stateRoot, nobody.accountProof);

    for (const [params, message, code] of [
      [[store], "missing value for required argument 1", -32602],
      [[], "missing value for required argument 0", -32602],
      [[store, ["0xzz"], "latest"], "hex string invalid", -32000],
      [
        [store, [`0x${"11".repeat(65)}`], "latest"],
        "hex string too long, want at most 64 bytes",
        -32000,
      ],
      [
        [store, Array.from({ length: 1025 }, () => "0x1"), "latest"],
        "too many storage keys requested (max 1024, got 1025)",
        -32602,
      ],
      [[store, [], "0x99"], "header not found", -32000],
      [
        [store, [], `0x${"ab".repeat(64)}`],
        "header for hash not found",
        -32000,
      ],
    ] as Array<[any[], string, number]>) {
      const error = await refusal(...params);
      assert.equal(error.message, message);
      assert.equal(error.code, code);
    }
    assert.equal((await refusal("0x1234", [], "latest")).code, -32602);
  });

  it("answers for the state of older blocks and for the tags of go-qrl", async () => {
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    });
    const OTHER = `Q${"03".repeat(64)}`;
    const MISSING = `0x${"ab".repeat(64)}`;
    const word = (value: number) =>
      `0x${value.toString(16).padStart(128, "0")}`;
    const hash = (data: string) =>
      `0x${keccak_512(Buffer.from(data.slice(2), "hex"))}`;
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

    // The transactions a go-qrl node was sent before it was asked the same:
    // block 1 a transfer, block 2 a contract that keeps 7 in its slot 0,
    // block 3 one that calls it, and block 4 a call of that one, which makes
    // the first write 42 to its slot 1.
    const send = async (request: Record<string, any>) =>
      ask(
        "qrl_getTransactionReceipt",
        await ask("qrl_sendTransaction", {
          from: SENDER,
          gas: "0x30d40",
          ...request,
        })
      );
    await send({ to: RECEIVER, value: "0x5", gas: "0x5208" });
    const store = (
      await send({
        data:
          "0x60075f55611234600555600c60145f39600c5ff3602a6001555f545f5260405ff3",
      })
    ).contractAddress;
    const caller = (
      await send({
        data:
          "0x6014600a5f3960145ff35f5f5f5f5f5f355af150604035315060035450" + "00",
      })
    ).contractAddress;
    const callData = `0x${store.slice(1).toLowerCase()}${OTHER.slice(1)}`;
    const called = await send({ to: caller, data: callData });
    const call = { from: SENDER, to: caller, data: callData };
    const blocks: any[] = [];
    for (let height = 0; height <= 4; height++) {
      blocks.push(await ask("qrl_getBlockByNumber", `0x${height}`, false));
    }

    // What each block left, as go-qrl answered it.
    const left = [
      ["0x0", "0x0", "0x", word(0), word(0)],
      ["0x5", "0x1", "0x", word(0), word(0)],
      ["0x5", "0x2", "0x602a6001555f545f5260405f", word(0), word(7)],
      ["0x5", "0x3", "0x602a6001555f545f5260405f", word(0), word(7)],
      ["0x5", "0x4", "0x602a6001555f545f5260405f", word(0x2a), word(7)],
    ];
    for (let height = 0; height <= 4; height++) {
      // A block is named by its number, by its hash, or as EIP-1898 has it.
      for (const block of [
        `0x${height}`,
        blocks[height].hash,
        { blockNumber: `0x${height}` },
        { blockHash: blocks[height].hash },
        { blockHash: blocks[height].hash, requireCanonical: true },
      ]) {
        assert.deepEqual(
          [
            await ask("qrl_getBalance", RECEIVER, block),
            await ask("qrl_getTransactionCount", SENDER, block),
            await ask("qrl_getCode", store, block),
            await ask("qrl_getStorageAt", store, "0x1", block),
            await ask("qrl_getStorageAt", store, "0x0", block),
          ],
          left[height],
          `block ${height}`
        );
        assert.equal(await ask("qrl_call", { to: store }, block), "0x");
      }
    }
    assert.deepEqual(
      [
        await ask("qrl_getBalance", RECEIVER, "earliest"),
        await ask("qrl_getTransactionCount", SENDER, "earliest"),
      ],
      ["0x0", "0x0"]
    );

    for (const [block, message, code] of [
      ["0x99", "header not found", -32000],
      [MISSING, "header for hash not found", -32000],
      [{ blockHash: MISSING }, "header for hash not found", -32000],
      [
        { blockHash: blocks[1].hash, blockNumber: "0x1" },
        "invalid argument 1: cannot specify both BlockHash and BlockNumber, choose one or the other",
        -32602,
      ],
      [
        {},
        "invalid argument 1: must specify either BlockHash or BlockNumber",
        -32602,
      ],
    ] as Array<[any, string, number]>) {
      const error = await refusal("qrl_getBalance", RECEIVER, block);
      assert.equal(error.message, message);
      assert.equal(error.code, code);
    }

    // What runs in an older block runs on the state it left. Before block 4
    // the call writes to a slot that holds nothing, which costs 19900 more
    // gas than to write it again; before block 3 there is no contract to
    // call, so only the transaction itself and its data are paid for.
    const toNumber = (quantity: string) => parseInt(quantity, 16);
    const dataGas = callData
      .slice(2)
      .match(/../g)!
      .reduce((sum, byte) => sum + (byte === "00" ? 4 : 16), 0);
    const FRESH_WRITE = 19900;
    const estimates = [
      await ask("qrl_estimateGas", call, "0x3"),
      await ask("qrl_estimateGas", call, blocks[3].hash),
      await ask("qrl_estimateGas", call, "0x4"),
    ].map(toNumber);
    assert.equal(estimates[0], estimates[1]);
    assert.equal(estimates[0] - estimates[2], FRESH_WRITE);

    const accessListAt = async (block: any) => {
      const answer = await ask("qrl_createAccessList", call, block);
      return {
        list: answer.accessList
          .map((entry: any) => [entry.address, entry.storageKeys.length])
          .sort(),
        gasUsed: toNumber(answer.gasUsed),
      };
    };
    const touched = [
      [OTHER, 0],
      [caller, 1],
      [store, 2],
    ].sort();
    const before = await accessListAt("0x3");
    const after = await accessListAt("0x4");
    assert.deepEqual(before.list, touched);
    assert.deepEqual(after.list, touched);
    assert.equal(before.gasUsed - after.gasUsed, FRESH_WRITE);
    assert.deepEqual(await accessListAt("0x1"), {
      list: [],
      gasUsed: 21000 + dataGas,
    });

    const traceAt = async (block: any) => {
      const trace = await ask("debug_traceCall", call, block);
      return [trace.gas, trace.failed, trace.structLogs.length];
    };
    // As the transaction of block 4 ran: on the state block 3 left.
    const ran = await ask("debug_traceTransaction", called.transactionHash);
    assert.deepEqual(await traceAt("0x3"), [
      toNumber(called.gasUsed),
      false,
      ran.structLogs.length,
    ]);
    assert.isAbove(ran.structLogs.length, 20);
    assert.deepEqual(await traceAt(blocks[3].hash), await traceAt("0x3"));
    assert.deepEqual(await traceAt("0x1"), [21000 + dataGas, false, 0]);

    // A proof is against the state root of the block that is named.
    const proofAt = async (block: any) => {
      const proof = await ask("qrl_getProof", store, ["0x0", "0x1"], block);
      return {
        root: hash(proof.accountProof[0]),
        nonce: proof.nonce,
        storageHash: proof.storageHash,
        slots: proof.storageProof.map((slot: any) => [
          slot.value,
          slot.proof.length,
        ]),
      };
    };
    assert.deepEqual(await proofAt("0x1"), {
      root: blocks[1].stateRoot,
      nonce: "0x0",
      storageHash: `0x${"00".repeat(64)}`,
      slots: [
        ["0x0", 0],
        ["0x0", 0],
      ],
    });
    assert.deepEqual(await proofAt("0x2"), {
      root: blocks[2].stateRoot,
      nonce: "0x1",
      // The storage root go-qrl gave for the contract as it was created.
      storageHash:
        "0x8e4a61ac7d5b2ae33a4fbe20f280bbd819dbdaa287c96cd51c17d2c7fd5fa15d" +
        "76efd5f5ef2ee100300e780427acbd55da976a29e12111d4ce7c7191a3a85a07",
      slots: [
        ["0x7", 2],
        ["0x0", 1],
      ],
    });
    assert.deepEqual(await proofAt(blocks[4].hash), {
      root: blocks[4].stateRoot,
      nonce: "0x1",
      // The storage root go-qrl gave for it once its slot 1 was written.
      storageHash: fsExtra
        .readJsonSync(
          path.join(__dirname, "fixtures", "go-qrl-trie-proofs.json")
        )
        .find((one: any) => one.name === "storage").root,
      slots: [
        ["0x7", 2],
        ["0x2a", 2],
      ],
    });

    // As on a go-qrl chain that mines by itself, the latest block is the
    // safe one, and the finalized one is the last that ended an epoch of 32
    // blocks: here, the genesis.
    const tagged = async (tag: string) => [
      (await ask("qrl_getBlockByNumber", tag, false)).number,
      (await ask("qrl_getHeaderByNumber", tag)).number,
      await ask("qrl_getBalance", RECEIVER, tag),
      await ask("qrl_getTransactionCount", SENDER, tag),
      await ask("qrl_getCode", store, tag),
      await ask("qrl_getStorageAt", store, "0x1", tag),
      await ask("qrl_call", { to: store }, tag),
      await ask("qrl_estimateGas", { from: SENDER, to: RECEIVER }, tag),
      await ask("qrl_getBlockTransactionCountByNumber", tag),
      await ask("qrl_getLogs", { fromBlock: tag, toBlock: tag }),
      (await ask("qrl_feeHistory", "0x1", tag, [])).oldestBlock,
      (await ask("qrl_getProof", RECEIVER, [], tag)).balance,
      (await ask("qrl_createAccessList", { from: SENDER, to: RECEIVER }, tag))
        .gasUsed,
      (await ask("qrl_getBlockReceipts", tag)).length,
      (await ask("qrl_getTransactionByBlockNumberAndIndex", tag, "0x0"))
        ?.hash ?? null,
      (await ask("debug_traceCall", { from: SENDER, to: RECEIVER }, tag)).gas,
    ];
    assert.deepEqual(await tagged("finalized"), [
      "0x0",
      "0x0",
      "0x0",
      "0x0",
      "0x",
      word(0),
      "0x",
      "0x5208",
      "0x0",
      [],
      "0x0",
      "0x0",
      "0x5208",
      0,
      null,
      21000,
    ]);
    assert.deepEqual(await tagged("safe"), [
      "0x4",
      "0x4",
      "0x5",
      "0x4",
      "0x602a6001555f545f5260405f",
      word(0x2a),
      "0x",
      "0x5208",
      "0x1",
      [],
      "0x4",
      "0x5",
      "0x5208",
      1,
      called.transactionHash,
      21000,
    ]);
    assert.equal(
      await ask(
        "qrl_getRawTransactionByBlockNumberAndIndex",
        "finalized",
        "0x0"
      ),
      "0x"
    );
    // A filter waits for blocks to come, which those two are not.
    for (const criteria of [
      { fromBlock: "safe" },
      { fromBlock: "finalized" },
      { toBlock: "safe" },
      { fromBlock: "0x1", toBlock: "finalized" },
    ]) {
      const error = await refusal("qrl_newFilter", criteria);
      assert.equal(error.message, "invalid block range params");
      assert.equal(error.code, -32000);
    }

    // The state of a block that mined nothing is that of the one before it.
    await ask("qrl_mine");
    await send({ to: RECEIVER, value: "0x1", gas: "0x5208" });
    assert.deepEqual(
      [
        await ask("qrl_getBalance", RECEIVER, "0x4"),
        await ask("qrl_getBalance", RECEIVER, "0x5"),
        await ask("qrl_getBalance", RECEIVER, "0x6"),
        await ask("qrl_getBalance", RECEIVER, "latest"),
      ],
      ["0x5", "0x5", "0x6", "0x6"]
    );

    // What was reverted to is the chain that is asked.
    const snapshot = await ask("qrl_snapshot");
    await send({ to: RECEIVER, value: "0x1", gas: "0x5208" });
    assert.equal(await ask("qrl_getBalance", RECEIVER, "0x7"), "0x7");
    await ask("qrl_revert", snapshot);
    assert.equal(
      (await refusal("qrl_getBalance", RECEIVER, "0x7")).message,
      "header not found"
    );
    assert.equal(await ask("qrl_getBalance", RECEIVER, "0x5"), "0x5");

    assert.deepEqual(await ask("rpc_modules"), {
      debug: "1.0",
      net: "1.0",
      qrl: "1.0",
      rpc: "1.0",
      txpool: "1.0",
      web3: "1.0",
    });
    const tooMany = await refusal("rpc_modules", 1);
    assert.equal(tooMany.message, "too many arguments, want at most 0");
    assert.equal(tooMany.code, -32602);
  });

  it("runs a call as go-qrl runs one", async () => {
    const STRANGER = `Q${"0a".repeat(64)}`;
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    });
    const refusal = async (
      method: string,
      request: Record<string, any>,
      ...more: any[]
    ) => {
      try {
        await provider.send(method, [request, ...more]);
      } catch (error) {
        return error as any;
      }
      assert.fail(`${method} was not refused`);
    };
    const stranger = toQrlChecksumAddress(STRANGER);
    const sender = toQrlChecksumAddress(SENDER);

    // What go-qrl refuses of a call before it runs it. The base fee of a new
    // chain is 100 Shor, and a call that names no gas has 50 million.
    for (const [request, message] of [
      [
        { from: STRANGER, to: RECEIVER, value: "0x1" },
        `insufficient funds for gas * price + value: address ${stranger} have 0 want 1 (supplied gas 50000000)`,
      ],
      [
        { from: SENDER, to: RECEIVER, gas: "0x1" },
        "intrinsic gas too low: have 1, want 21000 (supplied gas 1)",
      ],
      [
        {
          from: STRANGER,
          to: RECEIVER,
          maxFeePerGas: "0x174876e800",
          maxPriorityFeePerGas: "0x1",
        },
        `insufficient funds for gas * price + value: address ${stranger} have 0 want 5000000000000000000 (supplied gas 50000000)`,
      ],
      [
        {
          from: SENDER,
          to: RECEIVER,
          maxFeePerGas: "0x1",
          maxPriorityFeePerGas: "0x2",
        },
        `max priority fee per gas higher than max fee per gas: address ${sender}, maxPriorityFeePerGas: 2, maxFeePerGas: 1 (supplied gas 50000000)`,
      ],
      [
        {
          from: SENDER,
          to: RECEIVER,
          maxFeePerGas: "0x1",
          maxPriorityFeePerGas: "0x1",
        },
        `max fee per gas less than block base fee: address ${sender}, maxFeePerGas: 1 baseFee: 100000000000 (supplied gas 50000000)`,
      ],
    ] as Array<[Record<string, string>, string]>) {
      const error = await refusal("qrl_call", request);
      assert.equal(error.message, `err: ${message}`);
      assert.equal(error.code, -32000);
    }

    // An estimation is refused the same way, at the gas limit of a block.
    const estimate = await refusal("qrl_estimateGas", {
      from: STRANGER,
      to: RECEIVER,
      value: "0x1",
    });
    assert.equal(
      estimate.message,
      `err: insufficient funds for gas * price + value: address ${stranger} have 0 want 1 (supplied gas 20000000)`
    );
    assert.equal(estimate.code, -32000);

    // The latest block may be named by its number, here the genesis block;
    // one that does not exist yet is refused in the words of go-qrl.
    for (const blockTag of ["0x0", "earliest", "latest"]) {
      assert.equal(
        await provider.send("qrl_call", [
          { from: SENDER, to: RECEIVER },
          blockTag,
        ]),
        "0x"
      );
    }
    const missing = await refusal("qrl_getBalance", SENDER as any, "0x1");
    assert.equal(missing.message, "header not found");
    assert.equal(missing.code, -32000);

    // A call that the sender can pay for is answered, and moves nothing.
    assert.equal(
      await provider.send("qrl_call", [
        {
          from: SENDER,
          to: RECEIVER,
          value: "0x1",
          maxFeePerGas: "0x174876e800",
          maxPriorityFeePerGas: "0x1",
        },
      ]),
      "0x"
    );
    assert.equal(await provider.send("qrl_getBalance", [RECEIVER]), "0x0");
    assert.equal(
      await provider.send("qrl_getTransactionCount", [SENDER]),
      "0x0"
    );

    // GAS PUSH0 MSTORE PUSH1 0x40 PUSH0 RETURN: answers with the gas it has
    // left when it starts, which is what the call was given less what it
    // takes to start a transaction, and the 2 gas of asking.
    const GAS_RUNTIME = [0x5a, 0x5f, 0x52, 0x60, 0x40, 0x5f, 0xf3];
    const gasLeft = async (request: Record<string, any>) =>
      parseInt(await provider.send("qrl_call", [request]), 16);

    // A call that names no receiver creates a contract that is not kept, and
    // is answered with its code.
    assert.equal(
      await provider.send("qrl_call", [
        { from: SENDER, input: runtimeDeploymentData(GAS_RUNTIME) },
      ]),
      "0x5a5f5260405ff3"
    );
    assert.equal(await provider.send("qrl_blockNumber"), "0x0");

    const contract = await deployRuntime(provider, GAS_RUNTIME);
    assert.equal(
      await gasLeft({ from: SENDER, to: contract, gas: "0x186a0" }),
      100000 - 21000 - 2
    );
    // 16 gas for a byte of call data that is not zero, 4 for one that is.
    assert.equal(
      await gasLeft({
        from: SENDER,
        to: contract,
        gas: "0x186a0",
        input: "0x0100",
      }),
      100000 - 21000 - 16 - 4 - 2
    );
    // 2400 gas for an address of the access list, 1900 for a storage key.
    assert.equal(
      await gasLeft({
        from: SENDER,
        to: contract,
        gas: "0x186a0",
        accessList: [{ address: RECEIVER, storageKeys: [ZERO_WORD] }],
      }),
      100000 - 21000 - 2400 - 1900 - 2
    );
    // No gas named: 50 million. No sender named: the zero address. And no
    // more than 50 million, whatever is named.
    assert.equal(await gasLeft({ to: contract }), 50000000 - 21000 - 2);
    assert.equal(
      await gasLeft({ to: contract, gas: "0x5f5e100" }),
      50000000 - 21000 - 2
    );

    // A traced call is the same call.
    const trace = await provider.send("debug_traceCall", [
      { from: SENDER, to: contract, gas: "0x186a0" },
    ]);
    assert.isFalse(trace.failed);
    assert.equal(trace.structLogs[0].op, "GAS");
    assert.equal(trace.structLogs[0].gas, 100000 - 21000);
    assert.isAbove(trace.gas, 21000);
    // The word it returns, as go-qrl gives it: with its 0x.
    assert.equal(trace.returnValue, `0x${"00".repeat(61)}013496`);
    const refusedTrace = await refusal("debug_traceCall", {
      from: SENDER,
      to: contract,
      gas: "0x1",
    });
    assert.equal(
      refusedTrace.message,
      "tracing failed: intrinsic gas too low: have 1, want 21000"
    );
  });

  it("refuses a transaction in the words of go-qrl", async () => {
    const POOR = `Q${"03".repeat(64)}`;
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [
        { address: SENDER, balance: RICH_BALANCE },
        { address: POOR, balance: "1000" },
      ],
    });
    const refusal = async (method: string, request: Record<string, string>) => {
      try {
        await provider.send(method, [request]);
      } catch (error) {
        return error as any;
      }
      assert.fail(`${method} was not refused`);
    };
    const transfer = {
      from: SENDER,
      to: RECEIVER,
      value: "0x1",
      gas: "0x5208",
    };

    for (const [request, message] of [
      [
        { ...transfer, from: POOR },
        "insufficient funds for gas * price + value: balance 1000, tx cost 4200000000021001, overshot 4200000000020001",
      ],
      [
        { ...transfer, gas: "0x1" },
        "intrinsic gas too low: gas 1, minimum needed 21000",
      ],
      // 20 million gas at 200 Shor and a planck for each.
      [
        { ...transfer, gas: "0x1312d00" },
        "tx fee (4.00 quanta) exceeds the configured cap (1.00 quanta)",
      ],
      [
        { ...transfer, gas: "0x1312d01", maxFeePerGas: "0x174876e800" },
        "tx fee (2.00 quanta) exceeds the configured cap (1.00 quanta)",
      ],
      [{ ...transfer, nonce: "0x5" }, "nonce too high"],
      [
        { ...transfer, maxFeePerGas: "0x1", maxPriorityFeePerGas: "0x2" },
        "maxFeePerGas (0x1) < maxPriorityFeePerGas (0x2)",
      ],
      [{ ...transfer, from: RECEIVER }, "unknown account"],
      [
        { ...transfer, chainId: "0x5" },
        "chainId does not match node's (have=5, want=1337)",
      ],
      [{ from: SENDER }, "contract creation without any data provided"],
      [
        { ...transfer, data: "0x12", input: "0x34" },
        'both "data" and "input" are set and not equal. Please use "input" to pass transaction call data',
      ],
    ] as Array<[Record<string, string>, string]>) {
      const error = await refusal("qrl_sendTransaction", request);
      assert.equal(error.message, message);
      assert.equal(error.code, -32000);
    }
    assert.equal(await provider.send("qrl_blockNumber"), "0x0");

    await provider.send("qrl_sendTransaction", [transfer]);
    const reused = await refusal("qrl_sendTransaction", {
      ...transfer,
      nonce: "0x0",
    });
    assert.equal(reused.message, "nonce too low: next nonce 1, tx nonce 0");
    assert.equal(reused.code, -32000);

    // The receipts of a block are those of its transactions.
    const mined = await provider.send("qrl_getBlockByNumber", [
      "latest",
      false,
    ]);
    const receipts = await provider.send("qrl_getBlockReceipts", ["latest"]);
    assert.lengthOf(receipts, 1);
    assert.deepEqual(
      receipts[0],
      await provider.send("qrl_getTransactionReceipt", [mined.transactions[0]])
    );
    assert.deepEqual(
      await provider.send("qrl_getBlockReceipts", [mined.hash]),
      receipts
    );
    assert.deepEqual(await provider.send("qrl_getBlockReceipts", ["0x0"]), []);
    assert.isNull(await provider.send("qrl_getBlockReceipts", ["0x9"]));

    // The header of a block is the block without its size, its transactions
    // and its withdrawals.
    const { size, transactions, withdrawals, ...header } = mined;
    assert.deepEqual(
      await provider.send("qrl_getHeaderByNumber", ["latest"]),
      header
    );
    assert.deepEqual(
      await provider.send("qrl_getHeaderByNumber", [mined.number]),
      header
    );
    assert.deepEqual(
      await provider.send("qrl_getHeaderByHash", [mined.hash]),
      header
    );
    assert.equal(
      (await provider.send("qrl_getHeaderByNumber", ["earliest"])).number,
      "0x0"
    );
    assert.isNull(await provider.send("qrl_getHeaderByNumber", ["0x99"]));
    assert.isNull(
      await provider.send("qrl_getHeaderByHash", [`0x${"ab".repeat(64)}`])
    );
    // The pending block is the one after it, with no hash and no miner yet.
    for (const pending of [
      await provider.send("qrl_getHeaderByNumber", ["pending"]),
      await provider.send("qrl_getBlockByNumber", ["pending", false]),
    ]) {
      assert.equal(
        parseInt(pending.number, 16),
        parseInt(mined.number, 16) + 1
      );
      assert.equal(pending.parentHash, mined.hash);
      assert.isNull(pending.hash);
      assert.isNull(pending.miner);
    }

    // An estimation that names a fee the sender cannot pay for any gas at.
    const estimate = await refusal("qrl_estimateGas", {
      from: POOR,
      to: RECEIVER,
      value: "0x1",
      maxFeePerGas: "0x174876e800",
      maxPriorityFeePerGas: "0x1",
    });
    assert.equal(estimate.message, "gas required exceeds allowance (0)");
    assert.equal(estimate.code, -32000);

    // And one that moves all the sender has, or more.
    const transfer1000 = await refusal("qrl_estimateGas", {
      from: POOR,
      to: RECEIVER,
      value: "0x3e8",
      maxFeePerGas: "0x174876e800",
      maxPriorityFeePerGas: "0x1",
    });
    assert.equal(transfer1000.message, "insufficient funds for transfer");
    assert.equal(transfer1000.code, -32000);
  });

  it("reads the input and the access list of a request, as go-qrl does", async () => {
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    });
    const key = `0x${"00".repeat(63)}01`;
    const accessList = [{ address: RECEIVER, storageKeys: [key] }];
    const sent = async (request: Record<string, any>) => {
      const txHash = await provider.send("qrl_sendTransaction", [
        { from: SENDER, to: RECEIVER, ...request },
      ]);
      return {
        tx: await provider.send("qrl_getTransactionByHash", [txHash]),
        receipt: await provider.send("qrl_getTransactionReceipt", [txHash]),
      };
    };

    // go-qrl charges 2400 gas for an address on the list and 1900 for a
    // storage key, over the 21000 of a transfer.
    const listed = await sent({ value: "0x1", accessList });
    assert.equal(listed.receipt.status, "0x1");
    assert.equal(listed.receipt.gasUsed, "0x62d4");
    assert.equal(listed.tx.gas, "0x62d4");
    assert.deepEqual(listed.tx.accessList, accessList);
    assert.equal(
      await provider.send("qrl_estimateGas", [
        { from: SENDER, to: RECEIVER, value: "0x1", accessList },
      ]),
      "0x62d4"
    );

    // The call data as go-qrl prefers it, and as older clients send it: two
    // bytes that are not zero cost 16 gas each.
    for (const field of ["input", "data"]) {
      const withData = await sent({ [field]: "0x1234" });
      assert.equal(withData.tx.input, "0x1234");
      assert.equal(withData.receipt.gasUsed, "0x5228");
    }
    assert.equal(
      await provider.send("qrl_estimateGas", [
        { from: SENDER, to: RECEIVER, input: "0x1234" },
      ]),
      "0x5228"
    );
  });

  it("estimates with no more gas than the sender can pay for, as go-qrl does", async () => {
    // A transfer costs 21000 gas. At the most this sender offers for a unit
    // of gas it can pay for 30000, and not for the gas of a whole block.
    const FEE_CAP = "0x2e90edd001";
    const big = (value: string | number): bigint =>
      (global as any).BigInt(value);
    const SMALL = `Q${"04".repeat(64)}`;
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [
        { address: SMALL, balance: (big(30000) * big(FEE_CAP)).toString() },
      ],
    });
    const request = {
      from: SMALL,
      to: RECEIVER,
      maxFeePerGas: FEE_CAP,
      maxPriorityFeePerGas: "0x1",
    };

    assert.equal(await provider.send("qrl_estimateGas", [request]), "0x5208");

    // Sent without a gas limit, it is given the gas it was estimated to need.
    const txHash = await provider.send("qrl_sendTransaction", [request]);
    const sent = await provider.send("qrl_getTransactionByHash", [txHash]);
    assert.equal(sent.gas, "0x5208");
    const receipt = await provider.send("qrl_getTransactionReceipt", [txHash]);
    assert.equal(receipt.status, "0x1");

    // What is left pays for less than a transfer needs.
    let caught: any;
    try {
      await provider.send("qrl_estimateGas", [request]);
    } catch (error) {
      caught = error;
    }
    assert.isDefined(caught);
    assert.match(caught.message, /^gas required exceeds allowance \(\d+\)$/);
    assert.equal(caught.code, -32000);
  });

  it("lets an account that holds little send what it can pay for", async () => {
    // One Quanta: far more than a transfer costs, and less than the fee of a
    // whole block.
    const provider = createProvider("korythosqrvm", {
      chainId: 1,
      from: SENDER,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: "1000000000000000000" }],
    });

    const txHash = await provider.send("qrl_sendTransaction", [
      { to: RECEIVER, value: "0x1" },
    ]);
    const receipt = await provider.send("qrl_getTransactionReceipt", [txHash]);
    assert.equal(receipt.status, "0x1");
    assert.equal(receipt.gasUsed, "0x5208");
  });

  it("lets a transaction pay no more in fees than txFeeCap, as a go-qrl node does", async () => {
    const send = async (config: Record<string, any>, gas: string) => {
      const provider = new KorythosQrvmProvider({
        chainId: 1337,
        qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
        accounts: [{ address: SENDER, balance: RICH_BALANCE }],
        ...config,
      });
      try {
        const txHash = await provider.send("qrl_sendTransaction", [
          { from: SENDER, to: RECEIVER, value: "0x1", gas },
        ]);
        const receipt = await provider.send("qrl_getTransactionReceipt", [
          txHash,
        ]);
        return receipt.status;
      } catch (error) {
        return (error as Error).message;
      }
    };
    // At the fee of a new chain, 200 Shor and a planck, five million gas is
    // a planck or so over one Quanta.
    const FIVE_MILLION = "0x4c4b40";
    const BLOCK = "0x1312d00";

    assert.equal(
      await send({}, FIVE_MILLION),
      "tx fee (1.00 quanta) exceeds the configured cap (1.00 quanta)"
    );
    assert.equal(await send({}, "0x4c4b3f"), "0x1");
    assert.equal(await send({ txFeeCap: 5 }, BLOCK), "0x1");
    assert.equal(
      await send({ txFeeCap: 0.5 }, "0x2625a0"),
      "tx fee (0.50 quanta) exceeds the configured cap (0.50 quanta)"
    );
    // No cap: only the gas limit of a block is in the way.
    assert.equal(await send({ txFeeCap: 0 }, BLOCK), "0x1");
    assert.equal(
      await send({ txFeeCap: 0 }, "0x1312d01"),
      "exceeds block gas limit"
    );

    for (const txFeeCap of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const provider = new KorythosQrvmProvider({
        chainId: 1337,
        qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
        txFeeCap,
      });
      await expectKorythosErrorAsync(
        () => provider.send("qrl_blockNumber"),
        ERRORS.NETWORK.INVALID_TX_FEE_CAP
      );
    }
  });

  it("has no base fee with initialBaseFeePerGas 0", async () => {
    const provider = createLocalProvider();
    const latestBlock = () =>
      provider.send("qrl_getBlockByNumber", ["latest", false]);

    assert.equal((await latestBlock()).baseFeePerGas, "0x0");
    assert.equal(await provider.send("qrl_gasPrice"), "0x0");
    assert.equal(await provider.send("qrl_maxPriorityFeePerGas"), "0x0");

    // Each transfer fills more than half of its block, and still pays nothing.
    for (const _ of [1, 2]) {
      await provider.send("qrl_sendTransaction", [
        { from: SENDER, to: RECEIVER, value: "0x1", gas: "0x5208" },
      ]);
    }

    assert.equal((await latestBlock()).baseFeePerGas, "0x0");
    assert.equal(await provider.send("qrl_getBalance", [SENDER]), "0x3e6");
    assert.equal(await provider.send("qrl_getBalance", [RECEIVER]), "0x2");
  });

  it("starts at a configured initialBaseFeePerGas", async () => {
    for (const [configured, expected] of [
      ["1000000000", "0x3b9aca00"],
      ["0x3b9aca00", "0x3b9aca00"],
      [7, "0x7"],
    ] as Array<[string | number, string]>) {
      const provider = new KorythosQrvmProvider({
        chainId: 1337,
        qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
        initialBaseFeePerGas: configured,
      });
      const genesis = await provider.send("qrl_getBlockByNumber", [
        "latest",
        false,
      ]);
      assert.equal(genesis.baseFeePerGas, expected);
    }

    for (const invalid of ["a lot", "-1", "1.5", -1, 1.5]) {
      const provider = new KorythosQrvmProvider({
        qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
        initialBaseFeePerGas: invalid,
      });
      await expectKorythosErrorAsync(
        () => provider.send("qrl_chainId"),
        ERRORS.NETWORK.INVALID_INITIAL_BASE_FEE
      );
    }
  });

  it("keeps direct provider quantities strict", async () => {
    const provider = createProvider("korythosqrvm", {
      chainId: 1337,
      blockGasLimit: 30000,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: "1000" }],
    });

    try {
      await provider.send("qrl_call", [
        { from: SENDER, to: RECEIVER, value: 1 },
      ]);
      assert.fail("numeric JSON-RPC quantity should be rejected");
    } catch (error) {
      assert.equal((error as any).code, -32602);
    }
  });

  it("supports snapshots and reverts", async () => {
    const provider = createLocalProvider();
    const snapshot = await provider.send("qrl_snapshot");

    await provider.send("qrl_mine");
    assert.equal(await provider.send("qrl_blockNumber"), "0x1");

    assert.equal(await provider.send("qrl_revert", [snapshot]), true);
    assert.equal(await provider.send("qrl_blockNumber"), "0x0");
  });

  it("rejects legacy eth methods and malformed raw transactions", async () => {
    const provider = createLocalProvider();

    try {
      await provider.send("eth_blockNumber");
      assert.fail("legacy method should not be routed");
    } catch (error) {
      assert.equal((error as any).code, -32601);
    }
    // Bytes that are not a transaction are refused as go-qrl refuses them:
    // as an error of the transaction, of a type it does not know, or too
    // short to have a type and anything after it.
    for (const [bytes, words] of [
      ["0x0000", "transaction type not supported"],
      ["0x00", "typed transaction too short"],
      ["0x", "typed transaction too short"],
    ]) {
      try {
        await provider.send("qrl_sendRawTransaction", [bytes]);
        assert.fail("junk raw transaction should be rejected");
      } catch (error) {
        assert.equal((error as any).code, -32000);
        assert.equal((error as any).message, words);
      }
    }
  });

  it("throws on reverting transactions with throwOnTransactionFailures and keeps the receipt queryable", async () => {
    const provider = createLocalProviderWithReverter({
      throwOnTransactionFailures: true,
    });
    const contractAddress = await deployReverter(provider);

    let caught: any;
    try {
      await provider.send("qrl_sendTransaction", [
        { from: SENDER, to: contractAddress, gas: "0x186a0" },
      ]);
    } catch (error) {
      caught = error;
    }

    assert.isDefined(caught);
    assert.match(caught.message, /^execution reverted/);
    assert.equal(caught.code, 3);
    // The failed tx hash is part of the message and a field on the error.
    assert.match(caught.transactionHash, /^0x[0-9a-f]{128}$/);
    assert.include(caught.message, `tx: ${caught.transactionHash}`);
    // Raw revert data stays decodable for custom errors.
    assert.isTrue(caught.data.endsWith("2a"));

    const receipt = await provider.send("qrl_getTransactionReceipt", [
      caught.transactionHash,
    ]);
    assert.equal(receipt.status, "0x0");
  });

  it("counts collector failures without masking the contract error", async () => {
    const provider = createLocalProviderWithReverter({
      throwOnTransactionFailures: true,
    });
    const contractAddress = await deployReverter(provider);
    const runtimeNode = (provider as any)._node;
    runtimeNode.traceTransactionFrames = async () => {
      runtimeNode._failedStackTraces += 1;
      return {
        kind: "call",
        depth: 0,
        input: new Uint8Array(0),
        value: (global as any).BigInt(0),
        gasLimit: (global as any).BigInt(0),
        steps: [],
        children: [],
        errorMessage: "revert",
        traceError: "collector failed",
      };
    };

    let caught: any;
    try {
      await provider.send("qrl_sendTransaction", [
        { from: SENDER, to: contractAddress, gas: "0x186a0" },
      ]);
    } catch (error) {
      caught = error;
    }

    assert.isDefined(caught);
    assert.match(caught.message, /revert/i);
    assert.equal(await provider.send("qrl_getStackTraceFailuresCount"), 1);
  });

  it("traces transactions and calls through the debug namespace", async () => {
    const provider = createLocalProviderWithReverter({
      throwOnTransactionFailures: false,
    });
    const contractAddress = await deployReverter(provider);
    const txHash = await provider.send("qrl_sendTransaction", [
      { from: SENDER, to: contractAddress, gas: "0x186a0" },
    ]);

    const transactionTrace = await provider.send("debug_traceTransaction", [
      txHash,
      { disableStack: true },
    ]);
    assert.isTrue(transactionTrace.failed);
    assert.equal(
      transactionTrace.structLogs[transactionTrace.structLogs.length - 1].op,
      "REVERT"
    );
    assert.notProperty(transactionTrace.structLogs[0], "stack");

    const callTrace = await provider.send("debug_traceCall", [
      { from: SENDER, to: contractAddress, gas: "0x186a0" },
      "latest",
      { limit: 2 },
    ]);
    assert.isTrue(callTrace.failed);
    assert.lengthOf(callTrace.structLogs, 2);
  });

  it("returns the hash of a reverting transaction by default, as go-qrl does", async () => {
    const provider = createLocalProviderWithReverter();
    const contractAddress = await deployReverter(provider);

    const txHash = await provider.send("qrl_sendTransaction", [
      { from: SENDER, to: contractAddress, gas: "0x186a0" },
    ]);

    const receipt = await provider.send("qrl_getTransactionReceipt", [txHash]);
    assert.equal(receipt.status, "0x0");
  });

  it("decodes Error(string) revert reasons in provider error messages", async () => {
    const provider = createLocalProviderWithReverter();
    // Runtime returning the canonical Error("locked") payload observed from
    // hypc: selector + 64-byte offset/length words + padded string.
    const errorStringData = `2b24bd42${"40".padStart(128, "0")}${"6".padStart(
      128,
      "0"
    )}${Buffer.from("locked").toString("hex").padEnd(128, "0")}`;
    const contractAddress = await deployRuntime(
      provider,
      revertWithPayloadRuntime(errorStringData)
    );

    let caught: any;
    try {
      await provider.send("qrl_call", [
        { from: SENDER, to: contractAddress, gas: "0x186a0" },
      ]);
    } catch (error) {
      caught = error;
    }

    assert.isDefined(caught);
    // The message, code and data go-qrl gives a revert.
    assert.equal(caught.message, "execution reverted: locked");
    assert.equal(caught.code, 3);
    assert.equal(caught.data, `0x${errorStringData}`);
  });

  it("reports a revert without data as go-qrl does", async () => {
    const provider = createLocalProviderWithReverter();
    const contractAddress = await deployRuntime(
      provider,
      revertWithPayloadRuntime("")
    );

    let caught: any;
    try {
      await provider.send("qrl_call", [
        { from: SENDER, to: contractAddress, gas: "0x186a0" },
      ]);
    } catch (error) {
      caught = error;
    }

    assert.isDefined(caught);
    assert.equal(caught.message, "execution reverted");
    assert.equal(caught.code, -32000);
    assert.isUndefined(caught.data);

    // A custom error has data and no reason to decode.
    const customErrorAddress = await deployRuntime(
      provider,
      revertWithPayloadRuntime("deadbeef")
    );
    let custom: any;
    try {
      await provider.send("qrl_estimateGas", [
        { from: SENDER, to: customErrorAddress },
      ]);
    } catch (error) {
      custom = error;
    }

    assert.isDefined(custom);
    assert.equal(custom.message, "execution reverted");
    assert.equal(custom.code, 3);
    assert.equal(custom.data, "0xdeadbeef");
  });

  it("decodes Panic codes with their standard names", async () => {
    const provider = createLocalProviderWithReverter();
    const panicData = `137f82bd${"11".padStart(128, "0")}`;
    const contractAddress = await deployRuntime(
      provider,
      revertWithPayloadRuntime(panicData)
    );

    let caught: any;
    try {
      await provider.send("qrl_call", [
        { from: SENDER, to: contractAddress, gas: "0x186a0" },
      ]);
    } catch (error) {
      caught = error;
    }

    assert.isDefined(caught);
    assert.equal(
      caught.message,
      "execution reverted: arithmetic underflow or overflow"
    );
    assert.equal(caught.code, 3);

    const unknownPanicAddress = await deployRuntime(
      provider,
      revertWithPayloadRuntime(`137f82bd${"99".padStart(128, "0")}`)
    );
    let unknown: any;
    try {
      await provider.send("qrl_call", [
        { from: SENDER, to: unknownPanicAddress, gas: "0x186a0" },
      ]);
    } catch (error) {
      unknown = error;
    }

    assert.isDefined(unknown);
    assert.equal(
      unknown.message,
      "execution reverted: unknown panic code: 0x99"
    );
  });

  it("answers PREVRANDAO with the prevRandao of the block", async () => {
    const provider = createLocalProviderWithReverter();
    const contractAddress = await deployRuntime(provider, PREVRANDAO_RUNTIME);
    const call = { from: SENDER, to: contractAddress, gas: "0x186a0" };

    // A call runs in the latest block.
    const latestBlock = await provider.send("qrl_getBlockByNumber", [
      "latest",
      false,
    ]);
    assert.notEqual(latestBlock.prevRandao, ZERO_WORD);
    assert.equal(
      await provider.send("qrl_call", [call]),
      latestBlock.prevRandao
    );

    // A transaction runs in the block that mines it.
    const txHash = await provider.send("qrl_sendTransaction", [call]);
    const receipt = await provider.send("qrl_getTransactionReceipt", [txHash]);
    assert.equal(receipt.status, "0x1");
    const minedBlock = await provider.send("qrl_getBlockByNumber", [
      receipt.blockNumber,
      false,
    ]);
    assert.notEqual(minedBlock.prevRandao, latestBlock.prevRandao);
    assert.equal(
      await provider.send("qrl_getStorageAt", [contractAddress, ZERO_WORD]),
      minedBlock.prevRandao
    );
    // go-qrl also takes a short key and pads it to 64 bytes.
    assert.equal(
      await provider.send("qrl_getStorageAt", [contractAddress, "0x0"]),
      minedBlock.prevRandao
    );
  });

  it("answers BLOCKHASH with the hashes of the blocks before the current one", async () => {
    const provider = createLocalProviderWithReverter();
    const contractAddress = await deployRuntime(provider, BLOCKHASH_RUNTIME);
    await provider.send("qrl_mine");
    const blockHashCall = (blockNumber: number) => ({
      from: SENDER,
      to: contractAddress,
      gas: "0x186a0",
      data: `0x${blockNumber.toString(16).padStart(128, "0")}`,
    });
    const hashOfBlock = async (blockNumber: number) =>
      (
        await provider.send("qrl_getBlockByNumber", [
          `0x${blockNumber.toString(16)}`,
          false,
        ])
      ).hash;

    // A call runs in the latest block, block 2, which reaches blocks 0 and 1.
    assert.equal(await provider.send("qrl_blockNumber"), "0x2");
    assert.equal(
      await provider.send("qrl_call", [blockHashCall(0)]),
      await hashOfBlock(0)
    );
    assert.equal(
      await provider.send("qrl_call", [blockHashCall(1)]),
      await hashOfBlock(1)
    );
    assert.equal(
      await provider.send("qrl_call", [blockHashCall(2)]),
      ZERO_WORD
    );
    assert.equal(
      await provider.send("qrl_call", [blockHashCall(3)]),
      ZERO_WORD
    );

    // A transaction that is mined in block 3 reaches block 2 as well.
    const txHash = await provider.send("qrl_sendTransaction", [
      blockHashCall(2),
    ]);
    const receipt = await provider.send("qrl_getTransactionReceipt", [txHash]);
    assert.equal(receipt.status, "0x1");
    assert.equal(receipt.blockNumber, "0x3");
    assert.equal(
      await provider.send("qrl_getStorageAt", [contractAddress, ZERO_WORD]),
      await hashOfBlock(2)
    );
  });

  it("serves the RPC compatibility surface with go-qrl shapes", async () => {
    const provider = createLocalProviderWithReverter();

    assert.equal(await provider.send("net_version"), "1337");
    assert.equal(await provider.send("net_listening"), true);
    assert.equal(await provider.send("net_peerCount"), "0x0");
    assert.equal(
      await provider.send("web3_clientVersion"),
      "QRLLocalProvider/qrljs"
    );
    // keccak-256("") — the well-known empty-input hash, like go-qrl returns.
    assert.equal(
      await provider.send("web3_sha3", ["0x"]),
      "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
    );
    assert.equal(await provider.send("qrl_mining"), false);
    assert.equal(await provider.send("qrl_syncing"), false);
    assert.match(await provider.send("qrl_coinbase"), /^Q[0-9a-fA-F]{128}$/);

    await deployReverter(provider);
    assert.equal(
      await provider.send("qrl_getBlockTransactionCountByNumber", ["latest"]),
      "0x1"
    );
    const block = await provider.send("qrl_getBlockByNumber", [
      "latest",
      false,
    ]);
    // As in go-qrl: a 64-byte RANDAO mix, and the empty trie root for a
    // block without withdrawals.
    assert.match(block.prevRandao, /^0x[0-9a-f]{128}$/);
    assert.equal(block.extraData, "0x");
    assert.equal(
      block.withdrawalsRoot,
      "0xa088c353acbb4ba1d73c451acd04ce0c09dc20b5991305555c66d143aa763dc629084179101f69d2fef68731dd99c81a8357595303d53eace341a141df4cb52e"
    );
    assert.equal(
      await provider.send("qrl_getBlockTransactionCountByHash", [block.hash]),
      "0x1"
    );
    const tx = await provider.send("qrl_getTransactionByBlockHashAndIndex", [
      block.hash,
      "0x0",
    ]);
    assert.equal(tx.from, SENDER);

    // The fields go-qrl gives a block, a transaction and a receipt.
    assert.match(block.size, /^0x[1-9a-f][0-9a-f]*$/);
    assert.deepEqual(block.withdrawals, []);

    assert.isNull(tx.to);
    assert.equal(tx.blockHash, block.hash);
    assert.equal(tx.blockNumber, block.number);
    assert.equal(tx.transactionIndex, "0x0");
    // What it paid for a unit of gas: the base fee of its block and its tip.
    assert.equal(block.baseFeePerGas, "0x145f680b00");
    assert.equal(tx.gasPrice, "0x145f680b01");
    assert.deepEqual(tx.accessList, []);
    assert.equal(tx.extraParams, "0x");
    assert.match(tx.descriptor, /^0x[0-9a-f]{6}$/);
    assert.match(tx.publicKey, /^0x[0-9a-f]{5184}$/);
    assert.match(tx.signature, /^0x[0-9a-f]{9254}$/);

    const receipt = await provider.send("qrl_getTransactionReceipt", [tx.hash]);
    assert.equal(receipt.type, "0x2");
    assert.equal(receipt.effectiveGasPrice, tx.gasPrice);
    assert.isNull(receipt.to);
    assert.match(receipt.contractAddress, /^Q[0-9a-fA-F]{128}$/);
  });

  it("deploys oversized contracts with allowUnlimitedContractSize", async () => {
    const provider = createLocalProviderWithReverter({
      allowUnlimitedContractSize: true,
      // Ten million gas is more in fees than a node lets a transaction pay.
      txFeeCap: 0,
    });

    // Init code returning 24577 zeroed bytes: PUSH3 size, PUSH0, RETURN.
    const size = 24577;
    const init = [
      0x62,
      Math.floor(size / 65536) % 256,
      Math.floor(size / 256) % 256,
      size % 256,
      0x5f,
      0xf3,
    ];
    const data = `0x${init
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("")}`;

    const txHash = await provider.send("qrl_sendTransaction", [
      { from: SENDER, data, gas: "0x989680" },
    ]);
    const receipt = await provider.send("qrl_getTransactionReceipt", [txHash]);
    assert.equal(receipt.status, "0x1");

    const code = await provider.send("qrl_getCode", [
      receipt.contractAddress,
      "latest",
    ]);
    assert.equal((code.length - 2) / 2, size);
  });

  it("submits an offline-signed ML-DSA-87 transaction end to end", async function () {
    this.timeout(60000);
    const seed = `0x010000${"01".repeat(48)}`;
    const { seedToAccount } = require("@theqrl/web3-qrl-accounts");
    const accountsEntry = require.resolve("@theqrl/web3-qrl-accounts");
    const { newMLDSA87WalletFromExtendedSeed } = require(path.join(
      path.dirname(accountsEntry),
      "qrl_wallet.js"
    ));
    const signerAddress = seedToAccount(seed).address;

    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      blockGasLimit: 20000000,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: signerAddress, balance: RICH_BALANCE }],
    });

    // Build and sign the transaction fully offline with qrljs + the ML-DSA
    // wallet — the same flow an external signer uses.
    const txQrl = require(path.join(
      QRLJS_MONOREPO_PATH,
      "packages",
      "tx",
      "dist",
      "cjs",
      "index.js"
    )).qrl;
    const wallet = newMLDSA87WalletFromExtendedSeed(
      Uint8Array.from(Buffer.from(seed.slice(2), "hex"))
    );
    // The signer embeds ITS OWN descriptor (encoded in the extended seed);
    // verification and sender derivation read it back from the payload.
    const descriptor = wallet.descriptor.toBytes();
    const unsigned = new txQrl.DynamicFeeTransaction({
      chainId: (global as any).BigInt(1337),
      nonce: (global as any).BigInt(0),
      gasTipCap: (global as any).BigInt(1),
      gasFeeCap: (global as any).BigInt("200000000001"),
      gasLimit: (global as any).BigInt(21000),
      to: RECEIVER,
      value: (global as any).BigInt(7),
      data: new Uint8Array(0),
      descriptor,
      extraParams: new Uint8Array(),
    });
    const signed = new txQrl.DynamicFeeTransaction({
      chainId: (global as any).BigInt(1337),
      nonce: (global as any).BigInt(0),
      gasTipCap: (global as any).BigInt(1),
      gasFeeCap: (global as any).BigInt("200000000001"),
      gasLimit: (global as any).BigInt(21000),
      to: RECEIVER,
      value: (global as any).BigInt(7),
      data: new Uint8Array(0),
      descriptor,
      extraParams: new Uint8Array(),
      signature: wallet.sign(unsigned.getMessageToSign()),
      publicKey: wallet.getPK(),
    });
    const raw = `0x${Buffer.from(signed.serialize()).toString("hex")}`;

    const txHash = await provider.send("qrl_sendRawTransaction", [raw]);
    const receipt = await provider.send("qrl_getTransactionReceipt", [txHash]);
    assert.equal(receipt.status, "0x1");
    assert.equal(receipt.from.toLowerCase(), signerAddress.toLowerCase());
    assert.equal(await provider.send("qrl_getBalance", [RECEIVER]), "0x7");

    // The transaction is given back with the signature it was sent with.
    const toRpcData = (value: Uint8Array) =>
      `0x${Buffer.from(value).toString("hex")}`;
    const sent = await provider.send("qrl_getTransactionByHash", [txHash]);
    assert.equal(sent.signature, toRpcData(signed.signature));
    assert.equal(sent.publicKey, toRpcData(wallet.getPK()));
    assert.equal(sent.descriptor, toRpcData(descriptor));
    assert.equal(sent.extraParams, "0x");
    assert.equal(sent.to.toLowerCase(), RECEIVER.toString().toLowerCase());
    assert.equal(receipt.type, "0x2");

    // And so are its bytes, the ones it was sent as.
    assert.equal(
      await provider.send("qrl_getRawTransactionByHash", [txHash]),
      raw
    );
    assert.equal(
      await provider.send("qrl_getRawTransactionByBlockNumberAndIndex", [
        receipt.blockNumber,
        "0x0",
      ]),
      raw
    );
    assert.equal(
      await provider.send("qrl_getRawTransactionByBlockHashAndIndex", [
        receipt.blockHash,
        "0x0",
      ]),
      raw
    );
    // As from go-qrl: no bytes where there is no such transaction.
    const NO_HASH = `0x${"ab".repeat(64)}`;
    for (const [method, params] of [
      ["qrl_getRawTransactionByHash", [NO_HASH]],
      ["qrl_getRawTransactionByBlockNumberAndIndex", ["latest", "0x1"]],
      ["qrl_getRawTransactionByBlockNumberAndIndex", ["0x99", "0x0"]],
      ["qrl_getRawTransactionByBlockHashAndIndex", [receipt.blockHash, "0x1"]],
      ["qrl_getRawTransactionByBlockHashAndIndex", [NO_HASH, "0x0"]],
    ] as Array<[string, any[]]>) {
      assert.equal(await provider.send(method, params), "0x");
    }
    assert.isNull(receipt.contractAddress);

    // Tampered signature must be rejected.
    const tampered = new txQrl.DynamicFeeTransaction({
      chainId: (global as any).BigInt(1337),
      nonce: (global as any).BigInt(1),
      gasTipCap: (global as any).BigInt(1),
      gasFeeCap: (global as any).BigInt("200000000001"),
      gasLimit: (global as any).BigInt(21000),
      to: RECEIVER,
      value: (global as any).BigInt(7),
      data: new Uint8Array(0),
      descriptor,
      extraParams: new Uint8Array(),
      signature: wallet.sign(unsigned.getMessageToSign()),
      publicKey: wallet.getPK(),
    });
    const rawTampered = `0x${Buffer.from(tampered.serialize()).toString(
      "hex"
    )}`;
    try {
      await provider.send("qrl_sendRawTransaction", [rawTampered]);
      assert.fail("tampered raw transaction should be rejected");
    } catch (error) {
      assert.equal(
        (error as any).message,
        "invalid sender: invalid ML-DSA-87 signature: verification failed"
      );
      assert.equal((error as any).code, -32000);
    }

    // And so must one that is signed for another chain.
    const elsewhere = {
      chainId: (global as any).BigInt(5),
      nonce: (global as any).BigInt(1),
      gasTipCap: (global as any).BigInt(1),
      gasFeeCap: (global as any).BigInt("200000000001"),
      gasLimit: (global as any).BigInt(21000),
      to: RECEIVER,
      value: (global as any).BigInt(7),
      data: new Uint8Array(0),
      descriptor,
      extraParams: new Uint8Array(),
    };
    const signedElsewhere = new txQrl.DynamicFeeTransaction({
      ...elsewhere,
      signature: wallet.sign(
        new txQrl.DynamicFeeTransaction(elsewhere).getMessageToSign()
      ),
      publicKey: wallet.getPK(),
    });
    try {
      await provider.send("qrl_sendRawTransaction", [
        `0x${Buffer.from(signedElsewhere.serialize()).toString("hex")}`,
      ]);
      assert.fail("a raw transaction of another chain should be rejected");
    } catch (error) {
      assert.equal(
        (error as any).message,
        "invalid sender: invalid chain id for signer: have 5 want 1337"
      );
    }

    // As a go-qrl node does, who signed a transaction is looked at after
    // what can be told of it without knowing: one that is badly signed and
    // has something else wrong is refused for the other thing.
    const refusalOf = async (fields: Record<string, any>) => {
      const transaction = new txQrl.DynamicFeeTransaction({
        ...elsewhere,
        ...fields,
        signature: wallet.sign(
          new txQrl.DynamicFeeTransaction({
            ...elsewhere,
            ...fields,
          }).getMessageToSign()
        ),
        publicKey: wallet.getPK(),
      });
      const bytes: Uint8Array = transaction.serialize();
      try {
        await provider.send("qrl_sendRawTransaction", [
          `0x${Buffer.from(bytes).toString("hex")}`,
        ]);
      } catch (error) {
        return [(error as any).message, bytes.length];
      }
      assert.fail("the raw transaction should be rejected");
    };
    assert.equal(
      (await refusalOf({ gasLimit: (global as any).BigInt(1) }))[0],
      "intrinsic gas too low: gas 1, minimum needed 21000"
    );
    assert.equal(
      (await refusalOf({ gasTipCap: (global as any).BigInt(0) }))[0],
      "transaction underpriced: gas tip cap 0, minimum needed 1"
    );
    assert.equal(
      (
        await refusalOf({
          to: undefined,
          data: new Uint8Array(49153),
          gasLimit: (global as any).BigInt(1),
        })
      )[0],
      "max initcode size exceeded: code size 49153, limit 49152"
    );
    const [tooLarge, size] = await refusalOf({
      data: new Uint8Array(131072),
      gasLimit: (global as any).BigInt(1),
    });
    assert.isAbove(size, 131072);
    assert.equal(
      tooLarge,
      `oversized data: transaction size ${size}, limit 131072`
    );

    // The one that was mined cannot be sent again.
    try {
      await provider.send("qrl_sendRawTransaction", [raw]);
      assert.fail("a mined raw transaction should be rejected");
    } catch (error) {
      assert.equal(
        (error as any).message,
        "nonce too low: next nonce 1, tx nonce 0"
      );
    }
  });

  it("signs transactions as a go-qrl node does", async function () {
    this.timeout(120000);
    const seed = `0x010000${"05".repeat(48)}`;
    const { seedToAccount } = require("@theqrl/web3-qrl-accounts");
    const from: string = seedToAccount(seed).address;
    const NOBODY = `Q${"09".repeat(64)}`;
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [
        { address: from, balance: RICH_BALANCE, seed },
        // An account the network has no seed of.
        { address: SENDER, balance: RICH_BALANCE },
      ],
    });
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
    const size = (data: string) => (data.length - 2) / 2;
    const hash = (data: string) =>
      `0x${keccak_512(Buffer.from(data.slice(2), "hex"))}`;

    const full = {
      from,
      to: RECEIVER,
      value: "0x7",
      gas: "0x5208",
      maxFeePerGas: "0x2e90edd001",
      maxPriorityFeePerGas: "0x1",
      nonce: "0x0",
    };
    const signed = await ask("qrl_signTransaction", full);
    assert.deepEqual(Object.keys(signed), ["raw", "tx"]);
    // The fields of the transaction, in the order go-qrl writes them.
    assert.deepEqual(Object.keys(signed.tx), [
      "type",
      "chainId",
      "nonce",
      "to",
      "gas",
      "maxPriorityFeePerGas",
      "maxFeePerGas",
      "value",
      "input",
      "accessList",
      "descriptor",
      "extraParams",
      "signature",
      "publicKey",
      "hash",
    ]);
    assert.equal(size(signed.raw), 7317);
    assert.equal(signed.tx.descriptor, "0x010000");
    assert.equal(size(signed.tx.signature), 4627);
    assert.equal(size(signed.tx.publicKey), 2592);
    assert.notMatch(signed.tx.signature, /^0x0+$/);
    assert.equal(signed.tx.nonce, "0x0");
    assert.equal(signed.tx.hash, hash(signed.raw));
    // As go-qrl signs, two signatures of one transaction differ.
    assert.notEqual((await ask("qrl_signTransaction", full)).raw, signed.raw);

    // What go-qrl wants named, and what it refuses, in its words.
    for (const [request, message] of [
      [{ ...full, gas: undefined }, "gas not specified"],
      [
        { ...full, maxFeePerGas: undefined, maxPriorityFeePerGas: undefined },
        "missing maxFeePerGas/maxPriorityFeePerGas",
      ],
      [
        { ...full, maxPriorityFeePerGas: undefined },
        "missing maxFeePerGas/maxPriorityFeePerGas",
      ],
      [{ ...full, nonce: undefined }, "nonce not specified"],
      [{ ...full, from: NOBODY }, "unknown account"],
      [{ ...full, from: undefined }, "unknown account"],
      [
        { ...full, data: "0x01", input: "0x02" },
        `both "data" and "input" are set and not equal. Please use "input" to pass transaction call data`,
      ],
      [
        { ...full, to: undefined },
        "contract creation without any data provided",
      ],
      [
        { ...full, chainId: "0x1" },
        "chainId does not match node's (have=1, want=1337)",
      ],
      [
        { ...full, gas: "0x989680", maxFeePerGas: "0x174876e8000" },
        "tx fee (16.00 quanta) exceeds the configured cap (1.00 quanta)",
      ],
      [
        { ...full, maxFeePerGas: "0x1", maxPriorityFeePerGas: "0x2" },
        "maxFeePerGas (0x1) < maxPriorityFeePerGas (0x2)",
      ],
      // An account of the network that it was given no seed of.
      [
        { ...full, from: SENDER },
        `account ${SENDER} was given no seed to sign with`,
      ],
    ] as Array<[any, string]>) {
      const error = await refusal("qrl_signTransaction", request);
      assert.equal(error.message, message);
      assert.equal(error.code, -32000);
    }
    const unasked = await refusal("qrl_signTransaction");
    assert.equal(unasked.message, "missing value for required argument 0");
    assert.equal(unasked.code, -32602);

    // Nothing is checked of what is only signed: not the nonce, not the gas,
    // not what the sender has.
    assert.equal(
      (await ask("qrl_signTransaction", { ...full, nonce: "0x99" })).tx.nonce,
      "0x99"
    );
    assert.equal(
      (await ask("qrl_signTransaction", { ...full, gas: "0x0" })).tx.gas,
      "0x0"
    );
    const MUCH = "0xffffffffffffffffffffffffffffffffffff";
    assert.equal(
      (await ask("qrl_signTransaction", { ...full, value: MUCH })).tx.value,
      MUCH
    );
    const creation = await ask("qrl_signTransaction", {
      ...full,
      to: undefined,
      data: "0x6001600155",
      gas: "0x30d40",
    });
    assert.isNull(creation.tx.to);
    assert.equal(creation.tx.input, "0x6001600155");

    // What was signed is sent as any signed transaction is.
    assert.equal(
      await ask("qrl_sendRawTransaction", signed.raw),
      signed.tx.hash
    );
    const receipt = await ask("qrl_getTransactionReceipt", signed.tx.hash);
    assert.equal(receipt.status, "0x1");
    assert.equal(receipt.from, from);
    const mined = await ask("qrl_getTransactionByHash", signed.tx.hash);
    assert.equal(mined.from, from);
    assert.equal(mined.signature, signed.tx.signature);
    assert.equal(mined.publicKey, signed.tx.publicKey);
    assert.equal(await ask("qrl_getBalance", RECEIVER, "latest"), "0x7");

    // What the network sends for an account it has the seed of is signed
    // with it, as go-qrl signs what it sends for an account of its own.
    const sentHash = await ask("qrl_sendTransaction", {
      from,
      to: RECEIVER,
      value: "0x1",
      gas: "0x5208",
    });
    const sent = await ask("qrl_getTransactionByHash", sentHash);
    assert.equal(sent.from, from);
    assert.equal(sent.descriptor, "0x010000");
    assert.equal(size(sent.signature), 4627);
    assert.notMatch(sent.signature, /^0x0+$/);
    assert.equal(sent.publicKey, signed.tx.publicKey);
    assert.equal((await ask("qrl_getTransactionReceipt", sentHash)).from, from);
    // Its bytes are those of a signed transaction: sent again, they are
    // refused for their nonce and for nothing else.
    const sentBytes = await ask("qrl_getRawTransactionByHash", sentHash);
    assert.equal(hash(sentBytes), sentHash);
    assert.equal(
      (await refusal("qrl_sendRawTransaction", sentBytes)).message,
      "nonce too low: next nonce 2, tx nonce 1"
    );

    // An account without a seed sends what it sends as it is.
    const plain = await ask(
      "qrl_getTransactionByHash",
      await ask("qrl_sendTransaction", {
        from: SENDER,
        to: RECEIVER,
        value: "0x1",
        gas: "0x5208",
      })
    );
    assert.equal(plain.from, SENDER);
    assert.equal(plain.descriptor, "0x000000");
    assert.match(plain.signature, /^0x0+$/);
    assert.equal(await ask("qrl_getBalance", RECEIVER, "latest"), "0x9");
  });

  it("refuses to send for an account whose seed is of another", async function () {
    this.timeout(60000);
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [
        {
          address: SENDER,
          balance: RICH_BALANCE,
          seed: `0x010000${"06".repeat(48)}`,
        },
      ],
    });
    const request = { from: SENDER, to: RECEIVER, value: "0x1", gas: "0x5208" };

    await expectKorythosErrorAsync(
      () => provider.send("qrl_sendTransaction", [request]),
      ERRORS.NETWORK.NOT_LOCAL_ACCOUNT
    );
    await expectKorythosErrorAsync(
      () =>
        provider.send("qrl_signTransaction", [
          {
            ...request,
            maxFeePerGas: "0x2e90edd001",
            maxPriorityFeePerGas: "0x1",
            nonce: "0x0",
          },
        ]),
      ERRORS.NETWORK.NOT_LOCAL_ACCOUNT
    );
    // Nothing was sent.
    assert.equal(await provider.send("qrl_blockNumber"), "0x0");
    assert.equal(
      await provider.send("qrl_getBalance", [RECEIVER, "latest"]),
      "0x0"
    );
  });

  it("signs messages with qrl_sign for seeded local accounts", async function () {
    this.timeout(60000);
    const seed = `0x010000${"03".repeat(48)}`;
    const { seedToAccount } = require("@theqrl/web3-qrl-accounts");
    const account = seedToAccount(seed);

    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [
        { address: account.address, balance: "1000", seed },
        { address: SENDER, balance: "1000" },
      ],
    });

    const data = "0xdeadbeef";
    const signature = await provider.send("qrl_sign", [account.address, data]);
    // ML-DSA-87 signing is randomized: two signatures of one message differ,
    // so the signature is verified against the message hash instead.
    const expected = account.sign(data);
    assert.lengthOf(signature, expected.signature.length);

    const accountsEntry = require.resolve("@theqrl/web3-qrl-accounts");
    const {
      newMLDSA87WalletFromExtendedSeed,
      verifyMLDSA87Signature,
    } = require(path.join(path.dirname(accountsEntry), "qrl_wallet.js"));
    const wallet = newMLDSA87WalletFromExtendedSeed(
      Uint8Array.from(Buffer.from(seed.slice(2), "hex"))
    );
    assert.isTrue(
      verifyMLDSA87Signature(
        Uint8Array.from(Buffer.from(signature.slice(2), "hex")),
        Uint8Array.from(Buffer.from(expected.messageHash.slice(2), "hex")),
        wallet.getPK(),
        wallet.getDescriptor()
      )
    );

    // Accounts without a seed cannot sign.
    await expectKorythosErrorAsync(
      () => provider.send("qrl_sign", [SENDER, "0xdeadbeef"]),
      ERRORS.NETWORK.NOT_LOCAL_ACCOUNT
    );
  });

  it("validates qrl_sign data and seed/address consistency", async () => {
    const seed = `0x010000${"04".repeat(48)}`;
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: "1000", seed }],
    });

    await expectKorythosErrorAsync(
      () => provider.send("qrl_sign", [SENDER, "0x1"]),
      ERRORS.NETWORK.INVALID_HEX_DATA
    );
    await expectKorythosErrorAsync(
      () => provider.send("qrl_sign", ["0x1234", "0x00"]),
      ERRORS.NETWORK.INVALID_QRL_ADDRESS
    );
    await expectKorythosErrorAsync(
      () => provider.send("qrl_sign", [SENDER, "0x00"]),
      ERRORS.NETWORK.NOT_LOCAL_ACCOUNT
    );
  });

  it("exposes filters and the pending pool through the wrapper", async () => {
    const provider = createLocalProvider();

    const filterId = await provider.send("qrl_newBlockFilter");
    await provider.send("qrl_mine");
    const changes = await provider.send("qrl_getFilterChanges", [filterId]);
    assert.lengthOf(changes, 1);
    assert.isTrue(await provider.send("qrl_uninstallFilter", [filterId]));

    assert.deepEqual(await provider.send("qrl_pendingTransactions"), []);
  });

  it("forwards node subscription events through the provider", async () => {
    const provider = createLocalProvider();
    const notifications: any[] = [];
    provider.on("notification", (notification) => {
      notifications.push(notification);
    });

    const subscriptionId = await provider.send("qrl_subscribe", ["newHeads"]);
    assert.equal(subscriptionId, "0x1");

    await provider.send("qrl_mine");
    assert.lengthOf(notifications, 1);
    assert.equal(notifications[0].subscription, subscriptionId);
    assert.equal(notifications[0].result.number, "0x1");

    assert.isTrue(await provider.send("qrl_unsubscribe", [subscriptionId]));
    await provider.send("qrl_mine");
    assert.lengthOf(notifications, 1);
  });

  it("applies initialDate to the genesis block and supports time controls", async () => {
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      initialDate: "2026-01-01T00:00:00Z",
      accounts: [{ address: SENDER, balance: "1000" }],
    });
    const genesisTimestamp = 1767225600;

    const genesis = await provider.send("qrl_getBlockByNumber", [
      "latest",
      false,
    ]);
    assert.equal(parseInt(genesis.timestamp, 16), genesisTimestamp);

    // Deliberate upstream-parity exception: decimal string, NOT a 0x quantity.
    const total = await provider.send("qrl_increaseTime", [3600]);
    assert.strictEqual(total, "3600");

    await provider.send("qrl_mine", []);
    const shifted = await provider.send("qrl_getBlockByNumber", [
      "latest",
      false,
    ]);
    assert.equal(parseInt(shifted.timestamp, 16), genesisTimestamp + 3601);

    const next = await provider.send("qrl_setNextBlockTimestamp", [
      genesisTimestamp + 10000,
    ]);
    assert.strictEqual(next, `${genesisTimestamp + 10000}`);

    await provider.send("qrl_mine", []);
    const overridden = await provider.send("qrl_getBlockByNumber", [
      "latest",
      false,
    ]);
    assert.equal(parseInt(overridden.timestamp, 16), genesisTimestamp + 10000);
  });

  it("keeps the time of the clock without an initialDate, as a go-qrl node does", async () => {
    const before = Math.floor(Date.now() / 1000);
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: "1000" }],
    });

    const genesis = await provider.send("qrl_getBlockByNumber", [
      "latest",
      false,
    ]);
    await provider.send("qrl_mine", []);
    const mined = await provider.send("qrl_getBlockByNumber", [
      "latest",
      false,
    ]);
    const after = Math.floor(Date.now() / 1000);

    const genesisTimestamp = parseInt(genesis.timestamp, 16);
    const minedTimestamp = parseInt(mined.timestamp, 16);
    assert.isAtLeast(genesisTimestamp, before);
    assert.isAtMost(genesisTimestamp, after);
    assert.isAbove(minedTimestamp, genesisTimestamp);
    // One second after the parent block at most, where the clock is behind.
    assert.isAtMost(minedTimestamp, after + 1);

    // A time increase is added to the time of the clock.
    await provider.send("qrl_increaseTime", [3600]);
    await provider.send("qrl_mine", []);
    const shifted = await provider.send("qrl_getBlockByNumber", [
      "latest",
      false,
    ]);
    assert.isAtLeast(parseInt(shifted.timestamp, 16), minedTimestamp + 3601);
    assert.isAtMost(
      parseInt(shifted.timestamp, 16),
      Math.floor(Date.now() / 1000) + 3602
    );
  });

  it("fails with a Korythos error for an invalid initialDate", async function () {
    if (!hasQrlJsMonorepoDist()) {
      this.skip();
      return;
    }

    const provider = new KorythosQrvmProvider({
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      initialDate: "not-a-date",
    });
    await expectKorythosErrorAsync(
      () => provider.send("qrl_chainId"),
      ERRORS.NETWORK.INVALID_INITIAL_DATE
    );
  });

  it("uses an explicit qrljs-monorepo path from the network config", async () => {
    const provider = new KorythosQrvmProvider({
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      chainId: 1337,
      accounts: [{ address: SENDER, balance: "1000" }],
    });

    assert.equal(
      await provider.send("qrl_getBalance", [SENDER, "latest"]),
      "0x3e8"
    );
  });

  it("fails with a Korythos error when qrljs-monorepo cannot be loaded", async () => {
    const missingQrlJsMonorepoPath = path.resolve("missing-qrljs-monorepo");
    const provider = new KorythosQrvmProvider({
      qrlJsMonorepoPath: missingQrlJsMonorepoPath,
    });
    await expectKorythosErrorAsync(
      () => provider.send("qrl_chainId"),
      ERRORS.NETWORK.QRLJS_MONOREPO_UNAVAILABLE,
      missingQrlJsMonorepoPath
    );
  });

  it("without an override uses the bundled runtime or explains how to configure one", async function () {
    const previousQrlJsMonorepoPath = process.env.QRLJS_MONOREPO_PATH;
    delete process.env.QRLJS_MONOREPO_PATH;

    const bundlePresent = fsExtra.pathExistsSync(
      path.join(
        __dirname,
        "..",
        "..",
        "..",
        "..",
        "qrljs-runtime",
        "runtime.cjs"
      )
    );

    try {
      if (bundlePresent) {
        // With a bundled runtime present, no override is required at all.
        const provider = new KorythosQrvmProvider({});
        assert.instanceOf(provider, KorythosQrvmProvider);
        await provider.send("qrl_chainId");
        return;
      }

      const unavailableProvider = new KorythosQrvmProvider({});
      await expectKorythosErrorAsync(
        () => unavailableProvider.send("qrl_chainId"),
        ERRORS.NETWORK.QRLJS_MONOREPO_UNAVAILABLE,
        /QRLJS_MONOREPO_PATH/s
      );
    } finally {
      if (previousQrlJsMonorepoPath === undefined) {
        delete process.env.QRLJS_MONOREPO_PATH;
      } else {
        process.env.QRLJS_MONOREPO_PATH = previousQrlJsMonorepoPath;
      }
    }
  });

  it("can be created through the standard provider factory", async () => {
    const provider = createProvider("korythosqrvm", {
      chainId: 1,
      from: SENDER,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    });

    // Neither gas nor a fee is given: Korythos estimates the one and gives
    // the other as a go-qrl node does, from the tip the network suggests and
    // the base fee of its latest block.
    const txHash = await provider.send("qrl_sendTransaction", [
      {
        to: RECEIVER,
        value: "0x1",
      },
    ]);

    assert.match(txHash, /^0x[0-9a-f]{128}$/i);
    assert.equal(await provider.send("qrl_blockNumber"), "0x1");
    const sent = await provider.send("qrl_getTransactionByHash", [txHash]);
    assert.equal(sent.gas, "0x5208");
    assert.equal(sent.maxPriorityFeePerGas, "0x1");
    // 1 planck over twice the 100 Shor of the genesis block.
    assert.equal(sent.maxFeePerGas, "0x2e90edd001");
    const receipt = await provider.send("qrl_getTransactionReceipt", [txHash]);
    assert.equal(receipt.status, "0x1");
    // It pays the base fee of its block and the tip, not all it offered.
    assert.equal(receipt.effectiveGasPrice, "0x145f680b01");
    assert.equal(await provider.send("qrl_getBalance", [RECEIVER]), "0x1");
  });

  it("keeps up with a base fee that rises with every block", async () => {
    // A block holds one transfer, so every block is full and raises the base
    // fee by an eighth.
    const provider = createProvider("korythosqrvm", {
      chainId: 1,
      from: SENDER,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      blockGasLimit: 21000,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    });
    const big = (value: string): bigint => (global as any).BigInt(value);

    let previousBaseFee = big("0");
    for (let i = 0; i < 12; i++) {
      const txHash = await provider.send("qrl_sendTransaction", [
        { to: RECEIVER, value: "0x1" },
      ]);
      const receipt = await provider.send("qrl_getTransactionReceipt", [
        txHash,
      ]);
      const block = await provider.send("qrl_getBlockByHash", [
        receipt.blockHash,
        false,
      ]);

      assert.equal(receipt.status, "0x1");
      const baseFee = big(block.baseFeePerGas);
      // tslint:disable-next-line:strict-comparisons
      assert.isTrue(i < 2 || baseFee > previousBaseFee);
      // tslint:disable-next-line:strict-comparisons
      assert.isTrue(big(receipt.effectiveGasPrice) === baseFee + big("1"));
      previousBaseFee = baseFee;
    }
  });
});
