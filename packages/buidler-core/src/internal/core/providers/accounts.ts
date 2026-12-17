import path from "path";

import { IQrlProvider } from "../../../types";
import {
  loadQrlJsTxRuntime,
  loadQrlJsUtilRuntime,
} from "../../buidler-evm/provider/runtime";
import {
  isValidQrlAddress,
  normalizeQrlAddress,
  qrlAddressFromSeed,
  qrlAddressToBytes,
} from "../../qrl/address";
import { KorythosError } from "../errors";
import { ERRORS } from "../errors-list";

import { createChainIdGetter } from "./provider-utils";
import { wrapSend } from "./wrapper";

export interface JsonRpcAccessListEntry {
  address: string;
  storageKeys: string[];
}

// The fields go-qrl reads of a transaction request. It takes the call data as
// `input`, and as `data` for older clients; it does not know `gasLimit`.
export interface JsonRpcTransactionData {
  from?: string;
  to?: string;
  gas?: string | number;
  gasPrice?: string | number;
  maxFeePerGas?: string | number;
  maxPriorityFeePerGas?: string | number;
  value?: string | number;
  data?: string;
  input?: string;
  accessList?: JsonRpcAccessListEntry[];
  nonce?: string | number;
  chainId?: string | number;
}

const ML_DSA_87_DESCRIPTOR = new Uint8Array([0x01, 0x00, 0x00]);
const EMPTY_EXTRA_PARAMS = new Uint8Array();
const HEX_DATA_REGEX = /^(0x)?[0-9a-fA-F]*$/;

export function createLocalAccountsProvider(
  provider: IQrlProvider,
  extendedSeeds: string[]
) {
  const seeds = [...extendedSeeds];
  const addresses = seeds.map(qrlAddressFromSeed);

  const getChainId = createChainIdGetter(provider);

  function getSeed(address: string): string | undefined {
    for (let i = 0; i < addresses.length; i++) {
      if (addresses[i].toLowerCase() === address.toLowerCase()) {
        return seeds[i];
      }
    }
  }

  return wrapSend(provider, async (method: string, params: any[]) => {
    if (method === "qrl_accounts" || method === "qrl_requestAccounts") {
      return [...addresses];
    }

    if (method === "qrl_sign") {
      const [address, data] = params;

      if (address !== undefined) {
        validateTransactionAddress(address);

        if (data === undefined) {
          throw new KorythosError(ERRORS.NETWORK.QRLSIGN_MISSING_DATA_PARAM);
        }

        validateHexData(data);

        const seed = getSeed(address);

        if (seed === undefined) {
          throw new KorythosError(ERRORS.NETWORK.NOT_LOCAL_ACCOUNT, {
            account: address,
          });
        }

        return signQrlMessage(data, seed);
      }
    }

    if (method === "qrl_sendTransaction" && params.length > 0) {
      const tx: JsonRpcTransactionData = params[0];

      if (tx.gas === undefined) {
        throw new KorythosError(
          ERRORS.NETWORK.MISSING_TX_PARAM_TO_SIGN_LOCALLY,
          { param: "gas" }
        );
      }

      if (tx.maxFeePerGas === undefined && tx.gasPrice === undefined) {
        throw new KorythosError(
          ERRORS.NETWORK.MISSING_TX_PARAM_TO_SIGN_LOCALLY,
          { param: "maxFeePerGas" }
        );
      }

      if (tx.maxPriorityFeePerGas === undefined && tx.gasPrice === undefined) {
        throw new KorythosError(
          ERRORS.NETWORK.MISSING_TX_PARAM_TO_SIGN_LOCALLY,
          { param: "maxPriorityFeePerGas" }
        );
      }

      validateTransactionAddress(tx.from);
      validateTransactionAddress(tx.to);

      if (tx.from === undefined) {
        throw new KorythosError(
          ERRORS.NETWORK.MISSING_TX_PARAM_TO_SIGN_LOCALLY,
          { param: "from" }
        );
      }

      if (tx.nonce === undefined) {
        tx.nonce = await provider.send("qrl_getTransactionCount", [
          tx.from,
          "pending",
        ]);
      }

      const seed = getSeed(tx.from);

      if (seed === undefined) {
        throw new KorythosError(ERRORS.NETWORK.NOT_LOCAL_ACCOUNT, {
          account: tx.from,
        });
      }

      const chainId = await getChainId();

      const rawTransaction = await getSignedTransaction(tx, chainId, seed);

      return provider.send("qrl_sendRawTransaction", [rawTransaction]);
    }

    return provider.send(method, params);
  });
}

