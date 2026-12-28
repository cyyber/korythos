import EventEmitter from "events";
import { keccak_512 } from "js-sha3";
import { promisify } from "util";

import { toQrlChecksumAddress } from "../../qrl/address";
import { createQrlConsoleLogTraceListener } from "../stack-traces/consoleLogger";

import { Block, Blockchain } from "./blockchain";
import { InvalidArgumentsError, InvalidInputError } from "./errors";
import {
  collectMatchingLogs,
  maxBigInt,
  numberOfBlockTag,
  QRL_FILTER_DEADLINE_MS,
  QRLInstalledFilter,
  QRLLogFilter,
  QRLSubscription,
  refuseInstalledRange,
  resolveInstalledFilterMinimum,
  resolveLogFilterBlock,
} from "./filter";
import {
  bufferToRpcData,
  getRpcDebugTrace,
  getRpcLog,
  getRpcTransaction,
  numberToRpcQuantity,
  RpcLogOutput,
} from "./output";
import { AccountOverride, BlockOverrides } from "./overrides";
import { AccountProof, getAccountProof, readState, StateView } from "./proof";
import { createStructLogCollector, StructLogConfig } from "./struct-logs";
import { createTracer, tracerOf, TracerOptions } from "./tracers";

export interface QrlNodeRuntime {
  blockQrl: {
    Block: new (data?: any) => Block;
    genTransactionsRoot: (transactions: readonly any[]) => Promise<Uint8Array>;
    genReceiptsRoot: (receipts: readonly any[]) => Promise<Uint8Array>;
  };
  qrvmQrl: {
    QRVM: new (options?: any) => any;
    precompileAddresses?: () => Array<{ toBytes: () => Uint8Array }>;
    isPrecompile?: (address: any) => boolean;
  };
  stateQrl: {
    StateManager: new (options?: any) => any;
    validateGenesisSupply?: (genesis: Record<string, any>) => void;
  };
  txQrl?: {
    DynamicFeeTransaction: new (data?: any) => any;
  };
  /** What tells the addresses of contracts, which the tracers ask. */
  utilQrl?: {
    Address: { fromBytes: (bytes: Uint8Array) => any };
    createContractAddress: (sender: any, nonce: bigint) => any;
    createContractAddress2: (
      sender: any,
      salt: Uint8Array,
      initCodeHash: Uint8Array
    ) => any;
  };
  vmQrl: {
    VM: new (options?: any) => any;
    createReceiptFromRunTxResult: (options: any) => any;
    createFrameCollector?: (
      root: QrlTraceFrame
    ) => {
      listener: any;
      readonly lastError?: Error;
    };
    opcodeName?: (opcode: number) => string;
  };
}

export interface KorythosNodeOptions {
  genesis?: Record<string, any>;
  genesisHeader?: Record<string, any>;
  context?: Record<string, any>;
  accounts?: LocalAccount[];
  automine?: boolean;
  rawTransactionSigner?: QrlNodeSigner;
  allowUnlimitedContractSize?: boolean;
  consoleLogListener?: (input: any) => void;
  filterNow?: () => number;
  /**
   * The time in seconds, for the blocks to keep as a go-qrl node keeps it.
   * Without a clock every block is one second after its parent.
   */
  clock?: () => bigint;
}

export interface QrlNodeSigner {
  chainId: bigint;
  hash: (transaction: any) => Uint8Array;
  verify: (transaction: any) => boolean | Promise<boolean>;
  sender: (transaction: any) => any | Promise<any>;
}

export interface LocalAccount {
  address: any;
  balance?: bigint | string;
  nonce?: bigint | number;
}

export interface RunCallOptions {
  usePendingState?: boolean;
  /** An older block, to run the call in it, on the state it left. */
  block?: Block;
  /** What the call is to find in accounts in place of what the state has. */
  stateOverrides?: AccountOverride[];
  /** What the call is told of its block in place of what the block has. */
  blockOverrides?: BlockOverrides;
  traceListener?: any;
  /**
   * The listener of a run that needs the state the run is made on, or what
   * the run is told of its block.
   */
  traceListenerOf?: (stateManager: any, context: any) => any;
  /** Called when the call has run, on the state it left: before it is undone. */
  ran?: (result: RunCallResult, stateManager: any) => Promise<void>;
  emitConsoleLogs?: boolean;
}

export interface RunCallResult {
  returnValue: Uint8Array;
  /** All the gas the call used, with the gas it takes to start one. */
  gasUsed: bigint;
  /** Why the execution failed, if it did. */
  exceptionError?: Error;
  createdAddress?: any;
}

export interface RunTransactionResult {
  transaction: any;
  runTxResult: any;
  receipt?: any;
  block?: Block;
}

export interface RunTransactionInNewBlockResult {
  transaction: any;
  runTxResult: any;
  receipt: any;
  block: Block;
}

export interface IndexedQrlTransaction {
  transaction: any;
  sender: any;
}

export interface MineBlockOptions {
  timestamp?: bigint;
  gasLimit?: bigint;
  baseFee?: bigint;
  coinbase?: any;
}

export interface EstimateGasOptions {
  usePendingState?: boolean;
  /** An older block, to estimate in it, on the state it left. */
  block?: Block;
  /** What the runs are to find in accounts in place of what the state has. */
  stateOverrides?: AccountOverride[];
}

export interface EstimateGasResult {
  estimation: bigint;
  runTxResult?: any;
  error?: Error;
}

/**
 * How a run is traced: with the tracer that is named, or else by its steps.
 */
export interface QrlTraceConfig extends StructLogConfig, TracerOptions {}

export interface QrlTransactionReplayResult {
  gasUsed: bigint;
  gasLimit: bigint;
  returnValue: Uint8Array;
  failed: boolean;
  errorMessage?: string;
  /** The contract the transaction made, if it made one. */
  createdAddress?: any;
}

/** A transaction that is replayed, and where it is. */
export interface QrlReplayedTransaction {
  transaction: any;
  sender: any;
  block: Block;
  index: number;
}

// A trace of one transaction: what listens to its run, and what it answers
// once the transaction has run, on the state it left.
interface QrlTrace {
  listener: any;
  result: (outcome: QrlTransactionReplayResult) => Promise<any>;
}

export interface QrlTraceFrame {
  kind: "call" | "staticcall" | "delegatecall" | "create" | "create2";
  depth: number;
  from?: any;
  target?: any;
  createdAddress?: any;
  precompile?: any;
  input: Uint8Array;
  value: bigint;
  gasLimit: bigint;
  code?: Uint8Array;
  returnValue?: Uint8Array;
  gasUsed?: bigint;
  errorMessage?: string;
  traceError?: string;
  lastPc?: number;
  steps: Array<{ pc: number } | QrlTraceFrame>;
  children: QrlTraceFrame[];
}

// BLOCKHASH answers for the 256 blocks before the one it runs in.
const BLOCK_HASH_WINDOW = 256;

interface QrlBlockEnvironment {
  prevRandao: bigint;
  blockHashes: Map<bigint, Uint8Array>;
}

interface GasEstimationExecutionContext {
  sender: any;
  stateManager: any;
  vm: any;
  context: Record<string, any>;
}

interface PendingQrlTransaction {
  transaction: any;
  transactionHash: Uint8Array;
  sender: any;
  runTxResult: any;
}

interface NodeSnapshot {
  id: bigint;
  latestBlock: Block;
  stateManager: any;
  pendingStateManager?: any;
  pendingTransactions: PendingQrlTransaction[];
  pendingBlockTimestamp?: bigint;
  pendingTimeIncrease: bigint;
  totalTimeIncrement: bigint;
  nextBlockTimestamp?: bigint;
  transactionsByHash: Map<string, IndexedQrlTransaction>;
  receiptsByTransactionHash: Map<string, any>;
  transactionHashToBlockHash: Map<string, Uint8Array>;
  stateBeforeByBlock: Map<string, any>;
}

// tslint:disable only-korythos-error

function checkLegacyGenesisSupply(genesis: Record<string, any>): void {
  const big = (global as any).BigInt;
  const balances = new Map<string, bigint>();
  for (const [address, account] of Object.entries(genesis)) {
    const balance = big(account.balance ?? 0);
    if (balance < big(0)) {
      throw new InvalidInputError("Negative genesis balance");
    }
    balances.set(address.toLowerCase(), balance);
  }

  let total = big(0);
  for (const balance of balances.values()) {
    total += balance;
  }
  if (total > big("105000000000000000000000000")) {
    throw new InvalidInputError("genesis allocation exceeds 105000000 quanta");
  }
}

export class KorythosNode extends EventEmitter {
  public static async create(
    runtime: QrlNodeRuntime,
    options: KorythosNodeOptions = {}
  ): Promise<KorythosNode> {
    const localAccounts = options.accounts ?? [];
    const genesis: Record<string, any> = { ...options.genesis };
    for (const account of localAccounts) {
      genesis[account.address.toString()] = {
        balance: account.balance,
        nonce: account.nonce,
      };
    }

    // Newer state managers check the final allocation during construction.
    // Also enforce the limit when running with the 1.0.1 packages.
    if (runtime.stateQrl.validateGenesisSupply === undefined) {
      checkLegacyGenesisSupply(genesis);
    }
    const stateManager = new runtime.stateQrl.StateManager({
      genesis,
    });
    const qrvm = new runtime.qrvmQrl.QRVM({
      stateManager,
      allowUnlimitedContractSize: options.allowUnlimitedContractSize,
      traceListener: createQrlConsoleLogTraceListener(
        options.consoleLogListener
      ),
    });
    const vm = new runtime.vmQrl.VM({
      stateManager,
      qrvm,
      context: options.context,
    });
    const blockchain = new Blockchain();
    const genesisBlock = new runtime.blockQrl.Block({
      header: {
        ...options.genesisHeader,
        number: (global as any).BigInt(0),
        stateRoot: await stateManager.getStateRoot(),
      },
    });

    await new Promise((resolve, reject) => {
      blockchain.putBlock(genesisBlock, (error) => {
        if (error !== null) {
          reject(error);
        } else {
          resolve();
        }
      });
    });

    return new KorythosNode(
      runtime,
      vm,
      blockchain,
      localAccounts,
      options.rawTransactionSigner,
      options.context,
      options.automine ?? true,
      options.consoleLogListener,
      options.allowUnlimitedContractSize,
      options.filterNow,
      options.clock
    );
  }

  private readonly _localAccounts: Map<string, any> = new Map();
  private readonly _transactionsByHash: Map<
    string,
    IndexedQrlTransaction
  > = new Map();
  private readonly _receiptsByTransactionHash: Map<string, any> = new Map();
  private readonly _transactionHashToBlockHash: Map<
    string,
    Uint8Array
  > = new Map();
  private readonly _stateBeforeByBlock: Map<string, any> = new Map();
  private _pendingTimeIncrease: bigint = (global as any).BigInt(0);
  private _totalTimeIncrement: bigint = (global as any).BigInt(0);
  private _nextBlockTimestamp?: bigint;
  private _pendingStateManager?: any;
  private _pendingVm?: any;
  private _pendingBlockTimestamp?: bigint;
  private readonly _pendingTransactions: PendingQrlTransaction[] = [];
  private _nextSnapshotId: bigint = (global as any).BigInt(1);
  private readonly _snapshots: NodeSnapshot[] = [];
  private _nextFilterId: bigint = (global as any).BigInt(1);
  private readonly _filters: Map<string, QRLInstalledFilter> = new Map();
  private _filterExpiryTimer?: ReturnType<typeof setTimeout>;
  private _nextSubscriptionId: bigint = (global as any).BigInt(1);
  private _failedStackTraces = 0;
  private readonly _subscriptions: Map<string, QRLSubscription> = new Map();
  private _vm: any;
  private _stateManager: any;
  private readonly _getLatestBlock: () => Promise<Block>;
  private readonly _getBlock: (
    hashOrBlockNumber: Uint8Array | bigint
  ) => Promise<Block | undefined>;

