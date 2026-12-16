import { bigintToBytes, rlpEncode } from "./proof";
import { StructLog } from "./struct-logs";

// go-qrl has one transaction type.
const DYNAMIC_FEE_TX_TYPE = 2;

interface QrlAddressLike {
  toString(): string;
}

interface QrlAccessTupleLike {
  address: QrlAddressLike;
  storageKeys: ReadonlyArray<Uint8Array>;
}

interface QrlWithdrawalLike {
  index: bigint;
  validatorIndex: bigint;
  address: QrlAddressLike;
  amount: bigint;
}

interface QrlTransactionLike {
  type: number | bigint;
  chainId: bigint;
  nonce: bigint;
  to?: QrlAddressLike;
  gasLimit: bigint;
  gasFeeCap: bigint;
  gasTipCap: bigint;
  value: bigint;
  data: Uint8Array;
  accessList: ReadonlyArray<QrlAccessTupleLike>;
  descriptor: Uint8Array;
  extraParams: Uint8Array;
  signature: Uint8Array;
  publicKey: Uint8Array;
  hash(): Uint8Array;
}

interface QrlLogLike {
  address: QrlAddressLike;
  topics: ReadonlyArray<Uint8Array>;
  data: Uint8Array;
  blockNumber?: bigint;
  txHash?: Uint8Array;
  txIndex?: number;
  blockHash?: Uint8Array;
  index?: number;
  removed: boolean;
}

interface QrlReceiptLike {
  txHash: Uint8Array;
  blockHash?: Uint8Array;
  blockNumber?: bigint;
  transactionIndex?: number;
  from: QrlAddressLike;
  to?: QrlAddressLike;
  createdAddress?: QrlAddressLike;
  status: 0 | 1;
  gasUsed: bigint;
  cumulativeGasUsed: bigint;
  effectiveGasPrice?: bigint;
  logs: ReadonlyArray<QrlLogLike>;
  logsBloom: Uint8Array;
}

interface QrlBlockLike {
  header: {
    parentHash: Uint8Array;
    number: bigint;
    timestamp: bigint;
    gasLimit: bigint;
    gasUsed: bigint;
    baseFee: bigint;
    coinbase: QrlAddressLike;
    stateRoot: Uint8Array;
    transactionsRoot: Uint8Array;
    receiptsRoot: Uint8Array;
    logsBloom: Uint8Array;
    random: Uint8Array;
    extraData: Uint8Array;
    withdrawalsRoot: Uint8Array;
  };
  transactions: ReadonlyArray<QrlTransactionLike>;
  withdrawals: ReadonlyArray<QrlWithdrawalLike>;
  receipts: ReadonlyArray<QrlReceiptLike>;
  hash(): Uint8Array;
  size(): number;
}

// The hash and the miner of the pending block are null, as from go-qrl: it
// is not sealed yet.
export interface RpcHeaderOutput {
  hash: string | null;
  parentHash: string;
  number: string;
  timestamp: string;
  gasLimit: string;
  gasUsed: string;
  baseFeePerGas: string;
  miner: string | null;
  stateRoot: string;
  transactionsRoot: string;
  receiptsRoot: string;
  logsBloom: string;
  prevRandao: string;
  extraData: string;
  withdrawalsRoot: string;
}

export interface RpcBlockOutput extends RpcHeaderOutput {
  size: string;
  transactions: string[] | RpcTransactionOutput[];
  withdrawals: RpcWithdrawalOutput[];
}

export interface RpcWithdrawalOutput {
  index: string;
  validatorIndex: string;
  address: string;
  amount: string;
}

export interface RpcAccessTupleOutput {
  address: string;
  storageKeys: string[];
}

export interface RpcTransactionOutput {
  hash: string;
  type: string;
  chainId: string;
  nonce: string;
  from?: string;
  to: string | null;
  gas: string;
  gasPrice: string;
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
  value: string;
  input: string;
  accessList: RpcAccessTupleOutput[];
  descriptor: string;
  extraParams: string;
  publicKey: string;
  signature: string;
  blockHash: string | null;
  blockNumber: string | null;
  transactionIndex: string | null;
}

