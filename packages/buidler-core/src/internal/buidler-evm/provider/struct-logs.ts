/**
 * The steps of a run, as the struct logger of go-qrl takes them down. They
 * are made from what the QRL runtime tells of a run while it goes: each
 * instruction before it is done, and each call as it is entered and left.
 *
 * go-qrl says of each step what its instruction costs, which for one that
 * calls is the gas it hands over and for one that makes a contract is not
 * the gas the making takes; what the contract has loaded and stored so far,
 * at each step that loads or stores; the gas that is to be given back; and
 * what the last call returned, if that is asked for. Of the step a call
 * fails at it says what the instruction would have cost, and why it failed
 * if it did so before it ran.
 */

export interface StructLogConfig {
  disableStack?: boolean;
  enableMemory?: boolean;
  disableStorage?: boolean;
  enableReturnData?: boolean;
  /**
   * No more steps than this are kept, as go-qrl: none or 0 is no limit,
   * and below 0 no step is kept at all.
   */
  limit?: number;
}

export interface StructLog {
  pc: number;
  opcode: number;
  /** Counted from 0: the run a transaction starts is at 0. */
  depth: number;
  gas: number;
  gasCost: number;
  /** go-qrl's words for why the call failed at this step, if it has any. */
  error?: string;
  stack?: Array<bigint>;
  returnData?: Uint8Array;
  memory?: Uint8Array;
  /** Slot and value, each 64 bytes in hex, in the order of the slots. */
  storage?: Array<[string, string]>;
  refund: number;
}

export interface StructLogSource {
  /** The account the transaction calls: none if it makes a contract. */
  to?: any;
  /** What an account has in a slot of its storage as it is asked. */
  readStorage: (address: any, slot: Uint8Array) => Promise<Uint8Array>;
}

const STOP = 0x00;
const SLOAD = 0x54;
const SSTORE = 0x55;
const RETURN = 0xf3;
const REVERT = 0xfd;
const INVALID = 0xfe;

const WORD_BYTES = 64;
const WORD_HEX = WORD_BYTES * 2;
const ZERO = "0".repeat(WORD_HEX);

// What go-qrl gives back for a slot that is stored to: the rules of
// EIP-2200 as EIP-3529 left them.
const REFUND_CLEARED = 4800;
const REFUND_SET_AGAIN = 19900;
const REFUND_RESET_AGAIN = 2800;
// With no more gas than this left, no store is done.
const STORE_SENTRY_GAS = 2300;

// What memory costs, by the words of 64 bytes it has.
const MEMORY_GAS = 3;
const MEMORY_QUAD_DIVISOR = 512;

/** A value of 64 bytes in hex. One that is read from the state comes late. */
interface Cell {
  hex: string;
}

interface Account {
  /** Where its storage is read. None yet for a contract that is being made. */
  address?: any;
  /** The slots go-qrl keeps of it: each one a step loaded or stored. */
  seen: Map<string, Cell>;
  /** What each slot had when the transaction began, as far as it matters. */
  original: Map<string, Cell>;
  /** The storage of a contract that is being made: it had none before. */
  held: Map<string, Cell>;
  /** Made by this transaction, so that nothing was in its storage before. */
  made: boolean;
}

interface Frame {
  account: Account;
  creates: boolean;
  gasLimit: number;
  /** The step that entered it, if that step was kept. */
  opener?: number;
  /** Its last step that was kept, as long as no step of it came after. */
  awaiting?: number;
  returnData: Uint8Array;
  /** Takes back what it stored in a contract that is being made. */
  undo: Array<() => void>;
}

interface Kept {
  pc: number;
  opcode: number;
  depth: number;
  gas: number;
  /** How many of the events that move the refund came before it. */
  mark: number;
  /** What it costs by itself: of an instruction that ends its call. */
  ownCost?: number;
  /** What the runtime says of it, if its call failed at it. */
  fault?: { gasCost: number; error?: string };
  stack?: Array<bigint>;
  returnData?: Uint8Array;
  memory?: Uint8Array;
  storage?: Array<[string, Cell]>;
}

