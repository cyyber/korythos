import { keccak_512 } from "js-sha3";

import { InvalidInputError } from "./errors";
import {
  decodeQrlRevertReason,
  getExecutionFailureMessage,
  MAX_CODE_SIZE,
} from "./failures";
import { bufferToRpcData, numberToRpcQuantity } from "./output";
import { isObject, jsonKind } from "./overrides";

// tslint:disable only-korythos-error strict-comparisons

/**
 * The tracers of go-qrl that are written in Go, which a trace may name to
 * have something else than the steps of a run: the calls of it, the state
 * it looked at, the functions it called. Each is made from what the QRL
 * runtime tells of a run while it goes, and answers what go-qrl answers.
 *
 * go-qrl also runs a tracer that is written in JavaScript, which is not
 * done here: a name that is none of these is refused.
 */

/** What a trace says of the tracer it wants, as the request has it. */
export interface TracerOptions {
  tracer?: string;
  /** The options of the tracer, which each tracer reads for itself. */
  tracerConfig?: unknown;
  /** How long go-qrl lets a trace take. It is read, and not kept to. */
  timeout?: string;
}

export type TracerSpec =
  | { name: "callTracer"; onlyTopCall: boolean; withLog: boolean }
  | { name: "flatCallTracer"; includePrecompiles: boolean }
  | { name: "prestateTracer"; diffMode: boolean }
  | { name: "4byteTracer" }
  | { name: "noopTracer" }
  | { name: "muxTracer"; tracers: Array<[string, TracerSpec]> };

/** What a tracer needs of the QRL runtime to tell addresses. */
export interface TracerAddresses {
  fromBytes: (bytes: Uint8Array) => any;
  /** The address of a contract an account makes at a nonce. */
  ofCreate: (creator: any, nonce: bigint) => any;
  /** The address of a contract that is made with a salt. */
  ofCreate2: (creator: any, salt: Uint8Array, initCodeHash: Uint8Array) => any;
}

/** A transaction that is about to be run, and where it is run. */
export interface TracerRun {
  transaction: any;
  sender: any;
  /** The account the fees of the block go to. */
  coinbase: any;
  /** The state the transaction is run on: it changes as the run goes. */
  stateManager: any;
  addresses: TracerAddresses;
  /** The block of the transaction and its place there, if it is of one. */
  blockHash?: Uint8Array;
  blockNumber?: bigint;
  transactionHash?: Uint8Array;
  transactionIndex?: number;
}

/** What became of the transaction. */
export interface TracerOutcome {
  gasUsed: bigint;
  returnValue: Uint8Array;
  /** What the QRL runtime says of a run that failed. */
  errorMessage?: string;
  createdAddress?: any;
}

export interface Tracer {
  listener: any;
  /**
   * What the tracer answers. It is to be asked right after the run, while
   * the state is the one the transaction left.
   */
  finish: (outcome: TracerOutcome) => Promise<any>;
}

const NATIVE_TRACERS = [
  "4byteTracer",
  "callTracer",
  "flatCallTracer",
  "muxTracer",
  "noopTracer",
  "prestateTracer",
];

/**
 * The tracer a trace names, with its options. As in go-qrl, they are read
 * when a transaction is about to be traced and not before, so that a trace
 * of nothing refuses nothing, and the time the trace may take is read after
 * them, whether a tracer is named or not.
 */
export function tracerOf(options: TracerOptions): TracerSpec | undefined {
  const spec =
    options.tracer === undefined
      ? undefined
      : parseTracer(options.tracer, options.tracerConfig);
  if (options.timeout !== undefined) {
    checkDuration(options.timeout);
  }
  return spec;
}

function parseTracer(name: string, config: unknown): TracerSpec {
  switch (name) {
    case "callTracer": {
      const options = flagsOf(config, "callTracerConfig", [
        "onlyTopCall",
        "withLog",
      ]);
      return {
        name,
        onlyTopCall: options.onlyTopCall,
        withLog: options.withLog,
      };
    }
    case "flatCallTracer":
      return {
        name,
        includePrecompiles: flagsOf(config, "flatCallTracerConfig", [
          "includePrecompiles",
        ]).includePrecompiles,
      };
    case "prestateTracer":
      return {
        name,
        diffMode: flagsOf(config, "prestateTracerConfig", ["diffMode"])
          .diffMode,
      };
    // These two take no options, and do not look at what they are given.
    case "4byteTracer":
    case "noopTracer":
      return { name };
    case "muxTracer": {
      if (config === undefined || config === null) {
        return { name, tracers: [] };
      }
      if (!isObject(config)) {
        throw new InvalidInputError(
          `json: cannot unmarshal ${jsonKind(
            config
          )} into Go value of type map[string]json.RawMessage`
        );
      }
      return {
        name,
        tracers: Object.keys(config).map((key): [string, TracerSpec] => [
          key,
          parseTracer(key, config[key]),
        ]),
      };
    }
  }
  throw new InvalidInputError(
    `tracer ${JSON.stringify(
      name
    )} is not supported: korythosqrvm has the native tracers of go-qrl only, which are ${NATIVE_TRACERS.join(
      ", "
    )}`
  );
}

