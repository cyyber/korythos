import { InvalidArgumentsError } from "./errors";

// tslint:disable only-korythos-error

/**
 * What a call, an estimation or a traced call is told to find in an account
 * in place of what the state has there: what go-qrl calls a state override.
 * Nothing of it is kept once the call has run.
 */
export interface AccountOverride {
  /** The account, as the QRL runtime has an address. */
  address: any;
  nonce?: bigint;
  code?: Uint8Array;
  balance?: bigint;
  /** All the storage of the account: what it had is gone. */
  state?: StorageOverride[];
  /** Slots of the storage the account has, which keeps its others. */
  stateDiff?: StorageOverride[];
}

/** A slot and the value a call is to find in it. */
export type StorageOverride = [Uint8Array, Uint8Array];

/**
 * What a call or a traced call is told of the block it runs in, in place of
 * what the block has: what go-qrl calls a block override.
 */
export interface BlockOverrides {
  number?: bigint;
  time?: bigint;
  gasLimit?: bigint;
  /** As the QRL runtime has an address. */
  coinbase?: any;
  random?: Uint8Array;
  baseFee?: bigint;
}

/**
 * Where a value is in what go-qrl reads a parameter into: the parameter, and
 * in a struct the fields that lead to the value. Its errors say it.
 */
export interface OverrideParam {
  argument: number;
  struct?: string;
  path?: string[];
}

const ADDRESS_BYTES = 64;
const WORD_BYTES = 64;
const STORAGE_MAP = "map[common.Hash512]common.StorageValue64";

/**
 * Reads the state overrides of a request as go-qrl reads them, and refuses
 * what it refuses in its words. Nothing is overridden where there are none.
 */
export function parseStateOverrides(
  raw: unknown,
  where: OverrideParam,
  addressFromBytes: (bytes: Uint8Array) => any
): AccountOverride[] | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!isObject(raw)) {
    throw cannotRead(where, jsonKind(raw), "qrlapi.StateOverride");
  }

  const accounts: AccountOverride[] = [];
  for (const [key, value] of Object.entries(raw)) {
    const address = fixedBytes(
      key,
      where,
      "common.Address",
      ADDRESS_BYTES,
      "Q"
    );
    const account: AccountOverride = {
      address: addressFromBytes(address),
    };
    accounts.push(account);
    if (value === null || value === undefined) {
      continue;
    }
    if (!isObject(value)) {
      throw cannotRead(where, jsonKind(value), "qrlapi.OverrideAccount");
    }

    for (const [name, field] of Object.entries(value)) {
      if (field === null || field === undefined) {
        continue;
      }
      const at = fieldOf(where, "OverrideAccount", name.toLowerCase());
      switch (name.toLowerCase()) {
        case "nonce":
          account.nonce = quantity(field, at, "hexutil.Uint64", 64);
          break;
        case "code":
          account.code = bytes(field, at);
          break;
        case "balance":
          account.balance = quantity(field, at, "*hexutil.Big", 256);
          break;
        case "state":
          account.state = storage(
            field,
            fieldOf(where, "OverrideAccount", "state")
          );
          break;
        case "statediff":
          account.stateDiff = storage(
            field,
            fieldOf(where, "OverrideAccount", "stateDiff")
          );
          break;
      }
    }
  }
  return accounts;
}

/**
 * Reads the block overrides of a request as go-qrl reads them, and refuses
 * what it refuses in its words. Nothing is overridden where there are none.
 */
export function parseBlockOverrides(
  raw: unknown,
  where: OverrideParam,
  addressFromBytes: (bytes: Uint8Array) => any
): BlockOverrides | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!isObject(raw)) {
    throw cannotRead(where, jsonKind(raw), "qrlapi.BlockOverrides");
  }

  const overrides: BlockOverrides = {};
  for (const [name, field] of Object.entries(raw)) {
    if (field === null || field === undefined) {
      continue;
    }
    const at = (goName: string) => fieldOf(where, "BlockOverrides", goName);
    switch (name.toLowerCase()) {
      case "number":
        overrides.number = quantity(field, at("Number"), "*hexutil.Big", 256);
        break;
      case "time":
        overrides.time = quantity(field, at("Time"), "hexutil.Uint64", 64);
        break;
      case "gaslimit":
        overrides.gasLimit = quantity(
          field,
          at("GasLimit"),
          "hexutil.Uint64",
          64
        );
        break;
      case "coinbase":
        overrides.coinbase = addressFromBytes(
          fixedBytes(
            field,
            at("Coinbase"),
            "common.Address",
            ADDRESS_BYTES,
            "Q"
          )
        );
        break;
      case "random":
        overrides.random = fixedBytes(
          field,
          at("Random"),
          "common.Hash512",
          WORD_BYTES,
          "0x"
        );
        break;
      case "basefee":
        overrides.baseFee = quantity(field, at("BaseFee"), "*hexutil.Big", 256);
        break;
    }
  }
  return Object.keys(overrides).length === 0 ? undefined : overrides;
}

/**
 * What a request overrides of an account, if it overrides any of it. Where
 * it names the account more than once, the last is what a call finds.
 */
export function overrideOf(
  address: any,
  of: { stateOverrides?: AccountOverride[] }
): AccountOverride | undefined {
  const name: string = address.toString();
  return (of.stateOverrides ?? [])
    .filter((account) => account.address.toString() === name)
    .pop();
}