type RefundEvent =
  | { kind: "enter" }
  | { kind: "leave"; failed: boolean }
  | { kind: "store"; original: Cell; current: Cell; value: string };

export function createStructLogCollector(
  config: StructLogConfig,
  source: StructLogSource
) {
  const keepStack = config.disableStack !== true;
  const keepMemory = config.enableMemory === true;
  const keepStorage = config.disableStorage !== true;
  const keepReturnData = config.enableReturnData === true;
  const limit =
    config.limit === undefined || config.limit === 0
      ? undefined
      : Math.max(config.limit, 0);

  const kept: Kept[] = [];
  // The gas that was left at the step after each one, in the same call.
  const gasAfter = new Map<number, number>();
  // What the call a step entered changes of its cost.
  const gasOfCall = new Map<number, number>();
  const events: RefundEvent[] = [];
  const reads: Array<Promise<void>> = [];
  const accounts = new Map<string, Account>();

  const newAccount = (address?: any): Account => ({
    address,
    seen: new Map(),
    original: new Map(),
    held: new Map(),
    made: address === undefined,
  });
  const accountOf = (address: any): Account => {
    const key = Buffer.from(address.bytes).toString("hex");
    let account = accounts.get(key);
    if (account === undefined) {
      account = newAccount(address);
      accounts.set(key, account);
    }
    return account;
  };
  const newFrame = (account: Account, creates: boolean, gasLimit: number) => ({
    account,
    creates,
    gasLimit,
    returnData: new Uint8Array(0),
    undo: [],
  });

  const frames: Frame[] = [
    newFrame(
      source.to !== undefined ? accountOf(source.to) : newAccount(),
      source.to === undefined,
      0
    ),
  ];
  const isFull = () => limit !== undefined && kept.length >= limit;

  // What a slot has as the step is taken: read from the state, or from
  // what a contract that is being made has stored so far.
  const currentOf = (account: Account, slot: string): Cell => {
    if (account.address === undefined) {
      return account.held.get(slot) ?? { hex: ZERO };
    }
    const cell: Cell = { hex: ZERO };
    reads.push(
      source
        .readStorage(account.address, Buffer.from(slot, "hex"))
        .then((value) => {
          cell.hex = Buffer.from(value).toString("hex").padStart(WORD_HEX, "0");
        })
    );
    return cell;
  };

  const seenOf = (account: Account): Array<[string, Cell]> =>
    Array.from(account.seen.entries());

  const load = (frame: Frame, step: Kept, stack: any[]) => {
    if (!keepStorage || stack.length < 1) {
      return;
    }
    const slot = wordHex(stack[stack.length - 1]);
    frame.account.seen.set(slot, currentOf(frame.account, slot));
    step.storage = seenOf(frame.account);
  };

  const store = (frame: Frame, step: Kept, stack: any[]) => {
    if (stack.length < 2) {
      return;
    }
    const account = frame.account;
    const slot = wordHex(stack[stack.length - 1]);
    const value = wordHex(stack[stack.length - 2]);
    if (keepStorage) {
      account.seen.set(slot, { hex: value });
      step.storage = seenOf(account);
    }

    const current = currentOf(account, slot);
    let original = account.original.get(slot);
    if (original === undefined) {
      original = account.made ? { hex: ZERO } : current;
      account.original.set(slot, original);
    }
    // go-qrl counts what a store gives back before it takes the step down,
    // so that the step has it already: unless too little gas is left for
    // a store to be counted at all.
    if (step.gas > STORE_SENTRY_GAS) {
      events.push({ kind: "store", original, current, value });
      step.mark = events.length;
    }

    if (account.address === undefined) {
      const before = account.held.get(slot);
      account.held.set(slot, { hex: value });
      frame.undo.push(() => {
        if (before === undefined) {
          account.held.delete(slot);
        } else {
          account.held.set(slot, before);
        }
      });
    }
  };

  const listener = {
    step: (step: any) => {
      const frame = frames[frames.length - 1];
      const gas = Number(step.gasLeft);
      if (frame.awaiting !== undefined) {
        gasAfter.set(frame.awaiting, gas);
        frame.awaiting = undefined;
      }
      if (isFull()) {
        return;
      }

      const opcode: number = step.opcode;
      const one: Kept = {
        pc: step.pc,
        opcode,
        depth: step.depth,
        gas,
        mark: events.length,
      };
      const readsStack =
        opcode === SLOAD ||
        opcode === SSTORE ||
        opcode === RETURN ||
        opcode === REVERT;
      const stack: any[] | undefined =
        keepStack || readsStack ? step.stack() : undefined;
      if (keepStack && stack !== undefined) {
        one.stack = stack.map((value) => value.toBigInt());
      }
      const memory: Uint8Array | undefined =
        keepMemory || opcode === RETURN || opcode === REVERT
          ? step.memory()
          : undefined;
      if (keepMemory) {
        one.memory = memory;
      }
      if (keepReturnData && frame.returnData.length > 0) {
        one.returnData = frame.returnData;
      }

      if (stack !== undefined) {
        if (opcode === SLOAD) {
          load(frame, one, stack);
        } else if (opcode === SSTORE) {
          store(frame, one, stack);
        } else if (readsStack && stack.length >= 2 && memory !== undefined) {
          one.ownCost = memoryCost(
            stack[stack.length - 1].toBigInt(),
            stack[stack.length - 2].toBigInt(),
            memory.length
          );
        }
      }

      frame.awaiting = kept.length;
      kept.push(one);
    },

    // The runtime tells of the step a call fails at, after that step and
    // before the call is left. A runtime that does not is one from before
    // it did: then the step has no more than all the gas that was left.
    fault: (fault: any) => {
      const frame = frames[frames.length - 1];
      // A step the limit left out is not there to say it of.
      if (frame.awaiting === undefined) {
        return;
      }
      const one = kept[frame.awaiting];
      if (one.pc !== fault.pc || one.depth !== fault.depth) {
        return;
      }
      one.fault = { gasCost: Number(fault.gasCost) };
      if (fault.error !== undefined) {
        one.fault.error = String(fault.error);
      }
    },

    enterFrame: (entered: any) => {
      const parent = frames[frames.length - 1];
      const creates = entered.kind === "create" || entered.kind === "create2";
      const account = creates
        ? newAccount()
        : entered.kind === "delegatecall" || entered.target === undefined
        ? parent.account
        : accountOf(entered.target);
      const frame: Frame = newFrame(account, creates, Number(entered.gasLimit));
      frame.opener = parent.awaiting;
      frames.push(frame);
      if (!isFull()) {
        events.push({ kind: "enter" });
      }
    },

    exitFrame: (left: any) => {
      if (frames.length < 2) {
        return;
      }
      const frame = frames.pop()!;
      const parent = frames[frames.length - 1];
      const failed = left.exceptionError !== undefined;
      const used = Number(left.gasUsed);

      // An instruction that calls costs the gas it hands over, of which
      // the caller has back what is left of it. One that makes a contract
      // does not cost the gas the making takes.
      if (frame.opener !== undefined) {
        gasOfCall.set(
          frame.opener,
          frame.creates ? -used : frame.gasLimit - used
        );
      }

      // go-qrl keeps what a call returned or reverted with, and of a
      // contract that is made only what its making reverted with.
      const returned: Uint8Array = left.returnValue ?? new Uint8Array(0);
      parent.returnData =
        frame.creates && !(failed && isRevert(left.exceptionError))
          ? new Uint8Array(0)
          : new Uint8Array(returned);

      if (failed) {
        for (let i = frame.undo.length - 1; i >= 0; i--) {
          frame.undo[i]();
        }
      } else {
        parent.undo.push(...frame.undo);
        if (frame.creates && left.createdAddress !== undefined) {
          adopt(frame.account, left.createdAddress);
        }
      }
      if (!isFull()) {
        events.push({ kind: "leave", failed });
      }
    },
  };

  // A contract that is made has an address from there on: what was seen of
  // it while it was made is what is seen of that account.
  function adopt(account: Account, address: any) {
    const key = Buffer.from(address.bytes).toString("hex");
    const known = accounts.get(key);
    if (known !== undefined) {
      account.seen.forEach((cell, slot) => known.seen.set(slot, cell));
      known.made = true;
      known.original.clear();
      return;
    }
    account.address = address;
    account.original.clear();
    accounts.set(key, account);
  }

  async function finish(): Promise<StructLog[]> {
    await Promise.all(reads);

    // The refund as it stood before each event, and after the last.
    const refunds: number[] = [0];
    const entered: number[] = [];
    let refund = 0;
    for (const event of events) {
      if (event.kind === "enter") {
        entered.push(refund);
      } else if (event.kind === "leave") {
        const before = entered.pop();
        if (event.failed && before !== undefined) {
          refund = before;
        }
      } else {
        refund += refundOf(event.original.hex, event.current.hex, event.value);
      }
      refunds.push(refund);
    }

    return kept.map((one, index) => {
      const log: StructLog = {
        pc: one.pc,
        opcode: one.opcode,
        depth: one.depth,
        gas: one.gas,
        gasCost: costOf(one, index),
        refund: refunds[one.mark],
      };
      if (one.fault !== undefined && one.fault.error !== undefined) {
        log.error = one.fault.error;
      }
      if (one.stack !== undefined) {
        log.stack = one.stack;
      }
      if (one.returnData !== undefined) {
        log.returnData = one.returnData;
      }
      if (one.memory !== undefined) {
        log.memory = one.memory;
      }
      if (one.storage !== undefined) {
        log.storage = one.storage
          .map(([slot, cell]): [string, string] => [slot, cell.hex])
          .sort(([a], [b]) => a.localeCompare(b));
      }
      return log;
    });
  }

  function costOf(one: Kept, index: number): number {
    if (one.fault !== undefined) {
      return one.fault.gasCost;
    }
    if (one.opcode === STOP || one.opcode === INVALID) {
      return 0;
    }
    if (one.ownCost !== undefined) {
      return one.ownCost;
    }
    const after = gasAfter.get(index);
    if (after === undefined) {
      // The call failed at this step, and the runtime did not say what
      // the instruction would have cost: all the gas that was left went.
      return one.gas;
    }
    return one.gas - after + (gasOfCall.get(index) ?? 0);
  }

  return { listener, finish };
}

