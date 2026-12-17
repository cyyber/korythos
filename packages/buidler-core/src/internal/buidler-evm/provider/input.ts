import * as t from "io-ts";
import { PathReporter } from "io-ts/lib/PathReporter";

import { InvalidArgumentsError } from "./errors";
import * as go from "./go-json";

// tslint:disable only-korythos-error

function optional<TypeT, OutputT>(
  codec: t.Type<TypeT, OutputT, unknown>,
  name: string = `${codec.name} | undefined`
): t.Type<TypeT | undefined, OutputT | undefined, unknown> {
  return new t.Type(
    name,
    (u: unknown): u is TypeT | undefined => u === undefined || codec.is(u),
    (u, c) => (u === undefined ? t.success(u) : codec.validate(u, c)),
    (a) => (a === undefined ? undefined : codec.encode(a))
  );
}

/**
 * A parameter that is read as go-qrl reads it into a type of Go. What it
 * refuses is refused in the words of go-qrl, which validateParams answers
 * with.
 */
function goType<TypeT>(
  name: string,
  is: (u: unknown) => u is TypeT,
  reader: go.Reader<TypeT>
): t.Type<TypeT> {
  return new t.Type<TypeT>(
    name,
    is,
    (u, c) => {
      try {
        return t.success(go.read(reader, u));
      } catch (misfit) {
        if (misfit instanceof go.Misfit) {
          return t.failure(u, c, misfit.words);
        }
        throw misfit;
      }
    },
    t.identity
  );
}

const isBytes = (u: unknown): u is Uint8Array => u instanceof Uint8Array;
const isBigInt = (u: unknown): u is bigint => typeof u === "bigint";

const isRpcQuantityString = (u: unknown): u is string =>
  typeof u === "string" &&
  u.match(/^0x(?:0|(?:[1-9a-fA-F][0-9a-fA-F]*))$/) !== null;

const rpcHexToBytes = (value: string): Uint8Array =>
  Uint8Array.from(Buffer.from(value.slice(2), "hex"));

/** A number go-qrl reads into a `hexutil.Uint64`. */
export const rpcQuantity = goType<bigint>("QUANTITY", isBigInt, go.uint64);

/** A number go-qrl reads into a `hexutil.Uint`: the place of something. */
export const rpcIndex = goType<bigint>("INDEX", isBigInt, go.uint);

/** Bytes go-qrl reads into a `hexutil.Bytes`: none is a text of nothing. */
export const rpcData = goType<Uint8Array>("DATA", isBytes, go.bytes);

// go-qrl hashes blocks and transactions with Keccak-512: a hash is 64 bytes.
export const rpcHash = goType<Uint8Array>("HASH", isBytes, go.hash);

/** A `string` of Go: a null leaves it one of no letters. */
export const rpcString = goType<string>(
  "STRING",
  (u): u is string => typeof u === "string",
  (raw, reading) => go.text()(raw, reading) ?? ""
);

/**
 * The name a filter or a subscription is known by, which go-qrl reads as a
 * string: an `rpc.ID`. The local network names them by numbers, so a name
 * that is none is that of nothing, as is a null: go-qrl reads that as a
 * name of no letters.
 */
export const NO_FILTER: bigint = (global as any).BigInt(-1);

export const rpcFilterId = goType<bigint>(
  "FILTER_ID",
  isBigInt,
  (raw, reading) => {
    const id = go.text("rpc.ID")(raw, reading);
    return isRpcQuantityString(id) ? (global as any).BigInt(id) : NO_FILTER;
  }
);

export const rpcUnknown = t.unknown;

/**
 * An address, as go-qrl reads one: a Q and 128 digits of hex, in any case.
 * It is not held to the capitals that check it.
 */
export const rpcAddress = goType<Uint8Array>("ADDRESS", isBytes, go.address);

/** The addresses a filter is of: none, one or several. */
export type LogAddress = Uint8Array | Uint8Array[] | undefined;

/** The topics a filter is of, each one, several or any. */
export type LogTopics =
  | Array<null | Uint8Array | Array<null | Uint8Array>>
  | undefined;

