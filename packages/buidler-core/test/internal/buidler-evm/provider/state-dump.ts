import { assert } from "chai";

import {
  keccak512,
  StateAccount,
  StateView,
} from "../../../../src/internal/buidler-evm/provider/proof";
import {
  accountOf,
  dumpState,
  modifiedAccounts,
  preimageOf,
  storageRange,
} from "../../../../src/internal/buidler-evm/provider/state-dump";

const big = (value: number): bigint => (global as any).BigInt(value);
const hex = (bytes: Uint8Array) => `0x${Buffer.from(bytes).toString("hex")}`;
const word = (value: number) => {
  const bytes = new Uint8Array(64);
  bytes[62] = Math.floor(value / 256);
  bytes[63] = value % 256;
  return bytes;
};
const addressOf = (address: Uint8Array) =>
  `Q${Buffer.from(address).toString("hex")}`;
const byHash = (left: Uint8Array, right: Uint8Array) =>
  Buffer.compare(Buffer.from(left), Buffer.from(right));

function account(
  name: number,
  slots: Array<[number, number]> = [],
  balance: number = name
): StateAccount {
  const address = word(name);
  const storage = slots
    .filter(([, value]) => value !== 0)
    .map(([slot, value]) => ({
      slot: word(slot),
      slotHash: keccak512(word(slot)),
      value: word(value),
    }))
    .sort((left, right) => byHash(left.slotHash, right.slotHash));
  return {
    address,
    addressHash: keccak512(address),
    nonce: big(name % 3),
    balance: big(balance),
    codeHash: keccak512(new Uint8Array([name])),
    storageRoot: keccak512(new Uint8Array([name, storage.length])),
    code:
      name % 2 === 0 ? new Uint8Array([0x60, name % 256]) : new Uint8Array(0),
    storage,
    emptySlots: slots
      .filter(([, value]) => value === 0)
      .map(([slot]) => word(slot)),
    // What stands for the account in the state trie.
    encoded: new Uint8Array([name % 256, balance % 256, storage.length]),
  };
}

function view(accounts: StateAccount[]): StateView {
  return {
    root: new Uint8Array(64).fill(0xee),
    accounts: [...accounts].sort((left, right) =>
      byHash(left.addressHash, right.addressHash)
    ),
  };
}