/**
 * Answers a call as it comes, where the provider of a project names a
 * sender for one that names none: a node does not. A call or an estimation
 * goes to the provider below the one that names the sender.
 */
export function createCallsAsTheyComeProvider(
  provider: IQrlProvider,
  belowSender: IQrlProvider
) {
  return wrapSend(provider, async (method: string, params: any[]) =>
    method === "qrl_call" || method === "qrl_estimateGas"
      ? belowSender.send(method, params)
      : provider.send(method, params)
  );
}

/**
 * Names the sender of a request that names none. It also holds the sender
 * and the receiver to being addresses, with their checksum, before the
 * request goes on: unless it is told to leave that to the node, as one that
 * serves a node is, where the node says what it says of them.
 */
export function createSenderProvider(
  provider: IQrlProvider,
  from?: string,
  checksAddresses: boolean = true
) {
  let addresses = from === undefined ? undefined : [normalizeQrlAddress(from)];

  return wrapSend(provider, async (method: string, params: any[]) => {
    if (
      method === "qrl_sendTransaction" ||
      method === "qrl_call" ||
      method === "qrl_estimateGas"
    ) {
      // What is no request is left for the network to refuse.
      const tx: JsonRpcTransactionData | undefined =
        typeof params[0] === "object" &&
        params[0] !== null &&
        !Array.isArray(params[0])
          ? params[0]
          : undefined;

      if (tx !== undefined && tx.from === undefined) {
        const [senderAccount] = await getAccounts();

        if (senderAccount !== undefined) {
          tx.from = senderAccount;
        } else if (method === "qrl_sendTransaction") {
          throw new KorythosError(ERRORS.NETWORK.NO_REMOTE_ACCOUNT_AVAILABLE);
        }
      }

      if (tx !== undefined && checksAddresses) {
        validateTransactionAddress(tx.from);
        validateTransactionAddress(tx.to);
      }
    }

    return provider.send(method, params);
  });

  async function getAccounts(): Promise<string[]> {
    if (addresses !== undefined) {
      return addresses;
    }

    addresses = ((await provider.send("qrl_accounts")) as string[]).map(
      normalizeQrlAddress
    );
    return addresses;
  }
}

function validateTransactionAddress(address: string | undefined) {
  if (address !== undefined && !isValidQrlAddress(address)) {
    throw new KorythosError(ERRORS.NETWORK.INVALID_QRL_ADDRESS, { address });
  }
}

function validateHexData(value: string) {
  if (typeof value !== "string" || !HEX_DATA_REGEX.test(value)) {
    throw new KorythosError(ERRORS.NETWORK.INVALID_HEX_DATA, { value });
  }

  const normalized =
    value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value;
  if (normalized.length % 2 !== 0) {
    throw new KorythosError(ERRORS.NETWORK.INVALID_HEX_DATA, { value });
  }
}

async function getSignedTransaction(
  tx: JsonRpcTransactionData,
  chainId: number,
  seed: string
): Promise<string> {
  const transaction = createQrlDynamicFeeTransaction(tx, chainId);

  if (isQrlJsTransaction(transaction)) {
    return signQrlJsTransaction(transaction, seed);
  }

  const { signTransaction } = require("@theqrl/web3-qrl-accounts");
  const signed = await signTransaction(transaction, seed);
  return signed.rawTransaction;
}