export interface RpcTransactionReceiptOutput {
  transactionHash: string;
  blockHash?: string;
  blockNumber?: string;
  transactionIndex?: string;
  from: string;
  to: string | null;
  contractAddress: string | null;
  type: string;
  status: string;
  gasUsed: string;
  cumulativeGasUsed: string;
  effectiveGasPrice?: string;
  logsBloom: string;
  logs: RpcLogOutput[];
}

export interface RpcLogOutput {
  address: string;
  topics: string[];
  data: string;
  blockNumber?: string;
  transactionHash?: string;
  transactionIndex?: string;
  blockHash?: string;
  logIndex?: string;
  removed: boolean;
}

// A step of go-qrl, with its fields in the order go-qrl writes them.
export interface RpcStructLogOutput {
  pc: number;
  op: string;
  gas: number;
  gasCost: number;
  depth: number;
  error?: string;
  stack?: string[];
  returnData?: string;
  memory?: string[];
  storage?: { [slot: string]: string };
  refund?: number;
}

export interface RpcDebugTraceOutput {
  gas: number;
  failed: boolean;
  returnValue: string;
  structLogs: RpcStructLogOutput[];
}

// tslint:disable only-korythos-error

export function numberToRpcQuantity(n: number | bigint): string {
  const normalized = typeof n === "number" ? (global as any).BigInt(n) : n;
  if (normalized < (global as any).BigInt(0)) {
    throw new Error("QRL quantity cannot be negative");
  }
  return `0x${normalized.toString(16)}`;
}

// What qrl_feeHistory is answered with. Without a block to answer with, it
// is the block number 0 and null for the ratios, as from go-qrl.
export interface RpcFeeHistoryOutput {
  oldestBlock: string;
  reward?: string[][];
  baseFeePerGas?: string[];
  gasUsedRatio: number[] | null;
}

export function bufferToRpcData(buffer: Uint8Array, pad: number = 0): string {
  let value = `0x${Buffer.from(buffer).toString("hex")}`;
  if (pad > 0 && value.length < pad + 2) {
    value = `0x${"0".repeat(pad + 2 - value.length)}${value.slice(2)}`;
  }
  return value;
}

/**
 * The header of a block: what the block is answered with, without its size,
 * its transactions and its withdrawals.
 */
export function getRpcHeader(
  block: QrlBlockLike,
  pending = false
): RpcHeaderOutput {
  return {
    hash: pending ? null : bufferToRpcData(block.hash()),
    parentHash: bufferToRpcData(block.header.parentHash),
    number: numberToRpcQuantity(block.header.number),
    timestamp: numberToRpcQuantity(block.header.timestamp),
    gasLimit: numberToRpcQuantity(block.header.gasLimit),
    gasUsed: numberToRpcQuantity(block.header.gasUsed),
    baseFeePerGas: numberToRpcQuantity(block.header.baseFee),
    miner: pending ? null : block.header.coinbase.toString(),
    stateRoot: bufferToRpcData(block.header.stateRoot),
    transactionsRoot: bufferToRpcData(block.header.transactionsRoot),
    receiptsRoot: bufferToRpcData(block.header.receiptsRoot),
    logsBloom: bufferToRpcData(block.header.logsBloom),
    prevRandao: bufferToRpcData(block.header.random),
    extraData: bufferToRpcData(block.header.extraData),
    withdrawalsRoot: bufferToRpcData(block.header.withdrawalsRoot),
  };
}

