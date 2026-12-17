import { AccessListTracer, AccessTuple } from "../access-list";
import { Block } from "../blockchain";
import {
  InvalidArgumentsError,
  InvalidInputError,
  MethodNotFoundError,
  QrlExecutionError,
} from "../errors";
import {
  getBlockRewards,
  MAX_FEE_HISTORY_BLOCKS,
  parseFeeHistoryBlockCount,
  parseRewardPercentiles,
  validateRewardPercentiles,
} from "../fee-history";
import { parseLogFilter, QRLLogFilter } from "../filter";
import {
  BlockTag,
  blockTag as rpcBlockTag,
  OptionalBlockTag,
  optionalBlockTag,
  optionalBoolean,
  RpcAccessList,
  rpcAddress,
  rpcCallRequest,
  RpcCallRequest,
  rpcData,
  rpcHash,
  rpcQuantity,
  rpcStorageKey,
  rpcSubscribeRequest,
  RpcSubscribeRequest,
  rpcTransactionRequest,
  RpcTransactionRequest,
  validateParams,
} from "../input";
import { KorythosNode, RunCallResult } from "../node";
import {
  bufferToRpcData,
  getRpcBlock,
  getRpcHeader,
  getRpcTransaction,
  getRpcTransactionJson,
  getRpcTransactionReceipt,
  numberToRpcQuantity,
  RpcAccessListOutput,
  RpcBlockOutput,
  RpcFeeHistoryOutput,
  RpcFilledTransactionOutput,
  RpcHeaderOutput,
  RpcLogOutput,
  RpcProofOutput,
  RpcTransactionOutput,
  RpcTransactionReceiptOutput,
} from "../output";
import {
  AccountOverride,
  BlockOverrides,
  callAndBlockOf,
  overrideOf,
  parseBlockOverrides,
  parseStateOverrides,
} from "../overrides";
import {
  getCallGasLimit,
  getCallRefusalMessage,
  getRefusalMessage,
} from "../refusals";
import {
  BlockParam,
  finalizedBlockNumber,
  PENDING_STATE,
  StateBlock,
  stateBlockOf,
  takeBlockParam,
  takeOptionalBlockParam,
  withOverrides,
} from "../state-block";

import { ModulesLogger } from "./logger";

export interface QrlModuleConfig {
  chainId: bigint;
  addressFromBytes: (value: Uint8Array) => any;
  defaultGasLimit: bigint;
  /**
   * The most a transaction sent to the node may pay in fees, in Quanta, as
   * the --rpc.txfeecap of a go-qrl node. Neither 0 nor undefined is a cap.
   */
  txFeeCap?: number;
  /** The gas a transaction is charged before it runs anything. */
  intrinsicGas?: (transaction: any) => bigint;
  createTransaction: (data: Record<string, any>) => any;
  transactionFromSerialized: (data: Uint8Array) => any;
  /** The address of the contract an account creates with a nonce. */
  contractAddressOf?: (sender: any, nonce: bigint) => any;
  /**
   * The transaction, signed with the keys of the account that sends it, or
   * undefined if the network was not given them.
   */
  signTransaction?: (transaction: any, sender: any) => any | undefined;
}

interface QrlExecutionRequest {
  from?: Uint8Array;
  to?: Uint8Array;
  gas?: bigint;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
  value?: bigint;
  data?: Uint8Array;
  input?: Uint8Array;
  accessList?: RpcAccessList;
  nonce?: bigint;
  chainId?: bigint;
}

// tslint:disable only-korythos-error

export class QrlModule {
  constructor(
    private readonly _config: QrlModuleConfig,
    private readonly _node: KorythosNode,
    private readonly _throwOnTransactionFailures: boolean = false,
    private readonly _throwOnCallFailures: boolean = true,
    private readonly _logger?: ModulesLogger,
    private readonly _stackTracesEnabled: boolean = false
  ) {}

  public async processRequest(
    method: string,
    params: any[] = []
  ): Promise<any> {
    switch (method) {
      case "qrl_accounts":
        return this._accountsAction(...this._accountsParams(params));

      case "qrl_blockNumber":
        return this._blockNumberAction(...this._blockNumberParams(params));

      case "qrl_call":
        return this._callAction(...this._callParams(params));

      case "qrl_chainId":
        return this._chainIdAction(...this._chainIdParams(params));

      case "qrl_coinbase":
        return this._coinbaseAction(...this._coinbaseParams(params));

      case "qrl_createAccessList":
        return this._createAccessListAction(
          ...this._createAccessListParams(params)
        );

      case "qrl_estimateGas":
        return this._estimateGasAction(...this._estimateGasParams(params));

      case "qrl_feeHistory":
        return this._feeHistoryAction(...this._feeHistoryParams(params));

      case "qrl_fillTransaction":
        return this._fillTransactionAction(
          ...this._fillTransactionParams(params)
        );

      case "qrl_gasPrice":
        return this._gasPriceAction(...this._gasPriceParams(params));

      case "qrl_maxPriorityFeePerGas":
        return this._maxPriorityFeePerGasAction(
          ...this._maxPriorityFeePerGasParams(params)
        );

      case "qrl_getBalance":
        return this._getBalanceAction(...this._getBalanceParams(params));

      case "qrl_getBlockByHash":
        return this._getBlockByHashAction(
          ...this._getBlockByHashParams(params)
        );

      case "qrl_getBlockByNumber":
        return this._getBlockByNumberAction(
          ...this._getBlockByNumberParams(params)
        );

      case "qrl_getHeaderByHash":
        return this._getHeaderByHashAction(
          ...this._getHeaderByHashParams(params)
        );

      case "qrl_getHeaderByNumber":
        return this._getHeaderByNumberAction(
          ...this._getHeaderByNumberParams(params)
        );

      case "qrl_getBlockReceipts":
        return this._getBlockReceiptsAction(
          ...this._getBlockReceiptsParams(params)
        );

      case "qrl_getBlockTransactionCountByHash":
        return this._getBlockTransactionCountByHashAction(
          ...this._getBlockTransactionCountByHashParams(params)
        );

      case "qrl_getBlockTransactionCountByNumber":
        return this._getBlockTransactionCountByNumberAction(
          ...this._getBlockTransactionCountByNumberParams(params)
        );

      case "qrl_getCode":
        return this._getCodeAction(...this._getCodeParams(params));

      case "qrl_getFilterChanges":
        return this._getFilterChangesAction(
          ...this._getFilterChangesParams(params)
        );

      case "qrl_getFilterLogs":
        return this._getFilterLogsAction(...this._getFilterLogsParams(params));

      case "qrl_getLogs":
        return this._getLogsAction(...this._getLogsParams(params));

      case "qrl_getRawTransactionByBlockHashAndIndex":
        return this._getRawTransactionByBlockHashAndIndexAction(
          ...this._getTransactionByBlockHashAndIndexParams(params)
        );

      case "qrl_getRawTransactionByBlockNumberAndIndex":
        return this._getRawTransactionByBlockNumberAndIndexAction(
          ...this._getTransactionByBlockNumberAndIndexParams(params)
        );

      case "qrl_getRawTransactionByHash":
        return this._getRawTransactionByHashAction(
          ...this._getTransactionByHashParams(params)
        );

      case "qrl_getProof":
        return this._getProofAction(...this._getProofParams(params));

      case "qrl_getStorageAt":
        return this._getStorageAtAction(...this._getStorageAtParams(params));

      case "qrl_getTransactionByBlockHashAndIndex":
        return this._getTransactionByBlockHashAndIndexAction(
          ...this._getTransactionByBlockHashAndIndexParams(params)
        );

      case "qrl_getTransactionByBlockNumberAndIndex":
        return this._getTransactionByBlockNumberAndIndexAction(
          ...this._getTransactionByBlockNumberAndIndexParams(params)
        );

      case "qrl_getTransactionByHash":
        return this._getTransactionByHashAction(
          ...this._getTransactionByHashParams(params)
        );

      case "qrl_getTransactionCount":
        return this._getTransactionCountAction(
          ...this._getTransactionCountParams(params)
        );

      case "qrl_getTransactionReceipt":
        return this._getTransactionReceiptAction(
          ...this._getTransactionReceiptParams(params)
        );

      case "qrl_mining":
        return this._miningAction(...this._miningParams(params));

      case "qrl_newBlockFilter":
        return this._newBlockFilterAction(
          ...this._newBlockFilterParams(params)
        );

      case "qrl_newFilter":
        return this._newFilterAction(...this._newFilterParams(params));

      case "qrl_newPendingTransactionFilter":
        return this._newPendingTransactionFilterAction(
          ...this._newPendingTransactionFilterParams(params)
        );

      case "qrl_pendingTransactions":
        return this._pendingTransactionsAction(
          ...this._pendingTransactionsParams(params)
        );

      case "qrl_sendRawTransaction":
        return this._sendRawTransactionAction(
          ...this._sendRawTransactionParams(params)
        );

      case "qrl_sendTransaction":
        return this._sendTransactionAction(
          ...this._sendTransactionParams(params)
        );

      case "qrl_signTransaction":
        return this._signTransactionAction(
          ...this._signTransactionParams(params)
        );

      case "qrl_subscribe":
        return this._subscribeAction(...this._subscribeParams(params));

      case "qrl_syncing":
        return this._syncingAction(...this._syncingParams(params));

      case "qrl_uninstallFilter":
        return this._uninstallFilterAction(
          ...this._uninstallFilterParams(params)
        );

      case "qrl_unsubscribe":
        return this._unsubscribeAction(...this._unsubscribeParams(params));
    }

    throw MethodNotFoundError.of(method);
  }

