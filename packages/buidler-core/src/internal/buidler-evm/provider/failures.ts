import { decodeQrlFunctionResult } from "../../qrl/abi";

// The opcode that is a failure by itself, which go-qrl prints by its name.
const INVALID_OPCODE = 0xfe;
/** The most bytes of code a contract may have. */
export const MAX_CODE_SIZE = 24576;

/**
 * What go-qrl says of an execution that failed without reverting, for what
 * the QRL runtime says of it. `returnValue` is what the execution returned:
 * the code of a contract, for a creation.
 */
export function getExecutionFailureMessage(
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

// Selectors of the compiler's built-in errors. Hyperion (hypc >= 0.4.0)
// derives them with Keccak-512: bytes4(keccak512("Error(string)")).
const ERROR_STRING_SELECTOR = "0x2b24bd42";
// bytes4(keccak512("Panic(uint512)")): the panic code is one 64-byte word.
const PANIC_SELECTOR = "0x137f82bd";
// What go-qrl says for each panic code.
const PANIC_DESCRIPTIONS: { [code: string]: string } = {
  "0": "generic panic",
  "1": "assert(false)",
  "17": "arithmetic underflow or overflow",
  "18": "division or modulo by zero",
  "33": "enum overflow",
  "34": "invalid encoded storage byte array accessed",
  "49": "out-of-bounds array access; popping on an empty array",
  "50": "out-of-bounds access of an array or bytesN",
  "65": "out of memory",
  "81": "uninitialized function",
};

/**
 * The reason a run reverted with, as go-qrl reads one out of what the run
 * left: the string of an Error(string), or what a Panic(uint512) means.
 */
export function decodeQrlRevertReason(data: unknown): string | undefined {
  if (typeof data !== "string" || !data.startsWith("0x")) {
    return undefined;
  }

  const body = `0x${data.slice(ERROR_STRING_SELECTOR.length)}`;

  try {
    if (data.startsWith(ERROR_STRING_SELECTOR)) {
      const [reason] = decodeQrlFunctionResult(
        REVERT_REASON_ABI,
        "Error(string)",
        body
      );
      return `${reason}`;
    }

    if (data.startsWith(PANIC_SELECTOR)) {
      const [code] = decodeQrlFunctionResult(
        REVERT_PANIC_ABI,
        "Panic(uint512)",
        body
      );
      return (
        PANIC_DESCRIPTIONS[code.toString(10)] ??
        `unknown panic code: 0x${code.toString(16)}`
      );
    }
  } catch {
    return undefined;
  }

  return undefined;
}

// Synthetic fragments reusing the standard QRL ABI machinery, mirroring the
// console-log approach: the revert payload types double as outputs so
// `decodeQrlFunctionResult` can decode the error body.
const REVERT_REASON_ABI = [
  {
    type: "function",
    name: "Error",
    inputs: [{ name: "reason", type: "string" }],
    outputs: [{ name: "reason", type: "string" }],
    stateMutability: "view",
  },
];

const REVERT_PANIC_ABI = [
  {
    type: "function",
    name: "Panic",
    inputs: [{ name: "code", type: "uint512" }],
    outputs: [{ name: "code", type: "uint512" }],
    stateMutability: "view",
  },
];
