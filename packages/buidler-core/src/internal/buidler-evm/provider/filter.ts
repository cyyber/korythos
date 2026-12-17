import { keccak_512 } from "js-sha3";

import { toQrlChecksumAddress } from "../../qrl/address";

import { InvalidInputError } from "./errors";
import {
  LogAddress,
  LogTopics,
  OptionalBlockTag,
  readParam,
  rpcFilterRequest,
  RpcFilterRequest,
} from "./input";
import { bufferToRpcData, numberToRpcQuantity, RpcLogOutput } from "./output";
import { finalizedBlockNumber } from "./state-block";

// tslint:disable only-korythos-error no-bitwise strict-comparisons

const BIGINT_ZERO: bigint = (global as any).BigInt(0);
const BIGINT_ONE: bigint = (global as any).BigInt(1);
const QRL_LOGS_BLOOM_BYTES = 256;

export const LATEST_BLOCK: bigint = (global as any).BigInt(-1);
export const QRL_FILTER_DEADLINE_MS = 5 * 60 * 1000;

export type QRLNormalizedTopics = Array<Set<string> | null>;

export interface QRLLogFilter {
  fromBlock?: OptionalBlockTag;
  toBlock?: OptionalBlockTag;
  blockHash?: Uint8Array;
  addresses?: string[];
  topics?: QRLNormalizedTopics;
}

export type QRLInstalledFilter = (
  | {
      type: "log";
      criteria: QRLLogFilter;
      minimumBlock: bigint;
      nextBlock: bigint;
    }
  | { type: "block"; lastBlock: bigint }
  | { type: "pendingTx"; reported: Set<string> }
) & { deadline: number };

export type QRLSubscription =
  | { type: "newHeads" }
  // Told when the node starts or stops catching up with a network, which a
  // network of one node never does.
  | { type: "syncing" }
  | { type: "newPendingTransactions"; fullObjects: boolean }
  | {
      type: "logs";
      criteria: QRLLogFilter;
      fromBound?: bigint;
      toBound?: bigint;
    };

export interface FilterCriteria {
  fromBlock: bigint;
  toBlock: bigint;
  addresses: string[];
  normalizedTopics: QRLNormalizedTopics;
}

interface QrlLogLike {
  address: {
    toString(): string;
  };
  topics: ReadonlyArray<Uint8Array>;
}

interface QrlReceiptLike<LogT extends QrlLogLike> {
  logs: ReadonlyArray<LogT>;
}

interface QrlBlockLike<LogT extends QrlLogLike> {
  receipts: ReadonlyArray<QrlReceiptLike<LogT>>;
}

/**
 * The logs a request asks for, read as go-qrl reads them and refused in its
 * words: `argument` is the place of the filter among the parameters.
 */
export function parseLogFilter(
  value: unknown,
  argument: number = 0
): QRLLogFilter {
  return logFilterOf(readParam(rpcFilterRequest, value, argument));
}

/** The filter a request that has been read is for. */
export function logFilterOf(request: RpcFilterRequest): QRLLogFilter {
  return {
    fromBlock: request.fromBlock,
    toBlock: request.toBlock,
    blockHash: request.blockHash,
    addresses: normalizeLogAddresses(request.address),
    topics: normalizeLogTopics(request.topics),
  };
}

export function serializeLogCriteria(
  criteria: QRLLogFilter
): Record<string, unknown> {
  return {
    fromBlock: serializeBlockTag(criteria.fromBlock),
    toBlock: serializeBlockTag(criteria.toBlock),
    address: criteria.addresses,
    topics: criteria.topics?.map((topic) =>
      topic === null ? null : Array.from(topic)
    ),
  };
}

/**
 * Refuses the blocks of a filter that is to be installed as go-qrl refuses
 * them. It takes a filter of the logs to come, one of the blocks from a
 * number to another that is not before it, and one from a number on. A
 * filter of a block by its hash names no blocks, and is one of the logs to
 * come.
 */
export function refuseInstalledRange(criteria: {
  fromBlock?: OptionalBlockTag;
  toBlock?: OptionalBlockTag;
}): void {
  const from = criteria.fromBlock ?? "latest";
  const to = criteria.toBlock ?? "latest";
  if (from === "pending" || to === "pending") {
    throw new InvalidInputError("pending logs are not supported");
  }
  if (from === "latest" && to === "latest") {
    return;
  }
  const first = numberOfBlockTag(from);
  const last = numberOfBlockTag(to);
  if (
    first !== undefined &&
    // tslint:disable-next-line:strict-comparisons
    (to === "latest" || (last !== undefined && last >= first))
  ) {
    return;
  }
  throw new InvalidInputError("invalid block range params");
}

/**
 * The number a filter names a block by, where it names it by one: `earliest`
 * is block 0. The other tags name a block that moves.
 */
export function numberOfBlockTag(value: OptionalBlockTag): bigint | undefined {
  return value === "earliest"
    ? BIGINT_ZERO
    : typeof value === "bigint"
    ? value
    : undefined;
}

/**
 * The number of the block a query of logs names. One that names none means
 * the latest, as in go-qrl, and so does `safe` on a chain that mines by
 * itself. The block that is being made has no logs to ask for: a query that
 * names it is refused before this.
 */