/**
 * What a request gives where go-qrl reads a struct: nothing if it gives
 * null or leaves it out, and what is no object is refused in the words of
 * go-qrl, which names the parameter and the type it reads it into.
 */
export function objectParam(
  raw: unknown,
  argument: number,
  type: string
): Record<string, unknown> | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!isObject(raw)) {
    throw cannotRead({ argument }, jsonKind(raw), type);
  }
  return raw;
}

/**
 * The call of a request and the block it names, of the parameters of a
 * method that go-qrl lets name none: a null there names none, which a
 * request has to do to name what comes after the block and not the block.
 * A null where the call is names a call of nothing, as in go-qrl.
 */
export function callAndBlockOf(params: any[]): any[] {
  if (params.length === 0) {
    return [];
  }
  const call =
    params[0] === undefined
      ? undefined
      : objectParam(params[0], 0, "qrlapi.TransactionArgs") ?? {};
  return params[1] === null || params.length === 1 ? [call] : [call, params[1]];
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What Go calls a value of JSON that it cannot read into a struct or a map. */
export function jsonKind(value: unknown): string {
  if (Array.isArray(value)) {
    return "array";
  }
  return typeof value === "boolean" ? "bool" : typeof value;
}

// The field of a struct that go-qrl reads a value into. Go names the struct
// the field is in, and the fields that lead to it from the parameter.
function fieldOf(
  where: OverrideParam,
  struct: string,
  name: string
): OverrideParam {
  return {
    argument: where.argument,
    struct,
    path: [...(where.path ?? []), name],
  };
}

function cannotRead(
  where: OverrideParam,
  what: string,
  type: string
): InvalidArgumentsError {
  const into =
    where.struct === undefined || where.path === undefined
      ? `Go value of type ${type}`
      : `Go struct field ${where.struct}.${where.path.join(
          "."
        )} of type ${type}`;
  return new InvalidArgumentsError(
    `invalid argument ${where.argument}: json: cannot unmarshal ${what} into ${into}`
  );
}

// The storage of an account: slots and their values, each of 64 bytes.
function storage(raw: unknown, where: OverrideParam): StorageOverride[] {
  if (!isObject(raw)) {
    throw cannotRead(where, jsonKind(raw), STORAGE_MAP);
  }
  return Object.entries(raw).map(
    ([slot, value]): StorageOverride => [
      fixedBytes(slot, where, "common.Hash512", WORD_BYTES, "0x"),
      fixedBytes(value, where, "common.StorageValue64", WORD_BYTES, "0x"),
    ]
  );
}

// Bytes of any length, in hex after 0x.
function bytes(raw: unknown, where: OverrideParam): Uint8Array {
  const type = "hexutil.Bytes";
  if (typeof raw !== "string") {
    throw cannotRead(where, "non-string", type);
  }
  if (raw.length === 0) {
    return new Uint8Array(0);
  }
  if (!/^0x/i.test(raw)) {
    throw cannotRead(where, "hex string without 0x prefix", type);
  }
  const digits = raw.slice(2);
  if (digits.length % 2 !== 0) {
    throw cannotRead(where, "hex string of odd length", type);
  }
  if (!/^[0-9a-fA-F]*$/.test(digits)) {
    throw cannotRead(where, "invalid hex string", type);
  }
  return Buffer.from(digits, "hex");
}

// As many bytes as a type has, in hex after its prefix.
function fixedBytes(
  raw: unknown,
  where: OverrideParam,
  type: string,
  length: number,
  prefix: "0x" | "Q"
): Uint8Array {
  if (typeof raw !== "string") {
    throw cannotRead(where, "non-string", type);
  }
  let digits = raw;
  if (raw.length > 0) {
    const hasPrefix = prefix === "Q" ? raw[0] === "Q" : /^0x/i.test(raw);
    if (!hasPrefix) {
      throw cannotRead(where, `hex string without ${prefix} prefix`, type);
    }
    digits = raw.slice(prefix.length);
    if (digits.length % 2 !== 0) {
      throw cannotRead(where, "hex string of odd length", type);
    }
  }
  if (digits.length !== length * 2) {
    throw new InvalidArgumentsError(
      `invalid argument ${where.argument}: hex string has length ${
        digits.length
      }, want ${length * 2} for ${type}`
    );
  }
  if (!/^[0-9a-fA-F]*$/.test(digits)) {
    throw cannotRead(where, "invalid hex string", type);
  }
  return Buffer.from(digits, "hex");
}

// A number in hex after 0x, of no more bits than its type holds.
function quantity(
  raw: unknown,
  where: OverrideParam,
  type: string,
  bits: number
): bigint {
  if (typeof raw !== "string") {
    throw cannotRead(where, "non-string", type);
  }
  if (raw.length === 0) {
    return (global as any).BigInt(0);
  }
  if (!/^0x/i.test(raw)) {
    throw cannotRead(where, "hex string without 0x prefix", type);
  }
  const digits = raw.slice(2);
  if (digits.length === 0) {
    throw cannotRead(where, 'hex string "0x"', type);
  }
  if (digits.length > 1 && digits[0] === "0") {
    throw cannotRead(where, "hex number with leading zero digits", type);
  }
  if (digits.length > bits / 4) {
    throw cannotRead(where, `hex number > ${bits} bits`, type);
  }
  if (!/^[0-9a-fA-F]+$/.test(digits)) {
    throw cannotRead(where, "invalid hex string", type);
  }
  return (global as any).BigInt(`0x${digits}`);
}
