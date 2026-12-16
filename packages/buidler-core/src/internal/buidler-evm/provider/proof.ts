import { keccak_512 } from "js-sha3";

import { InvalidInputError } from "./errors";

// tslint:disable no-bitwise only-korythos-error

// A node of the trie is named by its Keccak-512 hash where it encodes to as
// many bytes as the hash has, and is kept inside its parent where it is
// smaller: as in go-qrl.
const HASH_BYTES = 64;
const BRANCH_CHILDREN = 16;
// The nibble that ends the path of a key, so no key is the start of another.
const TERMINATOR = 16;

type RlpInput = Uint8Array | RlpInput[];

/** The RLP encoding of a string of bytes, or of a list of such. */
export function rlpEncode(input: RlpInput): Uint8Array {
  if (input instanceof Uint8Array) {
    if (input.length === 1 && input[0] < 0x80) {
      return input;
    }
    return concat([rlpLength(input.length, 0x80), input]);
  }
  const items = concat(input.map(rlpEncode));
  return concat([rlpLength(items.length, 0xc0), items]);
}

function rlpLength(length: number, offset: number): Uint8Array {
  if (length < 56) {
    return new Uint8Array([offset + length]);
  }
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) {
    bytes.unshift(rest % 256);
  }
  return new Uint8Array([offset + 55 + bytes.length, ...bytes]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    all.set(part, offset);
    offset += part.length;
  }
  return all;
}

export function keccak512(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(keccak_512.arrayBuffer(bytes));
}

interface LeafNode {
  type: "leaf";
  path: number[];
  value: Uint8Array;
}

interface ExtensionNode {
  type: "extension";
  path: number[];
  child: TrieNode;
}

interface BranchNode {
  type: "branch";
  children: Array<TrieNode | undefined>;
  value?: Uint8Array;
}

type TrieNode = LeafNode | ExtensionNode | BranchNode;

interface NibbleEntry {
  nibbles: number[];
  value: Uint8Array;
}

/**
 * A Merkle Patricia trie as go-qrl builds one, over the entries it is given:
 * for its root, and for the proof of what it holds under a key, or of that
 * it holds nothing there.
 */
export class MerkleProver {
  private readonly _root?: TrieNode;
  private readonly _encoded: Map<TrieNode, Uint8Array> = new Map();

  constructor(entries: Array<[Uint8Array, Uint8Array]>) {
    // The last value under a key is the one that is kept.
    const byKey: Map<string, NibbleEntry> = new Map();
    for (const [key, value] of entries) {
      byKey.set(Buffer.from(key).toString("hex"), {
        nibbles: toNibbles(key),
        value,
      });
    }
    if (byKey.size > 0) {
      this._root = buildNode(Array.from(byKey.values()), 0);
    }
  }

  /** The root of the trie: of an empty one, the hash of an empty string. */
  public root(): Uint8Array {
    return keccak512(
      this._root === undefined
        ? rlpEncode(new Uint8Array(0))
        : this._encode(this._root)
    );
  }

  /**
   * The nodes on the way from the root to a key, each as it is encoded: up
   * to its leaf if the trie holds the key, and up to where the way ends if
   * it does not. As in go-qrl, a node that is kept inside its parent is not
   * given by itself, but for the root.
   */
  public prove(key: Uint8Array): Uint8Array[] {
    const way: TrieNode[] = [];
    let rest = toNibbles(key);
    let node = this._root;
    while (rest.length > 0 && node !== undefined) {
      way.push(node);
      if (node.type === "branch") {
        const nibble = rest[0];
        rest = rest.slice(1);
        node = nibble === TERMINATOR ? undefined : node.children[nibble];
      } else if (!startsWith(rest, node.path)) {
        // The trie does not hold the key.
        node = undefined;
      } else {
        rest = rest.slice(node.path.length);
        node = node.type === "extension" ? node.child : undefined;
      }
    }

    return way
      .map((step) => this._encode(step))
      .filter((encoded, index) => index === 0 || encoded.length >= HASH_BYTES);
  }

  private _encode(node: TrieNode): Uint8Array {
    let encoded = this._encoded.get(node);
    if (encoded === undefined) {
      encoded = rlpEncode(this._toRlp(node));
      this._encoded.set(node, encoded);
    }
    return encoded;
  }

