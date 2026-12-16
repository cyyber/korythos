import { assert } from "chai";
import fsExtra from "fs-extra";
import path from "path";

import { InvalidInputError } from "../../../../src/internal/buidler-evm/provider/errors";
import {
  getAccountProof,
  keccak512,
  MerkleProver,
  rlpEncode,
} from "../../../../src/internal/buidler-evm/provider/proof";

const bigint = (value: string | number): bigint =>
  (global as any).BigInt(value);
const hex = (data: Uint8Array) => `0x${Buffer.from(data).toString("hex")}`;
const bytes = (text: string) =>
  new Uint8Array(Buffer.from(text.replace(/^0x/, ""), "hex"));
const filled = (byte: number, length = 64) => new Uint8Array(length).fill(byte);
const word = (value: number) => {
  const slot = new Uint8Array(64);
  slot[63] = value;
  return slot;
};

// The proofs the trie of go-qrl gives for a few small tries: of keys they
// hold and of keys they do not.
interface ProofCase {
  name: string;
  entries: Array<[string, string]>;
  root: string;
  proofs: Array<{ key: string; proof: string[] }>;
}
const GO_QRL_CASES: ProofCase[] = fsExtra.readJsonSync(
  path.join(__dirname, "fixtures", "go-qrl-trie-proofs.json")
);