/** A block as go-qrl reads one into an `rpc.BlockNumber`. */
export type BlockTag = bigint | go.BlockName;

export const blockTag = goType<BlockTag>(
  "BLOCK_TAG",
  (u): u is BlockTag => typeof u === "bigint" || typeof u === "string",
  go.blockNumber
);

export type OptionalBlockTag = BlockTag | undefined;

/**
 * A block as go-qrl reads one into an `rpc.BlockNumberOrHash`: by its
 * number, by a name, by its hash, or by an object that has one of
 * `blockNumber` and `blockHash`, as EIP-1898 has it.
 */
export const rpcBlock = goType<BlockTag | Uint8Array>(
  "BLOCK",
  (u): u is BlockTag | Uint8Array =>
    typeof u === "bigint" || typeof u === "string" || u instanceof Uint8Array,
  (raw) => {
    const named = go.blockNumberOrHash(raw);
    return named.hash ?? named.number!;
  }
);

/** A list of strings of Go: a null among them is one of no letters. */
export const rpcStrings = goType<string[]>(
  "STRINGS",
  (u): u is string[] => Array.isArray(u),
  (raw, reading) =>
    (go.list("[]string", go.text())(raw, reading) ?? []).map((one) => one ?? "")
);

/** A list of numbers of Go: a null among them is 0. */
export const rpcFloats = goType<number[]>(
  "FLOATS",
  (u): u is number[] => Array.isArray(u),
  (raw, reading) =>
    (go.list("[]float64", go.float)(raw, reading) ?? []).map((one) => one ?? 0)
);

export const optionalBlockTag = optional(blockTag);

/** A `bool` of Go that a method wants: a null leaves it false. */
export const rpcBoolean = goType<boolean>(
  "boolean",
  (u): u is boolean => typeof u === "boolean",
  (raw, reading) => go.bool(raw, reading) ?? false
);

/** A `bool` of Go: a null leaves it false, as leaving it out does. */
export const optionalBoolean = goType<boolean | undefined>(
  "boolean | undefined",
  (u): u is boolean | undefined => u === undefined || typeof u === "boolean",
  go.bool
);

// The accounts and storage slots a transaction says it will touch. go-qrl
// wants both fields of every entry, and a storage key of all 64 bytes.
export interface RpcAccessListEntry {
  address: Uint8Array;
  storageKeys: Uint8Array[];
}

export type RpcAccessList = RpcAccessListEntry[];

// An entry reads itself in go-qrl, and says what it lacks.
const accessTuple: go.Reader<RpcAccessListEntry> = go.self(
  go.struct("types.AccessTuple", "AccessTuple", {
    address: go.pointer(go.address),
    storageKeys: go.list("[]common.Hash512", go.hash),
  }),
  (tuple) => {
    if (tuple === undefined || tuple.address === undefined) {
      throw go.refuse("missing required field 'address' for AccessTuple");
    }
    if (tuple.storageKeys === undefined) {
      throw go.refuse("missing required field 'storageKeys' for AccessTuple");
    }
    return { address: tuple.address, storageKeys: tuple.storageKeys };
  }
);

export interface RpcAccessListInput {
  address: string;
  storageKeys: string[];
}

// A request has the fields go-qrl reads, and no others: go-qrl knows neither
// `gasLimit` nor `gasPrice`, and passes over them as over any field it does
// not know. It takes the call data as `input`, and as `data` for older
// clients. It reads them into its `TransactionArgs`: a field is found by its
// name in any case, null is none, and what cannot be read is refused in its
// words, such as `json: cannot unmarshal non-string into Go struct field
// TransactionArgs.gas of type hexutil.Uint64`.
const transactionArgs = go.struct("qrlapi.TransactionArgs", "TransactionArgs", {
  from: go.pointer(go.address),
  to: go.pointer(go.address),
  gas: go.pointer(go.uint64),
  maxFeePerGas: go.pointer(go.big),
  maxPriorityFeePerGas: go.pointer(go.big),
  value: go.pointer(go.big),
  nonce: go.pointer(go.uint64),
  data: go.pointer(go.bytes),
  input: go.pointer(go.bytes),
  accessList: go.pointer(go.list("types.AccessList", accessTuple)),
  chainId: go.pointer(go.big),
});