  private _toRlp(node: TrieNode): RlpInput {
    switch (node.type) {
      case "branch":
        return [
          ...node.children.map((child) =>
            child === undefined ? new Uint8Array(0) : this._reference(child)
          ),
          node.value ?? new Uint8Array(0),
        ];
      case "extension":
        return [compactEncode(node.path), this._reference(node.child)];
      case "leaf":
        return [compactEncode(node.path), node.value];
    }
  }

  // How a parent names a child: by its hash, or by the child itself where
  // that is smaller than a hash.
  private _reference(node: TrieNode): RlpInput {
    const encoded = this._encode(node);
    return encoded.length < HASH_BYTES ? this._toRlp(node) : keccak512(encoded);
  }
}

function buildNode(entries: NibbleEntry[], depth: number): TrieNode {
  if (entries.length === 1) {
    return {
      type: "leaf",
      path: entries[0].nibbles.slice(depth),
      value: entries[0].value,
    };
  }

  const shared = sharedLength(entries, depth);
  if (shared > 0) {
    return {
      type: "extension",
      path: entries[0].nibbles.slice(depth, depth + shared),
      child: buildNode(entries, depth + shared),
    };
  }

  const children: Array<TrieNode | undefined> = new Array(BRANCH_CHILDREN).fill(
    undefined
  );
  const groups: Map<number, NibbleEntry[]> = new Map();
  let value: Uint8Array | undefined;
  for (const entry of entries) {
    const nibble = entry.nibbles[depth];
    if (nibble === TERMINATOR) {
      value = entry.value;
      continue;
    }
    const group = groups.get(nibble);
    if (group === undefined) {
      groups.set(nibble, [entry]);
    } else {
      group.push(entry);
    }
  }
  for (const [nibble, group] of groups) {
    children[nibble] = buildNode(group, depth + 1);
  }
  return { type: "branch", children, value };
}

// How many nibbles all the entries share from a depth on.
function sharedLength(entries: NibbleEntry[], depth: number): number {
  const first = entries[0].nibbles;
  let length = 0;
  while (depth + length < first.length) {
    const nibble = first[depth + length];
    if (entries.some((entry) => entry.nibbles[depth + length] !== nibble)) {
      return length;
    }
    length++;
  }
  return length;
}

function toNibbles(bytes: Uint8Array): number[] {
  const nibbles: number[] = [];
  for (const byte of bytes) {
    nibbles.push(byte >> 4, byte & 0x0f);
  }
  nibbles.push(TERMINATOR);
  return nibbles;
}

function startsWith(nibbles: number[], start: number[]): boolean {
  return (
    nibbles.length >= start.length &&
    start.every((nibble, index) => nibbles[index] === nibble)
  );
}

// The path of a node as its bytes: a first nibble that says whether the
// path ends at a value and whether it has an odd number of nibbles.
function compactEncode(path: number[]): Uint8Array {
  const ends = path[path.length - 1] === TERMINATOR;
  const nibbles = ends ? path.slice(0, -1) : path;
  const odd = nibbles.length % 2 === 1;
  const bytes: number[] = [
    ((ends ? 2 : 0) + (odd ? 1 : 0)) * 16 + (odd ? nibbles[0] : 0),
  ];
  for (let index = odd ? 1 : 0; index < nibbles.length; index += 2) {
    bytes.push(nibbles[index] * 16 + nibbles[index + 1]);
  }
  return new Uint8Array(bytes);
}

/** What qrl_getProof says of an account, before it is put in words. */
export interface AccountProof {
  /** Whether the state has the account. */
  exists: boolean;
  balance: bigint;
  nonce: bigint;
  codeHash: Uint8Array;
  storageHash: Uint8Array;
  accountProof: Uint8Array[];
  storageProof: Array<{ value: Uint8Array; proof: Uint8Array[] }>;
}

// The root of a trie that holds nothing.
const EMPTY_ROOT = new MerkleProver([]).root();

const fromHex = (hex: string) =>
  new Uint8Array(Buffer.from(hex.replace(/^0x/, ""), "hex"));
const sameBytes = (left: Uint8Array, right: Uint8Array) =>
  Buffer.from(left).equals(Buffer.from(right));