function createQrlDynamicFeeTransaction(
  tx: JsonRpcTransactionData,
  chainId: number
): any {
  // As go-qrl does, `input` is taken where a request has both.
  const data = tx.input ?? tx.data ?? "0x";

  validateHexData(data);
  for (const entry of tx.accessList ?? []) {
    validateTransactionAddress(entry.address);
    entry.storageKeys.forEach(validateHexData);
  }

  const qrlJsTransaction = createQrlJsDynamicFeeTransaction(tx, chainId, data);
  if (qrlJsTransaction !== undefined) {
    return qrlJsTransaction;
  }

  const { FeeMarketEIP1559Transaction } = require("@theqrl/web3-qrl-accounts");
  const to = tx.to === undefined ? undefined : qrlAddressToBytes(tx.to);

  return FeeMarketEIP1559Transaction.fromTxData({
    type: "0x2",
    chainId: tx.chainId ?? chainId,
    nonce: tx.nonce,
    gasLimit: tx.gas,
    maxFeePerGas: tx.maxFeePerGas ?? tx.gasPrice,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas ?? tx.gasPrice,
    to,
    value: tx.value,
    data,
    accessList: tx.accessList ?? [],
  });
}

function createQrlJsDynamicFeeTransaction(
  tx: JsonRpcTransactionData,
  chainId: number,
  data: string
): any | undefined {
  const txQrl = loadQrlJsTxRuntime();
  const utilQrl = loadQrlJsUtilRuntime();

  if (txQrl === undefined || utilQrl === undefined) {
    return undefined;
  }

  return new txQrl.DynamicFeeTransaction({
    chainId: toBigInt(tx.chainId ?? chainId),
    nonce: toBigInt(tx.nonce),
    gasLimit: toBigInt(tx.gas),
    gasFeeCap: toBigInt(tx.maxFeePerGas ?? tx.gasPrice),
    gasTipCap: toBigInt(tx.maxPriorityFeePerGas ?? tx.gasPrice),
    to: tx.to,
    value: toBigInt(tx.value ?? 0),
    data: hexDataToBytes(data),
    accessList: (tx.accessList ?? []).map((entry) => ({
      address: utilQrl.Address.fromBytes(qrlAddressToBytes(entry.address)),
      storageKeys: entry.storageKeys.map(hexDataToBytes),
    })),
    descriptor: ML_DSA_87_DESCRIPTOR,
    extraParams: EMPTY_EXTRA_PARAMS,
  });
}

function isQrlJsTransaction(transaction: any): boolean {
  return (
    transaction !== undefined &&
    typeof transaction.serialize === "function" &&
    typeof transaction.getMessageToSign === "function" &&
    typeof transaction._processAuthValues !== "function"
  );
}

function signQrlJsTransaction(transaction: any, seed: string): string {
  const wallet = newQrlWalletFromSeed(seed);
  const signature = wallet.sign(transaction.getMessageToSign());
  return serializeQrlJsSignedTransaction(
    transaction,
    signature,
    wallet.getPK()
  );
}

function serializeQrlJsSignedTransaction(
  transaction: any,
  signature: Uint8Array,
  publicKey: Uint8Array
): string {
  const signed = new transaction.constructor({
    chainId: transaction.chainId,
    nonce: transaction.nonce,
    gasLimit: transaction.gasLimit,
    gasFeeCap: transaction.gasFeeCap,
    gasTipCap: transaction.gasTipCap,
    to: transaction.to,
    value: transaction.value,
    data: transaction.data,
    accessList: transaction.accessList,
    descriptor: ML_DSA_87_DESCRIPTOR,
    extraParams: EMPTY_EXTRA_PARAMS,
    signature,
    publicKey,
  });

  return `0x${Buffer.from(signed.serialize()).toString("hex")}`;
}

function newQrlWalletFromSeed(seed: string): any {
  const accountsEntry = require.resolve("@theqrl/web3-qrl-accounts");
  const { newMLDSA87WalletFromExtendedSeed } = require(path.join(
    path.dirname(accountsEntry),
    "qrl_wallet.js"
  ));

  return newMLDSA87WalletFromExtendedSeed(hexDataToBytes(seed));
}

function toBigInt(value: string | number | undefined): any {
  if (value === undefined) {
    return (global as any).BigInt(0);
  }

  return (global as any).BigInt(value);
}

function hexDataToBytes(value: string): Uint8Array {
  const normalized =
    value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value;
  return Uint8Array.from(Buffer.from(normalized, "hex"));
}

function seedToQrlAccount(seed: string): any {
  const { seedToAccount } = require("@theqrl/web3-qrl-accounts");
  return seedToAccount(seed);
}

function signQrlMessage(data: string, seed: string): string {
  return seedToQrlAccount(seed).sign(data).signature;
}