export function resolveLogFilterBlock(
  value: OptionalBlockTag,
  latest: bigint
): bigint {
  if (value === "earliest") {
    return BIGINT_ZERO;
  }
  if (value === "finalized") {
    return finalizedBlockNumber(latest);
  }
  return typeof value === "bigint" ? value : latest;
}

/**
 * The first block an installed filter can tell a log of, as go-qrl has it:
 * the one it starts from, if it names it by a number. It tells of the logs
 * that come after it is installed, and of none that were there before.
 */
export function resolveInstalledFilterMinimum(value: OptionalBlockTag): bigint {
  return numberOfBlockTag(value) ?? BIGINT_ZERO;
}

export function maxBigInt(left: bigint, right: bigint): bigint {
  return left > right ? left : right;
}

export function collectMatchingLogs<LogT extends QrlLogLike>(
  block: QrlBlockLike<LogT>,
  filter: QRLLogFilter
): LogT[] {
  const logs: LogT[] = [];
  for (const receipt of block.receipts) {
    for (const log of receipt.logs) {
      if (matchesLogFilter(log, filter)) {
        logs.push(log);
      }
    }
  }
  return logs;
}

export function matchesLogFilter(
  log: QrlLogLike,
  filter: QRLLogFilter
): boolean {
  if (
    filter.addresses !== undefined &&
    !filter.addresses.includes(log.address.toString())
  ) {
    return false;
  }

  if (filter.topics === undefined) {
    return true;
  }

  return topicMatched(
    filter.topics,
    log.topics.map((topic) => bufferToRpcData(topic))
  );
}

export function filterLogs(
  logs: RpcLogOutput[],
  criteria: FilterCriteria
): RpcLogOutput[] {
  const filteredLogs: RpcLogOutput[] = [];
  for (const log of logs) {
    if (log.blockNumber === undefined) {
      continue;
    }

    const blockNumber = (global as any).BigInt(log.blockNumber);
    if (blockNumber < criteria.fromBlock) {
      continue;
    }

    if (criteria.toBlock !== LATEST_BLOCK && blockNumber > criteria.toBlock) {
      continue;
    }

    if (
      criteria.addresses.length !== 0 &&
      !criteria.addresses.includes(log.address)
    ) {
      continue;
    }

    if (!topicMatched(criteria.normalizedTopics, log.topics)) {
      continue;
    }

    filteredLogs.push(log);
  }

  return filteredLogs;
}

export function topicMatched(
  normalizedTopics: QRLNormalizedTopics,
  logTopics: string[]
): boolean {
  if (normalizedTopics.length > logTopics.length) {
    return false;
  }

  for (let i = 0; i < normalizedTopics.length; i++) {
    const acceptedTopics = normalizedTopics[i];
    if (acceptedTopics === null || acceptedTopics.size === 0) {
      continue;
    }
    if (!acceptedTopics.has(logTopics[i])) {
      return false;
    }
  }

  return true;
}

export function bloomFilter(
  bloom: Uint8Array,
  addresses: Uint8Array[],
  normalizedTopics: Array<Array<Uint8Array | null> | null>
): boolean {
  if (bloom.length !== QRL_LOGS_BLOOM_BYTES) {
    throw new Error(`Invalid QRL logs bloom length=${bloom.length}`);
  }

  if (
    addresses.length > 0 &&
    !addresses.some((address) => bloomContains(bloom, address))
  ) {
    return false;
  }

  for (const alternatives of normalizedTopics) {
    if (alternatives === null || alternatives.length === 0) {
      continue;
    }
    if (
      !alternatives.some(
        (topic) => topic !== null && bloomContains(bloom, topic)
      )
    ) {
      return false;
    }
  }

  return true;
}

function normalizeLogAddresses(addresses: LogAddress): string[] | undefined {
  if (addresses === undefined) {
    return undefined;
  }

  const values = Array.isArray(addresses) ? addresses : [addresses];
  if (values.length === 0) {
    return undefined;
  }
  return values.map((address) =>
    toQrlChecksumAddress(`Q${Buffer.from(address).toString("hex")}`)
  );
}

function normalizeLogTopics(
  topics: LogTopics
): QRLNormalizedTopics | undefined {
  if (topics === undefined) {
    return undefined;
  }
  return topics.map((entry) => {
    if (entry === null) {
      return null;
    }
    if (entry instanceof Uint8Array) {
      return new Set([bufferToRpcData(entry)]);
    }
    if (entry.length === 0 || entry.some((topic) => topic === null)) {
      return null;
    }
    return new Set(entry.map((topic) => bufferToRpcData(topic as Uint8Array)));
  });
}

// go-qrl takes the three bloom bits of a value from the first six bytes of
// its Keccak-512 hash.
function bloomContains(bloom: Uint8Array, value: Uint8Array): boolean {
  const hash = new Uint8Array(keccak_512.arrayBuffer(value));
  for (let index = 0; index < 6; index += 2) {
    const bit = ((hash[index] << 8) | hash[index + 1]) & 0x7ff;
    const byteIndex = QRL_LOGS_BLOOM_BYTES - (bit >> 3) - 1;
    if ((bloom[byteIndex] & (1 << (hash[index + 1] & 0x07))) === 0) {
      return false;
    }
  }
  return true;
}

function serializeBlockTag(value: OptionalBlockTag): string | undefined {
  return typeof value === "bigint" ? numberToRpcQuantity(value) : value;
}