  private constructor(
    private readonly _runtime: QrlNodeRuntime,
    vm: any,
    private readonly _blockchain: Blockchain,
    localAccounts: LocalAccount[],
    private readonly _rawTransactionSigner?: QrlNodeSigner,
    private readonly _context: Record<string, any> = {},
    private readonly _automine: boolean = true,
    private readonly _consoleLogListener?: (input: any) => void,
    private readonly _allowUnlimitedContractSize?: boolean,
    private readonly _filterNow: () => number = () => Date.now(),
    private readonly _clock?: () => bigint
  ) {
    super();

    this._initLocalAccounts(localAccounts);
    this._vm = vm;
    this._stateManager = this._vm.stateManager;
    this._getLatestBlock = promisify(
      this._blockchain.getLatestBlock.bind(this._blockchain)
    );
    this._getBlock = promisify(
      this._blockchain.getBlock.bind(this._blockchain)
    );
  }

  public getPrecompileAddresses(): Uint8Array[] {
    const addresses = this._runtime.qrvmQrl.precompileAddresses;
    if (addresses === undefined) {
      throw new InvalidInputError("QRL precompile addresses are unavailable");
    }
    return addresses().map((address) => address.toBytes());
  }

  public async getLatestBlock(): Promise<Block> {
    return this._getLatestBlock();
  }

  public async getLatestBlockNumber(): Promise<bigint> {
    return (await this._getLatestBlock()).header.number;
  }

  public async getBlockByNumber(
    blockNumber: bigint
  ): Promise<Block | undefined> {
    return this._getBlock(blockNumber);
  }

  // A hash of no block is no block, as a number of none is: go-qrl answers
  // both with null.
  public async getBlockByHash(hash: Uint8Array): Promise<Block | undefined> {
    return this._blockchain.hasBlock(hash) ? this._getBlock(hash) : undefined;
  }

  public async getBlockByTransactionHash(
    hash: Uint8Array
  ): Promise<Block | undefined> {
    const blockHash = this._transactionHashToBlockHash.get(hashKey(hash));
    if (blockHash === undefined) {
      return undefined;
    }

    return this.getBlockByHash(blockHash);
  }

  public async getTransactionByHash(
    hash: Uint8Array
  ): Promise<any | undefined> {
    return this._transactionsByHash.get(hashKey(hash))?.transaction;
  }

  public async getIndexedTransactionByHash(
    hash: Uint8Array
  ): Promise<IndexedQrlTransaction | undefined> {
    return this._transactionsByHash.get(hashKey(hash));
  }

  public async getTransactionReceipt(
    hash: Uint8Array
  ): Promise<any | undefined> {
    return this._receiptsByTransactionHash.get(hashKey(hash));
  }

  public async replayTransaction(
    hash: Uint8Array,
    traceListener:
      | any
      | ((replayed: QrlReplayedTransaction, stateManager: any) => any),
    ran?: (outcome: QrlTransactionReplayResult) => Promise<void>
  ): Promise<QrlTransactionReplayResult> {
    const receipt = await this.getTransactionReceipt(hash);
    if (receipt?.blockHash === undefined) {
      // As go-qrl says it of a transaction that is in no block, whether it
      // is waiting to be mined or was never sent.
      throw new InvalidInputError("transaction not found");
    }

    const block = await this.getBlockByHash(receipt.blockHash);
    if (block === undefined) {
      throw new InvalidInputError("QRL block not found for transaction");
    }
    const target = hashKey(hash);
    let outcome: QrlTransactionReplayResult | undefined;
    await this._replayBlock(block, false, {
      // Nothing after the transaction is run.
      until: () => outcome !== undefined,
      listenerOf: (index, transaction, stateManager, sender) =>
        hashKey(transaction.hash()) !== target
          ? undefined
          : typeof traceListener === "function"
          ? traceListener({ transaction, sender, block, index }, stateManager)
          : traceListener,
      ran: async (index, transaction, result) => {
        if (hashKey(transaction.hash()) === target) {
          outcome = replayResultOf(transaction, result);
          await ran?.(outcome);
        }
      },
    });
    if (outcome === undefined) {
      throw new InvalidInputError("QRL transaction not found in its block");
    }
    return outcome;
  }

  /**
   * The trace of every transaction of a block, each run on the state the
   * one before it left: what debug_traceBlockByNumber of go-qrl answers
   * with. The pending block is the one that is being made.
   */
  public async debugTraceBlock(
    block: Block,
    isPending: boolean,
    config: QrlTraceConfig = {}
  ): Promise<Array<{ txHash: Uint8Array; result: any }>> {
    const traces: Array<{ txHash: Uint8Array; result: any }> = [];
    let trace: QrlTrace | undefined;
    await this._replayBlock(block, isPending, {
      listenerOf: (index, transaction, stateManager, sender) => {
        trace = traceOf(this._runtime, config, {
          transaction,
          sender,
          coinbase: block.header.coinbase,
          stateManager,
          blockHash: block.hash(),
          blockNumber: block.header.number,
          transactionHash: transaction.hash(),
          transactionIndex: index,
        });
        return trace.listener;
      },
      ran: async (index, transaction, result) => {
        traces.push({
          txHash: transaction.hash(),
          result: await trace!.result(replayResultOf(transaction, result)),
        });
      },
    });
    return traces;
  }

  /** The root of the state after each transaction of a block. */
  public async getIntermediateRoots(block: Block): Promise<Uint8Array[]> {
    const roots: Uint8Array[] = [];
    await this._replayBlock(block, false, {
      ran: async (index, transaction, result, stateManager) => {
        roots.push(await stateManager.getStateRoot());
      },
    });
    return roots;
  }

  /**
   * A block of the bytes go-qrl keeps one in. It need not be a block of the
   * chain.
   */
  public decodeBlock(bytes: Uint8Array): Block {
    const fromSerialized = (this._runtime.blockQrl.Block as any).fromSerialized;
    if (typeof fromSerialized !== "function") {
      throw new InvalidInputError("QRL blocks cannot be decoded");
    }
    return fromSerialized(bytes);
  }

  public async traceTransactionFrames(
    hash: Uint8Array
  ): Promise<QrlTraceFrame> {
    const indexed = await this.getIndexedTransactionByHash(hash);
    if (indexed === undefined) {
      throw new InvalidInputError("QRL transaction not found");
    }
    const createFrameCollector = this._runtime.vmQrl.createFrameCollector;
    if (createFrameCollector === undefined) {
      throw new InvalidInputError("QRL frame trace collector is unavailable");
    }

    const transaction = indexed.transaction;
    const input: Uint8Array = transaction.data ?? new Uint8Array();
    const value: bigint = transaction.value ?? (global as any).BigInt(0);
    const root: QrlTraceFrame = {
      kind: transaction.to === undefined ? "create" : "call",
      depth: 0,
      target: transaction.to,
      from: indexed.sender,
      input,
      value,
      gasLimit: transaction.gasLimit,
      code: transaction.to === undefined ? new Uint8Array(input) : undefined,
      steps: [],
      children: [],
    };
    const collector = createFrameCollector(root);
    const outcome = await this.replayTransaction(hash, collector.listener);
    root.returnValue = outcome.returnValue;
    root.gasUsed = outcome.gasUsed;
    root.errorMessage = outcome.failed
      ? outcome.errorMessage ?? "execution failed"
      : undefined;
    if (collector.lastError !== undefined) {
      this._failedStackTraces += 1;
      root.traceError = collector.lastError.message;
    }
    return root;
  }

  public async traceCallFrames(
    transaction: any,
    sender: any,
    options: RunCallOptions = {}
  ): Promise<QrlTraceFrame> {
    const createFrameCollector = this._runtime.vmQrl.createFrameCollector;
    if (createFrameCollector === undefined) {
      throw new InvalidInputError("QRL frame trace collector is unavailable");
    }

    const root = createRootTraceFrame(transaction, sender);
    const collector = createFrameCollector(root);
    const result = await this.runCall(transaction, sender, {
      ...options,
      traceListener: collector.listener,
      emitConsoleLogs: false,
    });
    root.returnValue = result.returnValue;
    root.gasUsed = result.gasUsed;
    root.createdAddress = result.createdAddress;
    root.errorMessage = result.exceptionError?.message;
    if (collector.lastError !== undefined) {
      this._failedStackTraces += 1;
      root.traceError = collector.lastError.message;
    }
    return root;
  }

  public async traceEstimateGasFrames(
    transaction: any,
    sender: any,
    options: EstimateGasOptions = {}
  ): Promise<QrlTraceFrame> {
    const createFrameCollector = this._runtime.vmQrl.createFrameCollector;
    if (createFrameCollector === undefined) {
      throw new InvalidInputError("QRL frame trace collector is unavailable");
    }

    const root = createRootTraceFrame(transaction, sender);
    const collector = createFrameCollector(root);
    const stateManager = await this._getStateManager(options);
    const execution = await this._runTxAndRevertMutations(transaction, {
      sender,
      stateManager,
      vm: this._createVm(stateManager, false, collector.listener),
      context: await this._getEstimationContext(options.block),
    });
    if (execution.runTxResult !== undefined) {
      root.returnValue = execution.runTxResult.returnValue;
      root.gasUsed = execution.runTxResult.gasUsed;
      root.createdAddress = execution.runTxResult.createdAddress;
      root.errorMessage = execution.success
        ? undefined
        : execution.runTxResult.executionError?.message ?? "execution failed";
    } else {
      root.errorMessage = execution.error?.message ?? "execution failed";
    }
    if (collector.lastError !== undefined) {
      this._failedStackTraces += 1;
      root.traceError = collector.lastError.message;
    }
    return root;
  }

  public async debugTraceCall(
    transaction: any,
    sender: any,
    config: QrlTraceConfig = {},
    options: RunCallOptions = {}
  ): Promise<any> {
    let trace: QrlTrace | undefined;
    let answer: any;
    await this.runCall(transaction, sender, {
      ...options,
      // A call is of no block and of no transaction, as in go-qrl.
      traceListenerOf: (stateManager, context) => {
        trace = traceOf(this._runtime, config, {
          transaction,
          sender,
          coinbase: context.coinbase,
          stateManager,
        });
        return trace.listener;
      },
      ran: async (result) => {
        answer = await trace!.result({
          gasUsed: result.gasUsed,
          gasLimit: transaction.gasLimit,
          returnValue: result.returnValue,
          failed: result.exceptionError !== undefined,
          errorMessage: result.exceptionError?.message,
          createdAddress: result.createdAddress,
        });
      },
      emitConsoleLogs: false,
    });
    return answer;
  }