  // qrl_accounts

  private _accountsParams(params: any[]): [] {
    return validateParams(params);
  }

  private async _accountsAction(): Promise<string[]> {
    return this._node.getLocalAccountAddresses();
  }

  // qrl_blockNumber

  private _blockNumberParams(params: any[]): [] {
    return validateParams(params);
  }

  private async _blockNumberAction(): Promise<string> {
    return numberToRpcQuantity(await this._node.getLatestBlockNumber());
  }

  // qrl_call

  // As go-qrl does, a call takes other state to run on and other fields of
  // the block to run in: its state overrides and its block overrides.
  private _callParams(
    params: any[]
  ): [RpcCallRequest, BlockParam, AccountOverride[]?, BlockOverrides?] {
    const [rest, block] = takeBlockParam(callAndBlockOf(params), 1);
    const [request, tag] = validateParams(
      rest,
      rpcCallRequest,
      optionalBlockTag
    );
    const stateOverrides = parseStateOverrides(
      params[2],
      { argument: 2 },
      this._config.addressFromBytes
    );
    const blockOverrides = parseBlockOverrides(
      params[3],
      { argument: 3 },
      this._config.addressFromBytes
    );
    if (params.length > 4) {
      throw new InvalidArgumentsError("too many arguments, want at most 4");
    }
    return [request, block ?? tag, stateOverrides, blockOverrides];
  }

  private async _callAction(
    request: RpcCallRequest,
    block: BlockParam,
    stateOverrides?: AccountOverride[],
    blockOverrides?: BlockOverrides
  ): Promise<string> {
    const state = withOverrides(
      await this._stateOf(block),
      stateOverrides,
      blockOverrides
    );

    // As go-qrl does, a call is run as a transaction of which nothing is
    // kept: with the gas limit of a call, from the zero address if it names
    // no sender, and as the creation of a contract if it names no receiver.
    const gas = getCallGasLimit(request.gas);
    const { transaction, sender } = await this._createTransaction(
      { ...this._withSender(request), gas },
      state,
      gas
    );
    const result = await this._runCall(transaction, sender, state);

    this._logCall(transaction, sender);

    if (result.exceptionError !== undefined && this._throwOnCallFailures) {
      const traceFrame = this._stackTracesEnabled
        ? await this._traceCallFailure(transaction, sender, state)
        : undefined;
      throw createExecutionError(
        result.exceptionError,
        result.returnValue,
        undefined,
        traceFrame
      );
    }
    return bufferToRpcData(result.returnValue);
  }

  // qrl_chainId

  private _chainIdParams(params: any[]): [] {
    return validateParams(params);
  }

  private async _chainIdAction(): Promise<string> {
    return numberToRpcQuantity(this._config.chainId);
  }

  // qrl_coinbase

  private _coinbaseParams(params: any[]): [] {
    return validateParams(params);
  }

  private async _coinbaseAction(): Promise<string> {
    return (await this._node.getCoinbaseAddress()).toString();
  }

  // qrl_createAccessList

  // As in go-qrl, the block may be named by its hash too.
  private _createAccessListParams(params: any[]): [RpcCallRequest, BlockParam] {
    if (params.length > 2) {
      throw new InvalidArgumentsError("too many arguments, want at most 2");
    }
    const [rest, block] = takeBlockParam(callAndBlockOf(params), 1);
    const [request, tag] = validateParams(
      rest,
      rpcCallRequest,
      optionalBlockTag
    );
    return [request, block ?? tag];
  }

  /**
   * The access list of a transaction: the accounts and the storage slots it
   * touches, but for its sender, its receiver and the precompiles. As go-qrl
   * does, the transaction is filled in as qrl_sendTransaction fills it in,
   * with the gas limit of a call, and run in the pending block if no other
   * is named. It is run again with the list it gave until it gives the same
   * list, since what a transaction touches can depend on what it is given.
   *
   * A transaction that fails still has an access list, and is answered with
   * its failure as `error`.
   */
  private async _createAccessListAction(
    request: RpcCallRequest,
    block: BlockParam
  ): Promise<RpcAccessListOutput> {
    const state = await this._stateOf(block ?? "pending");
    const contractAddressOf = this._config.contractAddressOf;
    if (contractAddressOf === undefined) {
      throw new InvalidInputError("QRL contract addresses are unavailable");
    }

    const { transaction: filled, sender } = await this._fillTransaction({
      ...request,
      gas: getCallGasLimit(request.gas),
    });
    const senderBytes: Uint8Array = sender.toBytes();
    const receiver: Uint8Array = (
      filled.to ?? contractAddressOf(sender, filled.nonce)
    ).toBytes();
    const withAccessList = (accessList: AccessTuple[]) =>
      this._config.createTransaction({
        chainId: filled.chainId,
        nonce: filled.nonce,
        gasTipCap: filled.gasTipCap,
        gasFeeCap: filled.gasFeeCap,
        gasLimit: filled.gasLimit,
        to: filled.to,
        value: filled.value,
        data: filled.data,
        accessList: accessList.map((tuple) => ({
          address: this._config.addressFromBytes(tuple.address),
          storageKeys: tuple.storageKeys,
        })),
      });

    let previous = new AccessListTracer(
      request.accessList ?? [],
      senderBytes,
      receiver
    );
    for (let run = 0; run < MAX_ACCESS_LIST_RUNS; run++) {
      const accessList = previous.accessList();
      const transaction = withAccessList(accessList);
      const tracer = new AccessListTracer(accessList, senderBytes, receiver);

      let result: RunCallResult;
      try {
        result = await this._node.runCall(transaction, sender, {
          ...state,
          traceListener: tracer.listener,
          emitConsoleLogs: false,
        });
      } catch (error) {
        if (getRefusalMessage(error) === undefined) {
          throw error;
        }
        const refusal = getCallRefusalMessage(error, {
          transaction,
          sender,
          balance: await this._balanceAt(sender, state),
          baseFee: await this._node.getCallBaseFee(
            state.usePendingState,
            state.block
          ),
          intrinsicGas: this._config.intrinsicGas?.(transaction),
        });
        throw new InvalidInputError(
          `failed to apply transaction: ${bufferToRpcData(
            transaction.hash()
          )} err: ${refusal}`
        );
      }

      if (tracer.equals(previous)) {
        return {
          accessList: accessList.map((tuple) => ({
            address: this._config.addressFromBytes(tuple.address).toString(),
            storageKeys: tuple.storageKeys.map((key) => bufferToRpcData(key)),
          })),
          ...(result.exceptionError === undefined
            ? {}
            : {
                error: getExecutionFailureMessage(
                  result.exceptionError.message,
                  result.returnValue
                ),
              }),
          gasUsed: numberToRpcQuantity(result.gasUsed),
        };
      }
      previous = tracer;
    }

    throw new InvalidInputError(
      `access list creation did not converge after ${MAX_ACCESS_LIST_RUNS} iterations`
    );
  }

  // qrl_estimateGas

  // As go-qrl does, an estimation takes other state to run on: its state
  // overrides. It takes no other block.
  private _estimateGasParams(
    params: any[]
  ): [RpcCallRequest, BlockParam, AccountOverride[]?] {
    const [rest, block] = takeBlockParam(callAndBlockOf(params), 1);
    const [request, tag] = validateParams(
      rest,
      rpcCallRequest,
      optionalBlockTag
    );
    const stateOverrides = parseStateOverrides(
      params[2],
      { argument: 2 },
      this._config.addressFromBytes
    );
    if (params.length > 3) {
      throw new InvalidArgumentsError("too many arguments, want at most 3");
    }
    return [request, block ?? tag, stateOverrides];
  }

  private async _estimateGasAction(
    request: RpcCallRequest,
    block: BlockParam,
    stateOverrides?: AccountOverride[]
  ): Promise<string> {
    return numberToRpcQuantity(
      await this._estimateGas(
        request,
        withOverrides(await this._stateOf(block), stateOverrides)
      )
    );
  }