// What a call or an estimation is asked with: the fields of a transaction
// request, of which go-qrl wants none. One that names no sender comes from
// the zero address, and one that names no receiver creates a contract.
export interface RpcCallRequest {
  from?: Uint8Array;
  to?: Uint8Array;
  gas?: bigint;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
  value?: bigint;
  data?: Uint8Array;
  input?: Uint8Array;
  accessList?: RpcAccessList;
  nonce?: bigint;
  chainId?: bigint;
}

export const rpcCallRequest = goType<RpcCallRequest>(
  "RpcCallRequest",
  (u): u is RpcCallRequest => go.isObject(u),
  (raw, reading) => transactionArgs(raw, reading) ?? {}
);

export interface RpcCallRequestInput {
  from?: string;
  to?: string;
  gas?: string;
  maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
  value?: string;
  data?: string;
  input?: string;
  accessList?: RpcAccessListInput[];
  nonce?: string;
  chainId?: string;
}

/**
 * A transaction to send: the same, from an account. One that names no
 * sender is from the zero address to go-qrl, which is no account of a
 * node.
 */
export interface RpcTransactionRequest extends RpcCallRequest {
  from: Uint8Array;
}

export const rpcTransactionRequest = goType<RpcTransactionRequest>(
  "RpcTransactionRequest",
  (u): u is RpcTransactionRequest => go.isObject(u),
  (raw, reading) => {
    const request = transactionArgs(raw, reading) ?? {};
    return { ...request, from: request.from ?? new Uint8Array(64) };
  }
);

export interface RpcTransactionRequestInput {
  from: string;
  to?: string;
  gas?: string;
  maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
  value?: string;
  data?: string;
  input?: string;
  accessList?: RpcAccessListInput[];
  nonce?: string;
  chainId?: string;
}

const TOPIC_BYTES = 64;
const MAX_TOPICS = 4;
const MAX_SUB_TOPICS = 1000;

// A text of hex after its prefix, as go-qrl reads one that is not a
// parameter by itself: in words of its own.
function hexText(value: string, prefix: "0x" | "Q"): Uint8Array {
  if (value.length === 0) {
    throw go.refuse("empty hex string");
  }
  if (!(prefix === "Q" ? value[0] === "Q" : /^0[xX]/.test(value))) {
    throw go.refuse(`hex string without ${prefix} prefix`);
  }
  const digits = value.slice(prefix.length);
  // Go reads the digits two by two, and stops at the first that is none.
  const even = digits.slice(0, digits.length - (digits.length % 2));
  if (!/^[0-9a-fA-F]*$/.test(even)) {
    throw go.refuse("invalid hex string");
  }
  if (digits.length % 2 !== 0) {
    throw go.refuse(
      /^[0-9a-fA-F]$/.test(digits[digits.length - 1])
        ? "hex string of odd length"
        : "invalid hex string"
    );
  }
  return rpcHexToBytes(`0x${digits}`);
}

function filterAddress(value: string): Uint8Array {
  const bytes = hexText(value, "Q");
  if (bytes.length !== go.ADDRESS_BYTES) {
    throw go.refuse(
      `hex has invalid length ${bytes.length} after decoding; expected ${go.ADDRESS_BYTES} for address`
    );
  }
  return bytes;
}

function filterTopic(value: string): Uint8Array {
  const bytes = hexText(value, "0x");
  if (bytes.length !== TOPIC_BYTES) {
    throw go.refuse(
      `hex has invalid length ${bytes.length} after decoding; expected ${TOPIC_BYTES} for topic`
    );
  }
  return bytes;
}

// Adds what go-qrl says before the words of what it could not read.
function saying<T>(before: string, reads: () => T): T {
  try {
    return reads();
  } catch (misfit) {
    throw misfit instanceof go.Misfit
      ? go.refuse(`${before}: ${misfit.words}`)
      : misfit;
  }
}

export interface RpcFilterRequest {
  fromBlock: OptionalBlockTag;
  toBlock: OptionalBlockTag;
  address: LogAddress;
  topics: LogTopics;
  blockHash: Uint8Array | undefined;
}