  public async debugTraceTransaction(
    hash: Uint8Array,
    config: QrlTraceConfig = {}
  ): Promise<any> {
    let trace: QrlTrace | undefined;
    let answer: any;
    await this.replayTransaction(
      hash,
      (replayed: QrlReplayedTransaction, stateManager: any) => {
        trace = traceOf(this._runtime, config, {
          transaction: replayed.transaction,
          sender: replayed.sender,
          coinbase: replayed.block.header.coinbase,
          stateManager,
          blockHash: replayed.block.hash(),
          blockNumber: replayed.block.header.number,
          transactionHash: hash,
          transactionIndex: replayed.index,
        });
        return trace.listener;
      },
      async (outcome) => {
        answer = await trace!.result(outcome);
      }
    );
    return answer;
  }

  public recordStackTraceFailure(): void {
    this._failedStackTraces += 1;
  }

  public async getStackTraceFailuresCount(): Promise<number> {
    return this._failedStackTraces;
  }

  // What the state holds is answered for the latest block, or for an older
  // one that is named: of the state it left.

  public async getAccountBalance(address: any, block?: Block): Promise<bigint> {
    return (await this._getStateManager({ block })).getBalance(address);
  }

  public async getAccountNonce(address: any, block?: Block): Promise<bigint> {
    return (await this._getStateManager({ block })).getNonce(address);
  }

  public async getCode(address: any, block?: Block): Promise<Uint8Array> {
    return (await this._getStateManager({ block })).getCode(address);
  }

  public async getStorageAt(
    address: any,
    key: Uint8Array,
    block?: Block
  ): Promise<Uint8Array> {
    return (await this._getStateManager({ block })).getStorage(address, key);
  }

  /**
   * The proof of an account and of some of its storage slots, against the
   * state root of the latest block, of the pending one, or of an older one
   * that is named.
   */
  public async getProof(
    address: any,
    storageKeys: Uint8Array[],
    usePendingState: boolean,
    block?: Block
  ): Promise<AccountProof> {
    return getAccountProof(
      await this._getStateManager({ usePendingState, block }),
      address,
      storageKeys
    );
  }

  /**
   * The accounts of the state a block left, with their code and their
   * storage: of the latest block if none is named, or of the pending one.
   */
  public async getStateView(
    of: { usePendingState?: boolean; block?: Block } = {}
  ): Promise<StateView> {
    return readState(await this._getStateManager(of));
  }

  /**
   * The accounts of the state a transaction of a block started from: the
   * one the transactions before it left.
   */
  public async getStateViewBeforeTransaction(
    block: Block,
    isPending: boolean,
    index: number
  ): Promise<StateView> {
    return readState(
      await this._replayBlock(block, isPending, {
        until: (transaction, at) => at >= index,
      })
    );
  }

  public async getPendingCode(address: any): Promise<Uint8Array> {
    return (this._pendingStateManager ?? this._stateManager).getCode(address);
  }

  public async getPendingStorageAt(
    address: any,
    key: Uint8Array
  ): Promise<Uint8Array> {
    return (this._pendingStateManager ?? this._stateManager).getStorage(
      address,
      key
    );
  }

  public async getBlockGasLimit(): Promise<bigint> {
    const latestBlock = await this._getLatestBlock();
    return this._context.gasLimit ?? latestBlock.header.gasLimit;
  }

  public async getCoinbaseAddress(): Promise<any> {
    const latestBlock = await this._getLatestBlock();
    return this._context.coinbase ?? latestBlock.header.coinbase;
  }

  /**
   * What go-qrl answers qrl_gasPrice with: the tip it suggests over the base
   * fee of the latest block.
   */
  public async getGasPrice(): Promise<bigint> {
    const baseFee: bigint = await this.getBaseFee();
    const tip: bigint = await this.getMaxPriorityFeePerGas();
    return baseFee + tip;
  }

  /**
   * The base fee of the block that comes after `block`.
   */
  public getBaseFeeAfter(block: Block): bigint {
    return this._baseFeeAfter(block);
  }

  /**
   * The base fee of the latest block, and 0 on a chain without a base fee.
   */
  public async getBaseFee(): Promise<bigint> {
    if (!this._hasBaseFee()) {
      return (global as any).BigInt(0);
    }

    return (await this._getLatestBlock()).header.baseFee;
  }

  /**
   * The tip a transaction is advised to offer: the 1 planck go-qrl's
   * developer mode suggests on a new chain, and 0 on a chain without a base
   * fee. A go-qrl node goes on to follow the tips of recent transactions;
   * the local network stays at 1.
   */
  public async getMaxPriorityFeePerGas(): Promise<bigint> {
    return (global as any).BigInt(this._hasBaseFee() ? 1 : 0);
  }

  /**
   * The least tip a transaction is taken with: the 1 planck of a go-qrl node
   * in developer mode, which refuses a transaction that offers less, and 0
   * on a chain without a base fee.
   */
  public async getMinimumTip(): Promise<bigint> {
    return (global as any).BigInt(this._hasBaseFee() ? 1 : 0);
  }

  public async newFilter(criteria: QRLLogFilter): Promise<bigint> {
    // As in go-qrl, a filter of a block by its hash is installed too: it
    // tells of the logs to come, and qrl_getFilterLogs of those of the
    // block.
    refuseInstalledRange(criteria);
    const latest = await this.getLatestBlockNumber();
    const one: bigint = (global as any).BigInt(1);
    return this._registerFilter({
      type: "log",
      criteria,
      minimumBlock: resolveInstalledFilterMinimum(criteria.fromBlock),
      // It tells of the logs to come, and of none that are there already.
      nextBlock: latest + one,
      deadline: this._filterDeadline(),
    });
  }

  public async newBlockFilter(): Promise<bigint> {
    return this._registerFilter({
      type: "block",
      lastBlock: await this.getLatestBlockNumber(),
      deadline: this._filterDeadline(),
    });
  }

  public async newPendingTransactionFilter(): Promise<bigint> {
    return this._registerFilter({
      type: "pendingTx",
      reported: new Set(),
      deadline: this._filterDeadline(),
    });
  }

  public uninstallFilter(filterId: bigint): boolean {
    this._sweepExpiredFilters();
    const deleted = this._filters.delete(filterKey(filterId));
    this._scheduleFilterSweep();
    return deleted;
  }

  public async getFilterChanges(
    filterId: bigint
  ): Promise<string[] | RpcLogOutput[] | undefined> {
    const filter = this._lookupFilter(filterId);
    if (filter === undefined) {
      return undefined;
    }

    const latest = await this.getLatestBlockNumber();
    const one: bigint = (global as any).BigInt(1);
    if (filter.type === "block") {
      // tslint:disable-next-line:strict-comparisons
      if (filter.lastBlock > latest) {
        filter.lastBlock = latest;
      }
      const hashes: string[] = [];
      for (
        let number = filter.lastBlock + one;
        // tslint:disable-next-line:strict-comparisons
        number <= latest;
        number += one
      ) {
        const block = await this.getBlockByNumber(number);
        if (block !== undefined) {
          hashes.push(bufferToRpcData(block.hash()));
        }
      }
      filter.lastBlock = latest;
      return hashes;
    }

    if (filter.type === "pendingTx") {
      const current = new Set<string>();
      const fresh: string[] = [];
      for (const transaction of await this.getPendingTransactions()) {
        const hash = bufferToRpcData(transaction.hash());
        current.add(hash);
        if (!filter.reported.has(hash)) {
          fresh.push(hash);
        }
      }
      filter.reported = current;
      return fresh;
    }

    // The logs of the blocks that came since it was last asked, of those
    // among them that the filter is from and to.
    const minedTo = minBigInt(
      numberOfBlockTag(filter.criteria.toBlock) ?? latest,
      latest
    );
    const logs: RpcLogOutput[] = [];
    for (
      let number = maxBigInt(filter.nextBlock, filter.minimumBlock);
      // tslint:disable-next-line:strict-comparisons
      number <= minedTo;
      number += one
    ) {
      const block = await this.getBlockByNumber(number);
      if (block !== undefined) {
        logs.push(...formatMatchingLogs(block, filter.criteria));
      }
    }
    filter.nextBlock = latest + one;
    return logs;
  }

  public async getFilterLogs(
    filterId: bigint
  ): Promise<RpcLogOutput[] | undefined> {
    const filter = this._lookupFilter(filterId);
    if (filter === undefined) {
      return undefined;
    }
    // As to go-qrl, a filter of blocks or of transactions is no filter to
    // ask the logs of.
    if (filter.type !== "log") {
      return undefined;
    }
    return this.getLogs(filter.criteria);
  }

  public async getLogs(filter: QRLLogFilter): Promise<RpcLogOutput[]> {
    if (filter.blockHash !== undefined) {
      const block = await this.getBlockByHash(filter.blockHash);
      if (block === undefined) {
        throw new InvalidInputError("unknown block");
      }
      return formatMatchingLogs(block, filter);
    }

    // As go-qrl has it: from the latest block to the latest block, unless
    // the filter says otherwise. Blocks named by their numbers have to be in
    // their order, and the block that is being made has no logs to ask for.
    const first = numberOfBlockTag(filter.fromBlock);
    const last = numberOfBlockTag(filter.toBlock);
    // tslint:disable-next-line:strict-comparisons
    if (first !== undefined && last !== undefined && first > last) {
      throw new InvalidInputError("invalid block range params");
    }
    if (filter.fromBlock === "pending" || filter.toBlock === "pending") {
      throw new InvalidInputError("pending logs are not supported");
    }

    const latest = await this.getLatestBlockNumber();
    const one: bigint = (global as any).BigInt(1);
    const fromBlock = resolveLogFilterBlock(filter.fromBlock, latest);
    const toBlock = minBigInt(
      resolveLogFilterBlock(filter.toBlock, latest),
      latest
    );
    const logs: RpcLogOutput[] = [];
    // tslint:disable-next-line:strict-comparisons
    for (let number = fromBlock; number <= toBlock; number += one) {
      const block = await this.getBlockByNumber(number);
      if (block !== undefined) {
        logs.push(...formatMatchingLogs(block, filter));
      }
    }
    return logs;
  }

  public newHeadsSubscription(): bigint {
    return this._registerSubscription({ type: "newHeads" });
  }

  public newSyncingSubscription(): bigint {
    return this._registerSubscription({ type: "syncing" });
  }

  public newPendingTransactionsSubscription(
    fullObjects: boolean = false
  ): bigint {
    return this._registerSubscription({
      type: "newPendingTransactions",
      fullObjects,
    });
  }

  public newLogsSubscription(criteria: QRLLogFilter): bigint {
    // The blocks of a subscription are held to what those of an installed
    // filter are, as in go-qrl, where the two are made by the same code.
    refuseInstalledRange(criteria);
    return this._registerSubscription({
      type: "logs",
      criteria,
      fromBound: numberOfBlockTag(criteria.fromBlock),
      toBound: numberOfBlockTag(criteria.toBlock),
    });
  }