  // qrl_feeHistory

  // As go-qrl does, it wants all three: the number of blocks, the last of
  // them, and the percentiles, which may be null.
  private _feeHistoryParams(params: any[]): [bigint, BlockTag, number[]] {
    if (params.length > 3) {
      throw new InvalidArgumentsError("too many arguments, want at most 3");
    }
    if (params.length < 3) {
      throw new InvalidArgumentsError(
        `missing value for required argument ${params.length}`
      );
    }
    const blockCount = parseFeeHistoryBlockCount(params[0]);
    const newestBlock = rpcBlockTag.decode(params[1]);
    if (newestBlock.isLeft()) {
      throw new InvalidArgumentsError(
        `invalid argument 1: ${JSON.stringify(
          params[1]
        )} is not a block number, "earliest", "latest" or "pending"`
      );
    }
    return [blockCount, newestBlock.value, parseRewardPercentiles(params[2])];
  }

  /**
   * The base fee and the share of its gas that was used, block by block, of
   * `blockCount` blocks up to `newestBlock`, with the base fee of the block
   * after them; and what the transactions of each paid the coinbase at the
   * percentiles, if any are asked for.
   */
  private async _feeHistoryAction(
    blockCount: bigint,
    newestBlock: BlockTag,
    percentiles: number[]
  ): Promise<RpcFeeHistoryOutput> {
    const zero: bigint = (global as any).BigInt(0);
    const one: bigint = (global as any).BigInt(1);
    // What go-qrl answers when it has no block to answer with.
    const nothing: RpcFeeHistoryOutput = {
      oldestBlock: numberToRpcQuantity(zero),
      gasUsedRatio: null,
    };
    if (blockCount === zero) {
      return nothing;
    }
    validateRewardPercentiles(percentiles);

    const head = await this._node.getLatestBlockNumber();
    let pendingBlock: Block | undefined;
    let last: bigint;
    if (newestBlock === "pending") {
      pendingBlock = await this._node.getPendingBlock();
      last = head + one;
    } else if (newestBlock === "latest" || newestBlock === "safe") {
      last = head;
    } else if (newestBlock === "earliest") {
      last = zero;
    } else if (newestBlock === "finalized") {
      last = finalizedBlockNumber(head);
    } else {
      // tslint:disable-next-line:strict-comparisons
      if (head < newestBlock) {
        throw new InvalidInputError(
          `request beyond head block: requested ${newestBlock}, head ${head}`
        );
      }
      last = newestBlock;
    }

    const most: bigint = (global as any).BigInt(MAX_FEE_HISTORY_BLOCKS);
    // tslint:disable-next-line:strict-comparisons
    let count: bigint = blockCount > most ? most : blockCount;
    // tslint:disable-next-line:strict-comparisons
    if (last + one < count) {
      count = last + one;
    }
    const oldest: bigint = last + one - count;

    const baseFees: Array<bigint> = [];
    const gasUsedRatio: number[] = [];
    const reward: string[][] = [];
    // tslint:disable-next-line:strict-comparisons
    for (let number = oldest; number <= last; number += one) {
      const block: Block | undefined =
        pendingBlock !== undefined && number === last
          ? pendingBlock
          : await this._node.getBlockByNumber(number);
      if (block === undefined) {
        break;
      }
      // The base fee of the block after this one is that of the next block
      // of the list, and the last entry for the last block.
      baseFees[gasUsedRatio.length] = block.header.baseFee;
      baseFees[gasUsedRatio.length + 1] = this._node.getBaseFeeAfter(block);
      gasUsedRatio.push(
        Number(block.header.gasUsed) / Number(block.header.gasLimit)
      );
      reward.push(
        getBlockRewards(block, percentiles).map((value) =>
          numberToRpcQuantity(value)
        )
      );
    }
    if (gasUsedRatio.length === 0) {
      return nothing;
    }

    return {
      oldestBlock: numberToRpcQuantity(oldest),
      ...(percentiles.length === 0 ? {} : { reward }),
      baseFeePerGas: baseFees.map((value) => numberToRpcQuantity(value)),
      gasUsedRatio,
    };
  }

  // qrl_fillTransaction

  private _fillTransactionParams(params: any[]): [RpcCallRequest] {
    return validateParams(params, rpcCallRequest);
  }

  /**
   * The transaction qrl_sendTransaction would send for a request, not signed
   * and not sent: for the one who asks to sign it and send its bytes. As in
   * go-qrl, any account may be named as its sender, and none is the account
   * of the zero address.
   */
  private async _fillTransactionAction(
    request: RpcCallRequest
  ): Promise<RpcFilledTransactionOutput> {
    const { transaction } = await this._fillTransaction(request);
    return {
      raw: bufferToRpcData(transaction.serialize()),
      tx: getRpcTransactionJson(transaction),
    };
  }

  // qrl_gasPrice

  private _gasPriceParams(params: any[]): [] {
    return validateParams(params);
  }

  private async _gasPriceAction(): Promise<string> {
    return numberToRpcQuantity(await this._node.getGasPrice());
  }

  // qrl_maxPriorityFeePerGas

  private _maxPriorityFeePerGasParams(params: any[]): [] {
    return validateParams(params);
  }

  private async _maxPriorityFeePerGasAction(): Promise<string> {
    return numberToRpcQuantity(await this._node.getMaxPriorityFeePerGas());
  }

  // qrl_getBalance

  // As in go-qrl, the block may be left out, or be null: the balance is
  // that of the latest block then.
  private _getBalanceParams(params: any[]): [Uint8Array, BlockParam] {
    const [rest, block] = takeOptionalBlockParam(params, 1);
    const [address, tag] = validateParams(rest, rpcAddress, optionalBlockTag);
    return [address, block ?? tag];
  }

  private async _getBalanceAction(
    addressBytes: Uint8Array,
    block: BlockParam
  ): Promise<string> {
    const state = await this._stateOf(block);
    const address = this._config.addressFromBytes(addressBytes);
    return numberToRpcQuantity(await this._balanceAt(address, state));
  }

  // qrl_getBlockByHash

  private _getBlockByHashParams(
    params: any[]
  ): [Uint8Array, boolean | undefined] {
    return validateParams(params, rpcHash, optionalBoolean);
  }

  private async _getBlockByHashAction(
    hash: Uint8Array,
    includeTransactions: boolean | undefined
  ): Promise<RpcBlockOutput | null> {
    const block = await this._node.getBlockByHash(hash);
    return block === undefined
      ? null
      : getRpcBlock(block, includeTransactions ?? false);
  }

  // qrl_getBlockByNumber

  private _getBlockByNumberParams(
    params: any[]
  ): [BlockTag, boolean | undefined] {
    return validateParams(params, rpcBlockTag, optionalBoolean);
  }

  private async _getBlockByNumberAction(
    tag: BlockTag,
    includeTransactions: boolean | undefined
  ): Promise<RpcBlockOutput | null> {
    const block = await this._resolveBlock(tag);
    return block === undefined
      ? null
      : getRpcBlock(block, includeTransactions ?? false, tag === "pending");
  }

  // qrl_getBlockReceipts

  // As in go-qrl, the block is named by its number, a tag or its hash.
  private _getBlockReceiptsParams(params: any[]): [BlockTag | Uint8Array] {
    const [rest, block] = takeBlockParam(params, 0);
    if (block !== undefined && params.length === 1) {
      return [block];
    }
    return validateParams(rest, rpcBlockTag);
  }

  /**
   * The receipts of all the transactions of a block, in their order, and
   * null for a block that does not exist.
   */
  private async _getBlockReceiptsAction(
    block: BlockTag | Uint8Array
  ): Promise<RpcTransactionReceiptOutput[] | null> {
    const found =
      block instanceof Uint8Array
        ? await this._node.getBlockByHash(block)
        : await this._resolveBlock(block);
    if (found === undefined) {
      return null;
    }

    const receipts: RpcTransactionReceiptOutput[] = [];
    for (const transaction of found.transactions) {
      const receipt = await this._node.getTransactionReceipt(
        transaction.hash()
      );
      if (receipt !== undefined) {
        receipts.push(getRpcTransactionReceipt(receipt));
      }
    }
    return receipts;
  }

  // qrl_getHeaderByHash

  private _getHeaderByHashParams(params: any[]): [Uint8Array] {
    return validateParams(params, rpcHash);
  }

  private async _getHeaderByHashAction(
    hash: Uint8Array
  ): Promise<RpcHeaderOutput | null> {
    const block = await this._node.getBlockByHash(hash);
    return block === undefined ? null : getRpcHeader(block);
  }

  // qrl_getHeaderByNumber

  private _getHeaderByNumberParams(params: any[]): [BlockTag] {
    return validateParams(params, rpcBlockTag);
  }