// The logs a filter is of, as go-qrl reads them: its `FilterCriteria` reads
// the fields first, and then looks at the addresses and the topics itself.
const filterCriteria: go.Reader<RpcFilterRequest> = go.self(
  go.struct("filters.input", "input", {
    blockHash: go.pointer(go.hash),
    fromBlock: go.pointer((raw: unknown) => go.blockNumber(raw)),
    toBlock: go.pointer((raw: unknown) => go.blockNumber(raw)),
    address: (raw: unknown) => raw,
    topics: go.list("[]interface {}", (raw: unknown) => raw),
  }),
  (read) => {
    const given = read ?? {};
    if (
      given.blockHash !== undefined &&
      (given.fromBlock !== undefined || given.toBlock !== undefined)
    ) {
      throw go.refuse(
        "cannot specify both BlockHash and FromBlock/ToBlock, choose one or the other"
      );
    }

    let address: LogAddress;
    const addresses = given.address;
    if (Array.isArray(addresses)) {
      address = addresses.map((one, index) => {
        if (typeof one !== "string") {
          throw go.refuse(`non-string address at index ${index}`);
        }
        return saying(`invalid address at index ${index}`, () =>
          filterAddress(one)
        );
      });
    } else if (typeof addresses === "string") {
      address = saying("invalid address", () => filterAddress(addresses));
    } else if (addresses !== undefined && addresses !== null) {
      throw go.refuse("invalid addresses in query");
    }

    const givenTopics = given.topics ?? [];
    if (givenTopics.length > MAX_TOPICS) {
      throw go.refuse("exceed max topics");
    }
    const topics = givenTopics.map((topic) => {
      if (topic === null) {
        return null;
      }
      if (typeof topic === "string") {
        return filterTopic(topic);
      }
      if (!Array.isArray(topic)) {
        throw go.refuse("invalid topic(s)");
      }
      if (topic.length > MAX_SUB_TOPICS) {
        throw go.refuse("exceed max topics");
      }
      // A null among several is any topic, and go-qrl reads no further.
      const several: Uint8Array[] = [];
      for (const one of topic) {
        if (one === null) {
          return null;
        }
        if (typeof one !== "string") {
          throw go.refuse("invalid topic(s)");
        }
        several.push(filterTopic(one));
      }
      return several;
    });

    return {
      fromBlock: given.fromBlock,
      toBlock: given.toBlock,
      address,
      topics: given.topics === undefined ? undefined : topics,
      blockHash: given.blockHash,
    };
  }
);

export const rpcFilterRequest = goType<RpcFilterRequest>(
  "RpcFilterRequest",
  (u): u is RpcFilterRequest => go.isObject(u),
  filterCriteria
);

export interface RpcSubscribe {
  request: RpcFilterRequest;
}

export type OptionalRpcFilterRequest = RpcFilterRequest | undefined;

export const optionalRpcFilterRequest = optional(rpcFilterRequest);

export type RpcSubscribeRequest = t.TypeOf<typeof rpcSubscribeRequest>;

export const rpcSubscribeRequest = t.keyof(
  {
    newHeads: null,
    newPendingTransactions: null,
    logs: null,
  },
  "RpcSubscribe"
);

export function validateParams(params: any[]): [];

export function validateParams(
  params: any[],
  addr: typeof rpcAddress,
  data: typeof rpcData
): [Uint8Array, Uint8Array];

export function validateParams(
  params: any[],
  addr: typeof rpcAddress,
  block: typeof optionalBlockTag
): [Uint8Array, OptionalBlockTag];

export function validateParams(
  params: any[],
  addr: typeof rpcAddress,
  slot: typeof rpcString,
  block: typeof optionalBlockTag
): [Uint8Array, string, OptionalBlockTag];

export function validateParams(
  params: any[],
  hash: typeof rpcHash,
  bool: typeof rpcBoolean
): [Uint8Array, boolean];

export function validateParams(
  params: any[],
  tag: typeof blockTag,
  bool: typeof rpcBoolean
): [BlockTag, boolean];

