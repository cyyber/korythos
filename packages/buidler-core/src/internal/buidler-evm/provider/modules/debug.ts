import {
  InvalidArgumentsError,
  InvalidInputError,
  MethodNotFoundError,
} from "../errors";
import {
  OptionalBlockTag,
  optionalBlockTag,
  rpcCallRequest,
  RpcCallRequest,
  rpcHash,
  validateParams,
} from "../input";
import { KorythosNode, QrlTraceConfig } from "../node";
import {
  getCallGasLimit,
  getCallRefusalMessage,
  getRefusalMessage,
} from "../refusals";

export interface DebugModuleConfig {
  chainId: bigint;
  addressFromBytes: (value: Uint8Array) => any;
  /** The gas a transaction is charged before it runs anything. */
  intrinsicGas?: (transaction: any) => bigint;
  createTransaction: (data: Record<string, any>) => any;
}

// The bytes of an address.
const QRL_ADDRESS_BYTES = 64;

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
      case "debug_traceCall":
        return this._traceCallAction(...this._traceCallParams(params));

      case "debug_traceTransaction":
        return this._traceTransactionAction(
          ...this._traceTransactionParams(params)
        );
    }

    throw MethodNotFoundError.of(method);
  }

  private _traceCallParams(
    params: any[]
  ): [RpcCallRequest, OptionalBlockTag, QrlTraceConfig] {
    if (params.length < 1 || params.length > 3) {
      throw new InvalidArgumentsError(
        "debug_traceCall expects a call, optional block tag, and optional config"
      );
    }
    const [request, blockTag] = validateParams(
      params.slice(0, 2),
      rpcCallRequest,
      optionalBlockTag
    );
    return [request, blockTag, parseTraceConfig(params[2])];
  }

  private async _traceCallAction(
    request: RpcCallRequest,
    blockTag: OptionalBlockTag,
    traceConfig: QrlTraceConfig
  ): Promise<any> {
    this._validateStateBlockTag(blockTag);
    const usePendingState = blockTag === "pending";
    const { transaction, sender } = await this._createCall(
      request,
      usePendingState
    );
    try {
      return await this._node.debugTraceCall(transaction, sender, traceConfig, {
        usePendingState,
      });
    } catch (error) {
      if (getRefusalMessage(error) === undefined) {
        throw error;
      }
      // A call that is refused before it runs has nothing to trace.
      const refusal = getCallRefusalMessage(error, {
        transaction,
        sender,
        balance: usePendingState
          ? await this._node.getPendingAccountBalance(sender)
          : await this._node.getAccountBalance(sender),
        baseFee: await this._node.getCallBaseFee(usePendingState),
        intrinsicGas: this._config.intrinsicGas?.(transaction),
      });
      throw new InvalidInputError(`tracing failed: ${refusal}`);
    }
  }

  private _traceTransactionParams(params: any[]): [Uint8Array, QrlTraceConfig] {
    if (params.length < 1 || params.length > 2) {
      throw new InvalidArgumentsError(
        "debug_traceTransaction expects a hash and optional config"
      );
    }
    const [hash] = validateParams([params[0]], rpcHash);
    return [hash, parseTraceConfig(params[1])];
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
    usePendingState: boolean
  ): Promise<{ transaction: any; sender: any }> {
    const sender = this._config.addressFromBytes(
      request.from ?? new Uint8Array(QRL_ADDRESS_BYTES)
    );
    const nonce = usePendingState
      ? await this._node.getPendingAccountNonce(sender)
      : await this._node.getAccountNonce(sender);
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

  private _validateStateBlockTag(blockTag: OptionalBlockTag): void {
    if (
      blockTag !== undefined &&
      blockTag !== "latest" &&
      blockTag !== "pending"
    ) {
      throw new InvalidInputError(
        `Received unsupported QRL state block param ${blockTag.toString()}. Only latest and pending are supported.`
      );
    }
  }
}

function parseTraceConfig(raw: unknown): QrlTraceConfig {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new InvalidArgumentsError("trace config must be an object");
  }

  const config: any = raw;
  if (config.tracer !== undefined) {
    throw new InvalidArgumentsError("custom tracers are not supported");
  }
  if (config.disableStorage === false) {
    throw new InvalidArgumentsError("storage capture is not supported");
  }
  validateOptionalBoolean(config, "disableStack");
  validateOptionalBoolean(config, "enableMemory");
  validateOptionalBoolean(config, "disableStorage");

  return {
    disableStack: config.disableStack === true,
    enableMemory: config.enableMemory === true,
    limit: parseTraceLimit(config.limit),
  };
}

function validateOptionalBoolean(
  config: Record<string, unknown>,
  name: string
): void {
  if (config[name] !== undefined && typeof config[name] !== "boolean") {
    throw new InvalidArgumentsError(`${name} must be a boolean`);
  }
}

function parseTraceLimit(value: unknown): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  let limit: number;
  if (typeof value === "number") {
    limit = value;
  } else if (
    typeof value === "string" &&
    (/^0x[0-9a-fA-F]+$/.test(value) || /^[0-9]+$/.test(value))
  ) {
    limit = Number((global as any).BigInt(value));
  } else {
    throw new InvalidArgumentsError(
      "trace limit must be a non-negative integer"
    );
  }

  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new InvalidArgumentsError(
      "trace limit must be a non-negative integer"
    );
  }
  return limit;
}