  private async _getHeaderByNumberAction(
    tag: BlockTag
  ): Promise<RpcHeaderOutput | null> {
    const block = await this._resolveBlock(tag);
    return block === undefined ? null : getRpcHeader(block, tag === "pending");
  }

  // qrl_getBlockTransactionCountByHash

  private _getBlockTransactionCountByHashParams(params: any[]): [Uint8Array] {
    return validateParams(params, rpcHash);
  }

  private async _getBlockTransactionCountByHashAction(
    hash: Uint8Array
  ): Promise<string | null> {
    const block = await this._node.getBlockByHash(hash);
    return block === undefined
      ? null
      : numberToRpcQuantity(block.transactions.length);
  }

  // qrl_getBlockTransactionCountByNumber

  private _getBlockTransactionCountByNumberParams(params: any[]): [BlockTag] {
    return validateParams(params, rpcBlockTag);
  }

  private async _getBlockTransactionCountByNumberAction(
    tag: BlockTag
  ): Promise<string | null> {
    const block = await this._resolveBlock(tag);
    return block === undefined
      ? null
      : numberToRpcQuantity(block.transactions.length);
  }

  // qrl_getCode

  private _getCodeParams(params: any[]): [Uint8Array, BlockParam] {
    const [rest, block] = takeOptionalBlockParam(params, 1);
    const [address, tag] = validateParams(rest, rpcAddress, optionalBlockTag);
    return [address, block ?? tag];
  }

  private async _getCodeAction(
    addressBytes: Uint8Array,
    block: BlockParam
  ): Promise<string> {
    const state = await this._stateOf(block);
    const address = this._config.addressFromBytes(addressBytes);
    const code = state.usePendingState
      ? await this._node.getPendingCode(address)
      : await this._node.getCode(address, state.block);
    return bufferToRpcData(code);
  }

  // qrl_getFilterChanges

  private _getFilterChangesParams(params: any[]): [bigint] {
    return validateParams(params, rpcQuantity);
  }

  private async _getFilterChangesAction(
    filterId: bigint
  ): Promise<string[] | RpcLogOutput[]> {
    const changes = await this._node.getFilterChanges(filterId);
    if (changes === undefined) {
      throw new InvalidInputError("QRL filter not found");
    }
    return changes;
  }

  // qrl_getFilterLogs

  private _getFilterLogsParams(params: any[]): [bigint] {
    return validateParams(params, rpcQuantity);
  }

  private async _getFilterLogsAction(
    filterId: bigint
  ): Promise<RpcLogOutput[]> {
    const logs = await this._node.getFilterLogs(filterId);
    if (logs === undefined) {
      throw new InvalidInputError("QRL filter not found");
    }
    return logs;
  }

  // qrl_getLogs

  private _getLogsParams(params: any[]): [QRLLogFilter] {
    if (params.length !== 1) {
      throw new InvalidArgumentsError("qrl_getLogs expects one filter object");
    }
    return [parseLogFilter(params[0])];
  }

  private async _getLogsAction(filter: QRLLogFilter): Promise<RpcLogOutput[]> {
    // As go-qrl does, a range of two block numbers that ends before it
    // starts is refused rather than answered with no logs.
    if (
      filter.blockHash === undefined &&
      typeof filter.fromBlock === "bigint" &&
      typeof filter.toBlock === "bigint" &&
      // tslint:disable-next-line:strict-comparisons
      filter.toBlock > (global as any).BigInt(0) &&
      // tslint:disable-next-line:strict-comparisons
      filter.fromBlock > filter.toBlock
    ) {
      throw new InvalidInputError("invalid block range params");
    }
    return this._node.getLogs(filter);
  }

  // qrl_getProof

  // As go-qrl does, it wants the account and the storage slots, which may
  // be none or null, and takes the block, by its number, a tag or its hash:
  // left out, or null, it is the latest one. A slot is hex digits, with or
  // without 0x, up to 64 bytes of them.
  private _getProofParams(
    params: any[]
  ): [Uint8Array, StorageSlotParam[], BlockParam] {
    if (params.length > 3) {
      throw new InvalidArgumentsError("too many arguments, want at most 3");
    }
    if (params.length < 2) {
      throw new InvalidArgumentsError(
        `missing value for required argument ${params.length}`
      );
    }
    const [address] = validateParams([params[0]], rpcAddress);
    const given = params[1] ?? [];
    if (
      !Array.isArray(given) ||
      given.some((slot) => slot !== null && typeof slot !== "string")
    ) {
      throw new InvalidArgumentsError(
        "invalid argument 1: storage keys must be a list of hex strings"
      );
    }
    if (given.length > MAX_PROOF_STORAGE_KEYS) {
      throw new InvalidArgumentsError(
        `too many storage keys requested (max ${MAX_PROOF_STORAGE_KEYS}, got ${given.length})`
      );
    }
    // A null among the slots is a slot of no digits to go-qrl: slot 0.
    const slots = given.map((slot) => parseStorageSlot(slot ?? ""));
    const [rest, hash] = takeOptionalBlockParam(params, 2);
    const block =
      hash ??
      (rest[2] === undefined
        ? undefined
        : validateParams([rest[2]], rpcBlockTag)[0]);
    return [address, slots, block];
  }

  /**
   * An account with the nodes of the state trie that prove it, and the
   * storage slots asked for, each with its value and the nodes of the
   * storage trie of the account that prove it: against the state root of the
   * block. An account or a slot that is not there is proven not to be.
   */
  private async _getProofAction(
    addressBytes: Uint8Array,
    slots: StorageSlotParam[],
    block: BlockParam
  ): Promise<RpcProofOutput> {
    const state = await this._stateOf(block);
    const address = this._config.addressFromBytes(addressBytes);
    const proof = await this._node.getProof(
      address,
      slots.map((slot) => slot.key),
      state.usePendingState,
      state.block
    );
    return {
      address: address.toString(),
      accountProof: proof.accountProof.map((node) => bufferToRpcData(node)),
      balance: numberToRpcQuantity(proof.balance),
      codeHash: bufferToRpcData(proof.codeHash),
      nonce: numberToRpcQuantity(proof.nonce),
      storageHash: bufferToRpcData(proof.storageHash),
      storageProof: proof.storageProof.map((slot, index) => ({
        key: slots[index].name,
        value: bytesToRpcQuantity(slot.value),
        proof: slot.proof.map((node) => bufferToRpcData(node)),
      })),
    };
  }

  // qrl_getRawTransactionByBlockHashAndIndex
  // qrl_getRawTransactionByBlockNumberAndIndex
  // qrl_getRawTransactionByHash

  // The bytes of a transaction, as it is sent with qrl_sendRawTransaction.
  // As from go-qrl, they are no bytes, "0x", for a transaction that is not
  // there, where the transaction itself is answered with null.

  private async _getRawTransactionByBlockHashAndIndexAction(
    hash: Uint8Array,
    index: bigint
  ): Promise<string> {
    return this._rawTransactionAtIndex(
      await this._node.getBlockByHash(hash),
      index
    );
  }

  private async _getRawTransactionByBlockNumberAndIndexAction(
    tag: BlockTag,
    index: bigint
  ): Promise<string> {
    return this._rawTransactionAtIndex(await this._resolveBlock(tag), index);
  }

  // A transaction that is mined, or one that waits to be.
  private async _getRawTransactionByHashAction(
    hash: Uint8Array
  ): Promise<string> {
    const indexed = await this._node.getIndexedTransactionByHash(hash);
    return bufferToRpcData(
      indexed === undefined
        ? new Uint8Array(0)
        : indexed.transaction.serialize()
    );
  }

  // qrl_getStorageAt

  private _getStorageAtParams(
    params: any[]
  ): [Uint8Array, Uint8Array, BlockParam] {
    const [rest, block] = takeOptionalBlockParam(params, 2);
    // A null where the slot goes is a slot of no digits to go-qrl: slot 0.
    const [address, key, tag] = validateParams(
      rest[1] === null ? [rest[0], "", ...rest.slice(2)] : rest,
      rpcAddress,
      rpcStorageKey,
      optionalBlockTag
    );
    return [address, key, block ?? tag];
  }

  private async _getStorageAtAction(
    addressBytes: Uint8Array,
    key: Uint8Array,
    block: BlockParam
  ): Promise<string> {
    const state = await this._stateOf(block);
    const address = this._config.addressFromBytes(addressBytes);
    const value = state.usePendingState
      ? await this._node.getPendingStorageAt(address, key)
      : await this._node.getStorageAt(address, key, state.block);
    return bufferToRpcData(value);
  }

  // qrl_getTransactionByBlockHashAndIndex