  public unsubscribe(subscriptionId: bigint): boolean {
    return this._subscriptions.delete(filterKey(subscriptionId));
  }

  public installedSubscriptionCount(): number {
    return this._subscriptions.size;
  }

  public installedFilterCount(): number {
    return this._filters.size;
  }

  public async estimateGas(
    transaction: any,
    sender: any,
    options: EstimateGasOptions = {}
  ): Promise<EstimateGasResult> {
    const upperBound: bigint = transaction.gasLimit;
    const zero: bigint = (global as any).BigInt(0);
    // tslint:disable-next-line:strict-comparisons
    if (upperBound <= zero) {
      throw new InvalidInputError(
        "gas estimation upper bound must be positive"
      );
    }

    const stateManager = await this._getStateManager(options);
    const executionContext: GasEstimationExecutionContext = {
      sender,
      stateManager,
      vm: this._createVm(stateManager, false),
      context: await this._getEstimationContext(options.block),
    };
    const upperTransaction = this._copyTransactionWithGasLimit(
      transaction,
      upperBound
    );
    const upperExecution = await this._runTxAndRevertMutations(
      upperTransaction,
      executionContext
    );

    if (!upperExecution.success) {
      return {
        estimation: upperBound,
        runTxResult: upperExecution.runTxResult,
        error: upperExecution.error,
      };
    }

    const initialEstimation: bigint = upperExecution.runTxResult.gasUsed;
    return {
      estimation: await this._correctInitialEstimation(
        transaction,
        initialEstimation,
        upperBound,
        executionContext
      ),
      runTxResult: upperExecution.runTxResult,
    };
  }

  /**
   * Whether the node sends transactions for this account, as a go-qrl node
   * does for the accounts it holds the keys of.
   */
  public hasLocalAccount(address: any): boolean {
    return this._localAccounts.has(accountKey(address));
  }

  public async getLocalAccountAddresses(): Promise<string[]> {
    return [...this._localAccounts.values()].map((address) =>
      address.toString()
    );
  }

  public async runTransaction(
    transaction: any,
    sender: any
  ): Promise<RunTransactionResult> {
    const localSender = this._getLocalAccount(sender);
    return this._automine
      ? this._runTransactionInNewBlock(transaction, localSender)
      : this._runTransactionInPendingBlock(transaction, localSender);
  }

  /**
   * The account that signed a raw transaction. It is refused, as go-qrl
   * refuses it, where it is signed for another chain or its signature is not
   * that of its public key.
   */
  public async getRawTransactionSender(transaction: any): Promise<any> {
    return this._getRawTransactionSender(transaction);
  }

  public async runRawTransaction(
    transaction: any,
    knownSender?: any
  ): Promise<RunTransactionResult> {
    const sender =
      knownSender ?? (await this._getRawTransactionSender(transaction));
    return this._automine
      ? this._runTransactionInNewBlock(transaction, sender)
      : this._runTransactionInPendingBlock(transaction, sender);
  }

  public async runTransactionInNewBlock(
    transaction: any,
    sender: any
  ): Promise<RunTransactionInNewBlockResult> {
    return this._runTransactionInNewBlock(
      transaction,
      this._getLocalAccount(sender)
    );
  }

  public async runRawTransactionInNewBlock(
    transaction: any
  ): Promise<RunTransactionInNewBlockResult> {
    const sender = await this._getRawTransactionSender(transaction);
    return this._runTransactionInNewBlock(transaction, sender);
  }

  public async getPendingTransactions(): Promise<any[]> {
    return this._pendingTransactions.map((entry) => entry.transaction);
  }

  public async getPendingAccountBalance(address: any): Promise<bigint> {
    return (this._pendingStateManager ?? this._stateManager).getBalance(
      address
    );
  }

  public async getPendingAccountNonce(address: any): Promise<bigint> {
    return (this._pendingStateManager ?? this._stateManager).getNonce(address);
  }

  public async getPendingBlock(): Promise<Block> {
    const latestBlock = await this._getLatestBlock();
    const timestamp =
      this._pendingBlockTimestamp ??
      this._calculateNextBlockTimestamp(latestBlock);
    return this._buildBlockFromPending(
      latestBlock,
      timestamp,
      this._pendingStateManager ?? this._stateManager
    );
  }

  public async mineBlock(options: MineBlockOptions = {}): Promise<Block> {
    if (this._pendingTransactions.length === 0) {
      return this.mineEmptyBlock(options);
    }

    if (hasBlockOverrides(options)) {
      throw new InvalidInputError(
        "cannot override block options while pending transactions exist"
      );
    }

    return this._minePendingBlock();
  }

  public async setNextBlockTimestamp(timestamp: bigint): Promise<void> {
    const latestBlock = await this._getLatestBlock();
    const latestBlockTimestamp: bigint = latestBlock.header.timestamp;
    const lowerBound = this._pendingBlockTimestamp ?? latestBlockTimestamp;

    // tslint:disable-next-line:strict-comparisons
    if (timestamp <= lowerBound) {
      throw new InvalidInputError(
        `timestamp ${timestamp} is not greater than the next block timestamp lower bound ${lowerBound}`
      );
    }

    this._nextBlockTimestamp = timestamp;
  }

  public async increaseTime(increment: bigint): Promise<bigint> {
    const zero: bigint = (global as any).BigInt(0);
    // tslint:disable-next-line:strict-comparisons
    if (increment < zero) {
      throw new InvalidInputError("time increase must not be negative");
    }

    this._pendingTimeIncrease += increment;
    this._totalTimeIncrement += increment;
    return this._totalTimeIncrement;
  }

  public async getTimeIncrement(): Promise<bigint> {
    return this._totalTimeIncrement;
  }

  public async getNextBlockTimestamp(): Promise<bigint | undefined> {
    return this._nextBlockTimestamp;
  }

  public async takeSnapshot(): Promise<bigint> {
    const id = this._nextSnapshotId;
    this._nextSnapshotId += (global as any).BigInt(1);
    this._snapshots.push({
      id,
      latestBlock: await this._getLatestBlock(),
      stateManager: this._stateManager.shallowCopy(),
      pendingStateManager: this._pendingStateManager?.shallowCopy(),
      pendingTransactions: this._pendingTransactions.map((entry) => ({
        ...entry,
        transactionHash: new Uint8Array(entry.transactionHash),
      })),
      pendingBlockTimestamp: this._pendingBlockTimestamp,
      pendingTimeIncrease: this._pendingTimeIncrease,
      totalTimeIncrement: this._totalTimeIncrement,
      nextBlockTimestamp: this._nextBlockTimestamp,
      transactionsByHash: new Map(this._transactionsByHash),
      receiptsByTransactionHash: new Map(this._receiptsByTransactionHash),
      transactionHashToBlockHash: cloneHashMap(
        this._transactionHashToBlockHash
      ),
      stateBeforeByBlock: new Map(this._stateBeforeByBlock),
    });
    return id;
  }

  public async revertToSnapshot(id: bigint): Promise<boolean> {
    const snapshotIndex = this._snapshots.findIndex(
      (candidate) => candidate.id === id
    );
    if (snapshotIndex === -1) {
      return false;
    }

    const snapshot = this._snapshots[snapshotIndex];
    const removedBlocks = await this._getBlocksAfter(
      snapshot.latestBlock.header.number
    );
    this._blockchain.deleteAllFollowingBlocks(snapshot.latestBlock);
    this._replaceStateManager(snapshot.stateManager.shallowCopy());
    this._pendingTransactions.splice(
      0,
      this._pendingTransactions.length,
      ...snapshot.pendingTransactions
    );
    this._pendingStateManager = snapshot.pendingStateManager?.shallowCopy();
    this._pendingVm =
      this._pendingStateManager === undefined
        ? undefined
        : this._createVm(this._pendingStateManager);
    this._pendingBlockTimestamp = snapshot.pendingBlockTimestamp;
    this._pendingTimeIncrease = snapshot.pendingTimeIncrease;
    this._totalTimeIncrement = snapshot.totalTimeIncrement;
    this._nextBlockTimestamp = snapshot.nextBlockTimestamp;
    replaceMap(this._transactionsByHash, snapshot.transactionsByHash);
    replaceMap(
      this._receiptsByTransactionHash,
      snapshot.receiptsByTransactionHash
    );
    replaceMap(
      this._transactionHashToBlockHash,
      cloneHashMap(snapshot.transactionHashToBlockHash)
    );
    replaceMap(this._stateBeforeByBlock, snapshot.stateBeforeByBlock);

    this._resetFilterCursors(snapshot.latestBlock.header.number);
    for (const block of removedBlocks) {
      this._notifyRemovedLogSubscriptions(block);
    }

    this._snapshots.splice(snapshotIndex);
    return true;
  }

  /**
   * Takes the chain back to an older block of it, as debug_setHead of go-qrl
   * does: the blocks after it are gone with their transactions, the state is
   * the one that block left, and nothing waits to be mined.
   */
  public async setHead(blockNumber: bigint): Promise<void> {
    const one: bigint = (global as any).BigInt(1);
    const latestNumber = await this.getLatestBlockNumber();
    // tslint:disable-next-line:strict-comparisons
    if (latestNumber <= blockNumber) {
      throw new InvalidInputError("not allowed to rewind to a future block");
    }
    const head = await this._getBlock(blockNumber);
    if (head === undefined) {
      throw new InvalidInputError(
        `QRL block ${blockNumber.toString()} not found`
      );
    }
    const stateManager = await this._getStateManager({ block: head });

    const removedBlocks: Block[] = [];
    // tslint:disable-next-line:strict-comparisons
    for (let at = blockNumber + one; at <= latestNumber; at += one) {
      const block = await this._getBlock(at);
      if (block !== undefined) {
        removedBlocks.push(block);
      }
    }

    this._blockchain.deleteAllFollowingBlocks(head);
    this._replaceStateManager(stateManager.shallowCopy());
    for (const block of removedBlocks) {
      this._stateBeforeByBlock.delete(hashKey(block.hash()));
      for (const transaction of block.transactions) {
        const key = hashKey(transaction.hash());
        this._transactionsByHash.delete(key);
        this._receiptsByTransactionHash.delete(key);
        this._transactionHashToBlockHash.delete(key);
      }
    }
    // What waited to be mined was made for the block that is gone.
    for (const entry of this._pendingTransactions) {
      this._transactionsByHash.delete(hashKey(entry.transactionHash));
    }
    this._pendingTransactions.splice(0);
    this._pendingStateManager = undefined;
    this._pendingVm = undefined;
    this._pendingBlockTimestamp = undefined;

    // A snapshot of a block that is gone has nothing to go back to.
    const firstGone = this._snapshots.findIndex(
      // tslint:disable-next-line:strict-comparisons
      (snapshot) => snapshot.latestBlock.header.number > blockNumber
    );
    if (firstGone !== -1) {
      this._snapshots.splice(firstGone);
    }

    this._resetFilterCursors(blockNumber);
    for (const block of removedBlocks) {
      this._notifyRemovedLogSubscriptions(block);
    }
  }