describe("QRL state proofs", function () {
  it("encodes RLP", function () {
    assert.equal(hex(rlpEncode(new Uint8Array(0))), "0x80");
    assert.equal(hex(rlpEncode(new Uint8Array([0x7f]))), "0x7f");
    assert.equal(hex(rlpEncode(new Uint8Array([0x80]))), "0x8180");
    assert.equal(hex(rlpEncode([])), "0xc0");
    assert.equal(
      hex(rlpEncode([new Uint8Array([1]), [new Uint8Array([2, 3])]])),
      "0xc501c3820203"
    );
    // 55 bytes have a length of one byte, 56 a length of its own.
    assert.equal(hex(rlpEncode(filled(1, 55))).slice(0, 4), "0xb7");
    assert.equal(hex(rlpEncode(filled(1, 56))).slice(0, 6), "0xb838");
    assert.equal(hex(rlpEncode(filled(1, 300))).slice(0, 8), "0xb9012c");
    assert.equal(hex(rlpEncode([filled(1, 300)])).slice(0, 8), "0xf9012f");
  });

  for (const goQrl of GO_QRL_CASES) {
    it(`gives the root and the proofs of go-qrl: ${goQrl.name}`, function () {
      const prover = new MerkleProver(
        goQrl.entries.map(([key, value]) => [bytes(key), bytes(value)])
      );
      assert.equal(hex(prover.root()), goQrl.root);
      assert.isAbove(goQrl.proofs.length, 0);
      for (const { key, proof } of goQrl.proofs) {
        assert.deepEqual(prover.prove(bytes(key)).map(hex), proof, key);
      }
    });
  }

  it("builds the same trie from the entries in any order", function () {
    const goQrl = GO_QRL_CASES.find((one) => one.name === "hashed keys")!;
    const entries = goQrl.entries.map(
      ([key, value]) => [bytes(key), bytes(value)] as [Uint8Array, Uint8Array]
    );
    assert.equal(
      hex(new MerkleProver([...entries].reverse()).root()),
      goQrl.root
    );
    // The last value under a key is the one that counts.
    assert.equal(
      hex(new MerkleProver([[entries[0][0], filled(9, 3)], ...entries]).root()),
      goQrl.root
    );
  });

  describe("of an account", function () {
    // A state manager that keeps its state as that of the QRL runtime does.
    const ADDRESS = filled(0xa1);
    const CONTRACT = filled(0xb2);
    const EMPTY_CODE_HASH = keccak512(new Uint8Array(0));
    const EMPTY_ROOT = new MerkleProver([]).root();
    const address = (value: Uint8Array) => ({
      toBytes: () => value,
      toHex: () => hex(value),
    });
    const slots = new Map<string, Uint8Array>([
      [hex(word(0)), word(7)],
      [hex(word(1)), word(0x2a)],
      // A slot that holds zero is not in the trie.
      [hex(word(2)), word(0)],
      [hex(word(5)), bytes(`${"00".repeat(62)}1234`)],
    ]);
    const storageRoot = new MerkleProver([
      [keccak512(word(0)), rlpEncode(new Uint8Array([7]))],
      [keccak512(word(1)), rlpEncode(new Uint8Array([0x2a]))],
      [keccak512(word(5)), rlpEncode(new Uint8Array([0x12, 0x34]))],
    ]).root();
    const accounts = new Map<string, any>([
      [
        hex(ADDRESS),
        { nonce: bigint(3), balance: bigint(1000), codeHash: EMPTY_CODE_HASH },
      ],
      [
        hex(CONTRACT),
        { nonce: bigint(1), balance: bigint(0), codeHash: filled(0xcc) },
      ],
      // An account that was deleted.
      [hex(filled(0xdd)), undefined],
    ]);
    const stateRoot = new MerkleProver([
      [
        keccak512(ADDRESS),
        rlpEncode([
          new Uint8Array([3]),
          new Uint8Array([0x03, 0xe8]),
          EMPTY_ROOT,
          EMPTY_CODE_HASH,
        ]),
      ],
      [
        keccak512(CONTRACT),
        rlpEncode([
          new Uint8Array([1]),
          new Uint8Array(0),
          storageRoot,
          filled(0xcc),
        ]),
      ],
    ]).root();
    const stateManager = (top: any, root = stateRoot) => ({
      stack: [{ accounts: new Map(), storage: new Map() }, top],
      getStateRoot: async () => root,
      getStorage: async (_: any, slot: Uint8Array) =>
        slots.get(hex(slot)) ?? word(0),
    });
    const state = {
      accounts,
      storage: new Map([[hex(CONTRACT), slots]]),
    };

    it("proves an account and its storage against the state root", async function () {
      // The storage root is that of the contract of the go-qrl vectors.
      assert.equal(
        hex(storageRoot),
        GO_QRL_CASES.find((one) => one.name === "storage")!.root
      );

      const proof = await getAccountProof(
        stateManager(state),
        address(CONTRACT),
        [word(0), word(5), word(2), word(9)]
      );
      assert.isTrue(proof.exists);
      assert.equal(proof.nonce.toString(), "1");
      assert.equal(proof.balance.toString(), "0");
      assert.equal(hex(proof.codeHash), hex(filled(0xcc)));
      assert.equal(hex(proof.storageHash), hex(storageRoot));
      // The first node of each proof is the root of its trie.
      assert.equal(hex(keccak512(proof.accountProof[0])), hex(stateRoot));
      assert.deepEqual(
        proof.storageProof.map((slot) => hex(slot.value)),
        [hex(word(7)), `0x${"00".repeat(62)}1234`, hex(word(0)), hex(word(0))]
      );
      for (const slot of proof.storageProof) {
        assert.equal(hex(keccak512(slot.proof[0])), hex(storageRoot));
      }
      // The proofs go-qrl gives for the same storage.
      const goQrl = GO_QRL_CASES.find((one) => one.name === "storage")!;
      assert.deepEqual(
        proof.storageProof[0].proof.map(hex),
        goQrl.proofs[0].proof
      );
      assert.deepEqual(
        proof.storageProof[1].proof.map(hex),
        goQrl.proofs[2].proof
      );
      assert.deepEqual(
        proof.storageProof[2].proof.map(hex),
        goQrl.proofs[3].proof
      );
    });

    it("answers for an account without storage and for one that is not there", async function () {
      const plain = await getAccountProof(
        stateManager(state),
        address(ADDRESS),
        [word(1)]
      );
      assert.isTrue(plain.exists);
      assert.equal(plain.nonce.toString(), "3");
      assert.equal(plain.balance.toString(), "1000");
      assert.equal(hex(plain.codeHash), hex(EMPTY_CODE_HASH));
      assert.equal(hex(plain.storageHash), hex(EMPTY_ROOT));
      // No storage: nothing to prove a slot with.
      assert.deepEqual(plain.storageProof, [
        { value: new Uint8Array(0), proof: [] },
      ]);
      assert.isAbove(plain.accountProof.length, 0);

      // As go-qrl answers: no hashes, and the proof that it is not there.
      for (const missing of [filled(0x99), filled(0xdd)]) {
        const absent = await getAccountProof(
          stateManager(state),
          address(missing),
          [word(1)]
        );
        assert.isFalse(absent.exists);
        assert.equal(absent.nonce.toString(), "0");
        assert.equal(absent.balance.toString(), "0");
        assert.equal(hex(absent.codeHash), hex(filled(0)));
        assert.equal(hex(absent.storageHash), hex(filled(0)));
        assert.deepEqual(absent.storageProof, [
          { value: new Uint8Array(0), proof: [] },
        ]);
        assert.equal(hex(keccak512(absent.accountProof[0])), hex(stateRoot));
      }
    });

    it("gives no proof where it cannot be sure of the state it read", async function () {
      const refused = async (manager: any) => {
        try {
          await getAccountProof(manager, address(ADDRESS), []);
        } catch (error) {
          assert.instanceOf(error, InvalidInputError);
          return (error as Error).message;
        }
        assert.fail("a proof was given");
      };

      // The accounts do not make the state root of the runtime.
      assert.equal(
        await refused(stateManager(state, filled(0x42))),
        "The accounts of the QRL runtime do not make its state root: no proof can be made"
      );
      // The runtime keeps its state another way.
      for (const manager of [
        { getStateRoot: async () => stateRoot },
        { stack: [], getStateRoot: async () => stateRoot },
        { stack: [{ accounts: {} }], getStateRoot: async () => stateRoot },
      ]) {
        assert.equal(
          await refused(manager),
          "The QRL runtime does not show the accounts of its state: no proof can be made"
        );
      }
    });
  });
});