  private _getTransactionByBlockHashAndIndexParams(
    params: any[]
  ): [Uint8Array, bigint] {
    return validateParams(params, rpcHash, rpcQuantity);
  }

  private async _getTransactionByBlockHashAndIndexAction(
    hash: Uint8Array,
    index: bigint
  ): Promise<RpcTransactionOutput | null> {
    return this._transactionAtIndex(
      await this._node.getBlockByHash(hash),
      index
    );
  }

  // qrl_getTransactionByBlockNumberAndIndex

  private _getTransactionByBlockNumberAndIndexParams(
    params: any[]
  ): [BlockTag, bigint] {
    return validateParams(params, rpcBlockTag, rpcQuantity);
  }

  private async _getTransactionByBlockNumberAndIndexAction(
    tag: BlockTag,
    index: bigint
  ): Promise<RpcTransactionOutput | null> {
    return this._transactionAtIndex(await this._resolveBlock(tag), index);
  }

  // qrl_getTransactionByHash

  private _getTransactionByHashParams(params: any[]): [Uint8Array] {
    return validateParams(params, rpcHash);
  }

  private async _getTransactionByHashAction(
    hash: Uint8Array
  ): Promise<RpcTransactionOutput | null> {
    const indexed = await this._node.getIndexedTransactionByHash(hash);
    if (indexed === undefined) {
      return null;
    }

    const receipt = await this._node.getTransactionReceipt(hash);
    const block = await this._node.getBlockByTransactionHash(hash);
    const foundIndex = block?.transactions.findIndex((transaction: any) =>
      bytesEqual(transaction.hash(), hash)
    );
    const index = foundIndex === -1 ? undefined : foundIndex;

    return getRpcTransaction(
      indexed.transaction,
      block,
      index,
      false,
      receipt?.from ?? indexed.sender
    );
  }

  // qrl_getTransactionCount

  private _getTransactionCountParams(params: any[]): [Uint8Array, BlockParam] {
    const [rest, block] = takeOptionalBlockParam(params, 1);
    const [address, tag] = validateParams(rest, rpcAddress, optionalBlockTag);
    return [address, block ?? tag];
  }

  private async _getTransactionCountAction(
    addressBytes: Uint8Array,
    block: BlockParam
  ): Promise<string> {
    const state = await this._stateOf(block);
    const address = this._config.addressFromBytes(addressBytes);
    return numberToRpcQuantity(await this._nonceAt(address, state));
  }

  // qrl_getTransactionReceipt

  private _getTransactionReceiptParams(params: any[]): [Uint8Array] {
    return validateParams(params, rpcHash);
  }

  private async _getTransactionReceiptAction(
    hash: Uint8Array
  ): Promise<RpcTransactionReceiptOutput | null> {
    const receipt = await this._node.getTransactionReceipt(hash);
    return receipt === undefined ? null : getRpcTransactionReceipt(receipt);
  }

  // qrl_mining

  private _miningParams(params: any[]): [] {
    return validateParams(params);
  }

  private async _miningAction(): Promise<boolean> {
    return false;
  }

  // qrl_newBlockFilter

  private _newBlockFilterParams(params: any[]): [] {
    return validateParams(params);
  }

  private async _newBlockFilterAction(): Promise<string> {
    return numberToRpcQuantity(await this._node.newBlockFilter());
  }

  // qrl_newFilter

  private _newFilterParams(params: any[]): [QRLLogFilter] {
    if (params.length !== 1) {
      throw new InvalidArgumentsError(
        "qrl_newFilter expects one filter object"
      );
    }
    return [parseLogFilter(params[0])];
  }

  private async _newFilterAction(filter: QRLLogFilter): Promise<string> {
    return numberToRpcQuantity(await this._node.newFilter(filter));
  }

  // qrl_newPendingTransactionFilter

  private _newPendingTransactionFilterParams(params: any[]): [] {
    return validateParams(params);
  }

  private async _newPendingTransactionFilterAction(): Promise<string> {
    return numberToRpcQuantity(await this._node.newPendingTransactionFilter());
  }

  // qrl_pendingTransactions

  private _pendingTransactionsParams(params: any[]): [] {
    return validateParams(params);
  }

  private async _pendingTransactionsAction(): Promise<any[]> {
    const transactions = await this._node.getPendingTransactions();
    return Promise.all(
      transactions.map(async (transaction) => {
        const indexed = await this._node.getIndexedTransactionByHash(
          transaction.hash()
        );
        return getRpcTransaction(
          transaction,
          undefined,
          undefined,
          false,
          indexed?.sender
        );
      })
    );
  }

  // qrl_sendRawTransaction

  private _sendRawTransactionParams(params: any[]): [Uint8Array] {
    return validateParams(params, rpcData);
  }

  private async _sendRawTransactionAction(
    serialized: Uint8Array
  ): Promise<string> {
    let transaction: any;
    try {
      transaction = this._config.transactionFromSerialized(serialized);
    } catch (error) {
      // As from go-qrl, these are errors of the transaction (-32000), not of
      // the parameters of the request.
      const message = (error as Error).message;
      throw new InvalidInputError(
        /transaction type/.test(message)
          ? "transaction type not supported"
          : `Invalid raw QRL transaction: ${message}`
      );
    }
    // As go-qrl does, who signed the transaction is found out last of what
    // can be told of it without the state: it is what costs most to tell.
    await this._refuseWhatGoQrlRefuses(transaction, false);
    const sender = await this._node.getRawTransactionSender(transaction);
    await this._refuseWhatItsSenderCannot(transaction, sender);
    return this._submitTransaction(
      this._node.runRawTransaction(transaction, sender)
    );
  }

  // qrl_sendTransaction

  private _sendTransactionParams(params: any[]): [RpcTransactionRequest] {
    return validateParams(params, rpcTransactionRequest);
  }

  private async _sendTransactionAction(
    request: RpcTransactionRequest
  ): Promise<string> {
    // What go-qrl checks of a request, in the order it checks it.
    if (
      !this._node.hasLocalAccount(this._config.addressFromBytes(request.from))
    ) {
      throw new InvalidInputError("unknown account");
    }

    const { transaction: filled, sender } = await this._fillTransaction(
      request
    );
    // As a go-qrl node does, the transaction is signed with the keys of the
    // account that sends it. An account that was given no seed has none, and
    // what it sends is taken as it is.
    const transaction =
      this._config.signTransaction?.(filled, sender) ?? filled;
    await this._refuseWhatGoQrlRefuses(transaction, true);
    await this._refuseWhatItsSenderCannot(transaction, sender);
    return this._submitTransaction(
      this._node.runTransaction(transaction, sender)
    );
  }

  // qrl_signTransaction

  private _signTransactionParams(params: any[]): [RpcCallRequest] {
    if (params[0] === undefined || params[0] === null) {
      throw new InvalidArgumentsError("missing value for required argument 0");
    }
    return validateParams(params, rpcCallRequest);
  }

  /**
   * The transaction of a request, signed with the keys of its sender and
   * not sent: as `tx` and as its bytes `raw`, which qrl_sendRawTransaction
   * takes. As go-qrl does, it wants the gas, the fees and the nonce named:
   * nothing is found out for a transaction that is signed to be sent later.
   */
  private async _signTransactionAction(
    request: RpcCallRequest
  ): Promise<RpcFilledTransactionOutput> {
    if (request.gas === undefined) {
      throw new InvalidInputError("gas not specified");
    }
    if (
      request.maxFeePerGas === undefined ||
      request.maxPriorityFeePerGas === undefined
    ) {
      throw new InvalidInputError("missing maxFeePerGas/maxPriorityFeePerGas");
    }
    if (request.nonce === undefined) {
      throw new InvalidInputError("nonce not specified");
    }

    const { transaction, sender } = await this._fillTransaction(request);
    this._refuseFeeAboveCap(transaction);
    if (request.from === undefined || !this._node.hasLocalAccount(sender)) {
      throw new InvalidInputError("unknown account");
    }
    const signed = this._config.signTransaction?.(transaction, sender);
    if (signed === undefined) {
      throw new InvalidInputError(
        `account ${sender.toString()} was given no seed to sign with`
      );
    }
    return {
      raw: bufferToRpcData(signed.serialize()),
      tx: getRpcTransactionJson(signed),
    };
  }

  // qrl_subscribe

  private _subscribeParams(
    params: any[]
  ): [RpcSubscribeRequest, unknown | undefined] {
    if (params.length === 0) {
      throw new InvalidInputError(
        "Expected subscription name as first argument"
      );
    }
    if (params.length > 2) {
      throw new InvalidArgumentsError(
        "qrl_subscribe expects a type and optional arguments"
      );
    }
    const request = validateParams([params[0]], rpcSubscribeRequest)[0];
    return [request, params[1]];
  }

