import { Block } from "../blockchain";
import {
  InvalidArgumentsError,
  InvalidInputError,
  MethodNotFoundError,
} from "../errors";
import {
  BlockTag,
  blockTag as rpcBlockTag,
  optionalBlockTag,
  readParam,
  rpcAddress,
  rpcCallRequest,
  RpcCallRequest,
  rpcData,
  rpcHash,
  rpcQuantity,
  validateParams,
} from "../input";
import { KorythosNode, QrlTraceConfig } from "../node";
import { bufferToRpcData, getRpcRawReceipt } from "../output";
import {
  AccountOverride,
  BlockOverrides,
  callAndBlockOf,
  jsonKind,
  objectParam,
  overrideOf,
  parseBlockOverrides,
  parseStateOverrides,
} from "../overrides";
import { keccak512, StateView } from "../proof";
import {
  getCallGasLimit,
  getCallRefusalMessage,
  getRefusalMessage,
} from "../refusals";
import {
  BlockParam,
  finalizedBlockNumber,
  StateBlock,
  stateBlockOf,
  takeBlockParam,
  withOverrides,
} from "../state-block";
import {
  accountOf,
  dumpState,
  modifiedAccounts,
  preimageOf,
  RpcDumpAccount,
  RpcStorageRange,
  storageRange,
} from "../state-dump";

export interface DebugModuleConfig {
  chainId: bigint;
  addressFromBytes: (value: Uint8Array) => any;
  /** The gas a transaction is charged before it runs anything. */
  intrinsicGas?: (transaction: any) => bigint;
  createTransaction: (data: Record<string, any>) => any;
}

// The bytes of an address.
const QRL_ADDRESS_BYTES = 64;

// The most accounts go-qrl answers with at once.
const ACCOUNT_RANGE_MAX_RESULTS = 256;

/** The block a request names, as far as the chain has it. */
interface NamedBlock {
  /** The block: the one that is being made, for the pending one. */
  block?: Block;
  isPending: boolean;
  /** The hash the request named it by, if it named it by one. */
  hash?: Uint8Array;
}

// tslint:disable only-korythos-error

export class DebugModule {
  constructor(
    private readonly _config: DebugModuleConfig,
    private readonly _node: KorythosNode
  ) {}

  public async processRequest(
    method: string,
    params: any[] = []
  ): Promise<any> {
    switch (method) {
      case "debug_accountRange":
        return this._accountRangeAction(...this._accountRangeParams(params));

      case "debug_dumpBlock":
        return this._dumpBlockAction(
          atMost(params, 1, blockNumberParam(params, 0))
        );

      case "debug_getAccessibleState":
        return this._getAccessibleStateAction(
          ...this._getAccessibleStateParams(params)
        );

      case "debug_getModifiedAccountsByHash":
        return this._getModifiedAccountsByHashAction(
          ...this._getModifiedAccountsByHashParams(params)
        );

      case "debug_getModifiedAccountsByNumber":
        return this._getModifiedAccountsByNumberAction(
          ...this._getModifiedAccountsByNumberParams(params)
        );

      case "debug_getRawBlock":
        return this._getRawBlockAction(atMost(params, 1, blockParamOf(params)));

      case "debug_getRawHeader":
        return this._getRawHeaderAction(
          atMost(params, 1, blockParamOf(params))
        );

      case "debug_getRawReceipts":
        return this._getRawReceiptsAction(
          atMost(params, 1, blockParamOf(params))
        );

      case "debug_getRawTransaction":
        return this._getRawTransactionAction(
          ...validateParams(params, rpcHash)
        );

      case "debug_getBadBlocks":
        validateParams(params);
        // The local network makes its blocks itself: none of them is bad.
        return [];

      case "debug_intermediateRoots":
        return this._intermediateRootsAction(
          ...this._hashAndConfigParams(params)
        );

      case "debug_preimage":
        return this._preimageAction(...validateParams(params, rpcHash));

      case "debug_setHead":
        return this._setHeadAction(...this._setHeadParams(params));

      case "debug_storageRangeAt":
        return this._storageRangeAtAction(
          ...this._storageRangeAtParams(params)
        );

      case "debug_traceBadBlock":
        return this._traceBadBlockAction(...this._hashAndConfigParams(params));

      case "debug_traceBlock":
        return this._traceBlockAction(...this._traceBlockParams(params));

      case "debug_traceBlockByHash":
        return this._traceBlockByHashAction(
          ...this._hashAndConfigParams(params)
        );

      case "debug_traceBlockByNumber":
        return this._traceBlockByNumberAction(
          ...this._traceBlockByNumberParams(params)
        );

      case "debug_traceCall":
        return this._traceCallAction(...this._traceCallParams(params));

      case "debug_traceTransaction":
        return this._traceTransactionAction(
          ...this._traceTransactionParams(params)
        );
    }

    throw MethodNotFoundError.of(method);
  }