export function getRpcBlock(
  block: QrlBlockLike,
  includeTransactions = true,
  pending = false
): RpcBlockOutput {
  return {
    ...getRpcHeader(block, pending),
    size: numberToRpcQuantity(block.size()),
    transactions: includeTransactions
      ? block.transactions.map((tx, index) =>
          getRpcTransaction(
            tx,
            block,
            index,
            false,
            block.receipts[index]?.from
          )
        )
      : block.transactions.map((tx) => bufferToRpcData(tx.hash())),
    withdrawals: block.withdrawals.map((withdrawal) => ({
      index: numberToRpcQuantity(withdrawal.index),
      validatorIndex: numberToRpcQuantity(withdrawal.validatorIndex),
      address: withdrawal.address.toString(),
      amount: numberToRpcQuantity(withdrawal.amount),
    })),
  };
}

export function getRpcTransaction(
  tx: QrlTransactionLike,
  block?: QrlBlockLike,
  index?: number,
  txHashOnly?: false,
  from?: QrlAddressLike
): RpcTransactionOutput;

export function getRpcTransaction(
  tx: QrlTransactionLike,
  block: QrlBlockLike | undefined,
  index: number | undefined,
  txHashOnly: true,
  from?: QrlAddressLike
): string;

export function getRpcTransaction(
  tx: QrlTransactionLike,
  block?: QrlBlockLike,
  index?: number,
  txHashOnly?: boolean,
  from?: QrlAddressLike
): string | RpcTransactionOutput;

export function getRpcTransaction(
  tx: QrlTransactionLike,
  block?: QrlBlockLike,
  index?: number,
  txHashOnly = false,
  from?: QrlAddressLike
): string | RpcTransactionOutput {
  if (txHashOnly) {
    return bufferToRpcData(tx.hash());
  }

  return {
    hash: bufferToRpcData(tx.hash()),
    type: numberToRpcQuantity(tx.type),
    chainId: numberToRpcQuantity(tx.chainId),
    nonce: numberToRpcQuantity(tx.nonce),
    from: from?.toString(),
    to: tx.to === undefined ? null : tx.to.toString(),
    gas: numberToRpcQuantity(tx.gasLimit),
    gasPrice: numberToRpcQuantity(getRpcGasPrice(tx, block, index)),
    maxFeePerGas: numberToRpcQuantity(tx.gasFeeCap),
    maxPriorityFeePerGas: numberToRpcQuantity(tx.gasTipCap),
    value: numberToRpcQuantity(tx.value),
    input: bufferToRpcData(tx.data),
    accessList: tx.accessList.map((tuple) => ({
      address: tuple.address.toString(),
      storageKeys: tuple.storageKeys.map((key) => bufferToRpcData(key)),
    })),
    descriptor: bufferToRpcData(tx.descriptor),
    extraParams: bufferToRpcData(tx.extraParams),
    publicKey: bufferToRpcData(tx.publicKey),
    signature: bufferToRpcData(tx.signature),
    // go-qrl answers null, not nothing, for a transaction that is in no block.
    blockHash: block === undefined ? null : bufferToRpcData(block.hash()),
    blockNumber:
      block === undefined ? null : numberToRpcQuantity(block.header.number),
    transactionIndex: index === undefined ? null : numberToRpcQuantity(index),
  };
}

// A transaction by itself, as go-qrl writes one that is in no answer about
// the chain: without its sender, its gas price and its place in a block.
export type RpcTransactionJsonOutput = Omit<
  RpcTransactionOutput,
  "from" | "gasPrice" | "blockHash" | "blockNumber" | "transactionIndex"
>;

// What qrl_createAccessList is answered with: the list, the gas the
// transaction used with it, and what it failed with, if it failed.
export interface RpcAccessListOutput {
  accessList: RpcAccessTupleOutput[];
  error?: string;
  gasUsed: string;
}

// What qrl_getProof is answered with: the account, the nodes of the state
// trie that lead to it, and for each storage slot that was asked for its
// value and the nodes of the storage trie that lead to it.
export interface RpcProofOutput {
  address: string;
  accountProof: string[];
  balance: string;
  codeHash: string;
  nonce: string;
  storageHash: string;
  storageProof: Array<{ key: string; value: string; proof: string[] }>;
}