  public async mineEmptyBlock(options: MineBlockOptions = {}): Promise<Block> {
    const latestBlock = await this._getLatestBlock();
    const one: bigint = (global as any).BigInt(1);
    const latestBlockNumber: bigint = latestBlock.header.number;
    const timestamp = this._calculateNextBlockTimestamp(
      latestBlock,
      options.timestamp
    );

    const transactions: any[] = [];
    const receipts: any[] = [];
    const transactionsRoot = await this._runtime.blockQrl.genTransactionsRoot(
      transactions
    );
    const receiptsRoot = await this._runtime.blockQrl.genReceiptsRoot(receipts);
    const stateRoot = await this._stateManager.getStateRoot();
    const block = new this._runtime.blockQrl.Block({
      header: {
        parentHash: latestBlock.hash(),
        number: latestBlockNumber + one,
        timestamp,
        gasLimit:
          options.gasLimit ??
          this._context.gasLimit ??
          latestBlock.header.gasLimit,
        baseFee: options.baseFee ?? this._baseFeeAfter(latestBlock),
        coinbase:
          options.coinbase ??
          this._context.coinbase ??
          latestBlock.header.coinbase,
        random: this._calculateNextBlockRandom(latestBlock),
        transactionsRoot,
        receiptsRoot,
        stateRoot,
      },
      transactions,
      receipts,
    });

    await this._putBlock(block);
    // The state a block starts from is kept for every block: it is the state
    // the block before it left.
    this._rememberStateBeforeBlock(block, this._stateManager.shallowCopy());
    this._consumeTimeControls(options.timestamp);
    this._notifyBlockSubscriptions(block);
    return block;
  }

  /**
   * Runs a call as go-qrl runs one: as a transaction of which nothing is
   * kept. It pays for the gas it takes to start a transaction and for its
   * access list, and its sender has to hold the value and the fee it names.
   * What a call is spared is the nonce, and that its sender has no code.
   *
   * A call that go-qrl refuses before it runs is refused here by the error of
   * the QRL runtime, which is thrown.
   */
  public async runCall(
    transaction: any,
    sender: any,
    options: RunCallOptions = {}
  ): Promise<RunCallResult> {
    const latestBlock = await this._getLatestBlock();
    const usePendingState = options.usePendingState === true;
    const stateManager = await this._getStateManager(options);
    const context = withBlockOverrides(
      options.block !== undefined
        ? await this._getBlockContext(options.block)
        : await this._getCallContext(latestBlock, usePendingState),
      options.blockOverrides
    );
    const traceListener =
      options.traceListenerOf !== undefined
        ? options.traceListenerOf(stateManager, context)
        : options.traceListener;
    const vm =
      traceListener !== undefined
        ? this._createVm(
            stateManager,
            options.emitConsoleLogs ?? false,
            traceListener
          )
        : stateManager === this._stateManager
        ? this._vm
        : options.block !== undefined || options.stateOverrides !== undefined
        ? this._createVm(stateManager)
        : this._pendingVm ?? this._createVm(stateManager);

    await stateManager.checkpoint();
    try {
      const result = await vm.runTx({
        tx: transaction,
        sender,
        context,
        skipNonce: true,
      });
      const ran: RunCallResult = {
        returnValue: result.returnValue,
        gasUsed: result.gasUsed,
        exceptionError:
          result.executionError ??
          (result.status === 0 ? new Error("execution failed") : undefined),
        createdAddress: result.createdAddress,
      };
      await options.ran?.(ran, stateManager);
      return ran;
    } finally {
      await stateManager.revert();
    }
  }

  /**
   * The base fee a call is run with: that of the latest block, of the one
   * that comes after it for a call in the pending block, or of an older
   * block that is named.
   */
  public async getCallBaseFee(
    usePendingState: boolean,
    block?: Block,
    blockOverrides?: BlockOverrides
  ): Promise<bigint> {
    if (blockOverrides?.baseFee !== undefined) {
      return blockOverrides.baseFee;
    }
    if (block !== undefined) {
      return block.header.baseFee;
    }
    const latestBlock = await this._getLatestBlock();
    return (await this._getCallContext(latestBlock, usePendingState)).baseFee;
  }

  /**
   * The state a request is answered from: that of the latest block, of the
   * pending one, or the one an older block left. The last is what the block
   * after it started from, which is kept for every block.
   *
   * What is run on it has to leave it as it was.
   *
   * With state overrides it is a copy of that state with them in it, which
   * is the request's own to change.
   */
  private async _getStateManager(of: {
    usePendingState?: boolean;
    block?: Block;
    stateOverrides?: AccountOverride[];
  }): Promise<any> {
    const state = await this._getStateManagerOfBlock(of);
    return of.stateOverrides === undefined
      ? state
      : this._withStateOverrides(state, of.stateOverrides);
  }

  /**
   * A copy of a state with what a request overrides in it, as go-qrl puts
   * it there: the nonce, the code and the balance of an account, and its
   * storage, which is either replaced or changed slot by slot.
   */
  private async _withStateOverrides(
    state: any,
    overrides: AccountOverride[]
  ): Promise<any> {
    const copy = state.shallowCopy();
    for (const account of overrides) {
      const address = account.address;
      if (account.nonce !== undefined) {
        await copy.setNonce(address, account.nonce);
      }
      if (account.code !== undefined) {
        await copy.putCode(address, account.code);
      }
      if (account.balance !== undefined) {
        await copy.setBalance(address, account.balance);
      }
      if (account.state !== undefined && account.stateDiff !== undefined) {
        throw new InvalidInputError(
          `account ${toQrlChecksumAddress(
            address.toString()
          )} has both 'state' and 'stateDiff'`
        );
      }
      if (account.state !== undefined) {
        await copy.clearStorage(address);
      }
      for (const [slot, value] of account.state ?? account.stateDiff ?? []) {
        await copy.putStorage(address, slot, value);
      }
    }
    return copy;
  }

  private async _getStateManagerOfBlock(of: {
    usePendingState?: boolean;
    block?: Block;
  }): Promise<any> {
    if (of.block === undefined) {
      return of.usePendingState === true
        ? this._pendingStateManager ?? this._stateManager
        : this._stateManager;
    }

    const one: bigint = (global as any).BigInt(1);
    const number: bigint = of.block.header.number;
    const latestBlock = await this._getLatestBlock();
    if (hashKey(latestBlock.hash()) === hashKey(of.block.hash())) {
      return this._stateManager;
    }
    const next = await this._getBlock(number + one);
    const state =
      next === undefined ||
      hashKey(next.header.parentHash) !== hashKey(of.block.hash())
        ? undefined
        : this._stateBeforeByBlock.get(hashKey(next.hash()));
    if (state === undefined) {
      throw new InvalidInputError(
        `QRL state of block ${number.toString()} is not retained`
      );
    }
    return state;
  }

  /**
   * Runs the transactions of a block again, in their order, on a copy of the
   * state the block started from, and answers with that copy: the state the
   * transactions that were run left.
   *
   * `listenerOf` gives what a transaction is traced with, and `ran` is told
   * what came of each. No transaction is run once `until` says so.
   *
   * The block may be one the chain does not have, if it has the block before
   * it: then its transactions have to be signed, to know who sent them.
   */
  private async _replayBlock(
    block: Block,
    isPending: boolean,
    visitor: {
      until?: (transaction: any, index: number) => boolean;
      listenerOf?: (
        index: number,
        transaction: any,
        stateManager: any,
        sender: any
      ) => any;
      ran?: (
        index: number,
        transaction: any,
        result: any,
        stateManager: any
      ) => Promise<void>;
    }
  ): Promise<any> {
    const stateBefore = isPending
      ? this._stateManager
      : this._stateBeforeByBlock.get(hashKey(block.hash())) ??
        (await this._getStateBeforeForeignBlock(block));
    if (stateBefore === undefined) {
      throw new InvalidInputError(
        "QRL historical state for the block is not retained; cannot replay the transaction"
      );
    }

    const stateManager = stateBefore.shallowCopy();
    const blockEnvironment = await this._getBlockEnvironment(
      block.header.number,
      block.header.random
    );
    const transactions: any[] = block.transactions;
    for (let index = 0; index < transactions.length; index++) {
      const transaction = transactions[index];
      if (visitor.until?.(transaction, index) === true) {
        break;
      }
      const indexed = await this.getIndexedTransactionByHash(
        transaction.hash()
      );
      const sender =
        indexed !== undefined
          ? indexed.sender
          : await this._getForeignTransactionSender(block, transaction);

      const vm = this._createVm(
        stateManager,
        false,
        visitor.listenerOf?.(index, transaction, stateManager, sender)
      );
      const result = await vm.runTx({
        tx: transaction,
        sender,
        context: {
          chainId: transaction.chainId,
          baseFee: block.header.baseFee,
          coinbase: block.header.coinbase,
          blockNumber: block.header.number,
          timestamp: block.header.timestamp,
          gasLimit: block.header.gasLimit,
          noBaseFee: this._context.noBaseFee ?? true,
          ...blockEnvironment,
        },
      });
      await visitor.ran?.(index, transaction, result, stateManager);
    }
    return stateManager;
  }

  // The state a block that is not of the chain starts from: the one the
  // block before it left, if the chain has that one.
  private async _getStateBeforeForeignBlock(
    block: Block
  ): Promise<any | undefined> {
    if ((await this.getBlockByHash(block.hash())) !== undefined) {
      return undefined;
    }
    const parent = await this.getBlockByHash(block.header.parentHash);
    return parent === undefined
      ? undefined
      : this._getStateManager({ block: parent });
  }

  // Who sent a transaction of a block: the chain knows it of its own
  // transactions only, so that of another block has to be signed.
  private async _getForeignTransactionSender(
    block: Block,
    transaction: any
  ): Promise<any> {
    if ((await this.getBlockByHash(block.hash())) !== undefined) {
      throw new InvalidInputError("QRL block transaction is not indexed");
    }
    return this._getRawTransactionSender(transaction);
  }

  // The block an older call runs in: the block it names.
  private async _getBlockContext(block: Block): Promise<any> {
    const one: bigint = (global as any).BigInt(1);
    return {
      coinbase: block.header.coinbase,
      blockNumber: block.header.number,
      timestamp: block.header.timestamp,
      gasLimit: block.header.gasLimit,
      chainId: this._context.chainId ?? one,
      baseFee: block.header.baseFee,
      // As in go-qrl, a call that names no fee pays none.
      noBaseFee: true,
      ...(await this._getBlockEnvironment(
        block.header.number,
        block.header.random
      )),
    };
  }

  // The block an estimation runs in: the one that is mined next, or an older
  // block that is named.
  private async _getEstimationContext(block?: Block): Promise<any> {
    if (block !== undefined) {
      return this._getBlockContext(block);
    }
    const latestBlock = await this._getLatestBlock();
    const one: bigint = (global as any).BigInt(1);
    return {
      chainId: this._context.chainId ?? one,
      baseFee: this._baseFeeAfter(latestBlock),
      coinbase: this._context.coinbase ?? latestBlock.header.coinbase,
      blockNumber: (latestBlock.header.number as bigint) + one,
      timestamp:
        this._context.timestamp ??
        this._pendingBlockTimestamp ??
        this._calculateNextBlockTimestamp(latestBlock),
      gasLimit: this._context.gasLimit ?? latestBlock.header.gasLimit,
      // As in go-qrl, an estimation that names no fee pays none.
      noBaseFee: true,
      ...(await this._getNextBlockEnvironment(latestBlock)),
    };
  }