  // debug_getRawHeader
  // debug_getRawBlock
  // debug_getRawReceipts
  // debug_getRawTransaction

  // What go-qrl keeps of a block, in the bytes it keeps it in. As from
  // go-qrl, a number the chain has not come to is answered with no bytes,
  // and a hash of no block with an error that writes the hash as Go writes
  // an array of bytes. The pending block is of no chain yet, and is answered
  // as a hash of no block is.

  private async _getRawHeaderAction(param: BlockParam): Promise<string> {
    const named = await this._namedBlock(param);
    if (named.block === undefined && named.hash === undefined) {
      return "0x";
    }
    if (named.block === undefined || named.isPending) {
      throw new InvalidInputError(
        `header #${goBytes(named.hash ?? named.block!.hash())} not found`
      );
    }
    return bufferToRpcData(named.block.header.serialize());
  }

  private async _getRawBlockAction(param: BlockParam): Promise<string> {
    const named = await this._namedBlock(param);
    if (named.block === undefined && named.hash === undefined) {
      return "0x";
    }
    if (named.block === undefined || named.isPending) {
      throw new InvalidInputError(
        `block #${goBytes(named.hash ?? named.block!.hash())} not found`
      );
    }
    return bufferToRpcData(named.block.serialize());
  }

  private async _getRawReceiptsAction(
    param: BlockParam
  ): Promise<string[] | null> {
    const named = await this._namedBlock(param);
    if (named.block === undefined) {
      return named.hash === undefined ? null : [];
    }
    if (named.isPending) {
      return [];
    }
    return named.block.receipts.map((receipt: any) =>
      getRpcRawReceipt(receipt)
    );
  }

  // A transaction that is mined, or one that waits to be: what
  // qrl_getRawTransactionByHash answers with.
  private async _getRawTransactionAction(hash: Uint8Array): Promise<string> {
    const indexed = await this._node.getIndexedTransactionByHash(hash);
    return bufferToRpcData(
      indexed === undefined
        ? new Uint8Array(0)
        : indexed.transaction.serialize()
    );
  }

  private async _namedBlock(param: BlockParam): Promise<NamedBlock> {
    if (param instanceof Uint8Array) {
      return {
        block: await this._node.getBlockByHash(param),
        isPending: false,
        hash: param,
      };
    }
    if (param === "pending") {
      return { block: await this._node.getPendingBlock(), isPending: true };
    }
    const latest = await this._node.getLatestBlock();
    if (param === undefined || param === "latest" || param === "safe") {
      return { block: latest, isPending: false };
    }
    const latestNumber: bigint = latest.header.number;
    const number: bigint =
      param === "earliest"
        ? (global as any).BigInt(0)
        : param === "finalized"
        ? finalizedBlockNumber(latestNumber)
        : param;
    // tslint:disable-next-line:strict-comparisons
    const isAhead = number > latestNumber;
    return {
      block: isAhead ? undefined : await this._node.getBlockByNumber(number),
      isPending: false,
    };
  }

  // debug_dumpBlock

  // The accounts of the state a block left, with their code and their
  // storage. As from go-qrl, they are 256 at most: debug_accountRange goes
  // through a state that has more.
  private async _dumpBlockAction(
    param: BlockTag
  ): Promise<{
    root: string;
    accounts: { [address: string]: RpcDumpAccount };
  }> {
    const named = await this._namedBlock(param);
    if (named.block === undefined) {
      throw new InvalidInputError(`block #${param.toString()} not found`);
    }
    const { root, accounts } = dumpState(
      await this._stateViewOf(named),
      this._addressOf,
      { max: ACCOUNT_RANGE_MAX_RESULTS }
    );
    return { root, accounts };
  }

  // debug_accountRange