// What qrl_fillTransaction is answered with: the transaction and its bytes.
export interface RpcFilledTransactionOutput {
  raw: string;
  tx: RpcTransactionJsonOutput;
}

/**
 * The bytes of a receipt, as go-qrl encodes it and as the root of the
 * receipts of a block is taken of them: the type of its transaction, and
 * after it the status, the gas the block used up to it, its bloom and its
 * logs.
 */
export function getRpcRawReceipt(receipt: {
  status: 0 | 1;
  cumulativeGasUsed: bigint;
  logsBloom: Uint8Array;
  logs: ReadonlyArray<{
    address: { toBytes(): Uint8Array };
    topics: ReadonlyArray<Uint8Array>;
    data: Uint8Array;
  }>;
}): string {
  const encoded = rlpEncode([
    receipt.status === 1 ? new Uint8Array([1]) : new Uint8Array(0),
    bigintToBytes(receipt.cumulativeGasUsed),
    receipt.logsBloom,
    receipt.logs.map((log) => [
      log.address.toBytes(),
      log.topics.map((topic) => new Uint8Array(topic)),
      log.data,
    ]),
  ]);
  return bufferToRpcData(
    Buffer.concat([Buffer.from([DYNAMIC_FEE_TX_TYPE]), Buffer.from(encoded)])
  );
}

export function getRpcTransactionJson(
  tx: QrlTransactionLike
): RpcTransactionJsonOutput {
  const full = getRpcTransaction(tx);
  // In the order go-qrl writes them.
  return {
    type: full.type,
    chainId: full.chainId,
    nonce: full.nonce,
    to: full.to,
    gas: full.gas,
    maxPriorityFeePerGas: full.maxPriorityFeePerGas,
    maxFeePerGas: full.maxFeePerGas,
    value: full.value,
    input: full.input,
    accessList: full.accessList,
    descriptor: full.descriptor,
    extraParams: full.extraParams,
    signature: full.signature,
    publicKey: full.publicKey,
    hash: full.hash,
  };
}

// Like go-qrl: what a transaction in a block paid for each unit of gas, and
// the most a pending one may pay.
function getRpcGasPrice(
  tx: QrlTransactionLike,
  block?: QrlBlockLike,
  index?: number
): bigint {
  if (block === undefined) {
    return tx.gasFeeCap;
  }

  const paid =
    index === undefined ? undefined : block.receipts[index]?.effectiveGasPrice;
  if (paid !== undefined) {
    return paid;
  }

  const tipOverBaseFee = tx.gasTipCap + block.header.baseFee;
  // tslint:disable-next-line:strict-comparisons
  return tipOverBaseFee < tx.gasFeeCap ? tipOverBaseFee : tx.gasFeeCap;
}

export function getRpcTransactionReceipt(
  receipt: QrlReceiptLike
): RpcTransactionReceiptOutput {
  return {
    transactionHash: bufferToRpcData(receipt.txHash),
    blockHash:
      receipt.blockHash === undefined
        ? undefined
        : bufferToRpcData(receipt.blockHash),
    blockNumber:
      receipt.blockNumber === undefined
        ? undefined
        : numberToRpcQuantity(receipt.blockNumber),
    transactionIndex:
      receipt.transactionIndex === undefined
        ? undefined
        : numberToRpcQuantity(receipt.transactionIndex),
    from: receipt.from.toString(),
    // go-qrl answers null, not nothing, where there is no address.
    to: receipt.to === undefined ? null : receipt.to.toString(),
    contractAddress:
      receipt.createdAddress === undefined
        ? null
        : receipt.createdAddress.toString(),
    type: numberToRpcQuantity(DYNAMIC_FEE_TX_TYPE),
    status: numberToRpcQuantity(receipt.status),
    gasUsed: numberToRpcQuantity(receipt.gasUsed),
    cumulativeGasUsed: numberToRpcQuantity(receipt.cumulativeGasUsed),
    effectiveGasPrice:
      receipt.effectiveGasPrice === undefined
        ? undefined
        : numberToRpcQuantity(receipt.effectiveGasPrice),
    logsBloom: bufferToRpcData(receipt.logsBloom),
    logs: receipt.logs.map((log) => getRpcLog(log)),
  };
}

