import { assert } from "chai";

import {
  InvalidArgumentsError,
  InvalidInputError,
} from "../../../../src/internal/buidler-evm/provider/errors";
import {
  finalizedBlockNumber,
  LATEST_STATE,
  PENDING_STATE,
  stateBlockOf,
  takeBlockParam,
  takeOptionalBlockParam,
} from "../../../../src/internal/buidler-evm/provider/state-block";

const big = (value: number): bigint => (global as any).BigInt(value);
const hashOf = (value: number) => new Uint8Array(64).fill(value);
const hex = (bytes: Uint8Array) => `0x${Buffer.from(bytes).toString("hex")}`;

// A chain of the blocks 0 to `latest`, each with its number as its hash.
function chainOf(latest: number) {
  const block = (value: number) =>
    value >= 0 && value <= latest
      ? ({ header: { number: big(value) }, hash: () => hashOf(value) } as any)
      : undefined;
  return {
    getLatestBlock: async () => block(latest),
    getBlockByNumber: async (value: bigint) => block(Number(value)),
    getBlockByHash: async (hash: Uint8Array) =>
      hash.every((byte) => byte === hash[0]) ? block(hash[0]) : undefined,
  };
}

async function refused(action: () => any): Promise<Error> {
  try {
    await action();
  } catch (error) {
    return error as Error;
  }
  assert.fail("it was not refused");
}