  private _accountRangeParams(
    params: any[]
  ): [BlockParam, Uint8Array, number, boolean, boolean] {
    const block = blockParamOf(params);
    const start = readParam(rpcData, params[1], 1);
    const most = intParam(params, 2, "int");
    const skipCode = boolParam(params, 3);
    const skipStorage = boolParam(params, 4);
    // The last one asks for the accounts whose address is not known too.
    // The local network knows the address of every account it has.
    boolParam(params, 5);
    return atMost(params, 6, [block, start, most, skipCode, skipStorage]);
  }

  // Some accounts of the state a block left, from the one `start` is the
  // hash of. As from go-qrl, `next` is where the ones after them start, in
  // base64, which is how Go writes bytes that are not said to be hex.
  private async _accountRangeAction(
    param: BlockParam,
    start: Uint8Array,
    maxResults: number,
    skipCode: boolean,
    skipStorage: boolean
  ): Promise<{
    root: string;
    accounts: { [address: string]: RpcDumpAccount };
    next?: string;
  }> {
    const named = await this._namedBlock(param);
    if (named.block === undefined) {
      throw new InvalidInputError(
        named.hash !== undefined
          ? `block ${bufferToRpcData(named.hash)} not found`
          : `block #${(param as bigint).toString()} not found`
      );
    }
    const { root, accounts, next } = dumpState(
      await this._stateViewOf(named),
      this._addressOf,
      {
        start,
        max:
          maxResults <= 0 || maxResults > ACCOUNT_RANGE_MAX_RESULTS
            ? ACCOUNT_RANGE_MAX_RESULTS
            : maxResults,
        skipCode,
        skipStorage,
      }
    );
    return next === undefined
      ? { root, accounts }
      : { root, accounts, next: Buffer.from(next).toString("base64") };
  }

  // debug_storageRangeAt

  private _storageRangeAtParams(
    params: any[]
  ): [BlockParam, number, Uint8Array, Uint8Array, number] {
    const block = blockParamOf(params);
    const index = intParam(params, 1, "int");
    const address = readParam(rpcAddress, params[2], 2);
    const start = readParam(rpcData, params[3], 3);
    return atMost(params, 5, [
      block,
      index,
      address,
      start,
      intParam(params, 4, "int"),
    ]);
  }

  // Some of the storage of an account as a transaction of a block found
  // it: before that transaction, and after the ones before it.
  private async _storageRangeAtAction(
    param: BlockParam,
    index: number,
    address: Uint8Array,
    start: Uint8Array,
    maxResult: number
  ): Promise<RpcStorageRange> {
    const named = await this._namedBlock(param);
    if (named.block === undefined) {
      // go-qrl says how the block was named, as Go writes that.
      throw new InvalidInputError(
        named.hash !== undefined
          ? "header for hash not found"
          : `block {0x${(param as any).toString(16)} <nil> false} not found`
      );
    }
    const block = named.block;
    // tslint:disable-next-line:strict-comparisons
    if (block.header.number === (global as any).BigInt(0)) {
      throw new InvalidInputError("no transaction in genesis");
    }
    const count: number = block.transactions.length;
    // As go-qrl has it: a block without transactions is asked for its
    // transaction 0, which is the state it started from.
    if (!(index === 0 && count === 0) && (index < 0 || index >= count)) {
      throw new InvalidInputError(
        `transaction index ${index} out of range for block ${bufferToRpcData(
          block.hash()
        )}`
      );
    }
    const view = await this._node.getStateViewBeforeTransaction(
      block,
      named.isPending,
      index
    );
    return storageRange(accountOf(view, address), start, maxResult);
  }

  // debug_getModifiedAccountsByNumber
  // debug_getModifiedAccountsByHash

  private _getModifiedAccountsByNumberParams(
    params: any[]
  ): [number, number | undefined] {
    return atMost(params, 2, [
      intParam(params, 0, "uint64"),
      params[1] === undefined || params[1] === null
        ? undefined
        : intParam(params, 1, "uint64"),
    ]);
  }

  private async _getModifiedAccountsByNumberAction(
    start: number,
    end?: number
  ): Promise<string[] | null> {
    const startBlock = await this._blockAt(start);
    if (startBlock === undefined) {
      throw new InvalidInputError(
        `start block ${start.toString(16)} not found`
      );
    }
    if (end === undefined) {
      return this._modifiedAccounts(undefined, startBlock);
    }
    const endBlock = await this._blockAt(end);
    if (endBlock === undefined) {
      throw new InvalidInputError(`end block ${end} not found`);
    }
    return this._modifiedAccounts(startBlock, endBlock);
  }