  // The block a call runs in: the latest one, or the one that comes after it.
  private async _getCallContext(
    latestBlock: Block,
    usePendingState: boolean
  ): Promise<any> {
    const one: bigint = (global as any).BigInt(1);
    return {
      coinbase: this._context.coinbase ?? latestBlock.header.coinbase,
      blockNumber: usePendingState
        ? (latestBlock.header.number as bigint) + one
        : latestBlock.header.number,
      timestamp:
        this._context.timestamp ??
        (usePendingState
          ? this._pendingBlockTimestamp ??
            this._calculateNextBlockTimestamp(latestBlock)
          : latestBlock.header.timestamp),
      gasLimit: this._context.gasLimit ?? latestBlock.header.gasLimit,
      chainId: this._context.chainId ?? one,
      baseFee: usePendingState
        ? this._baseFeeAfter(latestBlock)
        : this._context.baseFee ?? latestBlock.header.baseFee,
      // As in go-qrl, a call that names no fee pays none.
      noBaseFee: true,
      ...(usePendingState
        ? await this._getNextBlockEnvironment(latestBlock)
        : await this._getBlockEnvironment(
            latestBlock.header.number,
            latestBlock.header.random
          )),
    };
  }

  /**
   * The least gas a transaction succeeds with, given what it used with the
   * most it may have. As go-qrl looks for it: between the two, halving what
   * is left until one more gas is what tells a run that fails from one that
   * does not, and trying no more than twice the gas of a run that failed.
   */
  private async _correctInitialEstimation(
    transaction: any,
    initialEstimation: bigint,
    upperBound: bigint,
    executionContext: GasEstimationExecutionContext
  ): Promise<bigint> {
    const succeedsWith = async (gasLimit: bigint): Promise<boolean> => {
      const execution = await this._runTxAndRevertMutations(
        this._copyTransactionWithGasLimit(transaction, gasLimit),
        executionContext
      );
      return execution.success;
    };

    // Most transactions need no more than they use.
    if (await succeedsWith(initialEstimation)) {
      return initialEstimation;
    }

    const one: bigint = (global as any).BigInt(1);
    const two: bigint = (global as any).BigInt(2);
    let highestFailing = initialEstimation;
    let lowestSuccessful = upperBound;
    // tslint:disable-next-line:strict-comparisons
    while (highestFailing + one < lowestSuccessful) {
      const half = (lowestSuccessful + highestFailing) / two;
      const twice = highestFailing * two;
      // tslint:disable-next-line:strict-comparisons
      const attempt = half < twice ? half : twice;

      await new Promise((resolve) => setImmediate(resolve));

      if (await succeedsWith(attempt)) {
        lowestSuccessful = attempt;
      } else {
        highestFailing = attempt;
      }
    }

    return lowestSuccessful;
  }

  private async _runTxAndRevertMutations(
    transaction: any,
    executionContext: GasEstimationExecutionContext
  ): Promise<{
    success: boolean;
    runTxResult?: any;
    error?: Error;
  }> {
    await executionContext.stateManager.checkpoint();
    try {
      const runTxResult = await executionContext.vm.runTx({
        tx: transaction,
        sender: executionContext.sender,
        context: executionContext.context,
        // As for a call, go-qrl spares an estimation the nonce and no more:
        // the sender has to hold the value and the fee the request names.
        skipNonce: true,
      });
      const error: Error | undefined = runTxResult.executionError;
      return {
        success: error === undefined && runTxResult.status !== 0,
        runTxResult,
        error,
      };
    } catch (error) {
      return { success: false, error: error as Error };
    } finally {
      await executionContext.stateManager.revert();
    }
  }

  private _copyTransactionWithGasLimit(
    transaction: any,
    gasLimit: bigint
  ): any {
    const Transaction = this._runtime.txQrl?.DynamicFeeTransaction;
    if (Transaction === undefined) {
      throw new InvalidInputError(
        "QRL transaction constructor is unavailable for gas estimation"
      );
    }

    return new Transaction({
      chainId: transaction.chainId,
      nonce: transaction.nonce,
      gasTipCap: transaction.gasTipCap,
      gasFeeCap: transaction.gasFeeCap,
      gasLimit,
      to: transaction.to,
      value: transaction.value,
      data: transaction.data,
      accessList: transaction.accessList,
      descriptor: transaction.descriptor,
      extraParams: transaction.extraParams,
      signature: transaction.signature,
      publicKey: transaction.publicKey,
    });
  }

  private async _buildBlockFromPending(
    latestBlock: Block,
    timestamp: bigint,
    stateManager: any
  ): Promise<Block> {
    const one: bigint = (global as any).BigInt(1);
    const latestBlockNumber: bigint = latestBlock.header.number;
    const blockNumber = latestBlockNumber + one;
    let cumulativeGasUsed: bigint = (global as any).BigInt(0);
    const transactions = this._pendingTransactions.map(
      (entry) => entry.transaction
    );
    const receipts = this._pendingTransactions.map((entry, index) => {
      cumulativeGasUsed += entry.runTxResult.gasUsed;
      return this._runtime.vmQrl.createReceiptFromRunTxResult({
        result: entry.runTxResult,
        blockNumber,
        transactionIndex: index,
        cumulativeGasUsed,
      });
    });
    const transactionsRoot = await this._runtime.blockQrl.genTransactionsRoot(
      transactions
    );
    const receiptsRoot = await this._runtime.blockQrl.genReceiptsRoot(receipts);
    const stateRoot = await stateManager.getStateRoot();
    const draftBlock = new this._runtime.blockQrl.Block({
      header: {
        parentHash: latestBlock.hash(),
        number: blockNumber,
        timestamp,
        gasLimit: this._context.gasLimit ?? latestBlock.header.gasLimit,
        baseFee: this._baseFeeAfter(latestBlock),
        coinbase: this._context.coinbase ?? latestBlock.header.coinbase,
        random: this._calculateNextBlockRandom(latestBlock),
        transactionsRoot,
        receiptsRoot,
        stateRoot,
      },
      transactions,
      receipts,
    });
    const blockHash = draftBlock.hash();
    let logIndexStart = 0;
    const includedReceipts = receipts.map((receipt, index) => {
      const includedReceipt = receipt.withInclusion({
        blockHash,
        blockNumber,
        transactionIndex: index,
        cumulativeGasUsed: receipt.cumulativeGasUsed,
        logIndexStart,
      });
      logIndexStart += receipt.logs.length;
      return includedReceipt;
    });

    return new this._runtime.blockQrl.Block({
      header: draftBlock.header,
      transactions,
      receipts: includedReceipts,
    });
  }

  private async _minePendingBlock(): Promise<Block> {
    const stateManager = this._pendingStateManager;
    const timestamp = this._pendingBlockTimestamp;
    if (stateManager === undefined || timestamp === undefined) {
      throw new InvalidInputError("Pending block state is unavailable");
    }

    const latestBlock = await this._getLatestBlock();
    const stateBefore = this._stateManager.shallowCopy();
    const block = await this._buildBlockFromPending(
      latestBlock,
      timestamp,
      stateManager
    );
    let blockWasStored = false;

    try {
      await this._putBlock(block);
      blockWasStored = true;
      this._replaceStateManager(stateManager);
      this._rememberStateBeforeBlock(block, stateBefore);
      this._pendingTransactions.forEach((entry, index) => {
        this._indexMinedTransaction(
          entry.transactionHash,
          entry.transaction,
          entry.sender,
          block.receipts[index],
          block
        );
      });
      this._pendingTransactions.splice(0);
      this._pendingStateManager = undefined;
      this._pendingVm = undefined;
      this._pendingBlockTimestamp = undefined;
      this._notifyBlockSubscriptions(block);
      return block;
    } catch (error) {
      if (blockWasStored) {
        await this._deleteBlock(block.hash());
      }
      throw error;
    }
  }

  private async _getRawTransactionSender(transaction: any): Promise<any> {
    const signer = this._rawTransactionSigner;
    if (signer === undefined) {
      throw new InvalidInputError("Raw transaction signer is not configured");
    }

    const chainId: bigint = this._context.chainId ?? (global as any).BigInt(1);
    if (transaction.chainId !== chainId) {
      throw new InvalidInputError(
        `invalid sender: invalid chain id for signer: have ${transaction.chainId} want ${chainId}`
      );
    }

    let signatureIsValid = false;
    try {
      signatureIsValid = await signer.verify(transaction);
    } catch (_error) {
      signatureIsValid = false;
    }
    if (!signatureIsValid) {
      throw new InvalidInputError(
        "invalid sender: invalid ML-DSA-87 signature: verification failed"
      );
    }

    try {
      return await signer.sender(transaction);
    } catch (_error) {
      throw new InvalidInputError("invalid sender");
    }
  }

  private async _runTransactionInPendingBlock(
    transaction: any,
    sender: any
  ): Promise<RunTransactionResult> {
    const latestBlock = await this._getLatestBlock();
    const isFirstPendingTransaction = this._pendingTransactions.length === 0;
    const timestamp =
      this._pendingBlockTimestamp ??
      this._calculateNextBlockTimestamp(latestBlock);
    const stateManager =
      this._pendingStateManager ?? this._stateManager.shallowCopy();
    const vm = this._pendingVm ?? this._createVm(stateManager);
    const stateBefore = stateManager.shallowCopy();
    const transactionHash: Uint8Array = transaction.hash();
    const one: bigint = (global as any).BigInt(1);
    const latestBlockNumber: bigint = latestBlock.header.number;
    let runTxResult: any;

    try {
      runTxResult = await vm.runTx({
        tx: transaction,
        sender,
        context: {
          chainId: this._context.chainId ?? (global as any).BigInt(1),
          baseFee: this._baseFeeAfter(latestBlock),
          coinbase: this._context.coinbase ?? latestBlock.header.coinbase,
          blockNumber: latestBlockNumber + one,
          timestamp,
          gasLimit: this._context.gasLimit ?? latestBlock.header.gasLimit,
          noBaseFee: this._context.noBaseFee ?? true,
          ...(await this._getNextBlockEnvironment(latestBlock)),
        },
      });
    } catch (error) {
      if (!isFirstPendingTransaction) {
        this._pendingStateManager = stateBefore;
        this._pendingVm = this._createVm(stateBefore);
      }
      throw error;
    }

    if (isFirstPendingTransaction) {
      this._pendingStateManager = stateManager;
      this._pendingVm = vm;
      this._pendingBlockTimestamp = timestamp;
      this._consumeTimeControls();
    }

    const actualSender = runTxResult.sender ?? sender;
    this._pendingTransactions.push({
      transaction,
      transactionHash: new Uint8Array(transactionHash),
      sender: actualSender,
      runTxResult,
    });
    this._transactionsByHash.set(hashKey(transactionHash), {
      transaction,
      sender: actualSender,
    });
    this._notifyPendingTransactionSubscriptions(transaction, actualSender);

    return { transaction, runTxResult };
  }

