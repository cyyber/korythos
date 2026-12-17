import { IQrlProvider } from "../../../types";

import {
  numberToRpcQuantity,
  rpcQuantityFrom,
  rpcQuantityToNumber,
} from "./provider-utils";
import { wrapSend } from "./wrapper";

export const DEFAULT_GAS_MULTIPLIER = 1;

export function createFixedGasProvider(
  provider: IQrlProvider,
  gasLimit: number
) {
  const rpcGasLimit = numberToRpcQuantity(gasLimit);

  return wrapSend(provider, async (method, params) => {
    if (method === "qrl_sendTransaction") {
      const tx = requestOf(params);
      if (tx !== undefined && tx.gas === undefined) {
        tx.gas = rpcGasLimit;
      }
    }

    return provider.send(method, params);
  });
}

export function createFixedGasPriceProvider(
  provider: IQrlProvider,
  gasPrice: number
) {
  const rpcMaxFeePerGas = numberToRpcQuantity(gasPrice);

  return wrapSend(provider, async (method, params) => {
    if (method === "qrl_sendTransaction") {
      const tx = requestOf(params);
      if (tx !== undefined && tx.maxFeePerGas === undefined) {
        tx.maxFeePerGas = rpcMaxFeePerGas;
      }
      if (tx !== undefined && tx.maxPriorityFeePerGas === undefined) {
        tx.maxPriorityFeePerGas = rpcMaxFeePerGas;
      }
      if (tx !== undefined && tx.gasPrice === undefined) {
        tx.gasPrice = rpcMaxFeePerGas;
      }
    }

    return provider.send(method, params);
  });
}

export function createAutomaticGasProvider(
  provider: IQrlProvider,
  gasMultiplier: number = DEFAULT_GAS_MULTIPLIER
) {
  const getMultipliedGasEstimation = createMultipliedGasEstimationGetter();

  return wrapSend(provider, async (method, params) => {
    if (method === "qrl_sendTransaction") {
      const tx = requestOf(params);
      if (tx !== undefined && tx.gas === undefined) {
        // The gas of the request, and of nothing that came with it.
        tx.gas = await getMultipliedGasEstimation(
          provider,
          [tx],
          gasMultiplier
        );
      }
    }

    return provider.send(method, params);
  });
}

/**
 * Gives a transaction that leaves a fee out the fee a go-qrl node gives it:
 * the tip the node suggests, and that tip over twice the base fee of the
 * latest block as the most it pays. The node is asked for every transaction,
 * because the base fee moves with every block.
 */
export function createAutomaticGasPriceProvider(provider: IQrlProvider) {
  const toBigInt = (value: string | number): bigint =>
    (global as any).BigInt(value);
  // The tip of a request, if it names one that can be read. One that cannot
  // is left for the node to refuse.
  const tipOf = (value: unknown): bigint | undefined => {
    try {
      return typeof value === "string" || typeof value === "number"
        ? toBigInt(value)
        : undefined;
    } catch (error) {
      return undefined;
    }
  };

  return wrapSend(provider, async (method, params) => {
    if (method === "qrl_sendTransaction") {
      const tx = requestOf(params);
      if (tx !== undefined && tx.maxPriorityFeePerGas === undefined) {
        tx.maxPriorityFeePerGas = await provider.send(
          "qrl_maxPriorityFeePerGas"
        );
      }
      if (tx !== undefined && tx.maxFeePerGas === undefined) {
        const latestBlock = await provider.send("qrl_getBlockByNumber", [
          "latest",
          false,
        ]);
        const baseFeePerGas: string | undefined = latestBlock?.baseFeePerGas;
        const tip = tipOf(tx.maxPriorityFeePerGas);
        if (baseFeePerGas === undefined) {
          // Not a go-qrl chain: its blocks have no base fee, so the price the
          // node quotes is all there is to go by.
          tx.maxFeePerGas = await provider.send("qrl_gasPrice");
        } else if (tip !== undefined) {
          const maxFeePerGas = tip + toBigInt(2) * toBigInt(baseFeePerGas);
          tx.maxFeePerGas = rpcQuantityFrom(maxFeePerGas);
        }
      }
    }

    return provider.send(method, params);
  });
}

/**
 * The request of a transaction that is to be sent, if that is what the
 * parameters are: one request, and nothing else. What is not is left as it
 * is, for the node to refuse in its own words.
 */
function requestOf(params: any[]): any {
  const request = params[0];
  return params.length === 1 &&
    typeof request === "object" &&
    request !== null &&
    !Array.isArray(request)
    ? request
    : undefined;
}

function createMultipliedGasEstimationGetter() {
  // We create this getter this way so this cache is recreated when the BRE
  // is reseted
  let cachedGasLimit: number | undefined;

  async function getBlockGasLimit(provider: IQrlProvider): Promise<number> {
    if (cachedGasLimit === undefined) {
      const latestBlock = await provider.send("qrl_getBlockByNumber", [
        "latest",
        false,
      ]);

      const fetchedGasLimit = rpcQuantityToNumber(latestBlock.gasLimit);

      // For future uses, we store a lower value in case the gas limit varies slightly
      cachedGasLimit = Math.floor(fetchedGasLimit * 0.95);

      return fetchedGasLimit;
    }

    return cachedGasLimit;
  }

  return async function getMultipliedGasEstimation(
    provider: IQrlProvider,
    params: any[],
    gasMultiplier: number
  ): Promise<string> {
    try {
      const realEstimation = await provider.send("qrl_estimateGas", params);

      if (gasMultiplier === 1) {
        return realEstimation;
      }

      const normalGas = rpcQuantityToNumber(realEstimation);
      const gasLimit = await getBlockGasLimit(provider);

      const multiplied = Math.floor(normalGas * gasMultiplier);
      const gas = multiplied > gasLimit ? gasLimit - 1 : multiplied;

      return numberToRpcQuantity(gas);
    } catch (error) {
      if (error.message.toLowerCase().includes("execution error")) {
        const blockGasLimit = await getBlockGasLimit(provider);
        return numberToRpcQuantity(blockGasLimit);
      }

      // tslint:disable-next-line only-korythos-error
      throw error;
    }
  };
}