  private _getModifiedAccountsByHashParams(
    params: any[]
  ): [Uint8Array, Uint8Array | undefined] {
    const start = readParam(rpcHash, params[0], 0);
    return atMost(params, 2, [
      start,
      params[1] === undefined || params[1] === null
        ? undefined
        : readParam(rpcHash, params[1], 1),
    ]);
  }

  private async _getModifiedAccountsByHashAction(
    start: Uint8Array,
    end?: Uint8Array
  ): Promise<string[] | null> {
    const startBlock = await this._node.getBlockByHash(start);
    if (startBlock === undefined) {
      throw new InvalidInputError(
        `start block ${Buffer.from(start).toString("hex")} not found`
      );
    }
    if (end === undefined) {
      return this._modifiedAccounts(undefined, startBlock);
    }
    const endBlock = await this._node.getBlockByHash(end);
    if (endBlock === undefined) {
      throw new InvalidInputError(
        `end block ${Buffer.from(end).toString("hex")} not found`
      );
    }
    return this._modifiedAccounts(startBlock, endBlock);
  }

  // The accounts the state of a block has that the state of an older block
  // does not have as they are, in the order of the state trie. Of one block
  // alone, they are those the block itself changed. As from go-qrl, no
  // account at all is no list.
  private async _modifiedAccounts(
    startBlock: Block | undefined,
    endBlock: Block
  ): Promise<string[] | null> {
    const one: bigint = (global as any).BigInt(1);
    const endNumber: bigint = endBlock.header.number;
    let older = startBlock;
    if (older === undefined) {
      older =
        // tslint:disable-next-line:strict-comparisons
        endNumber === (global as any).BigInt(0)
          ? undefined
          : await this._node.getBlockByHash(endBlock.header.parentHash);
      if (older === undefined) {
        throw new InvalidInputError(
          `block ${(endNumber as any).toString(16)} has no parent`
        );
      }
    }
    const startNumber: bigint = older.header.number;
    // tslint:disable-next-line:strict-comparisons
    if (startNumber >= endNumber) {
      throw new InvalidInputError(
        `start block height (${startNumber}) must be less than end block height (${endNumber})`
      );
    }
    const changed = modifiedAccounts(
      await this._node.getStateView({ block: older }),
      await this._node.getStateView({ block: endBlock })
    );
    return changed.length === 0 ? null : changed.map(this._addressOf);
  }

  // debug_preimage

  // What a hash is the hash of. The local network knows it of the addresses
  // of its accounts and of the storage slots they wrote to.
  private async _preimageAction(hash: Uint8Array): Promise<string> {
    const preimage = preimageOf(
      await this._node.getStateView({ usePendingState: true }),
      hash,
      keccak512
    );
    if (preimage === undefined) {
      throw new InvalidInputError("unknown preimage");
    }
    return bufferToRpcData(preimage);
  }

  // debug_setHead

  private _setHeadParams(params: any[]): [bigint] {
    // As go-qrl has it: the number of the block, in hex.
    return validateParams(params, rpcQuantity);
  }

  // Takes the chain back to an older block of it. The blocks after it are
  // gone, and so is what waited to be mined.
  private async _setHeadAction(blockNumber: bigint): Promise<null> {
    await this._node.setHead(blockNumber);
    return null;
  }

  // debug_getAccessibleState

  private _getAccessibleStateParams(params: any[]): [BlockTag, BlockTag] {
    return atMost(params, 2, [
      blockNumberParam(params, 0),
      blockNumberParam(params, 1),
    ]);
  }

  // The first block from one to another, the other not among them, that
  // the state of is there. The local network keeps the state of every block
  // it has: so it is the first of them. As go-qrl does, a tag other than
  // "earliest" is taken as the latest block.
  private async _getAccessibleStateAction(
    from: BlockTag,
    to: BlockTag
  ): Promise<number> {
    const latest: bigint = (await this._node.getLatestBlock()).header.number;
    const numberOf = (tag: BlockTag): bigint =>
      tag === "earliest"
        ? (global as any).BigInt(0)
        : typeof tag === "string"
        ? latest
        : tag;
    const start = numberOf(from);
    // tslint:disable-next-line:strict-comparisons
    if (start === numberOf(to)) {
      throw new InvalidInputError("from and to needs to be different");
    }
    // tslint:disable-next-line:strict-comparisons
    if (start > latest) {
      throw new InvalidInputError(`missing header ${start.toString()}`);
    }
    return Number(start);
  }

