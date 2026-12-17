import { assert } from "chai";

import {
  InvalidArgumentsError,
  InvalidInputError,
} from "../../../../src/internal/buidler-evm/provider/errors";
import {
  getBlockRewards,
  parseFeeHistoryBlockCount,
  parseRewardPercentiles,
  validateRewardPercentiles,
} from "../../../../src/internal/buidler-evm/provider/fee-history";

const bigint = (value: string | number): bigint =>
  (global as any).BigInt(value);

// A block whose transactions each paid `tip` over a base fee of 100 for
// `gasUsed` gas, given as [tip, gasUsed] or [tip, gasUsed, feeCap].
function blockOf(...transactions: number[][]): any {
  return {
    header: {
      baseFee: bigint(100),
      gasUsed: bigint(
        transactions.reduce((sum, [, gasUsed]) => sum + gasUsed, 0)
      ),
    },
    transactions: transactions.map(([tip, , feeCap]) => ({
      gasTipCap: bigint(tip),
      gasFeeCap: bigint(feeCap ?? 1000),
    })),
    receipts: transactions.map(([, gasUsed]) => ({ gasUsed: bigint(gasUsed) })),
  };
}

// Compared as strings: a failed assertion on bigints is not reported.
const rewards = (block: any, percentiles: number[]): string[] =>
  getBlockRewards(block, percentiles).map((value) => value.toString());

function messageOf(action: () => void): string {
  try {
    action();
  } catch (error) {
    return (error as Error).message;
  }
  assert.fail("expected an error");
}

describe("QRL fee history", function () {
  it("reads the number of blocks as go-qrl reads it", function () {
    for (const [value, count] of [
      [4, "4"],
      [0, "0"],
      ["0x4", "4"],
      ["0X1f", "31"],
      ["4", "4"],
      ["0010", "10"],
      ["", "0"],
      ["0xffffffffffffffff", "18446744073709551615"],
    ] as Array<[unknown, string]>) {
      assert.equal(parseFeeHistoryBlockCount(value).toString(), count);
    }

    for (const [value, shown] of [
      ["abc", '"abc"'],
      [1.5, '"1.5"'],
      [-1, '"-1"'],
      ["-1", '"-1"'],
      ["0x", '"0x"'],
      ["0x10000000000000000", '"0x10000000000000000"'],
      [true, '"true"'],
      [null, '"null"'],
    ] as Array<[unknown, string]>) {
      try {
        parseFeeHistoryBlockCount(value);
        assert.fail(`${shown} should not be a number of blocks`);
      } catch (error) {
        assert.instanceOf(error, InvalidArgumentsError);
        assert.equal(
          (error as Error).message,
          `invalid argument 0: invalid hex or decimal integer ${shown}`
        );
      }
    }
  });

  it("reads the percentiles as a list of numbers, or null for none", function () {
    assert.deepEqual(parseRewardPercentiles(null), []);
    assert.deepEqual(parseRewardPercentiles([]), []);
    assert.deepEqual(parseRewardPercentiles([0, 50.5, 100]), [0, 50.5, 100]);

    // As Go reads a list of numbers: a null among them leaves a 0.
    assert.deepEqual(parseRewardPercentiles([null, 50]), [0, 50]);

    for (const value of [50, "50", {}, ["50"], undefined]) {
      assert.throws(() => parseRewardPercentiles(value), InvalidArgumentsError);
    }
    assert.throws(
      () => parseRewardPercentiles(["50"]),
      InvalidArgumentsError,
      "invalid argument 2: json: cannot unmarshal string into Go value of type float64"
    );
    assert.throws(
      () => parseRewardPercentiles(50),
      InvalidArgumentsError,
      "invalid argument 2: json: cannot unmarshal number into Go value of type []float64"
    );
  });

  it("refuses the percentiles go-qrl refuses, in its words", function () {
    validateRewardPercentiles([]);
    validateRewardPercentiles([0, 0.5, 50, 100]);

    assert.equal(
      messageOf(() => validateRewardPercentiles([101])),
      "invalid reward percentile: 101.000000"
    );
    assert.equal(
      messageOf(() => validateRewardPercentiles([-1])),
      "invalid reward percentile: -1.000000"
    );
    assert.equal(
      messageOf(() => validateRewardPercentiles([50, 50])),
      "invalid reward percentile: #0:50.000000 >= #1:50.000000"
    );
    assert.equal(
      messageOf(() => validateRewardPercentiles([10, 60, 40.5])),
      "invalid reward percentile: #1:60.000000 >= #2:40.500000"
    );
    assert.equal(
      messageOf(() =>
        validateRewardPercentiles(Array.from({ length: 101 }, (_, i) => i / 2))
      ),
      "invalid reward percentile: over the query limit 100"
    );
    assert.throws(() => validateRewardPercentiles([101]), InvalidInputError);
  });

  it("finds what the transactions of a block paid at each percentile, as go-qrl does", function () {
    // No transactions: nothing was paid.
    assert.deepEqual(rewards(blockOf(), [10, 90]), ["0", "0"]);
    assert.deepEqual(rewards(blockOf([7, 21000]), []), []);

    // One transaction: what it paid, at every percentile.
    assert.deepEqual(rewards(blockOf([7, 21000]), [0, 50, 100]), [
      "7",
      "7",
      "7",
    ]);

    // Three that used the same gas, not in the order of what they paid.
    const even = blockOf([9, 100], [1, 100], [5, 100]);
    assert.deepEqual(rewards(even, [0, 33, 34, 50, 67, 100]), [
      "1",
      "1",
      "5",
      "5",
      "9",
      "9",
    ]);

    // A percentile is a share of the gas of the block, not of the count of
    // its transactions: the one that paid least used nine tenths of it.
    const heavy = blockOf([5, 50], [1, 900], [9, 50]);
    assert.deepEqual(rewards(heavy, [0, 50, 90, 91, 95, 96, 100]), [
      "1",
      "1",
      "1",
      "5",
      "5",
      "9",
      "9",
    ]);

    // A transaction pays no more than its fee cap leaves over the base fee.
    assert.deepEqual(rewards(blockOf([50, 100, 120]), [50]), ["20"]);
    assert.deepEqual(rewards(blockOf([50, 100, 100]), [50]), ["0"]);
  });
});
