import { StateAccount, StateView } from "./proof";

// What the debug methods of go-qrl answer of a whole state: its accounts,
// the storage of one, the accounts that differ between two states. A state
// is gone through in the order of its trie, which is that of the hashes of
// the addresses, and a storage in that of the hashes of its slots.

/** An account, as debug_dumpBlock and debug_accountRange answer with it. */
export interface RpcDumpAccount {
  balance: string;
  nonce: number;
  root: string;
  codeHash: string;
  code?: string;
  storage?: { [slot: string]: string };
  key: string;
}

export interface RpcStateDump {
  root: string;
  accounts: { [address: string]: RpcDumpAccount };
  /** The hash of the account the next ones start at, as bytes. */
  next?: Uint8Array;
}

export interface RpcStorageRange {
  storage: { [slotHash: string]: { key: string; value: string } } | null;
  nextKey: string | null;
}

export interface DumpOptions {
  /** Where to start: the hash of an address, or the first bytes of one. */
  start?: Uint8Array;
  /** The most accounts to answer with. */
  max: number;
  skipCode?: boolean;
  skipStorage?: boolean;
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const prefixed = (bytes: Uint8Array) => `0x${hex(bytes)}`;

// The order of two strings of bytes, as that of the keys of a trie: a string
// comes before the ones it is the start of.
const order = (left: Uint8Array, right: Uint8Array) =>
  Buffer.compare(Buffer.from(left), Buffer.from(right));

// As Go writes the bytes of a value: no leading zeros, and two digits each.
function trimmedHex(value: Uint8Array): string {
  let start = 0;
  while (start < value.length && value[start] === 0) {
    start++;
  }
  return hex(value.subarray(start));
}

function dumpAccount(
  account: StateAccount,
  options: DumpOptions
): RpcDumpAccount {
  let storage: { [slot: string]: string } | undefined;
  if (options.skipStorage !== true && account.storage.length > 0) {
    // go-qrl writes the slots in the order of their names.
    storage = {};
    for (const held of [...account.storage].sort((left, right) =>
      order(left.slot, right.slot)
    )) {
      storage[prefixed(held.slot)] = trimmedHex(held.value);
    }
  }
  const hasCode = options.skipCode !== true && account.code.length > 0;
  // In the order go-qrl writes them. It leaves out the code and the storage
  // of an account that has none.
  return {
    balance: account.balance.toString(),
    nonce: Number(account.nonce),
    root: prefixed(account.storageRoot),
    codeHash: prefixed(account.codeHash),
    ...(hasCode ? { code: prefixed(account.code) } : {}),
    ...(storage !== undefined ? { storage } : {}),
    key: prefixed(account.addressHash),
  };
}

/**
 * Some accounts of a state: up to `max` of them, from the one `start` is the
 * hash of, in the order of the hashes. As go-qrl does, they are written in
 * the order of their addresses, and the hash of the first account that is
 * left out is answered as `next`.
 */
export function dumpState(
  view: StateView,
  addressOf: (address: Uint8Array) => string,
  options: DumpOptions
): RpcStateDump {
  const start = options.start ?? new Uint8Array(0);
  const from = view.accounts.findIndex(
    (account) => order(account.addressHash, start) >= 0
  );
  const rest = from === -1 ? [] : view.accounts.slice(from);
  const taken = rest.slice(0, options.max);

  const named = taken.map((account): [string, StateAccount] => [
    addressOf(account.address),
    account,
  ]);
  named.sort(([left], [right]) =>
    Buffer.compare(Buffer.from(left), Buffer.from(right))
  );
  const accounts: { [address: string]: RpcDumpAccount } = {};
  for (const [address, account] of named) {
    accounts[address] = dumpAccount(account, options);
  }

  const dump: RpcStateDump = { root: hex(view.root), accounts };
  if (rest.length > taken.length) {
    dump.next = rest[taken.length].addressHash;
  }
  return dump;
}

/** The account of an address in a state, if it has it. */
export function accountOf(
  view: StateView,
  address: Uint8Array
): StateAccount | undefined {
  return view.accounts.find((account) => order(account.address, address) === 0);
}

/**
 * Some of the storage of an account: up to `max` slots from the one `start`
 * is the hash of, in the order of the hashes, each under its hash. As from
 * go-qrl, an account that stores nothing has no storage to answer with, and
 * `nextKey` is the hash of the first slot that is left out.
 */
export function storageRange(
  account: StateAccount | undefined,
  start: Uint8Array,
  max: number
): RpcStorageRange {
  if (account === undefined || account.storage.length === 0) {
    return { storage: null, nextKey: null };
  }
  const from = account.storage.findIndex(
    (held) => order(held.slotHash, start) >= 0
  );
  const rest = from === -1 ? [] : account.storage.slice(from);
  const taken = rest.slice(0, Math.max(max, 0));

  const storage: { [slotHash: string]: { key: string; value: string } } = {};
  for (const held of taken) {
    storage[prefixed(held.slotHash)] = {
      key: prefixed(held.slot),
      value: prefixed(held.value),
    };
  }
  return {
    storage,
    nextKey:
      rest.length > taken.length ? prefixed(rest[taken.length].slotHash) : null,
  };
}

/**
 * The accounts of a state that an older one does not have as they are: the
 * ones that are new, and the ones whose nonce, balance, code or storage
 * changed. As go-qrl does, an account the older state had and this one has
 * not is not among them.
 */
export function modifiedAccounts(
  older: StateView,
  newer: StateView
): Uint8Array[] {
  const before: Map<string, Uint8Array> = new Map();
  for (const account of older.accounts) {
    before.set(hex(account.address), account.encoded);
  }
  return newer.accounts
    .filter((account) => {
      const was = before.get(hex(account.address));
      return was === undefined || order(was, account.encoded) !== 0;
    })
    .map((account) => account.address);
}

/**
 * What a hash is the hash of, if it is that of an address of the state or
 * of a storage slot of one of its accounts.
 */
export function preimageOf(
  view: StateView,
  hash: Uint8Array,
  hashOf: (bytes: Uint8Array) => Uint8Array
): Uint8Array | undefined {
  for (const account of view.accounts) {
    if (order(account.addressHash, hash) === 0) {
      return account.address;
    }
  }
  for (const account of view.accounts) {
    for (const held of account.storage) {
      if (order(held.slotHash, hash) === 0) {
        return held.slot;
      }
    }
    for (const slot of account.emptySlots) {
      if (order(hashOf(slot), hash) === 0) {
        return slot;
      }
    }
  }
  return undefined;
}