// The options of a tracer that are true or false, as Go reads them into a
// struct: a name is taken in any case, null leaves an option as it is, what
// is not known is left out, and the first value that is no boolean is
// refused in the words of Go.
function flagsOf<T extends string>(
  config: unknown,
  struct: string,
  fields: T[]
): Record<T, boolean> {
  const flags: any = {};
  for (const field of fields) {
    flags[field] = false;
  }
  if (config === undefined || config === null) {
    return flags;
  }
  if (!isObject(config)) {
    throw new InvalidInputError(
      `json: cannot unmarshal ${jsonKind(
        config
      )} into Go value of type native.${struct}`
    );
  }

  let refused: string | undefined;
  for (const key of Object.keys(config)) {
    const field =
      fields.find((one) => one === key) ??
      fields.find((one) => one.toLowerCase() === key.toLowerCase());
    const value = config[key];
    if (field === undefined || value === null) {
      continue;
    }
    if (typeof value !== "boolean") {
      refused =
        refused ??
        `json: cannot unmarshal ${jsonKind(
          value
        )} into Go struct field ${struct}.${field} of type bool`;
      continue;
    }
    flags[field] = value;
  }
  if (refused !== undefined) {
    throw new InvalidInputError(refused);
  }
  return flags;
}

const big = (value: number | string): bigint => (global as any).BigInt(value);

const NANOSECOND = big(1);
const MICROSECOND = big(1000);
const MILLISECOND = big(1000000);
const SECOND = big(1000000000);
const DURATION_UNITS: { [unit: string]: bigint } = {
  ns: NANOSECOND,
  us: MICROSECOND,
  µs: MICROSECOND,
  μs: MICROSECOND,
  ms: MILLISECOND,
  s: SECOND,
  m: big(60) * SECOND,
  h: big(3600) * SECOND,
};
// The most nanoseconds a duration of Go has, and one more.
const DURATION_LIMIT = big("9223372036854775808");

/**
 * Refuses what Go does not read as a duration, in the words of Go: a
 * number with a unit, or several of them, as "1.5s" or "2h45m".
 */
function checkDuration(text: string): void {
  const invalid = () =>
    new InvalidInputError(`time: invalid duration ${goQuote(text)}`);
  const isDigit = (char: string | undefined) =>
    char !== undefined && char >= "0" && char <= "9";

  let rest = text;
  let negative = false;
  if (rest[0] === "-" || rest[0] === "+") {
    negative = rest[0] === "-";
    rest = rest.slice(1);
  }
  if (rest === "0") {
    return;
  }
  if (rest === "") {
    throw invalid();
  }

  let total = big(0);
  while (rest !== "") {
    if (rest[0] !== "." && !isDigit(rest[0])) {
      throw invalid();
    }
    let digits = 0;
    while (isDigit(rest[digits])) {
      digits++;
    }
    let whole = big(digits === 0 ? 0 : rest.slice(0, digits));
    if (whole > DURATION_LIMIT) {
      throw invalid();
    }
    rest = rest.slice(digits);

    let fraction = "";
    if (rest[0] === ".") {
      let count = 0;
      while (isDigit(rest[1 + count])) {
        count++;
      }
      fraction = rest.slice(1, 1 + count);
      rest = rest.slice(1 + count);
    }
    if (digits === 0 && fraction === "") {
      throw invalid();
    }

    let length = 0;
    while (
      length < rest.length &&
      rest[length] !== "." &&
      !isDigit(rest[length])
    ) {
      length++;
    }
    if (length === 0) {
      throw new InvalidInputError(
        `time: missing unit in duration ${goQuote(text)}`
      );
    }
    const name = rest.slice(0, length);
    rest = rest.slice(length);
    const unit = DURATION_UNITS[name];
    if (unit === undefined) {
      throw new InvalidInputError(
        `time: unknown unit ${goQuote(name)} in duration ${goQuote(text)}`
      );
    }

    if (whole > DURATION_LIMIT / unit) {
      throw invalid();
    }
    whole *= unit;
    if (/[1-9]/.test(fraction)) {
      // Go counts with the digits it can hold, which is more than matter.
      const part = Math.floor(
        Number(`0.${fraction.slice(0, 18)}`) * Number(unit)
      );
      whole += big(part);
      if (whole > DURATION_LIMIT) {
        throw invalid();
      }
    }
    total += whole;
    if (total > DURATION_LIMIT) {
      throw invalid();
    }
  }
  if (!negative && total >= DURATION_LIMIT) {
    throw invalid();
  }
}