describe("The state as the debug methods of go-qrl answer with it", () => {
  it("dumps the accounts in the order of their addresses", () => {
    const state = view([
      account(1),
      account(2, [
        [5, 0x1234],
        [0, 7],
        [9, 0],
      ]),
      account(3),
    ]);
    const dump = dumpState(state, addressOf, { max: 256 });

    assert.equal(dump.root, "ee".repeat(64));
    assert.notProperty(dump, "next");
    assert.deepEqual(
      Object.keys(dump.accounts),
      [1, 2, 3].map((name) => addressOf(word(name)))
    );
    // An account with code and storage: the slots in the order of their
    // names, each value without its leading zeros.
    assert.deepEqual(dump.accounts[addressOf(word(2))], {
      balance: "2",
      nonce: 2,
      root: hex(keccak512(new Uint8Array([2, 2]))),
      codeHash: hex(keccak512(new Uint8Array([2]))),
      code: "0x6002",
      storage: { [hex(word(0))]: "07", [hex(word(5))]: "1234" },
      key: hex(keccak512(word(2))),
    });
    assert.deepEqual(Object.keys(dump.accounts[addressOf(word(2))].storage!), [
      hex(word(0)),
      hex(word(5)),
    ]);
    // One with neither has neither written.
    assert.deepEqual(Object.keys(dump.accounts[addressOf(word(1))]), [
      "balance",
      "nonce",
      "root",
      "codeHash",
      "key",
    ]);
    // Asked to leave them out.
    assert.deepEqual(
      Object.keys(
        dumpState(state, addressOf, {
          max: 256,
          skipCode: true,
          skipStorage: true,
        }).accounts[addressOf(word(2))]
      ),
      ["balance", "nonce", "root", "codeHash", "key"]
    );
  });

  it("dumps as many accounts as asked, and says where the next start", () => {
    const accounts: StateAccount[] = [];
    for (let name = 1; name <= 300; name++) {
      accounts.push(account(name));
    }
    const state = view(accounts);
    const ordered = state.accounts;

    const first = dumpState(state, addressOf, { max: 256 });
    assert.lengthOf(Object.keys(first.accounts), 256);
    assert.sameMembers(
      Object.keys(first.accounts),
      ordered.slice(0, 256).map((one) => addressOf(one.address))
    );
    assert.deepEqual(first.next, ordered[256].addressHash);

    const rest = dumpState(state, addressOf, { start: first.next, max: 256 });
    assert.sameMembers(
      Object.keys(rest.accounts),
      ordered.slice(256).map((one) => addressOf(one.address))
    );
    assert.notProperty(rest, "next");

    // From the first bytes of a hash, and from past the last one.
    const half = dumpState(state, addressOf, {
      start: new Uint8Array([0x80]),
      max: 3,
    });
    const upper = ordered.filter((one) => one.addressHash[0] >= 0x80);
    assert.sameMembers(
      Object.keys(half.accounts),
      upper.slice(0, 3).map((one) => addressOf(one.address))
    );
    assert.deepEqual(half.next, upper[3].addressHash);
    assert.deepEqual(
      dumpState(state, addressOf, {
        start: new Uint8Array(64).fill(0xff),
        max: 3,
      }),
      { root: "ee".repeat(64), accounts: {} }
    );
    // Exactly as many as there are leaves none to start at.
    assert.notProperty(dumpState(state, addressOf, { max: 300 }), "next");
  });

  it("answers with the storage of an account, in the order of the hashes", () => {
    const holder = account(2, [
      [0, 7],
      [1, 0x2a],
      [5, 0x1234],
      [9, 0],
    ]);
    const state = view([account(1), holder]);
    const hashes = holder.storage.map((held) => hex(held.slotHash));
    assert.lengthOf(hashes, 3);

    const all = storageRange(accountOf(state, word(2)), new Uint8Array(0), 10);
    assert.deepEqual(Object.keys(all.storage!), hashes);
    assert.isNull(all.nextKey);
    for (const held of holder.storage) {
      assert.deepEqual(all.storage![hex(held.slotHash)], {
        key: hex(held.slot),
        value: hex(held.value),
      });
    }

    const two = storageRange(holder, new Uint8Array(0), 2);
    assert.deepEqual(Object.keys(two.storage!), hashes.slice(0, 2));
    assert.equal(two.nextKey, hashes[2]);
    const last = storageRange(holder, holder.storage[2].slotHash, 2);
    assert.deepEqual(Object.keys(last.storage!), hashes.slice(2));
    assert.isNull(last.nextKey);
    // No slot at all is asked for, or fewer than none.
    for (const count of [0, -3]) {
      assert.deepEqual(storageRange(holder, new Uint8Array(0), count), {
        storage: {},
        nextKey: hashes[0],
      });
    }
    // From past the last slot.
    assert.deepEqual(storageRange(holder, new Uint8Array(64).fill(0xff), 2), {
      storage: {},
      nextKey: null,
    });

    // An account that stores nothing, and no account.
    const nothing = { storage: null, nextKey: null };
    assert.deepEqual(
      storageRange(accountOf(state, word(1)), new Uint8Array(0), 10),
      nothing
    );
    assert.isUndefined(accountOf(state, word(7)));
    assert.deepEqual(storageRange(undefined, new Uint8Array(0), 10), nothing);
  });

  it("names the accounts a state has that an older one has not as they are", () => {
    const older = view([account(1), account(2), account(3), account(4)]);
    const newer = view([
      account(1),
      // Its balance changed.
      account(2, [], 99),
      // Its storage changed.
      account(3, [[0, 7]]),
      // A new one. Account 4 is gone: go-qrl does not name such a one.
      account(5),
    ]);

    const changed = modifiedAccounts(older, newer);
    assert.deepEqual(
      changed.map(hex),
      [2, 3, 5]
        .map((name) => word(name))
        .sort((left, right) => byHash(keccak512(left), keccak512(right)))
        .map(hex)
    );
    assert.deepEqual(modifiedAccounts(older, older), []);
    assert.deepEqual(
      modifiedAccounts(view([]), older).map(hex),
      older.accounts.map((one) => hex(one.address))
    );
  });

  it("knows the addresses and the slots of a state by their hashes", () => {
    const state = view([
      account(1),
      account(2, [
        [0, 7],
        // A slot that was written to and holds nothing.
        [9, 0],
      ]),
    ]);
    const preimage = (bytes: Uint8Array) =>
      preimageOf(state, keccak512(bytes), keccak512);

    assert.deepEqual(preimage(word(1)), word(1));
    assert.deepEqual(preimage(word(2)), word(2));
    assert.deepEqual(preimage(word(0)), word(0));
    assert.deepEqual(preimage(word(9)), word(9));
    assert.isUndefined(preimage(word(3)));
    assert.isUndefined(preimageOf(state, word(1), keccak512));
  });
});
