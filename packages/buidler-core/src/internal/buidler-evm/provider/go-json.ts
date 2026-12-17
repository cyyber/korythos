// tslint:disable only-korythos-error

/**
 * The parameters of a request, read as go-qrl reads them.
 *
 * go-qrl reads each parameter of a method into a type of Go, and what it
 * cannot read it refuses in words that come from how that type is read: by
 * the JSON package of Go, or by the type itself. A client that is written
 * against the local network sees the words a go-qrl node would answer with,
 * so each reader here is the reader of a type of go-qrl, and is named for
 * it.
 */

/**
 * What go-qrl says of a value it cannot read.
 *
 * Go has two kinds of these. One says what the value is and the type it
 * was for, and where the value was in a struct it says the field too. The
 * other is in words of its own, and says them wherever the value was.
 */
export class Misfit {
  /** The struct the value was in a field of, if it was in one. */
  public struct?: string;
  /** The fields that lead to the value from that struct. */
  public path: string[] = [];

  constructor(
    private readonly _plain: string | undefined,
    private readonly _what: string = "",
    private readonly _type: string = "",
    /**
     * Go reads on past a value that is of the wrong kind for a type of its
     * own, such as a number where a bool goes, and says so when it is done
     * unless something else stopped it first.
     */
    public readonly kept: boolean = false
  ) {}

  /** The words of go-qrl, as they follow `invalid argument N: `. */
  public get words(): string {
    if (this._plain !== undefined) {
      return this._plain;
    }
    const into =
      this.struct === undefined
        ? `Go value of type ${this._type}`
        : `Go struct field ${this.struct}.${this.path.join(".")} of type ${
            this._type
          }`;
    return `json: cannot unmarshal ${this._what} into ${into}`;
  }

  /** The same, of a value that was in a field of a struct. */
  public within(outer: string, field: string): Misfit {
    if (this._plain === undefined) {
      this.struct = outer;
      this.path.unshift(field);
    }
    return this;
  }
}

/** What reads a value of JSON as a type of Go, or refuses it. */
export type Reader<T> = (raw: unknown, reading: Reading) => T;

/** One read of a parameter: what Go read on past, to say at the end. */
export interface Reading {
  kept?: Misfit;
}

/** A value that is of the wrong kind for a type that reads itself. */
const cannot = (what: string, type: string) =>
  new Misfit(undefined, what, type);

/** A value that is refused in words of its own. */
export const refuse = (words: string) => new Misfit(words);