export function validateParams(
  params: any[],
  block: typeof rpcBlock
): [BlockTag | Uint8Array];

export function validateParams(params: any[], tag: typeof blockTag): [BlockTag];

export function validateParams(
  params: any[],
  value: typeof rpcHash | typeof rpcData
): [Uint8Array];

export function validateParams(
  params: any[],
  tag: typeof blockTag,
  num: typeof rpcQuantity
): [BlockTag, bigint];

export function validateParams(
  params: any[],
  addr: typeof rpcAddress,
  slot: typeof rpcQuantity,
  block: typeof optionalBlockTag
): [Uint8Array, bigint, OptionalBlockTag];

export function validateParams(
  params: any[],
  tx: typeof rpcTransactionRequest
): [RpcTransactionRequest];

export function validateParams(
  params: any[],
  call: typeof rpcCallRequest
): [RpcCallRequest];

export function validateParams(
  params: any[],
  call: typeof rpcCallRequest,
  block: typeof optionalBlockTag
): [RpcCallRequest, OptionalBlockTag];

export function validateParams(
  params: any[],
  call: typeof rpcTransactionRequest,
  block: typeof optionalBlockTag
): [RpcTransactionRequest, OptionalBlockTag];

export function validateParams(params: any[], num: typeof t.number): [number];

export function validateParams(
  params: any[],
  num: typeof rpcQuantity
): [bigint];

export function validateParams(
  params: any[],
  hash: typeof rpcHash,
  num: typeof rpcQuantity
): [Uint8Array, bigint];

export function validateParams(
  params: any[],
  num1: typeof rpcQuantity,
  num2: typeof rpcQuantity
): [bigint, bigint];

export function validateParams(
  params: any[],
  addr: typeof rpcAddress,
  data: typeof rpcUnknown
): [Uint8Array, any];

export function validateParams(
  params: any[],
  filterRequest: typeof rpcFilterRequest
): [RpcFilterRequest];

export function validateParams(
  params: any[],
  subscribeRequest: typeof rpcSubscribeRequest
): [RpcSubscribeRequest];

export function validateParams(
  params: any[],
  subscribeRequest: typeof rpcSubscribeRequest,
  optionalFilterRequest: typeof optionalRpcFilterRequest
): [RpcSubscribeRequest, OptionalRpcFilterRequest];

export function validateParams(params: any[], ...types: Array<t.Type<any>>) {
  let optionalParams = 0;
  for (let i = types.length - 1; i >= 0; i--) {
    if (types[i].is(undefined)) {
      optionalParams += 1;
    } else {
      break;
    }
  }

  // As go-qrl reads a request: its parameters one by one, each into the
  // type the method has for it. The first that cannot be read is refused,
  // then one that is too many, and then the first that is missing.
  const decoded: any[] = [];
  for (let i = 0; i < Math.max(params.length, types.length); i++) {
    if (i >= types.length) {
      throw new InvalidArgumentsError(
        `too many arguments, want at most ${types.length}`
      );
    }
    if (i >= params.length && i < types.length - optionalParams) {
      throw new InvalidArgumentsError(
        `missing value for required argument ${params.length}`
      );
    }
    decoded.push(readParam(types[i], params[i], i));
  }
  return decoded;
}

/**
 * Reads one parameter of a request, which is at a place among them: what
 * cannot be read is refused with the place it was at.
 */
export function readParam<TypeT>(
  type: t.Type<TypeT>,
  value: unknown,
  argument: number
): TypeT {
  // A parameter that was not given is missing, unless it may be.
  if (value === undefined && !type.is(undefined)) {
    throw new InvalidArgumentsError(
      `missing value for required argument ${argument}`
    );
  }
  const result = type.decode(value);
  if (result.isLeft()) {
    // What go-qrl says of the value, where the type is one of its own.
    const words = result.value
      .map((error) => error.message)
      .find((message) => message !== undefined);
    throw new InvalidArgumentsError(
      words !== undefined
        ? `invalid argument ${argument}: ${words}`
        : `Errors encountered in param ${argument}: ${PathReporter.report(
            result
          ).join(", ")}`
    );
  }
  return result.value;
}