function wordHex(value: any): string {
  return value.toBigInt().toString(16).padStart(WORD_HEX, "0");
}

function isRevert(error: any): boolean {
  return /execution reverted$/.test(String(error?.message));
}

function refundOf(original: string, current: string, value: string): number {
  if (current === value) {
    return 0;
  }
  if (original === current) {
    return original !== ZERO && value === ZERO ? REFUND_CLEARED : 0;
  }
  let refund = 0;
  if (original !== ZERO) {
    if (current === ZERO) {
      refund -= REFUND_CLEARED;
    } else if (value === ZERO) {
      refund += REFUND_CLEARED;
    }
  }
  if (original === value) {
    refund += original === ZERO ? REFUND_SET_AGAIN : REFUND_RESET_AGAIN;
  }
  return refund;
}

// What RETURN and REVERT cost: the memory they make, if they make any.
function memoryCost(offset: bigint, size: bigint, memoryBytes: number): number {
  if (size.toString() === "0") {
    return 0;
  }
  const end = ((offset + size) as any).toString(16) as string;
  // More than go-qrl counts: it gives up before it has a cost.
  if (end.length > 9) {
    return 0;
  }
  const feeOf = (count: number) =>
    count * MEMORY_GAS + Math.floor((count * count) / MEMORY_QUAD_DIVISOR);
  const words = Math.ceil(parseInt(end, 16) / WORD_BYTES);
  const before = Math.ceil(memoryBytes / WORD_BYTES);
  return words > before ? feeOf(words) - feeOf(before) : 0;
}