/** What Go calls a value of JSON that is of the wrong kind for a type. */
export function kindOf(value: unknown): string {
  if (Array.isArray(value)) {
    return "array";
  }
  return typeof value === "boolean" ? "bool" : typeof value;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads a parameter with a reader, and refuses what the reader refused: at
 * once, or once it was done with what it read on past.
 */
export function read<T>(reader: Reader<T>, raw: unknown): T {
  const reading: Reading = {};
  const value = reader(raw, reading);
  if (reading.kept !== undefined) {
    throw reading.kept;
  }
  return value;
}

// A value that is of the wrong kind for a type of Go's own: Go reads on.
function keep(reading: Reading, what: string, type: string): undefined {
  if (reading.kept === undefined) {
    reading.kept = new Misfit(undefined, what, type, true);
  }
  return undefined;
}

const HEX = /^[0-9a-fA-F]*$/;
const has0x = (letters: string) => /^0[xX]/.test(letters);

function bytesOf(digits: string): Uint8Array {
  return Uint8Array.from(Buffer.from(digits, "hex"));
}

/** `hexutil.Bytes`: bytes of any length, in hex after 0x. */
export function bytes(raw: unknown): Uint8Array {
  const type = "hexutil.Bytes";
  if (typeof raw !== "string") {
    throw cannot("non-string", type);
  }
  if (raw.length === 0) {
    return new Uint8Array(0);
  }
  if (!has0x(raw)) {
    throw cannot("hex string without 0x prefix", type);
  }
  const digits = raw.slice(2);
  if (digits.length % 2 !== 0) {
    throw cannot("hex string of odd length", type);
  }
  if (!HEX.test(digits)) {
    throw cannot("invalid hex string", type);
  }
  return bytesOf(digits);
}

/**
 * A type of as many bytes as it has, such as `common.Hash512` and
 * `common.Address`, in hex after its prefix.
 */
export function fixed(
  type: string,
  length: number,
  prefix: "0x" | "Q"
): Reader<Uint8Array> {
  return (raw) => {
    if (typeof raw !== "string") {
      throw cannot("non-string", type);
    }
    return fixedText(raw, type, length, prefix, (what) => cannot(what, type));
  };
}

// The same of a text, which go-qrl reads in some places with other words
// for what it cannot read.
function fixedText(
  letters: string,
  type: string,
  length: number,
  prefix: "0x" | "Q",
  misfit: (what: string) => Misfit
): Uint8Array {
  let digits = letters;
  if (letters.length > 0) {
    if (!(prefix === "Q" ? letters[0] === "Q" : has0x(letters))) {
      throw misfit(`hex string without ${prefix} prefix`);
    }
    digits = letters.slice(prefix.length);
    if (digits.length % 2 !== 0) {
      throw misfit("hex string of odd length");
    }
  }
  if (digits.length !== length * 2) {
    throw refuse(
      `hex string has length ${digits.length}, want ${length * 2} for ${type}`
    );
  }
  if (!HEX.test(digits)) {
    throw misfit("invalid hex string");
  }
  return bytesOf(digits);
}

export const HASH_BYTES = 64;
export const ADDRESS_BYTES = 64;

/** `common.Hash512`: the hash of a block or of a transaction. */
export const hash = fixed("common.Hash512", HASH_BYTES, "0x");

/**
 * `common.Address`. go-qrl takes its digits in any case: it does not hold
 * an address to the capitals that check it.
 */
export const address = fixed("common.Address", ADDRESS_BYTES, "Q");

/**
 * A number in hex after 0x, of no more bits than its type holds:
 * `hexutil.Uint64`, `hexutil.Uint` and `*hexutil.Big`. A text of nothing is
 * 0 to go-qrl.
 */
export function quantity(type: string, bits: number): Reader<bigint> {
  return (raw) => {
    if (typeof raw !== "string") {
      throw cannot("non-string", type);
    }
    if (raw.length === 0) {
      return (global as any).BigInt(0);
    }
    if (!has0x(raw)) {
      throw cannot("hex string without 0x prefix", type);
    }
    const digits = raw.slice(2);
    if (digits.length === 0) {
      throw cannot('hex string "0x"', type);
    }
    if (digits.length > 1 && digits[0] === "0") {
      throw cannot("hex number with leading zero digits", type);
    }
    if (digits.length > bits / 4) {
      throw cannot(`hex number > ${bits} bits`, type);
    }
    if (!HEX.test(digits)) {
      throw cannot("invalid hex string", type);
    }
    return (global as any).BigInt(`0x${digits}`);
  };
}

export const uint64 = quantity("hexutil.Uint64", 64);
export const uint = quantity("hexutil.Uint", 64);
export const big = quantity("*hexutil.Big", 256);

/** The blocks a request names by what they are and not by their number. */
export type BlockName =
  | "earliest"
  | "finalized"
  | "latest"
  | "pending"
  | "safe";

const BLOCK_NAMES = ["earliest", "finalized", "latest", "pending", "safe"];
const isBlockName = (letters: string): letters is BlockName =>
  BLOCK_NAMES.includes(letters);

// The number of a block in hex after 0x, as go-qrl reads one that is given
// where a block is named: in words of its own, and up to what an int64
// holds.
function blockNumberText(letters: string, tooHigh: string): bigint {
  if (letters.length === 0) {
    throw refuse("empty hex string");
  }
  if (!has0x(letters)) {
    throw refuse("hex string without 0x prefix");
  }
  const digits = letters.slice(2);
  if (digits.length === 0) {
    throw refuse('hex string "0x"');
  }
  if (digits.length > 1 && digits[0] === "0") {
    throw refuse("hex number with leading zero digits");
  }
  // Go reads the digits one by one, and stops at the first that is none or
  // that is one too many for 64 bits.
  for (let i = 0; i < digits.length; i++) {
    if (!HEX.test(digits[i])) {
      throw refuse("invalid hex string");
    }
    if (i >= 16) {
      throw refuse("hex number > 64 bits");
    }
  }
  const number: bigint = (global as any).BigInt(`0x${digits}`);
  // tslint:disable-next-line:strict-comparisons
  if (number > (global as any).BigInt("0x7fffffffffffffff")) {
    throw refuse(tooHigh);
  }
  return number;
}

/**
 * `rpc.BlockNumber`: a block by its number or by a name. go-qrl reads it
 * from the text of the JSON, whatever that is of: what is no string is read
 * as a number that lacks its 0x.
 */
export function blockNumber(raw: unknown): bigint | BlockName {
  const letters =
    typeof raw === "string"
      ? raw
      : JSON.stringify(raw === undefined ? null : raw);
  if (isBlockName(letters)) {
    return letters;
  }
  return blockNumberText(letters, "block number larger than int64");
}

/** A block as `rpc.BlockNumberOrHash` names it. */
export interface BlockNumberOrHash {
  number?: bigint | BlockName;
  hash?: Uint8Array;
}

/**
 * `rpc.BlockNumberOrHash`: a block by its number, by a name, by its hash,
 * or by an object that has one of `blockNumber` and `blockHash`, as
 * EIP-1898 has it.
 *
 * go-qrl tries the object first, and whatever cannot be read as one it
 * reads as a string: so an object with a field that cannot be read is
 * refused for being no string.
 */
export function blockNumberOrHash(raw: unknown): BlockNumberOrHash {
  if (raw === null || isObject(raw)) {
    let named: { blockNumber?: any; blockHash?: any } | undefined;
    try {
      named = read(BLOCK_OBJECT, raw);
    } catch (misfit) {
      if (!(misfit instanceof Misfit)) {
        throw misfit;
      }
      throw cannot(kindOf(raw), "string");
    }
    const number = named?.blockNumber;
    const blockHash = named?.blockHash;
    if (number !== undefined && blockHash !== undefined) {
      throw refuse(
        "cannot specify both BlockHash and BlockNumber, choose one or the other"
      );
    }
    if (number === undefined && blockHash === undefined) {
      throw refuse("must specify either BlockHash or BlockNumber");
    }
    return number !== undefined ? { number } : { hash: blockHash };
  }
  if (typeof raw !== "string") {
    throw cannot(kindOf(raw), "string");
  }
  if (isBlockName(raw)) {
    return { number: raw };
  }
  if (raw.length === 2 + 2 * HASH_BYTES) {
    return {
      hash: fixedText(raw, "Hash512", HASH_BYTES, "0x", (what) => refuse(what)),
    };
  }
  return { number: blockNumberText(raw, "blocknumber too high") };
}

/** A `bool` of Go. A null leaves it as it is, which is false. */
export const bool: Reader<boolean | undefined> = (raw, reading) =>
  raw === null || raw === undefined
    ? undefined
    : typeof raw === "boolean"
    ? raw
    : keep(reading, kindOf(raw), "bool");

/** A `string` of Go, or a type that is one, such as `rpc.ID`. */
export function text(type: string = "string"): Reader<string | undefined> {
  return (raw, reading) =>
    raw === null || raw === undefined
      ? undefined
      : typeof raw === "string"
      ? raw
      : keep(reading, kindOf(raw), type);
}

/** A `float64` of Go. */
export const float: Reader<number | undefined> = (raw, reading) =>
  raw === null || raw === undefined
    ? undefined
    : typeof raw === "number"
    ? raw
    : keep(reading, kindOf(raw), "float64");

/**
 * A slice of Go, of what a reader reads. A null is a slice of nothing, and
 * what is no array is read on past.
 */
export function list<T>(
  type: string,
  element: Reader<T>
): Reader<T[] | undefined> {
  return (raw, reading) => {
    if (raw === null || raw === undefined) {
      return undefined;
    }
    if (!Array.isArray(raw)) {
      return keep(reading, kindOf(raw), type);
    }
    return raw.map((item) => element(item, reading));
  };
}

/** A field of a struct of Go that is a pointer: null leaves it unset. */
export function pointer<T>(reader: Reader<T>): Reader<T | undefined> {
  return (raw, reading) =>
    raw === null || raw === undefined ? undefined : reader(raw, reading);
}

/**
 * A struct of Go, read by the JSON package of Go.
 *
 * Its fields are read in the order the request has them. A field is found
 * by its name in any case, and one the struct does not have is passed over.
 * A null is a struct of nothing, and what is no object is read on past.
 *
 * @param type The type as Go names it where the whole value is refused.
 * @param name The struct as Go names it where a field is refused.
 * @param fields The readers of its fields, by the names JSON has for them.
 */
export function struct<T extends { [field: string]: Reader<any> }>(
  type: string,
  name: string,
  fields: T
): Reader<{ [K in keyof T]?: ReturnType<T[K]> } | undefined> {
  const names = Object.keys(fields);
  return (raw, reading) => {
    if (raw === null || raw === undefined) {
      return undefined;
    }
    if (!isObject(raw)) {
      return keep(reading, kindOf(raw), type);
    }
    const out: any = {};
    for (const key of Object.keys(raw)) {
      const field = names.includes(key)
        ? key
        : names.find((known) => known.toLowerCase() === key.toLowerCase());
      if (field === undefined) {
        continue;
      }
      const before = reading.kept;
      try {
        out[field] = fields[field](raw[key], reading);
      } catch (misfit) {
        throw misfit instanceof Misfit ? misfit.within(name, field) : misfit;
      }
      if (reading.kept !== before && reading.kept !== undefined) {
        reading.kept.within(name, field);
      }
    }
    return out;
  };
}

/**
 * A type of go-qrl that reads itself from JSON, by reading a type of Go and
 * then looking at what it read: what it read on past is refused once it is
 * done, before what it finds itself.
 */
export function self<InnerT, OuterT>(
  inner: Reader<InnerT>,
  then: (value: InnerT) => OuterT
): Reader<OuterT> {
  return (raw) => then(read(inner, raw));
}

// The object a block is named by.
const BLOCK_OBJECT = struct("rpc.erased", "erased", {
  blockNumber: pointer((raw: unknown) => blockNumber(raw)),
  blockHash: pointer(hash),
  requireCanonical: bool,
});