describe("QRL state block", function () {
  it("calls finalized what go-qrl calls so on a chain it mines by itself", function () {
    for (const [latest, finalized] of [
      [0, 0],
      [1, 0],
      [31, 0],
      [32, 32],
      [33, 32],
      [63, 32],
      [64, 64],
      [65, 64],
      [100, 96],
    ]) {
      assert.equal(
        finalizedBlockNumber(big(latest)).toString(),
        finalized.toString(),
        `latest ${latest}`
      );
    }
  });

  it("finds the block whose state is asked for", async function () {
    const chain = chainOf(40);
    const numberOf = async (block: any) =>
      (await stateBlockOf(block, chain)).block?.header.number.toString();

    assert.strictEqual(await stateBlockOf(undefined, chain), LATEST_STATE);
    assert.strictEqual(await stateBlockOf("latest", chain), LATEST_STATE);
    assert.strictEqual(await stateBlockOf("safe", chain), LATEST_STATE);
    assert.strictEqual(await stateBlockOf("pending", chain), PENDING_STATE);
    // The latest block is the latest one however it is named.
    assert.strictEqual(await stateBlockOf(big(40), chain), LATEST_STATE);
    assert.strictEqual(await stateBlockOf(hashOf(40), chain), LATEST_STATE);

    assert.equal(await numberOf(big(39)), "39");
    assert.equal(await numberOf(big(0)), "0");
    assert.equal(await numberOf("earliest"), "0");
    assert.equal(await numberOf("finalized"), "32");
    assert.equal(await numberOf(hashOf(7)), "7");
    assert.isFalse((await stateBlockOf(big(39), chain)).usePendingState);

    // The genesis is all a new chain has, and so its latest block.
    assert.strictEqual(
      await stateBlockOf("earliest", chainOf(0)),
      LATEST_STATE
    );
    assert.strictEqual(
      await stateBlockOf("finalized", chainOf(0)),
      LATEST_STATE
    );

    for (const [block, message] of [
      [big(41), "header not found"],
      [big(1000000), "header not found"],
      [hashOf(41), "header for hash not found"],
      [new Uint8Array(64).fill(1, 0, 32), "header for hash not found"],
    ] as Array<[any, string]>) {
      const error = await refused(() => stateBlockOf(block, chain));
      assert.instanceOf(error, InvalidInputError);
      assert.equal(error.message, message);
    }
  });

  it("takes a block that is named by its hash out of the parameters", function () {
    const HASH = `0x${"0a".repeat(64)}`;
    const taken = (params: any[], index: number) => {
      const [rest, block] = takeBlockParam(params, index);
      return [
        rest,
        block instanceof Uint8Array
          ? hex(block)
          : typeof block === "bigint"
          ? `#${(block as bigint).toString()}`
          : block,
      ];
    };

    // By a number or a tag in the plain way.
    assert.deepEqual(taken(["a", "0x5"], 1), [["a", undefined], "#5"]);
    assert.deepEqual(taken(["a", "0x1234"], 1), [["a", undefined], "#4660"]);
    assert.deepEqual(taken(["a", "latest"], 1), [["a", undefined], "latest"]);
    // One that was left out is none.
    assert.deepEqual(taken(["a", undefined], 1), [["a", undefined], undefined]);
    assert.deepEqual(taken(["a"], 1), [["a"], undefined]);
    // What is neither is refused as go-qrl refuses it.
    assert.throws(
      () => takeBlockParam(["a", 5], 1),
      InvalidArgumentsError,
      "invalid argument 1: json: cannot unmarshal number into Go value of type string"
    );
    assert.throws(
      () => takeBlockParam(["a", "5"], 1),
      InvalidArgumentsError,
      "invalid argument 1: hex string without 0x prefix"
    );
    // A null is no block, to go-qrl.
    assert.throws(
      () => takeBlockParam(["a", null], 1),
      "invalid argument 1: must specify either BlockHash or BlockNumber"
    );

    assert.deepEqual(taken(["a", HASH], 1), [["a", undefined], HASH]);
    assert.deepEqual(taken(["a", { blockHash: HASH }], 1), [
      ["a", undefined],
      HASH,
    ]);
    assert.deepEqual(
      taken(["a", { blockHash: HASH, requireCanonical: true }, "c"], 1),
      [["a", undefined, "c"], HASH]
    );
    assert.deepEqual(taken(["a", "b", { blockNumber: "0x10" }], 2), [
      ["a", "b", undefined],
      "#16",
    ]);
    assert.deepEqual(taken([{ blockNumber: "pending" }], 0), [
      [undefined],
      "pending",
    ]);

    for (const [value, message] of [
      [
        { blockHash: HASH, blockNumber: "0x1" },
        "invalid argument 1: cannot specify both BlockHash and BlockNumber, choose one or the other",
      ],
      [{}, "invalid argument 1: must specify either BlockHash or BlockNumber"],
      [
        { requireCanonical: true },
        "invalid argument 1: must specify either BlockHash or BlockNumber",
      ],
    ] as Array<[any, string]>) {
      try {
        takeBlockParam(["a", value], 1);
        assert.fail("it was taken");
      } catch (error) {
        assert.instanceOf(error, InvalidArgumentsError);
        assert.equal((error as Error).message, message);
      }
    }
    // What is named has to be a hash, or a number or a tag.
    assert.throws(
      () => takeBlockParam(["a", { blockHash: "0x1234" }], 1),
      InvalidArgumentsError
    );
    assert.throws(
      () => takeBlockParam(["a", { blockNumber: "soon" }], 1),
      InvalidArgumentsError
    );
  });

  it("takes a null for no block, of a method that may name none", function () {
    const HASH = `0x${"0a".repeat(64)}`;
    const taken = (params: any[], index: number) => {
      const [rest, block] = takeOptionalBlockParam(params, index);
      return [
        rest,
        block instanceof Uint8Array
          ? hex(block)
          : typeof block === "bigint"
          ? `#${(block as bigint).toString()}`
          : block,
      ];
    };

    assert.deepEqual(taken(["a", null], 1), [["a", undefined], undefined]);
    assert.deepEqual(taken(["a", "b", null], 2), [
      ["a", "b", undefined],
      undefined,
    ]);
    // A null that is not where the block goes is left where it is.
    assert.deepEqual(taken(["a", null, "latest"], 2), [
      ["a", null, undefined],
      "latest",
    ]);
    // What is no null is taken as of any other method.
    assert.deepEqual(taken(["a"], 1), [["a"], undefined]);
    assert.deepEqual(taken(["a", "0x5"], 1), [["a", undefined], "#5"]);
    assert.deepEqual(taken(["a", HASH], 1), [["a", undefined], HASH]);
    assert.deepEqual(taken(["a", { blockHash: HASH }], 1), [
      ["a", undefined],
      HASH,
    ]);
    assert.throws(
      () => takeOptionalBlockParam(["a", {}], 1),
      "invalid argument 1: must specify either BlockHash or BlockNumber"
    );
  });
});