  private async _subscribeAction(
    request: RpcSubscribeRequest,
    options: unknown | undefined
  ): Promise<string> {
    switch (request) {
      case "newHeads":
        if (options !== undefined) {
          throw new InvalidArgumentsError(
            "qrl_subscribe newHeads does not accept arguments"
          );
        }
        return numberToRpcQuantity(this._node.newHeadsSubscription());

      case "newPendingTransactions":
        if (options !== undefined && typeof options !== "boolean") {
          throw new InvalidArgumentsError(
            "qrl_subscribe newPendingTransactions flag must be a boolean"
          );
        }
        return numberToRpcQuantity(
          this._node.newPendingTransactionsSubscription(options === true)
        );

      case "logs":
        return numberToRpcQuantity(
          this._node.newLogsSubscription(parseLogFilter(options ?? {}))
        );
    }
  }

  // qrl_syncing

  private _syncingParams(params: any[]): [] {
    return validateParams(params);
  }

  private async _syncingAction(): Promise<boolean> {
    return false;
  }

  // qrl_uninstallFilter

  private _uninstallFilterParams(params: any[]): [bigint] {
    return validateParams(params, rpcQuantity);
  }

  private async _uninstallFilterAction(filterId: bigint): Promise<boolean> {
    return this._node.uninstallFilter(filterId);
  }

  // qrl_unsubscribe

  private _unsubscribeParams(params: any[]): [bigint] {
    return validateParams(params, rpcQuantity);
  }

  private async _unsubscribeAction(subscriptionId: bigint): Promise<boolean> {
    return this._node.unsubscribe(subscriptionId);
  }

  /**
   * The transaction of a request, with what the request does not name
   * filled in as go-qrl fills it in, in its order: the fees, the nonce the
   * sender has next, the gas it is estimated to need, and the chain id.
   */
  private async _fillTransaction(
    request: QrlExecutionRequest
  ): Promise<{ transaction: any; sender: any }> {
    const { gasTipCap, gasFeeCap } = await this._resolveFees(request, true);
    const withFees: QrlExecutionRequest = {
      ...this._withSender(request),
      maxFeePerGas: gasFeeCap,
      maxPriorityFeePerGas: gasTipCap,
    };

    if (
      request.data !== undefined &&
      request.input !== undefined &&
      !bytesEqual(request.data, request.input)
    ) {
      throw new InvalidInputError(
        `both "data" and "input" are set and not equal. Please use "input" to pass transaction call data`
      );
    }
    if (request.to === undefined && callDataOf(request).length === 0) {
      throw new InvalidInputError(
        "contract creation without any data provided"
      );
    }

    // As in go-qrl, a transaction that names no gas limit gets the gas it is
    // estimated to need.
    const gas: bigint =
      request.gas ?? (await this._estimateGas(withFees, PENDING_STATE));

    if (
      request.chainId !== undefined &&
      request.chainId !== this._config.chainId
    ) {
      throw new InvalidInputError(
        `chainId does not match node's (have=${request.chainId}, want=${this._config.chainId})`
      );
    }

    return this._createTransaction(
      { ...withFees, gas },
      PENDING_STATE,
      gas,
      true
    );
  }

  private async _createTransaction(
    request: QrlExecutionRequest,
    state: StateBlock,
    defaultGasLimit: bigint,
    fillFees: boolean = false
  ): Promise<{ transaction: any; sender: any }> {
    if (request.from === undefined) {
      throw new InvalidArgumentsError(
        "QRL transaction request requires a from address"
      );
    }
    const sender = this._config.addressFromBytes(request.from);
    const nonce = request.nonce ?? (await this._nonceAt(sender, state));
    const gasLimit = request.gas ?? defaultGasLimit;
    const { gasTipCap, gasFeeCap } = await this._resolveFees(request, fillFees);
    const transaction = this._config.createTransaction({
      chainId: this._config.chainId,
      nonce,
      gasTipCap,
      gasFeeCap,
      gasLimit,
      to:
        request.to === undefined
          ? undefined
          : this._config.addressFromBytes(request.to),
      value: request.value ?? (global as any).BigInt(0),
      data: callDataOf(request),
      accessList: (request.accessList ?? []).map((entry) => ({
        address: this._config.addressFromBytes(entry.address),
        storageKeys: entry.storageKeys,
      })),
    });
    return { transaction, sender };
  }

  /**
   * Refuses a transaction that a go-qrl node does not take, in its words and
   * in the order it checks: first what the node lets a transaction pay in
   * fees, then what its transaction pool can tell of the transaction alone.
   * Who sent it, and what its sender cannot do, comes after: see
   * _refuseWhatItsSenderCannot.
   *
   * What is left to the QRL runtime is refused when the transaction runs: a
   * nonce above the next one and a fee cap below the base fee. go-qrl takes
   * both and keeps them waiting, which a chain that mines every transaction
   * as it comes cannot do.
   */
  private async _refuseWhatGoQrlRefuses(
    transaction: any,
    feesAreChecked: boolean
  ): Promise<void> {
    const gas: bigint = transaction.gasLimit;
    const feeCap: bigint = transaction.gasFeeCap;
    const tip: bigint = transaction.gasTipCap;

    this._refuseFeeAboveCap(transaction);

    const size: number = transaction.serialize().length;
    if (size > MAX_TRANSACTION_SIZE) {
      throw new InvalidInputError(
        `oversized data: transaction size ${size}, limit ${MAX_TRANSACTION_SIZE}`
      );
    }

    const data: Uint8Array = transaction.data;
    if (transaction.to === undefined && data.length > MAX_INIT_CODE_SIZE) {
      throw new InvalidInputError(
        `max initcode size exceeded: code size ${data.length}, limit ${MAX_INIT_CODE_SIZE}`
      );
    }

    // tslint:disable-next-line:strict-comparisons
    if (gas > (await this._node.getBlockGasLimit())) {
      throw new InvalidInputError("exceeds block gas limit");
    }

    // tslint:disable-next-line:strict-comparisons
    if (!feesAreChecked && feeCap < tip) {
      throw new InvalidInputError(
        "max priority fee per gas higher than max fee per gas"
      );
    }

    const intrinsic = this._config.intrinsicGas?.(transaction);
    // tslint:disable-next-line:strict-comparisons
    if (intrinsic !== undefined && gas < intrinsic) {
      throw new InvalidInputError(
        `intrinsic gas too low: gas ${gas}, minimum needed ${intrinsic}`
      );
    }

    const leastTip = await this._node.getMinimumTip();
    // tslint:disable-next-line:strict-comparisons
    if (tip < leastTip) {
      throw new InvalidInputError(
        `transaction underpriced: gas tip cap ${tip}, minimum needed ${leastTip}`
      );
    }
  }

  /**
   * Refuses a transaction for what go-qrl looks at once it knows who sent
   * it: a nonce that was used, and a cost its sender does not hold.
   */
  private async _refuseWhatItsSenderCannot(
    transaction: any,
    sender: any
  ): Promise<void> {
    const gas: bigint = transaction.gasLimit;
    const feeCap: bigint = transaction.gasFeeCap;
    const value: bigint = transaction.value;
    const cost: bigint = gas * feeCap + value;

    const nextNonce = await this._node.getPendingAccountNonce(sender);
    // tslint:disable-next-line:strict-comparisons
    if (transaction.nonce < nextNonce) {
      throw new InvalidInputError(
        `nonce too low: next nonce ${nextNonce}, tx nonce ${transaction.nonce}`
      );
    }

    const balance = await this._node.getPendingAccountBalance(sender);
    // tslint:disable-next-line:strict-comparisons
    if (balance < cost) {
      throw new InvalidInputError(
        `insufficient funds for gas * price + value: balance ${balance}, tx cost ${cost}, overshot ${
          cost - balance
        }`
      );
    }
  }

  // As go-qrl does, refuses a transaction that could pay more in fees than
  // the node lets one pay.
  private _refuseFeeAboveCap(transaction: any): void {
    const cap = this._config.txFeeCap;
    if (cap === undefined || cap === 0) {
      return;
    }
    const gas: bigint = transaction.gasLimit;
    const feeCap: bigint = transaction.gasFeeCap;
    const fee = Number(gas * feeCap) / QUANTA;
    if (fee > cap) {
      throw new InvalidInputError(
        `tx fee (${fee.toFixed(
          2
        )} quanta) exceeds the configured cap (${cap.toFixed(2)} quanta)`
      );
    }
  }