  private readonly _addressOf = (address: Uint8Array): string =>
    this._config.addressFromBytes(address).toString();

  // The accounts of the state a block left.
  private async _stateViewOf(named: NamedBlock): Promise<StateView> {
    return named.isPending
      ? this._node.getStateView({ usePendingState: true })
      : this._node.getStateView({ block: named.block });
  }

  // The block of a number, if the chain has come to it.
  private async _blockAt(height: number): Promise<Block | undefined> {
    const latest: bigint = (await this._node.getLatestBlock()).header.number;
    const wanted: bigint = (global as any).BigInt(height);
    // tslint:disable-next-line:strict-comparisons
    return wanted > latest ? undefined : this._node.getBlockByNumber(wanted);
  }

  // debug_traceBlockByNumber
  // debug_traceBlockByHash
  // debug_traceBlock
  // debug_traceBadBlock
  // debug_intermediateRoots

  private _traceBlockByNumberParams(
    params: any[]
  ): [BlockParam, QrlTraceConfig] {
    return atMost(params, 2, [
      blockNumberParam(params, 0),
      parseTraceConfig(params[1]),
    ]);
  }

  private async _traceBlockByNumberAction(
    param: BlockParam,
    config: QrlTraceConfig
  ): Promise<any[]> {
    const named = await this._namedBlock(param);
    if (named.block === undefined) {
      throw new InvalidInputError(
        `block #${(param as bigint).toString()} not found`
      );
    }
    return this._traceBlock(named.block, named.isPending, config);
  }

  private _hashAndConfigParams(params: any[]): [Uint8Array, QrlTraceConfig] {
    const hash = readParam(rpcHash, params[0], 0);
    return atMost(params, 2, [hash, parseTraceConfig(params[1])]);
  }

  private async _traceBlockByHashAction(
    hash: Uint8Array,
    config: QrlTraceConfig
  ): Promise<any[]> {
    const block = await this._node.getBlockByHash(hash);
    if (block === undefined) {
      throw new InvalidInputError(`block ${bufferToRpcData(hash)} not found`);
    }
    return this._traceBlock(block, false, config);
  }

  private _traceBlockParams(params: any[]): [Uint8Array, QrlTraceConfig] {
    const bytes = readParam(rpcData, params[0], 0);
    return atMost(params, 2, [bytes, parseTraceConfig(params[1])]);
  }

  // A block that is given as its bytes. As go-qrl does, it takes one the
  // chain does not have too, and runs it on the state the block before it
  // left, which the chain has to have.
  private async _traceBlockAction(
    bytes: Uint8Array,
    config: QrlTraceConfig
  ): Promise<any[]> {
    let block: Block;
    try {
      block = this._node.decodeBlock(bytes);
    } catch (error) {
      // What go-qrl says of no bytes, and of bytes that are no list.
      const reason: string = error.message;
      throw new InvalidInputError(
        `could not decode block: ${
          bytes.length === 0
            ? "EOF"
            : /expected a list/.test(reason)
            ? "rlp: expected input list for types.extblock"
            : reason
        }`
      );
    }
    const zero: bigint = (global as any).BigInt(0);
    const one: bigint = (global as any).BigInt(1);
    const number: bigint = block.header.number;
    // tslint:disable-next-line:strict-comparisons
    if (number !== zero) {
      const parentHash: Uint8Array = block.header.parentHash;
      const before = await this._node.getBlockByNumber(number - one);
      if (before === undefined) {
        throw new InvalidInputError(
          `block #${(number - one).toString()} not found`
        );
      }
      if (
        !Buffer.from(before.hash()).equals(Buffer.from(parentHash)) &&
        (await this._node.getBlockByHash(parentHash)) === undefined
      ) {
        throw new InvalidInputError(
          `block ${bufferToRpcData(parentHash)} not found`
        );
      }
    }
    return this._traceBlock(block, false, config);
  }

  // The local network makes its blocks itself, and keeps no bad one.
  private async _traceBadBlockAction(
    hash: Uint8Array,
    config: QrlTraceConfig
  ): Promise<any[]> {
    throw new InvalidInputError(`bad block ${bufferToRpcData(hash)} not found`);
  }

