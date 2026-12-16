import { InvalidArgumentsError, InvalidInputError } from "./errors";

// tslint:disable only-korythos-error strict-comparisons

// The most blocks a go-qrl node answers qrl_feeHistory for, and the most
// percentiles it takes.
export const MAX_FEE_HISTORY_BLOCKS = 1024;
export const MAX_REWARD_PERCENTILES = 100;

const UINT64_BITS = 64;

/**
 * The number of blocks a qrl_feeHistory request asks for. As go-qrl does, it
 * takes a number, or a string of hex or decimal digits, and an empty string
 * for none.
 */
export function parseFeeHistoryBlockCount(value: unknown): bigint {
  const BigInt = (global as any).BigInt;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value);
  }
  if (typeof value === "string") {
    if (value === "") {
      return BigInt(0);
    }
    if (/^0[xX][0-9a-fA-F]+$/.test(value) || /^[0-9]+$/.test(value)) {
      const count: bigint = BigInt(
        /^0[xX]/.test(value) ? `0x${value.slice(2)}` : value
      );
      if ((count as any).toString(2).length <= UINT64_BITS) {
        return count;
      }
    }
  }

  throw new InvalidArgumentsError(
    `invalid argument 0: invalid hex or decimal integer ${JSON.stringify(
      typeof value === "string" ? value : String(value)
    )}`
  );
}

/**
 * The percentiles a qrl_feeHistory request asks the rewards of. go-qrl takes
 * a list of numbers, and null for none.
 */
export function parseRewardPercentiles(value: unknown): number[] {
  if (value === null) {
    return [];
  }
  if (
    !Array.isArray(value) ||
    value.some((item) => typeof item !== "number" || !Number.isFinite(item))
  ) {
    throw new InvalidArgumentsError(
      "invalid argument 2: reward percentiles must be a list of numbers"
    );
  }
  return value;
}

/**
 * Refuses the percentiles go-qrl refuses, in its words: more than a hundred
 * of them, one that is not from 0 to 100, or one that is not above the one
 * before it.
 */
export function validateRewardPercentiles(percentiles: number[]): void {
  if (percentiles.length > MAX_REWARD_PERCENTILES) {
    throw new InvalidInputError(
      `invalid reward percentile: over the query limit ${MAX_REWARD_PERCENTILES}`
    );
  }
  percentiles.forEach((percentile, index) => {
    if (percentile < 0 || percentile > 100) {
      throw new InvalidInputError(
        `invalid reward percentile: ${percentile.toFixed(6)}`
      );
    }
    if (index > 0 && percentile <= percentiles[index - 1]) {
      throw new InvalidInputError(
        `invalid reward percentile: #${index - 1}:${percentiles[
          index - 1
        ].toFixed(6)} >= #${index}:${percentile.toFixed(6)}`
      );
    }
  });
}

interface FeeHistoryBlock {
  header: { baseFee: bigint; gasUsed: bigint };
  transactions: ReadonlyArray<{ gasTipCap: bigint; gasFeeCap: bigint }>;
  receipts: ReadonlyArray<{ gasUsed: bigint }>;
}

/**
 * What the transactions of a block paid the coinbase for a unit of gas, at
 * each of the percentiles, as go-qrl finds it: the transactions are put in
 * the order of what they paid, and a percentile is answered with the first
 * one at which that share of the gas of the block has been used. A block
 * without transactions paid nothing.
 */
export function getBlockRewards(
  block: FeeHistoryBlock,
  percentiles: number[]
): Array<bigint> {
  const zero: bigint = (global as any).BigInt(0);
  if (block.transactions.length === 0) {
    return percentiles.map(() => zero);
  }

  const baseFee = block.header.baseFee;
  const paid = block.transactions.map((transaction, index) => {
    const overBaseFee: bigint = transaction.gasFeeCap - baseFee;
    return {
      gasUsed: block.receipts[index].gasUsed,
      reward:
        transaction.gasTipCap < overBaseFee
          ? transaction.gasTipCap
          : overBaseFee,
    };
  });
  // The sort of an array keeps the order of those that paid the same.
  paid.sort((left, right) =>
    left.reward < right.reward ? -1 : left.reward > right.reward ? 1 : 0
  );

  let position = 0;
  let gasUsed: bigint = paid[0].gasUsed;
  return percentiles.map((percentile) => {
    const threshold: bigint = (global as any).BigInt(
      Math.trunc((Number(block.header.gasUsed) * percentile) / 100)
    );
    while (gasUsed < threshold && position < paid.length - 1) {
      position++;
      gasUsed += paid[position].gasUsed;
    }
    return paid[position].reward;
  });
}