  private async _runTransactionInNewBlock(
    transaction: any,
    sender: any
  ): Promise<RunTransactionInNewBlockResult> {
    const latestBlock = await this._getLatestBlock();
    const one: bigint = (global as any).BigInt(1);
    const latestBlockNumber: bigint = latestBlock.header.number;
    const blockNumber = latestBlockNumber + one;
    const timestamp = this._calculateNextBlockTimestamp(latestBlock);
    const transactionHash: Uint8Array = transaction.hash();
    const stateBefore = this._stateManager.shallowCopy();
    let storedBlock: Block | undefined;

    await this._stateManager.checkpoint();
    try {
      const runTxResult = await this._vm.runTx({
        tx: transaction,
        sender,
        context: {
          chainId: this._context.chainId ?? one,
          baseFee: this._baseFeeAfter(latestBlock),
          coinbase: this._context.coinbase ?? latestBlock.header.coinbase,
          blockNumber,
          timestamp,
          gasLimit: this._context.gasLimit ?? latestBlock.header.gasLimit,
          noBaseFee: this._context.noBaseFee ?? true,
          ...(await this._getNextBlockEnvironment(latestBlock)),
        },
      });
      const receipt = this._runtime.vmQrl.createReceiptFromRunTxResult({
        result: runTxResult,
        blockNumber,
        transactionIndex: 0,
        cumulativeGasUsed: runTxResult.gasUsed,
      });
      const transactions = [transaction];
      const receipts = [receipt];
      const transactionsRoot = await this._runtime.blockQrl.genTransactionsRoot(
        transactions
      );
      const receiptsRoot = await this._runtime.blockQrl.genReceiptsRoot(
        receipts
      );
      const stateRoot = await this._stateManager.getStateRoot();
      const draftBlock = new this._runtime.blockQrl.Block({
        header: {
          parentHash: latestBlock.hash(),
          number: blockNumber,
          timestamp,
          gasLimit: this._context.gasLimit ?? latestBlock.header.gasLimit,
          baseFee: this._baseFeeAfter(latestBlock),
          coinbase: this._context.coinbase ?? latestBlock.header.coinbase,
          random: this._calculateNextBlockRandom(latestBlock),
          transactionsRoot,
          receiptsRoot,
          stateRoot,
        },
        transactions,
        receipts,
      });
      const includedReceipt = receipt.withInclusion({
        blockHash: draftBlock.hash(),
        blockNumber,
        transactionIndex: 0,
        cumulativeGasUsed: receipt.cumulativeGasUsed,
        logIndexStart: 0,
      });
      const block = new this._runtime.blockQrl.Block({
        header: draftBlock.header,
        transactions,
        receipts: [includedReceipt],
      });

      await this._putBlock(block);
      storedBlock = block;
      await this._stateManager.commit();
      this._rememberStateBeforeBlock(block, stateBefore);
      this._indexMinedTransaction(
        transactionHash,
        transaction,
        sender,
        includedReceipt,
        block
      );
      this._consumeTimeControls();
      this._notifyPendingTransactionSubscriptions(transaction, sender);
      this._notifyBlockSubscriptions(block);

      return {
        transaction,
        runTxResult,
        receipt: includedReceipt,
        block,
      };
    } catch (error) {
      if (storedBlock !== undefined) {
        await this._deleteBlock(storedBlock.hash());
      }
      await this._stateManager.revert();
      throw error;
    }
  }

  private _createVm(
    stateManager: any,
    emitConsoleLogs: boolean = true,
    traceListener?: any
  ): any {
    const consoleTraceListener = emitConsoleLogs
      ? createQrlConsoleLogTraceListener(this._consoleLogListener)
      : undefined;
    const qrvm = new this._runtime.qrvmQrl.QRVM({
      stateManager,
      allowUnlimitedContractSize: this._allowUnlimitedContractSize,
      traceListener: combineQrlTraceListeners(
        consoleTraceListener,
        traceListener
      ),
    });
    return new this._runtime.vmQrl.VM({
      stateManager,
      qrvm,
      context: this._context,
    });
  }

  private _replaceStateManager(stateManager: any): void {
    this._vm = this._createVm(stateManager);
    this._stateManager = stateManager;
  }

  private _rememberStateBeforeBlock(block: Block, stateManager: any): void {
    this._stateBeforeByBlock.set(hashKey(block.hash()), stateManager);
  }

  private _indexMinedTransaction(
    transactionHash: Uint8Array,
    transaction: any,
    sender: any,
    receipt: any,
    block: Block
  ): void {
    const key = hashKey(transactionHash);
    this._transactionsByHash.set(key, { transaction, sender });
    this._receiptsByTransactionHash.set(key, receipt);
    this._transactionHashToBlockHash.set(key, new Uint8Array(block.hash()));
  }

  private _calculateNextBlockTimestamp(
    latestBlock: Block,
    explicitTimestamp?: bigint
  ): bigint {
    const latestBlockTimestamp: bigint = latestBlock.header.timestamp;
    const timestamp =
      explicitTimestamp ??
      this._nextBlockTimestamp ??
      this._timeAfter(latestBlockTimestamp) + this._pendingTimeIncrease;

    // tslint:disable-next-line:strict-comparisons
    if (timestamp <= latestBlockTimestamp) {
      throw new InvalidInputError(
        `timestamp ${timestamp} is not greater than the latest block timestamp ${latestBlockTimestamp}`
      );
    }

    return timestamp;
  }

  /**
   * The `random` of the header of the block after `parent`, which is what
   * PREVRANDAO pushes in that block. go-qrl takes it from the beacon chain.
   * The local network has none, so every block derives its own from the block
   * before it: it differs from block to block, and is the same in every run.
   */
  private _calculateNextBlockRandom(parent: Block): Uint8Array {
    return new Uint8Array(keccak_512.arrayBuffer(parent.header.random));
  }

  /**
   * What PREVRANDAO and BLOCKHASH answer with in a block: the `random` of its
   * header, and the hashes of the blocks before it that BLOCKHASH reaches.
   */
  private async _getBlockEnvironment(
    blockNumber: bigint,
    random: Uint8Array
  ): Promise<QrlBlockEnvironment> {
    const zero: bigint = (global as any).BigInt(0);
    const one: bigint = (global as any).BigInt(1);
    const blockHashes = new Map<bigint, Uint8Array>();

    let ancestorNumber = blockNumber;
    for (
      let reached = 0;
      // tslint:disable-next-line:strict-comparisons
      reached < BLOCK_HASH_WINDOW && ancestorNumber > zero;
      reached++
    ) {
      ancestorNumber -= one;
      const ancestor = await this._getBlock(ancestorNumber);
      if (ancestor !== undefined) {
        blockHashes.set(ancestorNumber, ancestor.hash());
      }
    }

    return {
      prevRandao: (global as any).BigInt(bufferToRpcData(random)),
      blockHashes,
    };
  }

  /** The block environment of the block that is mined next. */
  private async _getNextBlockEnvironment(
    latestBlock: Block
  ): Promise<QrlBlockEnvironment> {
    const one: bigint = (global as any).BigInt(1);
    const latestBlockNumber: bigint = latestBlock.header.number;
    return this._getBlockEnvironment(
      latestBlockNumber + one,
      this._calculateNextBlockRandom(latestBlock)
    );
  }

  private _hasBaseFee(): boolean {
    return this._context.noBaseFee === false;
  }

  /**
   * The base fee of the block after `parent`. On a chain with a base fee it
   * moves as go-qrl moves it: it stays where the parent used half of its gas
   * limit, and goes up or down by an eighth at most with what the parent used
   * above or below that. On a chain without one it is the parent's.
   */
  private _baseFeeAfter(parent: Block): bigint {
    if (this._context.baseFee !== undefined) {
      return this._context.baseFee;
    }

    if (
      this._hasBaseFee() &&
      typeof parent.header.calcNextBaseFee === "function"
    ) {
      return parent.header.calcNextBaseFee();
    }

    return parent.header.baseFee;
  }

  /**
   * The time of a block that nobody set a time for. With a clock it is the
   * time on the clock, as on a go-qrl node, or one second after the parent
   * block where the clock is not past it. Without a clock it is one second
   * after the parent block.
   */
  private _timeAfter(parentTimestamp: bigint): bigint {
    const one: bigint = (global as any).BigInt(1);
    const next = parentTimestamp + one;
    if (this._clock === undefined) {
      return next;
    }

    const now = this._clock();
    // tslint:disable-next-line:strict-comparisons
    return now > next ? now : next;
  }

  private _consumeTimeControls(explicitTimestamp?: bigint): void {
    if (explicitTimestamp !== undefined) {
      return;
    }

    if (this._nextBlockTimestamp !== undefined) {
      this._nextBlockTimestamp = undefined;
      return;
    }

    this._pendingTimeIncrease = (global as any).BigInt(0);
  }

  private _resetFilterCursors(latest: bigint): void {
    const one: bigint = (global as any).BigInt(1);
    for (const filter of this._filters.values()) {
      if (filter.type === "block") {
        // tslint:disable-next-line:strict-comparisons
        if (filter.lastBlock > latest) {
          filter.lastBlock = latest;
        }
        continue;
      }
      if (filter.type === "log") {
        // tslint:disable-next-line:strict-comparisons
        if (filter.nextBlock > latest + one) {
          filter.nextBlock = latest + one;
        }
        continue;
      }
      filter.reported.clear();
    }
  }

  private _registerSubscription(subscription: QRLSubscription): bigint {
    const id = this._nextSubscriptionId;
    this._nextSubscriptionId += (global as any).BigInt(1);
    this._subscriptions.set(filterKey(id), subscription);
    return id;
  }

  private _notifyPendingTransactionSubscriptions(
    transaction: any,
    sender: any
  ): void {
    for (const [id, subscription] of this._subscriptions) {
      if (subscription.type !== "newPendingTransactions") {
        continue;
      }

      const result = subscription.fullObjects
        ? getPendingRpcTransaction(transaction, sender)
        : bufferToRpcData(transaction.hash());
      this._emitSubscription(id, result);
    }
  }

  private _notifyBlockSubscriptions(block: Block): void {
    for (const [id, subscription] of this._subscriptions) {
      if (subscription.type === "newHeads") {
        this._emitSubscription(id, getRpcBlockHeader(block));
        continue;
      }
      if (
        subscription.type !== "logs" ||
        !subscriptionMatchesBlock(subscription, block.header.number)
      ) {
        continue;
      }

      for (const log of formatMatchingLogs(block, subscription.criteria)) {
        this._emitSubscription(id, log);
      }
    }
  }

  private _notifyRemovedLogSubscriptions(block: Block): void {
    for (const [id, subscription] of this._subscriptions) {
      if (
        subscription.type !== "logs" ||
        !subscriptionMatchesBlock(subscription, block.header.number)
      ) {
        continue;
      }

      for (const log of formatMatchingLogs(block, subscription.criteria)) {
        this._emitSubscription(id, { ...log, removed: true });
      }
    }
  }

  private _emitSubscription(id: string, result: unknown): void {
    try {
      this.emit("ethEvent", {
        filterId: (global as any).BigInt(id),
        result,
      });
    } catch (_error) {
      // Subscription listeners must not interrupt transaction processing.
    }
  }

