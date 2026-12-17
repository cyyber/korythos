import { Block } from "./blockchain";
import { InvalidInputError } from "./errors";
import { BlockTag, readParam, rpcBlock } from "./input";
import { AccountOverride, BlockOverrides } from "./overrides";

// tslint:disable only-korythos-error strict-comparisons

/**
 * The block whose state a request is answered from: the pending one, the
 * latest one, or an older one, which is then named.
 */
export interface StateBlock {
  usePendingState: boolean;
  /** The block, where it is neither the pending nor the latest one. */
  block?: Block;
  /** What a call is to find in accounts in place of what that state has. */
  stateOverrides?: AccountOverride[];
  /** What a call is told of its block in place of what the block has. */
  blockOverrides?: BlockOverrides;
}

/** The state of a block with what a request overrides of it, if anything. */
export function withOverrides(
  state: StateBlock,
  stateOverrides?: AccountOverride[],
  blockOverrides?: BlockOverrides
): StateBlock {
  return {
    ...state,
    ...(stateOverrides === undefined ? {} : { stateOverrides }),
    ...(blockOverrides === undefined ? {} : { blockOverrides }),
  };
}

export const LATEST_STATE: StateBlock = { usePendingState: false };
export const PENDING_STATE: StateBlock = { usePendingState: true };

/** How a request names the block it asks about: a number, a tag or a hash. */
export type BlockParam = BlockTag | Uint8Array | undefined;

/**
 * Takes the block out of the parameters of a method that go-qrl lets name it
 * by its hash too: as the hash itself, or as an object with `blockHash` or
 * with `blockNumber`, as EIP-1898 has it. It is read as go-qrl reads it, and
 * what go-qrl refuses is refused in its words.
 *
 * Answers the parameters without it, for what reads the others, and the
 * block. Nothing is answered for a block that was left out.
 */
export function takeBlockParam(
  params: any[],
  index: number
): [any[], BlockParam] {
  if (params[index] === undefined) {
    return [params, undefined];
  }
  const block = readParam(rpcBlock, params[index], index);
  const rest = params.slice();
  rest[index] = undefined;
  return [rest, block];
}

/**
 * The same, of a method that go-qrl lets name no block: a null where the
 * block goes names none there, as leaving it out does.
 */
export function takeOptionalBlockParam(
  params: any[],
  index: number
): [any[], BlockParam] {
  if (params[index] !== null) {
    return takeBlockParam(params, index);
  }
  const rest = params.slice();
  rest[index] = undefined;
  return [rest, undefined];
}

/** The part of a chain it takes to find the block a request names. */
export interface StateBlockChain {
  getLatestBlock(): Promise<Block>;
  getBlockByNumber(blockNumber: bigint): Promise<Block | undefined>;
  getBlockByHash(hash: Uint8Array): Promise<Block | undefined>;
}

/**
 * The number of the block go-qrl calls finalized on a chain it mines by
 * itself, as the local network does: the last one of an epoch of 32 blocks
 * that is not the latest block, or the latest block if it ends an epoch.
 */
export function finalizedBlockNumber(latest: bigint): bigint {
  const zero: bigint = (global as any).BigInt(0);
  const one: bigint = (global as any).BigInt(1);
  const epoch: bigint = (global as any).BigInt(32);
  if (latest % epoch === zero) {
    return latest;
  }
  return ((latest - one) / epoch) * epoch;
}

/**
 * The block whose state a request asks for. One that names none asks for
 * that of the latest block.
 *
 * As a go-qrl node does, the local network answers for the blocks it has:
 * it keeps the state each of them left. A block that does not exist yet is
 * refused in the words of go-qrl, as is a hash of no block.
 */
export async function stateBlockOf(
  block: BlockParam,
  chain: StateBlockChain
): Promise<StateBlock> {
  if (block === undefined || block === "latest" || block === "safe") {
    return LATEST_STATE;
  }
  if (block === "pending") {
    return PENDING_STATE;
  }

  const latest = await chain.getLatestBlock();
  const latestNumber: bigint = latest.header.number;
  let found: Block | undefined;
  if (block instanceof Uint8Array) {
    found = await chain.getBlockByHash(block);
    if (found === undefined) {
      throw new InvalidInputError("header for hash not found");
    }
  } else {
    const named: bigint =
      block === "earliest"
        ? (global as any).BigInt(0)
        : block === "finalized"
        ? finalizedBlockNumber(latestNumber)
        : block;
    if (named > latestNumber) {
      throw new InvalidInputError("header not found");
    }
    found =
      named === latestNumber ? latest : await chain.getBlockByNumber(named);
    if (found === undefined) {
      throw new InvalidInputError("header not found");
    }
  }

  return found.header.number === latestNumber
    ? LATEST_STATE
    : { usePendingState: false, block: found };
}