  private async _traceBlock(
    block: Block,
    isPending: boolean,
    config: QrlTraceConfig
  ): Promise<any[]> {
    // tslint:disable-next-line:strict-comparisons
    if (block.header.number === (global as any).BigInt(0)) {
      throw new InvalidInputError("genesis is not traceable");
    }
    const traces = await this._node.debugTraceBlock(block, isPending, config);
    return traces.map((trace) => ({
      txHash: bufferToRpcData(trace.txHash),
      result: trace.result,
    }));
  }

  // The root of the state after each transaction of a block. As from
  // go-qrl, a block without transactions has no list of them at all.
  private async _intermediateRootsAction(
    hash: Uint8Array,
    config: QrlTraceConfig
  ): Promise<string[] | null> {
    const block = await this._node.getBlockByHash(hash);
    if (block === undefined) {
      throw new InvalidInputError(`block ${bufferToRpcData(hash)} not found`);
    }
    // tslint:disable-next-line:strict-comparisons
    if (block.header.number === (global as any).BigInt(0)) {
      throw new InvalidInputError("genesis is not traceable");
    }
    const roots = await this._node.getIntermediateRoots(block);
    return roots.length === 0
      ? null
      : roots.map((root) => bufferToRpcData(root));
  }

  // As go-qrl does, a traced call takes other state to run on and other
  // fields of the block to run in, with the options of its trace.
  private _traceCallParams(
    params: any[]
  ): [
    RpcCallRequest,
    BlockParam,
    QrlTraceConfig,
    AccountOverride[]?,
    BlockOverrides?
  ] {
    // The call and the block are read as those of a qrl_call: a null where
    // the block is names none, as in go-qrl, and the call is traced on the
    // latest block.
    const [rest, block] = takeBlockParam(callAndBlockOf(params.slice(0, 2)), 1);
    const [request, blockTag] = validateParams(
      rest,
      rpcCallRequest,
      optionalBlockTag
    );
    const traceConfig = parseTraceConfig(
      params[2],
      2,
      "tracers.TraceCallConfig"
    );
    const config: Record<string, unknown> = params[2] ?? {};
    const named = (name: string) =>
      Object.keys(config)
        .filter((key) => key.toLowerCase() === name.toLowerCase())
        .map((key) => config[key])
        .pop();
    const where = (field: string) => ({
      argument: 2,
      struct: "TraceCallConfig",
      path: [field],
    });
    return atMost(params, 3, [
      request,
      block ?? blockTag,
      traceConfig,
      parseStateOverrides(
        named("StateOverrides"),
        where("StateOverrides"),
        this._config.addressFromBytes
      ),
      parseBlockOverrides(
        named("BlockOverrides"),
        where("BlockOverrides"),
        this._config.addressFromBytes
      ),
    ]);
  }

  private async _traceCallAction(
    request: RpcCallRequest,
    block: BlockParam,
    traceConfig: QrlTraceConfig,
    stateOverrides?: AccountOverride[],
    blockOverrides?: BlockOverrides
  ): Promise<any> {
    // A block that is not there is refused in the words go-qrl has for a
    // trace, which are not those of a call.
    if (
      block instanceof Uint8Array &&
      (await this._node.getBlockByHash(block)) === undefined
    ) {
      throw new InvalidInputError(`block ${bufferToRpcData(block)} not found`);
    }
    if (
      typeof block === "bigint" &&
      (await this._node.getBlockByNumber(block)) === undefined
    ) {
      throw new InvalidInputError(
        `block #${(block as bigint).toString()} not found`
      );
    }
    // go-qrl traces no call on top of the block that is being made: what is
    // in that block may still change. A call is traced as one to come with
    // other state and another block, which its options take.
    if (block === "pending") {
      throw new InvalidInputError("tracing on top of pending is not supported");
    }
    const state = withOverrides(
      await stateBlockOf(block, this._node),
      stateOverrides,
      blockOverrides
    );
    const { transaction, sender } = await this._createCall(request, state);
    try {
      return await this._node.debugTraceCall(
        transaction,
        sender,
        traceConfig,
        state
      );
    } catch (error) {
      if (getRefusalMessage(error) === undefined) {
        throw error;
      }
      // A call that is refused before it runs has nothing to trace.
      const refusal = getCallRefusalMessage(error, {
        transaction,
        sender,
        balance:
          overrideOf(sender, state)?.balance ??
          (state.usePendingState
            ? await this._node.getPendingAccountBalance(sender)
            : await this._node.getAccountBalance(sender, state.block)),
        baseFee: await this._node.getCallBaseFee(
          state.usePendingState,
          state.block,
          state.blockOverrides
        ),
        intrinsicGas: this._config.intrinsicGas?.(transaction),
      });
      throw new InvalidInputError(`tracing failed: ${refusal}`);
    }
  }

