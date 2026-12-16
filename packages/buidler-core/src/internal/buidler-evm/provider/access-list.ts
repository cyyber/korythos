// The opcodes that reach for storage or for another account.
const BALANCE = 0x31;
const EXTCODESIZE = 0x3b;
const EXTCODECOPY = 0x3c;
const EXTCODEHASH = 0x3f;
const SLOAD = 0x54;
const SSTORE = 0x55;
const CALL = 0xf1;
const DELEGATECALL = 0xf4;
const STATICCALL = 0xfa;

// The precompiles of go-qrl, at the addresses 1 to 7: they are warm for any
// transaction, so no access list names them.
const PRECOMPILES = 7;
const ADDRESS_BYTES = 64;

export interface AccessTuple {
  address: Uint8Array;
  storageKeys: Uint8Array[];
}

// The contract whose storage a frame reads and writes. That of a frame that
// creates a contract is not known until the frame is over.
interface StorageOwner {
  address?: string;
  slots: string[];
}

const toKey = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const fromKey = (key: string) => new Uint8Array(Buffer.from(key, "hex"));

/**
 * Collects the access list of a run, as the tracer of go-qrl does: the
 * storage slots the run reads and writes, each under the contract that
 * holds it, and the accounts it asks the balance or the code of, or calls.
 *
 * The sender, the receiver and the precompiles are not listed for being
 * touched, since a transaction has them warm from the start. The receiver
 * is listed with the slots of its own that it touches.
 */
export class AccessListTracer {
  public readonly listener: {
    enterFrame: (frame: any) => void;
    exitFrame: (frame: any) => void;
    step: (step: any) => void;
  };

  private readonly _list: Map<string, Set<string>> = new Map();
  private readonly _excluded: Set<string> = new Set();

  /**
   * @param given The access list the run is given: what it names is listed
   *  whether the run touches it or not.
   * @param sender The sender of the transaction.
   * @param receiver Its receiver, or the contract it creates.
   */
  constructor(given: AccessTuple[], sender: Uint8Array, receiver: Uint8Array) {
    this._excluded.add(toKey(sender));
    this._excluded.add(toKey(receiver));
    for (let precompile = 1; precompile <= PRECOMPILES; precompile++) {
      const address = new Uint8Array(ADDRESS_BYTES);
      address[ADDRESS_BYTES - 1] = precompile;
      this._excluded.add(toKey(address));
    }

    for (const tuple of given) {
      const address = toKey(tuple.address);
      if (this._excluded.has(address)) {
        continue;
      }
      this._addAddress(address);
      for (const slot of tuple.storageKeys) {
        this._addSlot(address, toKey(slot));
      }
    }

    // The frames that are running, the innermost last.
    const frames: StorageOwner[] = [{ address: toKey(receiver), slots: [] }];
    const current = () => frames[frames.length - 1];

    this.listener = {
      enterFrame: (frame: any) => {
        if (frame.kind === "delegatecall") {
          // It runs on the storage of the frame that calls it.
          frames.push(current());
        } else if (frame.kind === "call" || frame.kind === "staticcall") {
          frames.push({ address: toKey(frame.target.toBytes()), slots: [] });
        } else {
          frames.push({ slots: [] });
        }
      },
      exitFrame: (frame: any) => {
        const owner = frames.pop();
        if (
          owner !== undefined &&
          owner.address === undefined &&
          frame.createdAddress !== undefined
        ) {
          owner.address = toKey(frame.createdAddress.toBytes());
          for (const slot of owner.slots) {
            this._addSlot(owner.address, slot);
          }
        }
      },
      step: (step: any) => {
        const opcode: number = step.opcode;
        if (opcode === SLOAD || opcode === SSTORE) {
          const stack = step.stack();
          if (stack.length >= 1) {
            const slot = toKey(stack[stack.length - 1].toBytes64());
            const owner = current();
            if (owner.address === undefined) {
              owner.slots.push(slot);
            } else {
              this._addSlot(owner.address, slot);
            }
          }
        } else if (
          opcode === BALANCE ||
          opcode === EXTCODESIZE ||
          opcode === EXTCODECOPY ||
          opcode === EXTCODEHASH
        ) {
          const stack = step.stack();
          if (stack.length >= 1) {
            this._touch(toKey(stack[stack.length - 1].toBytes64()));
          }
        } else if (
          opcode === CALL ||
          opcode === DELEGATECALL ||
          opcode === STATICCALL
        ) {
          const stack = step.stack();
          if (stack.length >= 5) {
            this._touch(toKey(stack[stack.length - 2].toBytes64()));
          }
        }
      },
    };
  }

  /** What was collected, in the order it was first touched. */
  public accessList(): AccessTuple[] {
    return Array.from(this._list.entries()).map(([address, slots]) => ({
      address: fromKey(address),
      storageKeys: Array.from(slots).map(fromKey),
    }));
  }

  /** Whether another tracer collected the same accounts and slots. */
  public equals(other: AccessListTracer): boolean {
    if (this._list.size !== other._list.size) {
      return false;
    }
    for (const [address, slots] of this._list) {
      const otherSlots = other._list.get(address);
      if (otherSlots === undefined || otherSlots.size !== slots.size) {
        return false;
      }
      for (const slot of slots) {
        if (!otherSlots.has(slot)) {
          return false;
        }
      }
    }
    return true;
  }

  private _touch(address: string): void {
    if (!this._excluded.has(address)) {
      this._addAddress(address);
    }
  }

  private _addAddress(address: string): Set<string> {
    let slots = this._list.get(address);
    if (slots === undefined) {
      slots = new Set();
      this._list.set(address, slots);
    }
    return slots;
  }

  private _addSlot(address: string, slot: string): void {
    this._addAddress(address).add(slot);
  }
}