  private async _getBlocksAfter(blockNumber: bigint): Promise<Block[]> {
    if (!this._hasLogSubscriptions()) {
      return [];
    }

    const latest = await this.getLatestBlockNumber();
    const one: bigint = (global as any).BigInt(1);
    const blocks: Block[] = [];
    for (
      let number = blockNumber + one;
      // tslint:disable-next-line:strict-comparisons
      number <= latest;
      number += one
    ) {
      const block = await this.getBlockByNumber(number);
      if (block !== undefined) {
        blocks.push(block);
      }
    }
    return blocks;
  }

  private _hasLogSubscriptions(): boolean {
    for (const subscription of this._subscriptions.values()) {
      if (subscription.type === "logs") {
        return true;
      }
    }
    return false;
  }

  private _registerFilter(filter: QRLInstalledFilter): bigint {
    this._sweepExpiredFilters();
    const id = this._nextFilterId;
    this._nextFilterId += (global as any).BigInt(1);
    this._filters.set(filterKey(id), filter);
    this._scheduleFilterSweep();
    return id;
  }

  private _lookupFilter(filterId: bigint): QRLInstalledFilter | undefined {
    this._sweepExpiredFilters();
    const filter = this._filters.get(filterKey(filterId));
    if (filter === undefined) {
      return undefined;
    }
    filter.deadline = this._filterDeadline();
    this._scheduleFilterSweep();
    return filter;
  }

  private _filterDeadline(): number {
    return this._filterNow() + QRL_FILTER_DEADLINE_MS;
  }

  private _sweepExpiredFilters(): void {
    const now = this._filterNow();
    for (const [id, filter] of this._filters) {
      if (filter.deadline <= now) {
        this._filters.delete(id);
      }
    }
  }

  private _scheduleFilterSweep(): void {
    if (this._filterExpiryTimer !== undefined) {
      clearTimeout(this._filterExpiryTimer);
      this._filterExpiryTimer = undefined;
    }

    let earliest: number | undefined;
    for (const filter of this._filters.values()) {
      if (earliest === undefined || filter.deadline < earliest) {
        earliest = filter.deadline;
      }
    }
    if (earliest === undefined) {
      return;
    }

    const delay = Math.max(0, earliest - this._filterNow());
    this._filterExpiryTimer = setTimeout(() => {
      this._filterExpiryTimer = undefined;
      this._sweepExpiredFilters();
      this._scheduleFilterSweep();
    }, delay);
    this._filterExpiryTimer.unref?.();
  }

  private async _putBlock(block: Block): Promise<void> {
    return new Promise((resolve, reject) => {
      this._blockchain.putBlock(block, (error) => {
        if (error !== null) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }

  private _initLocalAccounts(localAccounts: LocalAccount[]): void {
    for (const account of localAccounts) {
      this._localAccounts.set(accountKey(account.address), account.address);
    }
  }

  private _getLocalAccount(sender: any): any {
    const key = accountKey(sender);
    const account = this._localAccounts.get(key);
    if (account === undefined) {
      throw new InvalidInputError("unknown account");
    }
    return account;
  }

  private async _deleteBlock(blockHash: Uint8Array): Promise<void> {
    return new Promise((resolve, reject) => {
      this._blockchain.delBlock(blockHash, (error) => {
        if (error !== null) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
}

function opcodeNameOf(runtime: QrlNodeRuntime): (opcode: number) => string {
  const opcodeName = runtime.vmQrl.opcodeName;
  if (opcodeName === undefined) {
    throw new InvalidInputError("QRL opcode names are unavailable");
  }
  return opcodeName;
}

// What a transaction that is about to be run is traced with. As in
// go-qrl, the tracer a trace names is made for each transaction: one that
// cannot be made is refused when there is a transaction to trace.
function traceOf(
  runtime: QrlNodeRuntime,
  config: QrlTraceConfig,
  run: {
    transaction: any;
    sender: any;
    coinbase: any;
    stateManager: any;
    blockHash?: Uint8Array;
    blockNumber?: bigint;
    transactionHash?: Uint8Array;
    transactionIndex?: number;
  }
): QrlTrace {
  const spec = tracerOf(config);
  if (spec === undefined) {
    const opcodeName = opcodeNameOf(runtime);
    const collector = structLogCollectorOf(
      config,
      run.transaction,
      run.stateManager
    );
    return {
      listener: collector.listener,
      result: async (outcome) =>
        getRpcDebugTrace(outcome, await collector.finish(), opcodeName),
    };
  }

  const utilQrl = runtime.utilQrl;
  const isPrecompile = runtime.qrvmQrl.isPrecompile;
  if (utilQrl === undefined || isPrecompile === undefined) {
    throw new InvalidInputError("QRL address helpers are unavailable");
  }
  const tracer = createTracer(spec, {
    ...run,
    addresses: {
      isPrecompile,
      fromBytes: (bytes) => utilQrl.Address.fromBytes(bytes),
      ofCreate: (creator, nonce) =>
        utilQrl.createContractAddress(creator, nonce),
      ofCreate2: (creator, salt, initCodeHash) =>
        utilQrl.createContractAddress2(creator, salt, initCodeHash),
    },
  });
  return {
    listener: tracer.listener,
    result: (outcome) =>
      tracer.finish({
        gasUsed: outcome.gasUsed,
        returnValue: outcome.returnValue,
        errorMessage: outcome.failed
          ? outcome.errorMessage ?? "execution failed"
          : undefined,
        createdAddress: outcome.createdAddress,
      }),
  };
}

// The steps of a run of a transaction on a state, as go-qrl logs them.
function structLogCollectorOf(
  config: QrlTraceConfig,
  transaction: any,
  stateManager: any
) {
  return createStructLogCollector(config, {
    to: transaction.to,
    readStorage: (address, slot) => stateManager.getStorage(address, slot),
  });
}

function replayResultOf(
  transaction: any,
  result: any
): QrlTransactionReplayResult {
  return {
    gasUsed: result.gasUsed,
    gasLimit: transaction.gasLimit,
    returnValue: result.returnValue,
    failed: result.status === 0,
    errorMessage: result.executionError?.message,
    createdAddress: result.createdAddress,
  };
}

function combineQrlTraceListeners(
  first: any | undefined,
  second: any | undefined
): any | undefined {
  if (first === undefined) {
    return second;
  }
  if (second === undefined) {
    return first;
  }

  const both: any = {
    enterFrame: (frame: any) => {
      callTraceListener(first.enterFrame, frame);
      callTraceListener(second.enterFrame, frame);
    },
    exitFrame: (frame: any) => {
      callTraceListener(first.exitFrame, frame);
      callTraceListener(second.exitFrame, frame);
    },
    step: (step: any) => {
      callTraceListener(first.step, step);
      callTraceListener(second.step, step);
    },
    precompile: (frame: any) => {
      callTraceListener(first.precompile, frame);
      callTraceListener(second.precompile, frame);
    },
  };
  // The runtime only keeps track of the step a call fails at for a listener
  // that asks for it.
  if (first.fault !== undefined || second.fault !== undefined) {
    both.fault = (fault: any) => {
      callTraceListener(first.fault, fault);
      callTraceListener(second.fault, fault);
    };
  }
  return both;
}

function callTraceListener(
  callback: ((value: any) => void) | undefined,
  value: any
): void {
  try {
    callback?.(value);
  } catch {
    // Observers are diagnostic and must never affect VM execution.
  }
}

function filterKey(id: bigint): string {
  return id.toString();
}

function minBigInt(left: bigint, right: bigint): bigint {
  // tslint:disable-next-line:strict-comparisons
  return left < right ? left : right;
}

function formatMatchingLogs(
  block: Block,
  filter: QRLLogFilter
): RpcLogOutput[] {
  return collectMatchingLogs(block as any, filter).map((log) =>
    getRpcLog(log as any)
  );
}

function getPendingRpcTransaction(transaction: any, sender: any): any {
  return getRpcTransaction(transaction, undefined, undefined, false, sender);
}

function getRpcBlockHeader(block: Block): any {
  if (typeof block.header.toJSON === "function") {
    return block.header.toJSON();
  }

  return {
    hash: bufferToRpcData(block.hash()),
    parentHash: bufferToRpcData(block.header.parentHash),
    number: numberToRpcQuantity(block.header.number),
    timestamp: numberToRpcQuantity(block.header.timestamp),
  };
}

function subscriptionMatchesBlock(
  subscription: Extract<QRLSubscription, { type: "logs" }>,
  blockNumber: bigint
): boolean {
  if (subscription.fromBound !== undefined) {
    // tslint:disable-next-line:strict-comparisons
    if (blockNumber < subscription.fromBound) {
      return false;
    }
  }
  if (subscription.toBound !== undefined) {
    // tslint:disable-next-line:strict-comparisons
    if (blockNumber > subscription.toBound) {
      return false;
    }
  }
  return true;
}

/**
 * The block a call runs in, with what the request overrides of it, as go-qrl
 * overrides it: its number, its time, its gas limit, its coinbase, its
 * random value and its base fee.
 */
function withBlockOverrides(context: any, overrides?: BlockOverrides): any {
  if (overrides === undefined) {
    return context;
  }
  return {
    ...context,
    ...(overrides.number === undefined
      ? {}
      : { blockNumber: overrides.number }),
    ...(overrides.time === undefined ? {} : { timestamp: overrides.time }),
    ...(overrides.gasLimit === undefined
      ? {}
      : { gasLimit: overrides.gasLimit }),
    ...(overrides.coinbase === undefined
      ? {}
      : { coinbase: overrides.coinbase }),
    ...(overrides.random === undefined
      ? {}
      : {
          prevRandao: (global as any).BigInt(bufferToRpcData(overrides.random)),
        }),
    ...(overrides.baseFee === undefined ? {} : { baseFee: overrides.baseFee }),
  };
}

function hasBlockOverrides(options: MineBlockOptions): boolean {
  return (
    options.timestamp !== undefined ||
    options.gasLimit !== undefined ||
    options.baseFee !== undefined ||
    options.coinbase !== undefined
  );
}

function cloneHashMap(
  source: Map<string, Uint8Array>
): Map<string, Uint8Array> {
  return new Map(
    [...source].map(([key, hash]) => [key, new Uint8Array(hash)] as const)
  );
}

function replaceMap<KeyT, ValueT>(
  target: Map<KeyT, ValueT>,
  source: Map<KeyT, ValueT>
): void {
  target.clear();
  for (const [key, value] of source) {
    target.set(key, value);
  }
}

// The frame a trace of a transaction, or of a call run as one, starts from.
function createRootTraceFrame(transaction: any, sender: any): QrlTraceFrame {
  return {
    kind: transaction.to === undefined ? "create" : "call",
    depth: 0,
    target: transaction.to,
    from: sender,
    input: transaction.data,
    value: transaction.value,
    gasLimit: transaction.gasLimit,
    code:
      transaction.to === undefined
        ? new Uint8Array(transaction.data)
        : undefined,
    steps: [],
    children: [],
  };
}

function hashKey(hash: Uint8Array): string {
  return Buffer.from(hash).toString("hex").toLowerCase();
}

function accountKey(address: any): string {
  return address.toString().toLowerCase();
}