  private _traceTransactionParams(params: any[]): [Uint8Array, QrlTraceConfig] {
    const hash = readParam(rpcHash, params[0], 0);
    return atMost(params, 2, [hash, parseTraceConfig(params[1])]);
  }

  private async _traceTransactionAction(
    hash: Uint8Array,
    traceConfig: QrlTraceConfig
  ): Promise<any> {
    return this._node.debugTraceTransaction(hash, traceConfig);
  }

  /**
   * The call as the transaction go-qrl runs it as: with the gas limit of a
   * call, from the zero address if it names no sender, and as the creation
   * of a contract if it names no receiver.
   */
  private async _createCall(
    request: RpcCallRequest,
    state: StateBlock
  ): Promise<{ transaction: any; sender: any }> {
    const sender = this._config.addressFromBytes(
      request.from ?? new Uint8Array(QRL_ADDRESS_BYTES)
    );
    const nonce =
      overrideOf(sender, state)?.nonce ??
      (state.usePendingState
        ? await this._node.getPendingAccountNonce(sender)
        : await this._node.getAccountNonce(sender, state.block));
    const transaction = this._config.createTransaction({
      chainId: this._config.chainId,
      nonce,
      gasTipCap: request.maxPriorityFeePerGas ?? (global as any).BigInt(0),
      gasFeeCap: request.maxFeePerGas ?? (global as any).BigInt(0),
      gasLimit: getCallGasLimit(request.gas),
      to:
        request.to === undefined
          ? undefined
          : this._config.addressFromBytes(request.to),
      value: request.value ?? (global as any).BigInt(0),
      // As go-qrl does, `input` is taken where a request has both.
      data: request.input ?? request.data ?? new Uint8Array(0),
      accessList: (request.accessList ?? []).map((entry) => ({
        address: this._config.addressFromBytes(entry.address),
        storageKeys: entry.storageKeys,
      })),
    });

    return { transaction, sender };
  }
}

/**
 * What was read of the parameters of a method that takes no more than so
 * many. As go-qrl does, what cannot be read of them is refused first, and
 * then one that is too many.
 */
function atMost<T>(params: any[], most: number, read: T): T {
  if (params.length > most) {
    throw new InvalidArgumentsError(`too many arguments, want at most ${most}`);
  }
  return read;
}

// What go-qrl says of a parameter a method wants and was not given.
function missing(index: number): InvalidArgumentsError {
  return new InvalidArgumentsError(
    `missing value for required argument ${index}`
  );
}

/**
 * The block a parameter names: by its number, by a tag, by its hash, or as
 * EIP-1898 has it.
 */
function blockParamOf(params: any[], index: number = 0): BlockParam {
  if (params[index] === undefined) {
    throw missing(index);
  }
  return takeBlockParam(params, index)[1];
}

/**
 * The block a parameter names by its number or by a tag, where go-qrl takes
 * nothing else: a hash is a number too large to be one of a block.
 */
function blockNumberParam(params: any[], index: number): BlockTag {
  return readParam(rpcBlockTag, params[index], index);
}

// What Go calls a JSON value it cannot read as the type it wants.
function goJsonKind(value: unknown): string {
  if (typeof value === "string") {
    return "string";
  }
  if (typeof value === "boolean") {
    return "bool";
  }
  if (typeof value === "number") {
    return `number ${value}`;
  }
  return Array.isArray(value) ? "array" : "object";
}

/**
 * A parameter that go-qrl reads as a number of JSON, and not as one in hex:
 * an `int`, or a `uint64`, which is not below zero.
 */
function intParam(
  params: any[],
  index: number,
  type: "int" | "uint64"
): number {
  const value = params[index];
  if (value === undefined) {
    throw missing(index);
  }
  // A null leaves a number of Go as it is, which is 0.
  if (value === null) {
    return 0;
  }
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    (type === "uint64" && value < 0)
  ) {
    throw new InvalidArgumentsError(
      `invalid argument ${index}: json: cannot unmarshal ${goJsonKind(
        value
      )} into Go value of type ${type}`
    );
  }
  return value;
}