export function getRpcLog(log: QrlLogLike): RpcLogOutput {
  return {
    address: log.address.toString(),
    topics: log.topics.map((topic) => bufferToRpcData(topic)),
    data: bufferToRpcData(log.data),
    blockNumber:
      log.blockNumber === undefined
        ? undefined
        : numberToRpcQuantity(log.blockNumber),
    transactionHash:
      log.txHash === undefined ? undefined : bufferToRpcData(log.txHash),
    transactionIndex:
      log.txIndex === undefined ? undefined : numberToRpcQuantity(log.txIndex),
    blockHash:
      log.blockHash === undefined ? undefined : bufferToRpcData(log.blockHash),
    logIndex:
      log.index === undefined ? undefined : numberToRpcQuantity(log.index),
    removed: log.removed,
  };
}

export function getRpcDebugTrace(
  result: {
    gasUsed: bigint;
    returnValue: Uint8Array;
    failed: boolean;
    errorMessage?: string;
  },
  steps: StructLog[],
  opcodeName: (opcode: number) => string
): RpcDebugTraceOutput {
  // go-qrl returns what a run returned or reverted with, and nothing of one
  // that failed in another way.
  const returnsNothing =
    result.failed && !/execution reverted$/.test(result.errorMessage ?? "");
  return {
    gas: Number(result.gasUsed),
    failed: result.failed,
    // As from go-qrl: with its 0x, and 0x alone if nothing was returned.
    returnValue: returnsNothing ? "0x" : bufferToRpcData(result.returnValue),
    structLogs: steps.map((step) => {
      const output: RpcStructLogOutput = {
        pc: step.pc,
        op: getRpcTraceOpcodeName(step.opcode, opcodeName),
        gas: step.gas,
        gasCost: step.gasCost,
        depth: step.depth + 1,
      };
      if (step.error !== undefined) {
        output.error = step.error;
      }
      if (step.stack !== undefined) {
        output.stack = step.stack.map(
          (value) => `0x${(value as any).toString(16)}`
        );
      }
      if (step.returnData !== undefined && step.returnData.length > 0) {
        output.returnData = bufferToRpcData(step.returnData);
      }
      if (step.memory !== undefined) {
        output.memory = getRpcTraceMemory(step.memory);
      }
      if (step.storage !== undefined) {
        output.storage = {};
        for (const [slot, value] of step.storage) {
          output.storage[slot] = getRpcTraceStorageValue(value);
        }
      }
      if (step.refund !== 0) {
        output.refund = step.refund;
      }
      return output;
    }),
  };
}

// go-qrl writes the value of a slot as the hex of the text of its hex: of
// "0x" and its 128 digits, which makes 260 digits. The slot it writes as
// its 128 digits.
// go-qrl's words for a byte that is no instruction, which the runtime names
// in a way of its own.
function getRpcTraceOpcodeName(
  opcode: number,
  opcodeName: (opcode: number) => string
): string {
  const name = opcodeName(opcode);
  return name.startsWith("UNKNOWN")
    ? `opcode 0x${opcode.toString(16)} not defined`
    : name;
}

function getRpcTraceStorageValue(value: string): string {
  return Buffer.from(`0x${value}`, "ascii").toString("hex");
}

function getRpcTraceMemory(memory: Uint8Array): string[] {
  const words: string[] = [];
  for (let offset = 0; offset < memory.length; offset += 64) {
    words.push(
      Buffer.from(memory.slice(offset, offset + 64))
        .toString("hex")
        .padEnd(128, "0")
    );
  }
  return words;
}