// A string as Go's time package quotes it in an error.
function goQuote(text: string): string {
  let quoted = '"';
  for (const byte of Buffer.from(text, "utf8")) {
    if (byte >= 0x80 || byte < 0x20) {
      quoted += `\\x${byte.toString(16).padStart(2, "0")}`;
    } else {
      const char = String.fromCharCode(byte);
      quoted += char === '"' || char === "\\" ? `\\${char}` : char;
    }
  }
  return `${quoted}"`;
}

/** Makes the tracer a trace names, for a transaction that is to be run. */
export function createTracer(spec: TracerSpec, run: TracerRun): Tracer {
  switch (spec.name) {
    case "callTracer":
      return createCallTracer(spec, run);
    case "flatCallTracer":
      return createCallTracer({ onlyTopCall: false, withLog: false }, run, {
        includePrecompiles: spec.includePrecompiles,
      });
    case "prestateTracer":
      return createPrestateTracer(spec.diffMode, run);
    case "4byteTracer":
      return createFourByteTracer(run);
    case "noopTracer":
      return { listener: {}, finish: async () => ({}) };
    case "muxTracer": {
      const tracers = spec.tracers.map(([name, one]): [string, Tracer] => [
        name,
        createTracer(one, run),
      ]);
      return {
        listener: combineListeners(
          tracers.map(([, tracer]) => tracer.listener)
        ),
        finish: async (outcome) => {
          const results: any = {};
          for (const [name, tracer] of tracers
            .slice()
            .sort(([a], [b]) => compareText(a, b))) {
            results[name] = await tracer.finish(outcome);
          }
          return results;
        },
      };
    }
  }
}

const EVENTS = ["enterFrame", "exitFrame", "step", "fault", "precompile"];

// One listener that tells several what it is told. It only asks for what
// one of them asks for: the runtime does less for what nobody listens to.
function combineListeners(listeners: any[]): any {
  const combined: any = {};
  for (const event of EVENTS) {
    const handlers = listeners
      .map((listener) => listener[event])
      .filter((handler) => handler !== undefined);
    if (handlers.length > 0) {
      combined[event] = (told: any) => {
        for (const handler of handlers) {
          handler(told);
        }
      };
    }
  }
  return combined;
}

const BALANCE = 0x31;
const EXTCODESIZE = 0x3b;
const EXTCODECOPY = 0x3c;
const EXTCODEHASH = 0x3f;
const SLOAD = 0x54;
const SSTORE = 0x55;
const LOG0 = 0xc0;
const LOG4 = 0xc4;
const CREATE = 0xf0;
const CALL = 0xf1;
const RETURN = 0xf3;
const DELEGATECALL = 0xf4;
const CREATE2 = 0xf5;
const STATICCALL = 0xfa;

const WORD_BYTES = 64;
const WORD_HEX = WORD_BYTES * 2;
const ZERO_WORD = "0".repeat(WORD_HEX);
const ADDRESS_BYTES = 64;
// The precompiles of go-qrl are at the addresses 1 to 7.
const PRECOMPILES = 7;
// No more than this is added to the memory of a run to read out of it.
const MEMORY_PAD_LIMIT = big(1024 * 1024);

// What the runtime says of a call or a creation that go-qrl turns down
// before it enters it: one that is too deep, that sends or endows what its
// sender does not have, that would make a contract where one is, or that
// would change the state from a call that may not.
const NEVER_ENTERED = /^QRL (call\/create depth exceeded|account balance underflow|contract address collision|static execution cannot (create contracts|transfer value))$/;

const REVERTED = "execution reverted";

// The contract a call runs as. That of a call that makes a contract may not
// be known until the call is over.
interface Owner {
  address?: any;
}

function isReverted(message: string): boolean {
  return /execution reverted$/.test(message);
}