function withoutLeadingZeros(bytes: Uint8Array): Uint8Array {
  let start = 0;
  while (start < bytes.length && bytes[start] === 0) {
    start++;
  }
  return bytes.subarray(start);
}

function bigintToBytes(value: bigint): Uint8Array {
  const hex = (value as any).toString(16);
  return withoutLeadingZeros(fromHex(hex.length % 2 === 1 ? `0${hex}` : hex));
}

// The storage trie of an account, as go-qrl builds it: a value without its
// leading zeros, RLP encoded, under the hash of its slot. A slot that holds
// zero is not in it.
function storageProver(storage?: Map<string, Uint8Array>): MerkleProver {
  const entries: Array<[Uint8Array, Uint8Array]> = [];
  for (const [slot, value] of storage ?? []) {
    const kept = withoutLeadingZeros(value);
    if (kept.length > 0) {
      entries.push([keccak512(fromHex(slot)), rlpEncode(kept)]);
    }
  }
  return new MerkleProver(entries);
}

/**
 * The proof of an account and of some of its storage slots in the state a
 * state manager of the QRL runtime holds: the nodes of the state trie, and of
 * the storage trie of the account, that lead to them.
 *
 * The runtime has no way to ask it for a proof, nor for all the accounts of
 * its state, which a proof is made of. So this reads the state where the
 * runtime keeps it, and makes sure of what it read: the root of the trie it
 * builds has to be the state root the runtime gives. If the runtime comes to
 * keep its state another way, no proof is given, and never a wrong one.
 */
export async function getAccountProof(
  stateManager: any,
  address: { toBytes(): Uint8Array; toHex(): string },
  storageKeys: Uint8Array[]
): Promise<AccountProof> {
  // It also drops the empty accounts a transaction touched, as go-qrl does
  // before it takes a root.
  const stateRoot: Uint8Array = await stateManager.getStateRoot();

  const layers = stateManager.stack;
  const state = Array.isArray(layers) ? layers[layers.length - 1] : undefined;
  if (
    state === undefined ||
    !(state.accounts instanceof Map) ||
    !(state.storage instanceof Map)
  ) {
    throw new InvalidInputError(
      "The QRL runtime does not show the accounts of its state: no proof can be made"
    );
  }
  const accounts: Map<string, any> = state.accounts;
  const storage: Map<string, Map<string, Uint8Array>> = state.storage;

  const storageProvers: Map<string, MerkleProver> = new Map();
  const entries: Array<[Uint8Array, Uint8Array]> = [];
  for (const [holder, held] of accounts) {
    if (held === undefined) {
      continue;
    }
    const prover = storageProver(storage.get(holder));
    storageProvers.set(holder, prover);
    entries.push([
      keccak512(fromHex(holder)),
      rlpEncode([
        bigintToBytes(held.nonce),
        bigintToBytes(held.balance),
        prover.root(),
        held.codeHash,
      ]),
    ]);
  }

  const stateProver = new MerkleProver(entries);
  if (!sameBytes(stateProver.root(), stateRoot)) {
    throw new InvalidInputError(
      "The accounts of the QRL runtime do not make its state root: no proof can be made"
    );
  }

  const key = address.toHex();
  const account = accounts.get(key);
  const accountStorage = storageProvers.get(key);
  const storageHash = accountStorage?.root();
  const hasStorage =
    storageHash !== undefined && !sameBytes(storageHash, EMPTY_ROOT);
  const zero: bigint = (global as any).BigInt(0);
  return {
    exists: account !== undefined,
    balance: account?.balance ?? zero,
    nonce: account?.nonce ?? zero,
    // As go-qrl answers for an account the state does not have: no hashes.
    codeHash: account?.codeHash ?? new Uint8Array(HASH_BYTES),
    storageHash: storageHash ?? new Uint8Array(HASH_BYTES),
    accountProof: stateProver.prove(keccak512(address.toBytes())),
    storageProof: await Promise.all(
      storageKeys.map(async (slot) => ({
        value: hasStorage
          ? await stateManager.getStorage(address, slot)
          : new Uint8Array(0),
        proof: hasStorage ? accountStorage!.prove(keccak512(slot)) : [],
      }))
    ),
  };
}