  /**
   * The least gas limit a request runs with, found as go-qrl finds it.
   */
  private async _estimateGas(
    request: QrlExecutionRequest,
    state: StateBlock
  ): Promise<bigint> {
    const highest = await this._highestGasLimitOf(request, state);
    // tslint:disable-next-line:strict-comparisons
    if (highest <= (global as any).BigInt(0)) {
      throw new QrlExecutionError(
        `gas required exceeds allowance (${highest})`
      );
    }

    const { transaction, sender } = await this._createTransaction(
      { ...this._withSender(request), gas: highest },
      state,
      highest
    );
    const result = await this._node.estimateGas(transaction, sender, state);
    if (
      result.error !== undefined ||
      result.runTxResult?.executionError !== undefined ||
      result.runTxResult?.status === 0
    ) {
      const error = result.error ?? new Error("QRL gas estimation failed");
      // The highest gas limit was refused before anything ran, for a reason
      // more gas would not help: nothing is there to trace.
      const refusal = isIntrinsicGasTooLow(error)
        ? undefined
        : await this._getCallRefusal(error, transaction, sender, state);
      if (refusal !== undefined) {
        throw new QrlExecutionError(refusal);
      }

      const traceFrame = this._stackTracesEnabled
        ? await this._traceEstimateGasFailure(transaction, sender, state)
        : undefined;
      // As go-qrl says it: no gas limit up to the highest one is enough.
      throw isOutOfGas(error) || isIntrinsicGasTooLow(error)
        ? new QrlExecutionError(
            `gas required exceeds allowance (${highest})`,
            undefined,
            undefined,
            traceFrame
          )
        : createExecutionError(
            error,
            result.runTxResult?.returnValue,
            undefined,
            traceFrame
          );
    }
    return result.estimation;
  }

  /**
   * The highest gas limit an estimation tries, as go-qrl picks it: the gas
   * limit the request names, or that of a block; and no more than the sender
   * can pay for at the fee the request names, once the value is put aside.
   * Without that last part, a sender that can pay for the gas it needs would
   * be refused for not having the fee of a whole block.
   */
  private async _highestGasLimitOf(
    request: QrlExecutionRequest,
    state: StateBlock
  ): Promise<bigint> {
    const zero: bigint = (global as any).BigInt(0);
    const blockGasLimit = await this._node.getBlockGasLimit();
    const named = request.gas ?? blockGasLimit;
    // tslint:disable-next-line:strict-comparisons
    const highest = named >= LEAST_TRANSACTION_GAS ? named : blockGasLimit;

    const feeCap = request.maxFeePerGas ?? zero;
    if (feeCap === zero || request.from === undefined) {
      return highest;
    }

    const sender = this._config.addressFromBytes(request.from);
    let available: bigint = await this._balanceAt(sender, state);
    if (request.value !== undefined) {
      // tslint:disable-next-line:strict-comparisons
      if (request.value >= available) {
        throw new InvalidInputError("insufficient funds for transfer");
      }
      available -= request.value;
    }

    const allowance = available / feeCap;
    // tslint:disable-next-line:strict-comparisons
    return highest > allowance ? allowance : highest;
  }

  /**
   * The fees of a request. A call or an estimation that names none pays
   * none. A transaction that leaves one out gets what go-qrl gives it: the
   * tip the node suggests, and that tip over twice the base fee of the latest
   * block as the most it pays.
   */
  private async _resolveFees(
    request: QrlExecutionRequest,
    fillFees: boolean
  ): Promise<{ gasTipCap: bigint; gasFeeCap: bigint }> {
    const zero: bigint = (global as any).BigInt(0);
    if (!fillFees) {
      return {
        gasTipCap: request.maxPriorityFeePerGas ?? zero,
        gasFeeCap: request.maxFeePerGas ?? zero,
      };
    }

    if (
      request.maxFeePerGas !== undefined &&
      request.maxPriorityFeePerGas !== undefined &&
      // tslint:disable-next-line:strict-comparisons
      request.maxFeePerGas < request.maxPriorityFeePerGas
    ) {
      throw new InvalidInputError(
        `maxFeePerGas (${numberToRpcQuantity(
          request.maxFeePerGas
        )}) < maxPriorityFeePerGas (${numberToRpcQuantity(
          request.maxPriorityFeePerGas
        )})`
      );
    }

    const gasTipCap: bigint =
      request.maxPriorityFeePerGas ??
      (await this._node.getMaxPriorityFeePerGas());
    if (request.maxFeePerGas !== undefined) {
      return { gasTipCap, gasFeeCap: request.maxFeePerGas };
    }

    const two: bigint = (global as any).BigInt(2);
    const baseFee: bigint = await this._node.getBaseFee();
    return { gasTipCap, gasFeeCap: gasTipCap + two * baseFee };
  }

  private async _submitTransaction(
    resultPromise: Promise<any>
  ): Promise<string> {
    let result: any;
    try {
      result = await resultPromise;
    } catch (error) {
      const refusal = getRefusalMessage(error);
      throw refusal === undefined ? error : new InvalidInputError(refusal);
    }
    const hash = bufferToRpcData(result.transaction.hash());
    await this._logTransaction(result, hash);
    if (
      this._throwOnTransactionFailures &&
      result.block !== undefined &&
      result.runTxResult.status === 0
    ) {
      throw createExecutionError(
        result.runTxResult.executionError ??
          new Error("QRL transaction failed"),
        result.runTxResult.returnValue,
        hash
      );
    }
    return hash;
  }

  /**
   * Runs a call. One that go-qrl refuses before it runs is refused in its
   * words, whatever the network is told to do with a call that fails.
   */
  private async _runCall(
    transaction: any,
    sender: any,
    state: StateBlock
  ): Promise<RunCallResult> {
    try {
      return await this._node.runCall(transaction, sender, state);
    } catch (error) {
      const refusal = await this._getCallRefusal(
        error,
        transaction,
        sender,
        state
      );
      if (refusal === undefined) {
        throw error;
      }
      throw new QrlExecutionError(refusal);
    }
  }

  /**
   * What go-qrl answers a call or an estimation that it refuses before it
   * runs, and undefined if `error` is not such a refusal.
   */
  private async _getCallRefusal(
    error: any,
    transaction: any,
    sender: any,
    state: StateBlock
  ): Promise<string | undefined> {
    if (getRefusalMessage(error) === undefined) {
      return undefined;
    }

    const refusal = getCallRefusalMessage(error, {
      transaction,
      sender,
      balance: await this._balanceAt(sender, state),
      baseFee: await this._node.getCallBaseFee(
        state.usePendingState,
        state.block,
        state.blockOverrides
      ),
      intrinsicGas: this._config.intrinsicGas?.(transaction),
    });
    return `err: ${refusal} (supplied gas ${transaction.gasLimit})`;
  }

  // The request, from the zero address if it names no sender, as in go-qrl.
  private _withSender<RequestT extends QrlExecutionRequest>(
    request: RequestT
  ): RequestT {
    return request.from !== undefined
      ? request
      : { ...request, from: new Uint8Array(QRL_ADDRESS_BYTES) };
  }

  private async _traceCallFailure(
    transaction: any,
    sender: any,
    state: StateBlock
  ): Promise<any | undefined> {
    try {
      return await this._node.traceCallFrames(transaction, sender, state);
    } catch (_error) {
      this._node.recordStackTraceFailure();
      return undefined;
    }
  }

  private async _traceEstimateGasFailure(
    transaction: any,
    sender: any,
    state: StateBlock
  ): Promise<any | undefined> {
    try {
      return await this._node.traceEstimateGasFrames(
        transaction,
        sender,
        state
      );
    } catch (_error) {
      this._node.recordStackTraceFailure();
      return undefined;
    }
  }

  private _logCall(transaction: any, sender: any): void {
    if (this._logger === undefined) {
      return;
    }

    if (transaction.to === undefined) {
      this._logger.logWithTitle("Contract deployment", "<not kept>");
      this._logger.logWithTitle("From", sender.toString());
    } else {
      this._logger.logWithTitle("Contract call", transaction.to.toString());
      this._logger.logWithTitle("From", sender.toString());
      this._logger.logWithTitle("To", transaction.to.toString());
    }
    this._logger.logWithTitle("Value", `${transaction.value.toString()} wei`);
    this._logger.logWithTitle("Gas limit", transaction.gasLimit.toString());
  }

  private async _logTransaction(result: any, hash: string): Promise<void> {
    if (this._logger === undefined) {
      return;
    }

    const transaction = result.transaction;
    const indexed = await this._node.getIndexedTransactionByHash(
      transaction.hash()
    );

    this._logger.logWithTitle("Transaction", hash);
    if (indexed?.sender !== undefined) {
      this._logger.logWithTitle("From", indexed.sender.toString());
    }
    if (transaction.to === undefined) {
      this._logger.logWithTitle("Contract deployment", "<unknown>");
    } else {
      this._logger.logWithTitle("To", transaction.to.toString());
    }
    this._logger.logWithTitle("Value", `${transaction.value.toString(10)} wei`);
    this._logger.logWithTitle(
      "Gas used",
      `${result.runTxResult.gasUsed.toString(
        10
      )} of ${transaction.gasLimit.toString(10)}`
    );
    if (result.block !== undefined) {
      this._logger.logWithTitle(
        `Block #${result.block.header.number.toString(10)}`,
        bufferToRpcData(result.block.hash())
      );
    }
  }

