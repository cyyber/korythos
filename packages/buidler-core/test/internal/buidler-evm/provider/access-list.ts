import { assert } from "chai";

import {
  AccessListTracer,
  AccessTuple,
} from "../../../../src/internal/buidler-evm/provider/access-list";

const SLOAD = 0x54;
const SSTORE = 0x55;
const BALANCE = 0x31;
const EXTCODESIZE = 0x3b;
const EXTCODECOPY = 0x3c;
const EXTCODEHASH = 0x3f;
const CALL = 0xf1;
const DELEGATECALL = 0xf4;
const STATICCALL = 0xfa;
const ADD = 0x01;

// A 64-byte word or address of one byte repeated, or of a small number.
const filled = (byte: number): Uint8Array => new Uint8Array(64).fill(byte);
const small = (value: number): Uint8Array => {
  const bytes = new Uint8Array(64);
  bytes[63] = value;
  return bytes;
};
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

const SENDER = filled(0xa1);
const RECEIVER = filled(0xb2);
const OTHER = filled(0xc3);
const THIRD = filled(0xd4);
const PRECOMPILES = [1, 2, 3, 4, 5, 6, 7, 8].map(small);
const newTracer = (given: AccessTuple[] = []) =>
  new AccessListTracer(given, SENDER, RECEIVER, PRECOMPILES);

// A step of the interpreter: the top of its stack is the last word.
const step = (opcode: number, ...stack: Uint8Array[]) => ({
  opcode,
  stack: () => stack.map((word) => ({ toBytes64: () => word })),
});
const address = (bytes: Uint8Array) => ({ toBytes: () => bytes });

// What a tracer collected, as text: an address and its slots a line.
const collected = (tracer: AccessListTracer): string[] =>
  tracer
    .accessList()
    .map(
      (tuple: AccessTuple) =>
        `${hex(tuple.address).slice(0, 2)}:${tuple.storageKeys
          .map((key) => hex(key).slice(-2))
          .join(",")}`
    );

describe("QRL access list tracer", function () {
  it("lists the storage a run touches under the contract that holds it", function () {
    const tracer = newTracer();
    const { listener } = tracer;

    // The receiver reads and writes its own storage: it is listed with it.
    listener.step(step(SLOAD, small(9), small(1)));
    listener.step(step(SSTORE, small(7), small(2)));
    listener.step(step(SLOAD, small(1)));
    // What is not storage or another account is nothing.
    listener.step(step(ADD, OTHER, OTHER));
    assert.deepEqual(collected(tracer), ["b2:01,02"]);

    // A call runs on the storage of its target.
    listener.step(
      step(
        CALL,
        small(0),
        small(0),
        small(0),
        small(0),
        small(0),
        OTHER,
        small(5)
      )
    );
    listener.enterFrame({ kind: "call", target: address(OTHER) });
    listener.step(step(SLOAD, small(3)));
    // A delegate call runs on the storage of the frame that calls it.
    listener.step(
      step(
        DELEGATECALL,
        small(0),
        small(0),
        small(0),
        small(0),
        THIRD,
        small(5)
      )
    );
    listener.enterFrame({ kind: "delegatecall", target: address(THIRD) });
    listener.step(step(SSTORE, small(0), small(4)));
    listener.exitFrame({});
    listener.exitFrame({});
    // Back in the receiver.
    listener.step(step(SLOAD, small(5)));

    assert.deepEqual(collected(tracer), ["b2:01,02,05", "c3:03,04", "d4:"]);
  });

  it("lists the accounts a run asks about or calls, but for the warm ones", function () {
    const tracer = newTracer();
    const { listener } = tracer;
    const call = (opcode: number, target: Uint8Array) =>
      step(opcode, small(0), small(0), small(0), small(0), target, small(5));

    listener.step(step(BALANCE, OTHER));
    listener.step(step(EXTCODESIZE, THIRD));
    listener.step(step(EXTCODEHASH, OTHER));
    listener.step(
      step(EXTCODECOPY, small(0), small(0), small(0), filled(0xe5))
    );
    listener.step(call(STATICCALL, filled(0xf6)));
    assert.deepEqual(collected(tracer), ["c3:", "d4:", "e5:", "f6:"]);

    // The sender, the receiver and the precompiles are warm as it is.
    listener.step(step(BALANCE, SENDER));
    listener.step(step(EXTCODESIZE, RECEIVER));
    listener.step(call(CALL, small(1)));
    listener.step(call(STATICCALL, small(7)));
    listener.step(call(STATICCALL, small(8)));
    assert.lengthOf(collected(tracer), 4);
    listener.step(call(CALL, small(9)));
    assert.deepEqual(collected(tracer).slice(4), ["00:"]);

    // An opcode that has not the stack it needs touches nothing.
    const short = newTracer();
    short.listener.step(step(SLOAD));
    short.listener.step(step(BALANCE));
    short.listener.step(step(CALL, small(0), small(0), OTHER, small(5)));
    assert.deepEqual(collected(short), []);
  });

  it("lists the storage of a contract that is created once its address is known", function () {
    const tracer = newTracer();
    const { listener } = tracer;

    listener.enterFrame({ kind: "create" });
    listener.step(step(SSTORE, small(0), small(1)));
    // What it calls has its own storage, known at once.
    listener.enterFrame({ kind: "call", target: address(THIRD) });
    listener.step(step(SLOAD, small(6)));
    listener.exitFrame({});
    listener.step(step(SLOAD, small(2)));
    assert.deepEqual(collected(tracer), ["d4:06"]);
    listener.exitFrame({ createdAddress: address(OTHER) });
    assert.deepEqual(collected(tracer), ["d4:06", "c3:01,02"]);

    // One whose address never comes to be known is not listed.
    listener.enterFrame({ kind: "create2" });
    listener.step(step(SSTORE, small(0), small(9)));
    listener.exitFrame({});
    assert.deepEqual(collected(tracer), ["d4:06", "c3:01,02"]);
  });

  it("starts from the access list it is given, without the warm accounts", function () {
    const given: AccessTuple[] = [
      { address: OTHER, storageKeys: [small(1), small(2)] },
      { address: SENDER, storageKeys: [small(3)] },
      { address: RECEIVER, storageKeys: [small(4)] },
      { address: small(2), storageKeys: [] },
      { address: small(8), storageKeys: [] },
      { address: THIRD, storageKeys: [] },
    ];
    const tracer = newTracer(given);
    assert.deepEqual(collected(tracer), ["c3:01,02", "d4:"]);

    // The same accounts and slots are the same list, in any order.
    const other = newTracer();
    assert.isFalse(tracer.equals(other));
    assert.isFalse(other.equals(tracer));
    other.listener.step(step(BALANCE, THIRD));
    other.listener.enterFrame({ kind: "call", target: address(OTHER) });
    other.listener.step(step(SLOAD, small(2)));
    assert.isFalse(tracer.equals(other));
    other.listener.step(step(SLOAD, small(1)));
    assert.isTrue(tracer.equals(other));
    assert.isTrue(other.equals(tracer));
    other.listener.step(step(SLOAD, small(5)));
    assert.isFalse(tracer.equals(other));
  });
});