function boolParam(params: any[], index: number): boolean {
  const value = params[index];
  if (value === undefined) {
    throw missing(index);
  }
  // A null leaves a bool of Go as it is, which is false.
  if (value === null) {
    return false;
  }
  if (typeof value !== "boolean") {
    // Go says which number it was only where it reads a number.
    throw new InvalidArgumentsError(
      `invalid argument ${index}: json: cannot unmarshal ${
        typeof value === "number" ? "number" : goJsonKind(value)
      } into Go value of type bool`
    );
  }
  return value;
}

// Bytes, as Go writes an array of them: "[171 205 1]".
function goBytes(bytes: Uint8Array): string {
  return `[${Array.from(bytes).join(" ")}]`;
}

// The options go-qrl reads of a trace: the name of each, the field of Go it
// is read into, and what that field takes.
const TRACE_OPTIONS: Array<[
  string,
  string,
  "bool" | "int" | "uint64" | "string" | "any"
]> = [
  ["enableMemory", "Config.EnableMemory", "bool"],
  ["disableStack", "Config.DisableStack", "bool"],
  ["disableStorage", "Config.DisableStorage", "bool"],
  ["enableReturnData", "Config.EnableReturnData", "bool"],
  ["debug", "Config.Debug", "bool"],
  ["limit", "Config.Limit", "int"],
  ["tracer", "Tracer", "string"],
  ["timeout", "Timeout", "string"],
  ["reexec", "Reexec", "uint64"],
  ["tracerConfig", "TracerConfig", "any"],
];

// The numbers Go takes for an int and for a uint64, as far as a number of
// JavaScript tells them apart.
const INT_MIN = -9223372036854775808;
const INT_END = 9223372036854775808;
const UINT64_END = 18446744073709551616;

// The options of a trace, read as go-qrl reads them. It takes null for none,
// and names the parameter and the type it reads them into when they are no
// object. It takes the name of an option in any case, and null for an option
// as none. What it cannot read is refused in the words of go-qrl, which names
// the field the value was for: the first one, in the order of the request.
//
// The tracer a trace names is not looked at here, and neither is the time
// the trace may take: go-qrl reads them when it has a transaction to trace.
function parseTraceConfig(
  raw: unknown,
  argument: number = 1,
  type: string = "tracers.TraceConfig"
): QrlTraceConfig {
  const given = objectParam(raw, argument, type);
  if (given === undefined) {
    return {};
  }
  // The options of a call are those of a trace within others, and go-qrl
  // names the way to a field from the struct it reads.
  const struct =
    type === "tracers.TraceCallConfig"
      ? "TraceCallConfig.TraceConfig"
      : "TraceConfig";

  const config: any = {};
  for (const key of Object.keys(given)) {
    const option = TRACE_OPTIONS.find(
      ([known]) => known.toLowerCase() === key.toLowerCase()
    );
    if (option === undefined) {
      continue;
    }
    const [name, field, takes] = option;
    const value = given[key];
    if (value === null) {
      config[name] = undefined;
      continue;
    }
    const whole =
      typeof value === "number" && Number.isInteger(value) ? value : undefined;
    const fits =
      takes === "any" ||
      (takes === "bool" && typeof value === "boolean") ||
      (takes === "string" && typeof value === "string") ||
      (takes === "int" &&
        whole !== undefined &&
        whole >= INT_MIN &&
        whole < INT_END) ||
      (takes === "uint64" &&
        whole !== undefined &&
        whole >= 0 &&
        whole < UINT64_END);
    if (!fits) {
      // Go says which number it could not take as a whole one.
      const what =
        typeof value === "number" && (takes === "int" || takes === "uint64")
          ? `number ${String(value)}`
          : jsonKind(value);
      throw new InvalidArgumentsError(
        `invalid argument ${argument}: json: cannot unmarshal ${what} into Go struct field ${struct}.${field} of type ${takes}`
      );
    }
    config[name] = value;
  }

  const options: QrlTraceConfig = {
    disableStack: config.disableStack === true,
    enableMemory: config.enableMemory === true,
    disableStorage: config.disableStorage === true,
    enableReturnData: config.enableReturnData === true,
    limit: config.limit,
  };
  if (config.tracer !== undefined) {
    options.tracer = config.tracer;
    options.tracerConfig = config.tracerConfig;
  }
  if (config.timeout !== undefined) {
    options.timeout = config.timeout;
  }
  return options;
}