  private async _resolveBlock(tag: BlockTag): Promise<Block | undefined> {
    // As on a go-qrl chain that mines by itself, the latest block is safe.
    if (tag === "latest" || tag === "safe") {
      return this._node.getLatestBlock();
    }
    if (tag === "pending") {
      return this._node.getPendingBlock();
    }
    if (tag === "earliest") {
      return this._node.getBlockByNumber((global as any).BigInt(0));
    }
    if (tag === "finalized") {
      return this._node.getBlockByNumber(
        finalizedBlockNumber(await this._node.getLatestBlockNumber())
      );
    }
    return this._node.getBlockByNumber(tag);
  }

  private _rawTransactionAtIndex(
    block: Block | undefined,
    index: bigint
  ): string {
    const transaction = block?.transactions[Number(index)];
    return bufferToRpcData(
      transaction === undefined ? new Uint8Array(0) : transaction.serialize()
    );
  }

  private _transactionAtIndex(
    block: Block | undefined,
    index: bigint
  ): RpcTransactionOutput | null {
    if (block === undefined) {
      return null;
    }
    const numericIndex = Number(index);
    const transaction = block.transactions[numericIndex];
    if (transaction === undefined) {
      return null;
    }
    return getRpcTransaction(
      transaction,
      block,
      numericIndex,
      false,
      block.receipts[numericIndex]?.from
    );
  }

  // The block whose state a request asks for.
  private _stateOf(block: BlockParam): Promise<StateBlock> {
    return stateBlockOf(block, this._node);
  }

  // What an account holds in a state, or what a request says it holds.
  private async _balanceAt(address: any, state: StateBlock): Promise<bigint> {
    const overridden = overrideOf(address, state)?.balance;
    if (overridden !== undefined) {
      return overridden;
    }
    return state.usePendingState
      ? this._node.getPendingAccountBalance(address)
      : this._node.getAccountBalance(address, state.block);
  }

  private async _nonceAt(address: any, state: StateBlock): Promise<bigint> {
    const overridden = overrideOf(address, state)?.nonce;
    if (overridden !== undefined) {
      return overridden;
    }
    return state.usePendingState
      ? this._node.getPendingAccountNonce(address)
      : this._node.getAccountNonce(address, state.block);
  }
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  return Buffer.from(left).equals(Buffer.from(right));
}

/**
 * The call data of a request. As go-qrl does, it takes `input` where a
 * request has both that and the older `data`.
 */
function callDataOf(request: QrlExecutionRequest): Uint8Array {
  return request.input ?? request.data ?? new Uint8Array(0);
}

// A Quanta in planck, the unit amounts are counted in.
const QUANTA = 1e18;

// The bytes of an address.
const QRL_ADDRESS_BYTES = 64;

// The bytes of the hash of a block.
const BLOCK_HASH_BYTES = 64;

// The gas of a transaction that does nothing but move value.
const LEAST_TRANSACTION_GAS: bigint = (global as any).BigInt(21000);

function isIntrinsicGasTooLow(error: any): boolean {
  return error?.code === "INTRINSIC_GAS_TOO_LOW";
}

// The opcode that is a failure by itself, which go-qrl prints by its name.
const INVALID_OPCODE = 0xfe;
// The most bytes of code a contract may have.
const MAX_CODE_SIZE = 24576;
// The most bytes of code a transaction may make a contract from.
const MAX_INIT_CODE_SIZE = 2 * MAX_CODE_SIZE;
// The most bytes a go-qrl node takes a transaction of.
const MAX_TRANSACTION_SIZE = 4 * 32 * 1024;

// How often a transaction is run for its access list before the list is
// given up on, as often as go-qrl runs it: one whose list keeps changing
// would be run for ever.
const MAX_ACCESS_LIST_RUNS = 64;

// The most storage slots go-qrl proves in one qrl_getProof.
const MAX_PROOF_STORAGE_KEYS = 1024;
const STORAGE_SLOT_BYTES = 64;

// A storage slot qrl_getProof is asked for: its 64 bytes, and how the answer
// names it.
interface StorageSlotParam {
  key: Uint8Array;
  name: string;
}

/**
 * Reads a storage slot as go-qrl reads one for a proof: hex digits, with or
 * without 0x, of up to 64 bytes. As go-qrl does, the answer names a slot
 * that was given whole as it was given, and any other as a number.
 */
function parseStorageSlot(slot: string): StorageSlotParam {
  let digits = /^0[xX]/.test(slot) ? slot.slice(2) : slot;
  if (digits.length % 2 === 1) {
    digits = `0${digits}`;
  }
  if (!/^[0-9a-fA-F]*$/.test(digits)) {
    throw new InvalidInputError("hex string invalid");
  }
  if (digits.length > 2 * STORAGE_SLOT_BYTES) {
    throw new InvalidInputError(
      `hex string too long, want at most ${STORAGE_SLOT_BYTES} bytes`
    );
  }
  const key = new Uint8Array(
    Buffer.from(digits.padStart(2 * STORAGE_SLOT_BYTES, "0"), "hex")
  );
  return {
    key,
    name:
      digits.length === 2 * STORAGE_SLOT_BYTES
        ? bufferToRpcData(key)
        : bytesToRpcQuantity(key),
  };
}

// The number some bytes are, as a quantity.
function bytesToRpcQuantity(bytes: Uint8Array): string {
  const digits = Buffer.from(bytes).toString("hex").replace(/^0+/, "");
  return `0x${digits === "" ? "0" : digits}`;
}

// A block hash, as a parameter that may also be a block number or a tag.
/**
 * What go-qrl says of an execution that failed without reverting, for what
 * the QRL runtime says of it. `returnValue` is what the execution returned:
 * the code of a contract, for a creation.
 */
function getExecutionFailureMessage(
  message: string,
  returnValue?: Uint8Array
): string {
  const opcode = /^Unsupported QRL opcode=0x([0-9a-fA-F]+)$/.exec(message);
  if (opcode !== null) {
    const byte = parseInt(opcode[1], 16);
    return byte === INVALID_OPCODE
      ? "invalid opcode: INVALID"
      : `invalid opcode: opcode 0x${byte.toString(16)} not defined`;
  }
  if (message === "QRL invalid opcode") {
    return "invalid opcode: INVALID";
  }
  if (/^Invalid QRL jump destination=/.test(message)) {
    return "invalid jump destination";
  }
  if (/^QRL static execution cannot /.test(message)) {
    return "write protection";
  }
  if (message === "QRL init code size exceeds limit") {
    return "max initcode size exceeded";
  }
  if (message === "QRL invalid deployed code") {
    // The runtime has one name for the two things go-qrl refuses of the
    // code of a new contract, and go-qrl looks at its size first.
    return returnValue !== undefined && returnValue.length > MAX_CODE_SIZE
      ? "max code size exceeded"
      : "invalid code: must not begin with 0xef";
  }
  if (message === "QRL nonce overflow") {
    return "nonce uint64 overflow";
  }

  // "QRL out of gas", "QRL stack underflow", "QRL contract creation code
  // storage out of gas": the words of go-qrl after the name of the chain.
  return message.replace(/^QRL /, "");
}

function isRevert(error: Error): boolean {
  return /execution reverted$/.test(error.message);
}

function isOutOfGas(error: Error): boolean {
  return /out of gas$/.test(error.message);
}

// A failed execution, as go-qrl reports it. A revert is "execution reverted":
// with the data it left it has the code 3 and carries the data, and without
// any it is a plain error. Anything else keeps the message of the VM.
function createExecutionError(
  error: Error,
  returnValue: Uint8Array | undefined,
  transactionHash?: string,
  traceFrame?: any
): QrlExecutionError {
  const refusal = getRefusalMessage(error);
  if (refusal !== undefined) {
    return new QrlExecutionError(
      refusal,
      undefined,
      transactionHash,
      traceFrame
    );
  }

  if (!isRevert(error)) {
    return new QrlExecutionError(
      getExecutionFailureMessage(error.message, returnValue),
      undefined,
      transactionHash,
      traceFrame
    );
  }

  if (returnValue === undefined || returnValue.length === 0) {
    return new QrlExecutionError(
      "execution reverted",
      undefined,
      transactionHash,
      traceFrame
    );
  }

  return new QrlExecutionError(
    "execution reverted",
    bufferToRpcData(returnValue),
    transactionHash,
    traceFrame,
    QrlExecutionError.REVERT_CODE
  );
}
