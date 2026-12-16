import { InvalidInputError } from "./errors";
import { OptionalBlockTag } from "./input";

// tslint:disable only-korythos-error strict-comparisons

/**
 * Whether a request for state asks for that of the pending block, and not for
 * that of the latest one, which is what it gets if it names no block.
 *
 * The local network keeps the state of those two blocks and of no other. A
 * request that names the latest block by its number is answered, as it is by
 * a go-qrl node. One that names a block that does not exist yet is refused in
 * the words of go-qrl, and one that names an older block is refused as
 * something the local network cannot answer.
 */
export async function usesPendingState(
  blockTag: OptionalBlockTag,
  getLatestBlockNumber: () => Promise<bigint>
): Promise<boolean> {
  if (blockTag === undefined || blockTag === "latest") {
    return false;
  }
  if (blockTag === "pending") {
    return true;
  }

  const latest = await getLatestBlockNumber();
  const zero: bigint = (global as any).BigInt(0);
  const named: bigint = blockTag === "earliest" ? zero : blockTag;
  if (named === latest) {
    return false;
  }
  if (named > latest) {
    throw new InvalidInputError("header not found");
  }

  throw new InvalidInputError(
    `Received unsupported QRL state block param ${blockTag.toString()}. Only latest, pending and the number of the latest block are supported.`
  );
}