function isPrecompile(address: any): boolean {
  const bytes: Uint8Array | undefined = address?.bytes;
  if (bytes === undefined || bytes.length !== ADDRESS_BYTES) {
    return false;
  }
  const last = bytes[ADDRESS_BYTES - 1];
  return (
    last >= 1 &&
    last <= PRECOMPILES &&
    bytes.subarray(0, ADDRESS_BYTES - 1).every((byte) => byte === 0)
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function wordHex(value: any): string {
  return value.toBigInt().toString(16).padStart(WORD_HEX, "0");
}

function wordBytes(value: any): Uint8Array {
  return new Uint8Array(Buffer.from(wordHex(value), "hex"));
}

function messageOf(error: any): string | undefined {
  return error === undefined || error === null
    ? undefined
    : String(error.message);
}

// A part of the memory of a run, with zeros where the memory ends before
// the part does: none, where go-qrl reads none, which takes the place and
// the size as numbers of 64 bits with a sign.
function memoryCopyPadded(
  memory: Uint8Array,
  offset: bigint,
  size: bigint
): Uint8Array | undefined {
  const asInt64 = (value: bigint): bigint =>
    (global as any).BigInt.asIntN(64, value);
  const start = asInt64(offset);
  const length = asInt64(size);
  if (start < big(0) || length < big(0)) {
    return undefined;
  }
  if (start + length - big(memory.length) > MEMORY_PAD_LIMIT) {
    return undefined;
  }
  const copy = new Uint8Array(Number(length));
  const from = Number(start);
  if (from < memory.length) {
    copy.set(
      memory.subarray(from, Math.min(memory.length, from + copy.length))
    );
  }
  return copy;
}

interface CallLog {
  owner: Owner;
  topics: string[];
  data: Uint8Array;
}

interface CallFrame {
  type: "CALL" | "STATICCALL" | "DELEGATECALL" | "CREATE" | "CREATE2";
  from: any;
  /** Not known of a creation until it is over, and never if it fails. */
  to?: any;
  input: Uint8Array;
  gas: bigint;
  gasUsed: bigint;
  /** A static call has none. */
  value?: bigint;
  output?: Uint8Array;
  error?: string;
  revertReason?: string;
  calls: CallFrame[];
  logs: CallLog[];
  owner: Owner;
  /** Whether anything was run in it: go-qrl entered it then. */
  ran: boolean;
  /** go-qrl's words for the step it failed at, if it failed before one. */
  faultError?: string;
  /** How many bytes it last returned, of a creation: its code. */
  returned?: number;
}

function isCreation(frame: CallFrame): boolean {
  return frame.type === "CREATE" || frame.type === "CREATE2";
}

/**
 * The calls of a run, each with the calls it made: what the callTracer of
 * go-qrl answers, and the flatCallTracer with them in one list.
 */
function createCallTracer(
  options: { onlyTopCall: boolean; withLog: boolean },
  run: TracerRun,
  flat?: { includePrecompiles: boolean }
): Tracer {
  const root: CallFrame = {
    type: run.transaction.to === undefined ? "CREATE" : "CALL",
    from: run.sender,
    to: run.transaction.to,
    input: run.transaction.data,
    gas: run.transaction.gasLimit,
    gasUsed: big(0),
    value: run.transaction.value,
    calls: [],
    logs: [],
    owner: { address: run.transaction.to },
    ran: true,
  };
  const stack: CallFrame[] = [root];
  // The log of the last step, which is taken back if the step did not run.
  let last: { pc: number; depth: number; frame: CallFrame } | undefined;

  // The call a step or a failure is of. One that only looks at the first
  // call does not follow the others.
  const frameAt = (depth: number): CallFrame | undefined =>
    options.onlyTopCall
      ? depth === 0
        ? root
        : undefined
      : stack[stack.length - 1];

  const settle = (
    frame: CallFrame,
    output: Uint8Array,
    message: string | undefined
  ) => {
    if (message === undefined) {
      frame.output = output;
      return;
    }
    const reverted = isReverted(message);
    frame.error = reverted
      ? REVERTED
      : frame.faultError ??
        (message === "QRL invalid deployed code" &&
        (frame.returned ?? 0) > MAX_CODE_SIZE
          ? "max code size exceeded"
          : getExecutionFailureMessage(message, output));
    if (isCreation(frame)) {
      frame.to = undefined;
    }
    // go-qrl keeps what a call reverted with, and reads a reason out of it.
    if (!reverted || output.length === 0) {
      return;
    }
    frame.output = output;
    if (output.length >= 4) {
      frame.revertReason = decodeQrlRevertReason(bufferToRpcData(output));
    }
  };

  const listener: any = {
    step: (step: any) => {
      last = undefined;
      const frame = frameAt(step.depth);
      if (frame === undefined) {
        return;
      }
      frame.ran = true;
      const opcode: number = step.opcode;
      if (opcode === RETURN && isCreation(frame) && frame !== root) {
        const items: any[] = step.stack();
        if (items.length >= 2) {
          const size: bigint = items[items.length - 2].toBigInt();
          frame.returned =
            size > big(Number.MAX_SAFE_INTEGER) ? Infinity : Number(size);
        }
        return;
      }
      if (!options.withLog || opcode < LOG0 || opcode > LOG4) {
        return;
      }
      const stackItems: any[] = step.stack();
      const topics = opcode - LOG0;
      if (stackItems.length < 2 + topics) {
        return;
      }
      const at = (index: number) => stackItems[stackItems.length - index];
      const data = memoryCopyPadded(
        step.memory(),
        at(1).toBigInt(),
        at(2).toBigInt()
      );
      if (data === undefined) {
        return;
      }
      const log: CallLog = { owner: frame.owner, topics: [], data };
      for (let index = 0; index < topics; index++) {
        log.topics.push(`0x${wordHex(at(3 + index))}`);
      }
      frame.logs.push(log);
      last = { pc: step.pc, depth: step.depth, frame };
    },

    // go-qrl does not take down a step that fails before it runs, for lack
    // of gas or of stack items: what the step would have logged is not.
    fault: (fault: any) => {
      const frame = frameAt(fault.depth);
      if (frame !== undefined && fault.error !== undefined) {
        frame.faultError = String(fault.error);
        if (
          last !== undefined &&
          last.frame === frame &&
          last.pc === fault.pc &&
          last.depth === fault.depth
        ) {
          frame.logs.pop();
        }
      }
      last = undefined;
    },
  };

  if (!options.onlyTopCall) {
    listener.precompile = () => {
      stack[stack.length - 1].ran = true;
    };

    listener.enterFrame = (entered: any) => {
      last = undefined;
      const parent = stack[stack.length - 1];
      parent.ran = true;
      const kind: string = entered.kind;
      const creates = kind === "create" || kind === "create2";
      stack.push({
        type: kind.toUpperCase() as CallFrame["type"],
        from: entered.from,
        to: creates ? undefined : entered.target,
        input: new Uint8Array(entered.input),
        gas: entered.gasLimit,
        gasUsed: big(0),
        // A call that borrows code runs with the value of its caller, which
        // the runtime gives for it.
        value: kind === "staticcall" ? undefined : entered.value,
        calls: [],
        logs: [],
        owner:
          kind === "delegatecall"
            ? parent.owner
            : { address: creates ? undefined : entered.target },
        ran: false,
      });
    };

    listener.exitFrame = (left: any) => {
      last = undefined;
      if (stack.length < 2) {
        return;
      }
      const frame = stack.pop()!;
      const parent = stack[stack.length - 1];
      const message = messageOf(left.exceptionError);
      if (message !== undefined && !frame.ran && NEVER_ENTERED.test(message)) {
        return;
      }
      frame.gasUsed = left.gasUsed;
      if (isCreation(frame)) {
        frame.to = left.createdAddress;
        frame.owner.address = left.createdAddress;
      }
      settle(frame, new Uint8Array(left.returnValue ?? []), message);
      // The flat list is as that of Parity, which leaves out the calls of
      // precompiles unless it is asked for them.
      if (
        flat !== undefined &&
        !flat.includePrecompiles &&
        (frame.type === "CALL" || frame.type === "STATICCALL") &&
        isPrecompile(frame.to)
      ) {
        return;
      }
      parent.calls.push(frame);
    };
  }

  const finish = async (outcome: TracerOutcome) => {
    root.gasUsed = outcome.gasUsed;
    if (isCreation(root)) {
      root.to = outcome.createdAddress;
      root.owner.address = outcome.createdAddress;
    }
    settle(root, outcome.returnValue, outcome.errorMessage);
    if (options.withLog) {
      clearFailedLogs(root, false);
    }
    return flat === undefined
      ? callFrameOutput(root)
      : flatCallFrames(root, [], run, []);
  };

  return { listener, finish };
}

// What a call that failed logged is not logged, and neither is what the
// calls it made logged.
function clearFailedLogs(frame: CallFrame, parentFailed: boolean) {
  const failed = parentFailed || frame.error !== undefined;
  if (failed) {
    frame.logs = [];
  }
  for (const call of frame.calls) {
    clearFailedLogs(call, failed);
  }
}

function callFrameOutput(frame: CallFrame): any {
  const output: any = {
    from: frame.from.toString(),
    gas: numberToRpcQuantity(frame.gas),
    gasUsed: numberToRpcQuantity(frame.gasUsed),
  };
  if (frame.to !== undefined) {
    output.to = frame.to.toString();
  }
  output.input = bufferToRpcData(frame.input);
  if (frame.output !== undefined && frame.output.length > 0) {
    output.output = bufferToRpcData(frame.output);
  }
  if (frame.error !== undefined) {
    output.error = frame.error;
  }
  if (frame.revertReason !== undefined && frame.revertReason !== "") {
    output.revertReason = frame.revertReason;
  }
  if (frame.calls.length > 0) {
    output.calls = frame.calls.map(callFrameOutput);
  }
  if (frame.logs.length > 0) {
    output.logs = frame.logs.map((log) => ({
      address: log.owner.address?.toString(),
      topics: log.topics,
      data: bufferToRpcData(log.data),
    }));
  }
  if (frame.value !== undefined) {
    output.value = numberToRpcQuantity(frame.value);
  }
  output.type = frame.type;
  return output;
}

// The calls in one list, each before the calls it made and with the way to
// it from the first one: as the traces of Parity are.
function flatCallFrames(
  frame: CallFrame,
  traceAddress: number[],
  run: TracerRun,
  list: any[]
): any[] {
  const creates = isCreation(frame);
  const gas = numberToRpcQuantity(frame.gas);
  const value = numberToRpcQuantity(frame.value ?? big(0));
  const flat: any = {
    action: creates
      ? {
          from: frame.from.toString(),
          gas,
          init: bufferToRpcData(frame.input),
          value,
        }
      : {
          callType: frame.type.toLowerCase(),
          from: frame.from.toString(),
          gas,
          input: bufferToRpcData(frame.input),
          to: frame.to?.toString(),
          value,
        },
    blockHash:
      run.blockHash === undefined ? null : bufferToRpcData(run.blockHash),
    blockNumber: Number(run.blockNumber ?? 0),
  };
  if (frame.error !== undefined) {
    flat.error = frame.error;
  }
  // What a call reverted with may say why. Of another failure there is
  // nothing to say.
  if (frame.error === undefined || frame.error === REVERTED) {
    const gasUsed = numberToRpcQuantity(frame.gasUsed);
    const returned = bufferToRpcData(frame.output ?? new Uint8Array(0));
    if (creates) {
      flat.result = {};
      if (frame.to !== undefined) {
        flat.result.address = frame.to.toString();
      }
      flat.result.code = returned;
      flat.result.gasUsed = gasUsed;
    } else {
      flat.result = { gasUsed, output: returned };
    }
  }
  flat.subtraces = frame.calls.length;
  flat.traceAddress = traceAddress;
  flat.transactionHash =
    run.transactionHash === undefined
      ? null
      : bufferToRpcData(run.transactionHash);
  flat.transactionPosition = run.transactionIndex ?? 0;
  flat.type = creates ? "create" : "call";

  list.push(flat);
  frame.calls.forEach((call, index) =>
    flatCallFrames(call, [...traceAddress, index], run, list)
  );
  return list;
}

/**
 * How many times each function was called: its selector with the size of
 * what it was given, as the 4byteTracer of go-qrl counts them. It counts
 * what the transaction has for its data too, and no call of a precompile.
 */
function createFourByteTracer(run: TracerRun): Tracer {
  const counts = new Map<string, number>();
  const count = (input: Uint8Array) => {
    const id = `${bufferToRpcData(input.subarray(0, 4))}-${input.length - 4}`;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  };
  const data: Uint8Array = run.transaction.data;
  if (data.length >= 4) {
    count(data);
  }

  // The calls that are running, each with what it is counted by: nothing,
  // for one that is not counted.
  const stack: Array<{ input?: Uint8Array; ran: boolean }> = [{ ran: true }];
  const mark = () => {
    stack[stack.length - 1].ran = true;
  };

  const listener = {
    step: mark,
    precompile: mark,
    enterFrame: (entered: any) => {
      mark();
      const input: Uint8Array = entered.input;
      const counted =
        (entered.kind === "call" ||
          entered.kind === "staticcall" ||
          entered.kind === "delegatecall") &&
        input.length >= 4 &&
        !isPrecompile(entered.target);
      stack.push({
        input: counted ? new Uint8Array(input) : undefined,
        ran: false,
      });
    },
    exitFrame: (left: any) => {
      if (stack.length < 2) {
        return;
      }
      const frame = stack.pop()!;
      const message = messageOf(left.exceptionError);
      if (
        frame.input === undefined ||
        (message !== undefined && !frame.ran && NEVER_ENTERED.test(message))
      ) {
        return;
      }
      count(frame.input);
    },
  };

  const finish = async () => {
    const result: any = {};
    for (const id of Array.from(counts.keys()).sort(compareText)) {
      result[id] = counts.get(id);
    }
    return result;
  };

  return { listener, finish };
}

// An account or a slot of its storage that a run looked at.
interface Lookup {
  owner: Owner;
  slot?: string;
  /** Looked at for being made by the run. */
  created?: boolean;
  /** Of a step that did not run after all. */
  dropped?: boolean;
}

interface StateAccount {
  address: any;
  balance?: bigint;
  nonce?: bigint;
  code?: Uint8Array;
  storage: Map<string, string>;
}

/**
 * The state a run looked at, as it was before the transaction: what the
 * prestateTracer of go-qrl answers. With `diffMode` it answers what the
 * transaction changed of it instead, before and after.
 *
 * go-qrl looks an account up the first time the run comes to it, and takes
 * back what the transaction did to its sender and its receiver by then. A
 * run comes to an account before it changes it, so that this is the state
 * before the transaction, which is read here from a copy that is kept of
 * it. What is looked at is found as go-qrl finds it: at the steps that
 * load and store, that ask of an account, that call and that create.
 */
function createPrestateTracer(diffMode: boolean, run: TracerRun): Tracer {
  const before = run.stateManager.shallowCopy();
  const creation = run.transaction.to === undefined;
  const receiver: Owner = {
    address: creation
      ? run.addresses.ofCreate(run.sender, run.transaction.nonce)
      : run.transaction.to,
  };
  const lookups: Lookup[] = [
    { owner: { address: run.sender } },
    { owner: receiver, created: creation },
    { owner: { address: run.coinbase } },
  ];
  // What is read of the state as the run goes: the nonces that say where
  // the contracts it makes are.
  const reads: Array<Promise<void>> = [];
  // The calls that are running, each with the contract it last set out to
  // make, which the call that makes it runs as.
  const frames: Array<{ owner: Owner; making?: Owner }> = [{ owner: receiver }];
  let last: { pc: number; depth: number; lookups: Lookup[] } | undefined;

  const accountOf = (word: any): Owner => ({
    address: run.addresses.fromBytes(wordBytes(word)),
  });

  const listener = {
    step: (step: any) => {
      last = undefined;
      const opcode: number = step.opcode;
      const frame = frames[frames.length - 1];
      const found: Lookup[] = [];
      const items = (): any[] => step.stack();

      if (opcode === SLOAD || opcode === SSTORE) {
        const stack = items();
        if (stack.length >= 1) {
          found.push({
            owner: frame.owner,
            slot: wordHex(stack[stack.length - 1]),
          });
        }
      } else if (
        opcode === EXTCODECOPY ||
        opcode === EXTCODEHASH ||
        opcode === EXTCODESIZE ||
        opcode === BALANCE
      ) {
        const stack = items();
        if (stack.length >= 1) {
          found.push({ owner: accountOf(stack[stack.length - 1]) });
        }
      } else if (
        opcode === DELEGATECALL ||
        opcode === CALL ||
        opcode === STATICCALL
      ) {
        const stack = items();
        if (stack.length >= 5) {
          found.push({ owner: accountOf(stack[stack.length - 2]) });
        }
      } else if (opcode === CREATE) {
        // The contract is made at the nonce its maker has now, which is
        // read as the state is now and known a moment later: before the
        // contract runs anything.
        const made: Owner = {};
        const maker = frame.owner.address;
        if (maker !== undefined) {
          reads.push(
            run.stateManager.getNonce(maker).then((nonce: bigint) => {
              made.address = run.addresses.ofCreate(maker, nonce);
            })
          );
        }
        frame.making = made;
        found.push({ owner: made, created: true });
      } else if (opcode === CREATE2) {
        const stack = items();
        if (stack.length < 4) {
          return;
        }
        const init = memoryCopyPadded(
          step.memory(),
          stack[stack.length - 2].toBigInt(),
          stack[stack.length - 3].toBigInt()
        );
        if (init === undefined) {
          return;
        }
        const made: Owner = {};
        const maker = frame.owner.address;
        if (maker !== undefined) {
          made.address = run.addresses.ofCreate2(
            maker,
            wordBytes(stack[stack.length - 4]),
            new Uint8Array(keccak_512.arrayBuffer(init))
          );
        }
        frame.making = made;
        found.push({ owner: made, created: true });
      } else {
        return;
      }

      lookups.push(...found);
      last = { pc: step.pc, depth: step.depth, lookups: found };
    },

    // go-qrl does not look at anything for a step that fails before it
    // runs, for lack of gas or of stack items.
    fault: (fault: any) => {
      if (
        fault.error !== undefined &&
        last !== undefined &&
        last.pc === fault.pc &&
        last.depth === fault.depth
      ) {
        for (const lookup of last.lookups) {
          lookup.dropped = true;
        }
      }
      last = undefined;
    },

    enterFrame: (entered: any) => {
      last = undefined;
      const parent = frames[frames.length - 1];
      const creates = entered.kind === "create" || entered.kind === "create2";
      const owner: Owner = creates
        ? parent.making ?? {}
        : entered.kind === "delegatecall"
        ? parent.owner
        : { address: entered.target };
      parent.making = undefined;
      frames.push({ owner });
    },

    exitFrame: (left: any) => {
      last = undefined;
      if (frames.length < 2) {
        return;
      }
      const frame = frames.pop()!;
      if (
        frame.owner.address === undefined &&
        left.createdAddress !== undefined
      ) {
        frame.owner.address = left.createdAddress;
      }
    },
  };

  const read = async (state: any, account: StateAccount, slot: string) =>
    Buffer.from(
      await state.getStorage(account.address, Buffer.from(slot, "hex"))
    )
      .toString("hex")
      .padStart(WORD_HEX, "0");

  // go-qrl has an account that was not there as one with nothing.
  const exists = (account: StateAccount) =>
    account.nonce! > big(0) ||
    account.code!.length > 0 ||
    account.storage.size > 0 ||
    account.balance! !== big(0);

  const finish = async () => {
    await Promise.all(reads);

    const pre = new Map<string, StateAccount>();
    const created = new Set<string>();
    for (const lookup of lookups) {
      const address = lookup.owner.address;
      if (lookup.dropped === true || address === undefined) {
        continue;
      }
      const key: string = address.toString();
      let account = pre.get(key);
      if (account === undefined) {
        account = {
          address,
          balance: await before.getBalance(address),
          nonce: await before.getNonce(address),
          code: await before.getCode(address),
          storage: new Map(),
        };
        pre.set(key, account);
      }
      if (lookup.slot !== undefined && !account.storage.has(lookup.slot)) {
        account.storage.set(
          lookup.slot,
          await read(before, account, lookup.slot)
        );
      }
      if (lookup.created === true) {
        created.add(key);
      }
    }

    if (!diffMode) {
      // The contract the transaction makes was not there before, unless
      // something was at its address already.
      if (creation && receiver.address !== undefined) {
        const key: string = receiver.address.toString();
        const made = pre.get(key);
        if (made !== undefined && !exists(made)) {
          pre.delete(key);
        }
      }
      return stateOutput(pre);
    }

    const after = run.stateManager;
    const post = new Map<string, StateAccount>();
    for (const [key, account] of Array.from(pre.entries())) {
      const address = account.address;
      const changed: StateAccount = { address, storage: new Map() };
      let modified = false;

      const balance: bigint = await after.getBalance(address);
      if (balance !== account.balance) {
        modified = true;
        changed.balance = balance;
      }
      const nonce: bigint = await after.getNonce(address);
      if (nonce !== account.nonce) {
        modified = true;
        changed.nonce = nonce;
      }
      const code: Uint8Array = await after.getCode(address);
      if (!Buffer.from(code).equals(Buffer.from(account.code!))) {
        modified = true;
        changed.code = code;
      }

      for (const [slot, value] of Array.from(account.storage.entries())) {
        // A slot that had nothing is not of the state before, and one that
        // was not changed is of neither.
        if (value === ZERO_WORD) {
          account.storage.delete(slot);
        }
        const now = await read(after, account, slot);
        if (now === value) {
          account.storage.delete(slot);
        } else {
          modified = true;
          if (now !== ZERO_WORD) {
            changed.storage.set(slot, now);
          }
        }
      }

      if (modified) {
        post.set(key, changed);
      } else {
        pre.delete(key);
      }
    }
    // A contract the transaction made was not there before, unless
    // something was at its address already.
    for (const key of created) {
      const account = pre.get(key);
      if (account !== undefined && !exists(account)) {
        pre.delete(key);
      }
    }
    return { post: stateOutput(post), pre: stateOutput(pre) };
  };

  return { listener, finish };
}

// Accounts as go-qrl writes them: in the order of their addresses, each
// with what it has, and its slots in their order.
function stateOutput(accounts: Map<string, StateAccount>): any {
  const output: any = {};
  for (const key of Array.from(accounts.keys()).sort(compareText)) {
    const account = accounts.get(key)!;
    const one: any = {};
    if (account.balance !== undefined) {
      one.balance = numberToRpcQuantity(account.balance);
    }
    if (account.code !== undefined && account.code.length > 0) {
      one.code = bufferToRpcData(account.code);
    }
    if (account.nonce !== undefined && account.nonce !== big(0)) {
      one.nonce = Number(account.nonce);
    }
    if (account.storage.size > 0) {
      one.storage = {};
      for (const slot of Array.from(account.storage.keys()).sort(compareText)) {
        one.storage[`0x${slot}`] = `0x${account.storage.get(slot)}`;
      }
    }
    output[key] = one;
  }
  return output;
}
