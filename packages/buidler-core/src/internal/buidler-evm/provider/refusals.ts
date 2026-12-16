import { toQrlChecksumAddress } from "../../qrl/address";

// tslint:disable strict-comparisons

/**
 * The most gas a call, an estimation or a traced call runs with on a go-qrl
 * node, and what one runs with when it names none: its `--rpc.gascap`.
 */
export const RPC_GAS_CAP: bigint = (global as any).BigInt(50000000);

// The most bytes of init code a contract may be created from.
const MAX_INIT_CODE_SIZE = 49152;

// What go-qrl says when it refuses a transaction, for each reason the QRL
// runtime gives for refusing one.
const REFUSAL_MESSAGES: Map<string, string> = new Map([
  ["INSUFFICIENT_FUNDS", "insufficient funds for gas * price + value"],
  ["INTRINSIC_GAS_TOO_LOW", "intrinsic gas too low"],
  ["FEE_CAP_VERY_HIGH", "max fee per gas higher than 2^256-1"],
  ["TIP_VERY_HIGH", "max priority fee per gas higher than 2^256-1"],
  ["FEE_CAP_BELOW_TIP", "max priority fee per gas higher than max fee per gas"],
  ["FEE_CAP_BELOW_BASE_FEE", "max fee per gas less than block base fee"],
  ["NONCE_TOO_HIGH", "nonce too high"],
  ["NONCE_TOO_LOW", "nonce too low"],
  ["NONCE_MAX", "nonce has max value"],
  ["SENDER_NOT_EOA", "sender not an eoa"],
  ["INIT_CODE_SIZE_EXCEEDED", "max initcode size exceeded"],
  ["WRONG_CHAIN_ID", "invalid chain id for signer"],
]);

/**
 * The words of go-qrl for a transaction that was refused before it ran, and
 * undefined for an error that is something else.
 */
export function getRefusalMessage(error: any): string | undefined {
  if (error === undefined || error === null) {
    return undefined;
  }

  return typeof error.code === "string"
    ? REFUSAL_MESSAGES.get(error.code)
    : undefined;
}

/**
 * What a refused call was, for go-qrl says of each refusal what it compared.
 */
export interface RefusedCall {
  transaction: any;
  sender: any;
  /** What the sender held when the call was run. */
  balance: bigint;
  /** The base fee of the block the call was run in. */
  baseFee: bigint;
  /** The gas it takes to start the transaction, if that is known. */
  intrinsicGas?: bigint;
}

/**
 * The words of go-qrl for a call, an estimation or a traced call that was
 * refused before it ran, with the detail go-qrl gives, and undefined for an
 * error that is something else.
 */
export function getCallRefusalMessage(
  error: any,
  call: RefusedCall
): string | undefined {
  const message = getRefusalMessage(error);
  if (message === undefined) {
    return undefined;
  }

  const transaction = call.transaction;
  const gas: bigint = transaction.gasLimit;
  const feeCap: bigint = transaction.gasFeeCap;
  const tip: bigint = transaction.gasTipCap;
  const value: bigint = transaction.value;
  const address = toQrlChecksumAddress(call.sender.toString());

  switch (error.code) {
    case "INSUFFICIENT_FUNDS":
      return `${message}: address ${address} have ${call.balance} want ${
        gas * feeCap + value
      }`;
    case "INTRINSIC_GAS_TOO_LOW":
      return call.intrinsicGas === undefined
        ? message
        : `${message}: have ${gas}, want ${call.intrinsicGas}`;
    case "FEE_CAP_VERY_HIGH":
      return `${message}: address ${address}, maxFeePerGas bit length: ${bitLength(
        feeCap
      )}`;
    case "TIP_VERY_HIGH":
      return `${message}: address ${address}, maxPriorityFeePerGas bit length: ${bitLength(
        tip
      )}`;
    case "FEE_CAP_BELOW_TIP":
      return `${message}: address ${address}, maxPriorityFeePerGas: ${tip}, maxFeePerGas: ${feeCap}`;
    case "FEE_CAP_BELOW_BASE_FEE":
      return `${message}: address ${address}, maxFeePerGas: ${feeCap} baseFee: ${call.baseFee}`;
    case "INIT_CODE_SIZE_EXCEEDED":
      return `${message}: code size ${transaction.data.length} limit ${MAX_INIT_CODE_SIZE}`;
    default:
      return message;
  }
}

/**
 * The gas limit of a call that names `named`, as go-qrl picks it.
 */
export function getCallGasLimit(named: bigint | undefined): bigint {
  return named === undefined || named > RPC_GAS_CAP ? RPC_GAS_CAP : named;
}

function bitLength(value: bigint): number {
  return value === (global as any).BigInt(0)
    ? 0
    : (value as any).toString(2).length;
}
