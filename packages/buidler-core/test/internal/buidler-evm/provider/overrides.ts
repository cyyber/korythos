import { assert } from "chai";
import path from "path";

import {
  parseBlockOverrides,
  parseStateOverrides,
} from "../../../../src/internal/buidler-evm/provider/overrides";
import { KorythosQrvmProvider } from "../../../../src/internal/buidler-evm/provider/provider";
import { toQrlChecksumAddress } from "../../../../src/internal/qrl/address";

const SENDER = `Q${"01".repeat(64)}`;
const RECEIVER = `Q${"02".repeat(64)}`;
// Accounts the chain knows nothing of.
const X = `Q${"0b".repeat(64)}`;
const Y = `Q${"0c".repeat(64)}`;
const RICH_BALANCE = "1000000000000000000000000";
const PACKAGE_ROOT = path.join(__dirname, "..", "..", "..", "..");
const QRLJS_MONOREPO_PATH =
  process.env.QRLJS_MONOREPO_PATH ??
  path.join(PACKAGE_ROOT, "..", "..", "..", "..", "qrljs-monorepo");

const word = (value: number) => `0x${value.toString(16).padStart(128, "0")}`;
// Code that answers with one word: what the instructions before leave on
// the stack.
const answers = (body: string) => `0x${body}5f5260405ff3`;
const CODE = {
  fortyTwo: answers("602a"),
  balance: answers("47"),
  slot1: answers("600154"),
  slot2: answers("600254"),
  number: answers("43"),
  time: answers("42"),
  gasLimit: answers("45"),
  coinbase: answers("41"),
  random: answers("44"),
  baseFee: answers("48"),
  gasPrice: answers("3a"),
  // What the account that calls holds.
  balanceOfCaller: answers("3331"),
  // Makes a contract and answers with its address.
  creates: answers("5f5f5ff0"),
  // Stores 0x2a in slot 1.
  stores: "0x602a60015500",
};
// The same code, as what makes a contract of it.
const makes = (runtime: string) => {
  const length = ((runtime.length - 2) / 2).toString(16).padStart(2, "0");
  return `0x60${length}600a5f3960${length}5ff3${runtime.slice(2)}`;
};

// What was read of a request, in a form that is safe to compare: a number
// as its digits, and bytes as their hex.
function shown(value: any): any {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value instanceof Uint8Array) {
    return `0x${Buffer.from(value).toString("hex")}`;
  }
  if (Array.isArray(value)) {
    return value.map(shown);
  }
  if (typeof value === "object" && value !== null) {
    const fields: Record<string, any> = {};
    for (const name of Object.keys(value)) {
      fields[name] = shown(value[name]);
    }
    return fields;
  }
  return value;
}

async function createChain() {
  const provider = new KorythosQrvmProvider({
    chainId: 1337,
    qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
    accounts: [{ address: SENDER, balance: RICH_BALANCE }],
  });
  const ask = (method: string, ...params: any[]) =>
    provider.send(method, params);
  const send = async (request: Record<string, any>) =>
    ask(
      "qrl_getTransactionReceipt",
      await ask("qrl_sendTransaction", {
        from: SENDER,
        gas: "0xf4240",
        ...request,
      })
    );
  // A contract with 0x2a in slot 1.
  const storer: string = (await send({ data: makes(CODE.stores) }))
    .contractAddress;
  await send({ to: storer });
  const call = (request: Record<string, any>, ...rest: any[]) =>
    ask("qrl_call", request, "latest", ...rest);
  return { ask, call, storer };
}

async function messageOf(run: () => Promise<any>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return `${(error as any).code} ${(error as any).message}`;
  }
  assert.fail("the request should have been refused");
  return "";
}

describe("What a call is told to find in place of the state and the block", function () {
  const address = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
  const call = { argument: 2 };
  const trace = (field: string) => ({
    argument: 2,
    struct: "TraceCallConfig",
    path: [field],
  });
  const refusal = (parse: () => any): string => {
    try {
      parse();
    } catch (error) {
      assert.equal((error as any).code, -32602);
      return (error as any).message;
    }
    assert.fail("it should have been refused");
    return "";
  };

  it("reads state overrides as go-qrl reads them", function () {
    assert.isUndefined(parseStateOverrides(undefined, call, address));
    assert.isUndefined(parseStateOverrides(null, call, address));
    assert.deepEqual(parseStateOverrides({}, call, address), []);
    const read = (raw: unknown) =>
      shown(parseStateOverrides(raw, call, address));

    const slot = word(1);
    const value = word(7);
    assert.deepEqual(
      read({
        [X]: {
          nonce: "0x5",
          code: "0x602a",
          balance: "0x1234",
          state: { [slot]: value },
          other: 1,
        },
        // Nothing of it, or nothing that is not null, changes nothing.
        [Y]: null,
        [RECEIVER]: { code: null, balance: null, stateDiff: null },
        // Names are read whatever their case, and so is hex.
        [SENDER]: { CODE: "0X60AB", Balance: "0XAB", statediff: {} },
      }),
      [
        {
          address: "0b".repeat(64),
          nonce: "5",
          code: "0x602a",
          balance: "4660",
          state: [[slot, value]],
        },
        { address: "0c".repeat(64) },
        { address: "02".repeat(64) },
        {
          address: "01".repeat(64),
          code: "0x60ab",
          balance: "171",
          stateDiff: [],
        },
      ]
    );
    // An empty string is no bytes, and the number 0.
    assert.deepEqual(read({ [X]: { code: "", balance: "", nonce: "" } }), [
      { address: "0b".repeat(64), code: "0x", balance: "0", nonce: "0" },
    ]);
  });

  it("refuses state overrides in the words of go-qrl", function () {
    const of = (raw: unknown, where: any = call) =>
      refusal(() => parseStateOverrides(raw, where, address));
    const into = (what: string, type: string) =>
      `invalid argument 2: json: cannot unmarshal ${what} into Go ${type}`;
    const field = (name: string, type: string) =>
      `struct field OverrideAccount.${name} of type ${type}`;

    // What a go-qrl node answered, for each.
    const refused: Array<[unknown, string]> = [
      [[], into("array", "value of type qrlapi.StateOverride")],
      ["0x", into("string", "value of type qrlapi.StateOverride")],
      [5, into("number", "value of type qrlapi.StateOverride")],
      [true, into("bool", "value of type qrlapi.StateOverride")],
      [{ [X]: "0x" }, into("string", "value of type qrlapi.OverrideAccount")],
      [{ [X]: 5 }, into("number", "value of type qrlapi.OverrideAccount")],
      [{ [X]: [] }, into("array", "value of type qrlapi.OverrideAccount")],
      [{ [X]: true }, into("bool", "value of type qrlapi.OverrideAccount")],
      [
        { [`0x${"0b".repeat(64)}`]: {} },
        into("hex string without Q prefix", "value of type common.Address"),
      ],
      [
        { [`q${"0b".repeat(64)}`]: {} },
        into("hex string without Q prefix", "value of type common.Address"),
      ],
      [
        { [`Q${"0b".repeat(20)}`]: {} },
        "invalid argument 2: hex string has length 40, want 128 for common.Address",
      ],
      [
        { "": {} },
        "invalid argument 2: hex string has length 0, want 128 for common.Address",
      ],
      [
        { [`Q${"0b".repeat(63)}0`]: {} },
        into("hex string of odd length", "value of type common.Address"),
      ],
      [
        { [`Qzz${"0b".repeat(63)}`]: {} },
        into("invalid hex string", "value of type common.Address"),
      ],
      [
        { [X]: { code: "602a" } },
        into("hex string without 0x prefix", field("code", "hexutil.Bytes")),
      ],
      [
        { [X]: { code: "0x602" } },
        into("hex string of odd length", field("code", "hexutil.Bytes")),
      ],
      [
        { [X]: { code: "0x60zz" } },
        into("invalid hex string", field("code", "hexutil.Bytes")),
      ],
      [
        { [X]: { code: 5 } },
        into("non-string", field("code", "hexutil.Bytes")),
      ],
      [
        { [X]: { balance: "100" } },
        into("hex string without 0x prefix", field("balance", "*hexutil.Big")),
      ],
      [
        { [X]: { balance: 100 } },
        into("non-string", field("balance", "*hexutil.Big")),
      ],
      [
        { [X]: { balance: "0x01" } },
        into(
          "hex number with leading zero digits",
          field("balance", "*hexutil.Big")
        ),
      ],
      [
        { [X]: { balance: "0x" } },
        into('hex string "0x"', field("balance", "*hexutil.Big")),
      ],
      [
        { [X]: { balance: "0xzz" } },
        into("invalid hex string", field("balance", "*hexutil.Big")),
      ],
      [
        { [X]: { balance: `0x1${"00".repeat(32)}` } },
        into("hex number > 256 bits", field("balance", "*hexutil.Big")),
      ],
      [
        { [X]: { nonce: "5" } },
        into("hex string without 0x prefix", field("nonce", "hexutil.Uint64")),
      ],
      [
        { [X]: { nonce: 5 } },
        into("non-string", field("nonce", "hexutil.Uint64")),
      ],
      [
        { [X]: { nonce: `0x1${"00".repeat(8)}` } },
        into("hex number > 64 bits", field("nonce", "hexutil.Uint64")),
      ],
      [
        { [X]: { nonce: "0x05" } },
        into(
          "hex number with leading zero digits",
          field("nonce", "hexutil.Uint64")
        ),
      ],
      [
        { [X]: { state: [] } },
        into(
          "array",
          field("state", "map[common.Hash512]common.StorageValue64")
        ),
      ],
      [
        { [X]: { stateDiff: 5 } },
        into(
          "number",
          field("stateDiff", "map[common.Hash512]common.StorageValue64")
        ),
      ],
      [
        { [X]: { stateDiff: { [`0x${"00".repeat(31)}01`]: word(7) } } },
        "invalid argument 2: hex string has length 64, want 128 for common.Hash512",
      ],
      [
        { [X]: { stateDiff: { [word(1).slice(2)]: word(7) } } },
        into(
          "hex string without 0x prefix",
          field("stateDiff", "common.Hash512")
        ),
      ],
      [
        { [X]: { stateDiff: { [word(1)]: `0x${"00".repeat(31)}07` } } },
        "invalid argument 2: hex string has length 64, want 128 for common.StorageValue64",
      ],
      [
        { [X]: { stateDiff: { [word(1)]: "0x7" } } },
        into(
          "hex string of odd length",
          field("stateDiff", "common.StorageValue64")
        ),
      ],
      [
        { [X]: { stateDiff: { [word(1)]: 7 } } },
        into("non-string", field("stateDiff", "common.StorageValue64")),
      ],
    ];
    for (const [raw, message] of refused) {
      assert.equal(of(raw), message, JSON.stringify(raw));
    }

    // In the options of a traced call, go-qrl names the fields that lead
    // to what it cannot read.
    const traced = (raw: unknown) => of(raw, trace("StateOverrides"));
    assert.equal(
      traced([]),
      into(
        "array",
        "struct field TraceCallConfig.StateOverrides of type qrlapi.StateOverride"
      )
    );
    assert.equal(
      traced({ [X]: "0x" }),
      into(
        "string",
        "struct field TraceCallConfig.StateOverrides of type qrlapi.OverrideAccount"
      )
    );
    assert.equal(
      traced({ [`0x${"0b".repeat(64)}`]: {} }),
      into(
        "hex string without Q prefix",
        "struct field TraceCallConfig.StateOverrides of type common.Address"
      )
    );
    assert.equal(
      traced({ [X]: { code: "602a" } }),
      into(
        "hex string without 0x prefix",
        "struct field OverrideAccount.StateOverrides.code of type hexutil.Bytes"
      )
    );
    assert.equal(
      traced({ [X]: { stateDiff: { [word(1)]: "0x7" } } }),
      into(
        "hex string of odd length",
        "struct field OverrideAccount.StateOverrides.stateDiff of type common.StorageValue64"
      )
    );
  });

  it("reads block overrides as go-qrl reads them, and refuses them in its words", function () {
    const block = { argument: 3 };
    assert.isUndefined(parseBlockOverrides(undefined, block, address));
    assert.isUndefined(parseBlockOverrides(null, block, address));
    assert.isUndefined(parseBlockOverrides({}, block, address));
    // `baseFeePerGas` is not the name of the base fee.
    assert.isUndefined(
      parseBlockOverrides({ baseFeePerGas: "0x64", other: 1 }, block, address)
    );
    assert.deepEqual(
      shown(
        parseBlockOverrides(
          {
            number: "0x65",
            Time: "0x66",
            GASLIMIT: "0x67",
            coinbase: Y,
            random: word(78),
            baseFee: "0x68",
          },
          block,
          address
        )
      ),
      {
        number: "101",
        time: "102",
        gasLimit: "103",
        coinbase: "0c".repeat(64),
        random: word(78),
        baseFee: "104",
      }
    );

    const of = (raw: unknown, where: any = block) =>
      refusal(() => parseBlockOverrides(raw, where, address));
    const into = (argument: number, what: string, type: string) =>
      `invalid argument ${argument}: json: cannot unmarshal ${what} into Go ${type}`;
    const field = (name: string, type: string) =>
      `struct field BlockOverrides.${name} of type ${type}`;
    assert.equal(
      of([]),
      into(3, "array", "value of type qrlapi.BlockOverrides")
    );
    assert.equal(
      of("0x"),
      into(3, "string", "value of type qrlapi.BlockOverrides")
    );
    assert.equal(
      of({ number: "100" }),
      into(3, "hex string without 0x prefix", field("Number", "*hexutil.Big"))
    );
    assert.equal(
      of({ number: 100 }),
      into(3, "non-string", field("Number", "*hexutil.Big"))
    );
    assert.equal(
      of({ number: "0x064" }),
      into(
        3,
        "hex number with leading zero digits",
        field("Number", "*hexutil.Big")
      )
    );
    assert.equal(
      of({ time: `0x1${"00".repeat(8)}` }),
      into(3, "hex number > 64 bits", field("Time", "hexutil.Uint64"))
    );
    assert.equal(
      of({ coinbase: `0x${"0c".repeat(64)}` }),
      into(
        3,
        "hex string without Q prefix",
        field("Coinbase", "common.Address")
      )
    );
    assert.equal(
      of({ random: `0x${"00".repeat(31)}4d` }),
      "invalid argument 3: hex string has length 64, want 128 for common.Hash512"
    );
    assert.equal(
      of({ baseFee: `0x1${"00".repeat(64)}` }),
      into(3, "hex number > 256 bits", field("BaseFee", "*hexutil.Big"))
    );

    // In the options of a traced call.
    const traced = (raw: unknown) => of(raw, trace("BlockOverrides"));
    assert.equal(
      traced([]),
      into(
        2,
        "array",
        "struct field TraceCallConfig.BlockOverrides of type qrlapi.BlockOverrides"
      )
    );
    assert.equal(
      traced({ number: "100" }),
      into(
        2,
        "hex string without 0x prefix",
        "struct field BlockOverrides.BlockOverrides.Number of type *hexutil.Big"
      )
    );
    assert.equal(
      traced({ time: 5 }),
      into(
        2,
        "non-string",
        "struct field BlockOverrides.BlockOverrides.Time of type hexutil.Uint64"
      )
    );
  });
});

describe("Korythos QRVM provider, calls on other state and in another block", function () {
  this.timeout(60000);

  it("runs a call on the state it is told of, as go-qrl does", async function () {
    const { ask, call, storer } = await createChain();

    // Code where there is none, and what it holds.
    assert.equal(await call({ to: X }), "0x");
    assert.equal(
      await call({ to: X }, { [X]: { code: CODE.fortyTwo } }),
      word(0x2a)
    );
    assert.equal(
      await call({ to: X }, { [X]: { code: CODE.balance, balance: "0x1234" } }),
      word(0x1234)
    );
    assert.equal(
      await call({ to: X }, { [X]: { code: CODE.fortyTwo }, [Y]: {} }),
      word(0x2a)
    );
    assert.equal(
      await call({ to: storer }, { [storer]: { code: "0x" } }),
      "0x"
    );

    // What the sender holds.
    const poor =
      "-32000 err: insufficient funds for gas * price + value: address " +
      `${toQrlChecksumAddress(X)} have 0 want 1 (supplied gas 50000000)`;
    assert.equal(
      await messageOf(() => call({ from: X, to: RECEIVER, value: "0x1" })),
      poor
    );
    assert.equal(
      await call(
        { from: X, to: RECEIVER, value: "0x1" },
        { [X]: { balance: "0xde0b6b3a7640000" } }
      ),
      "0x"
    );
    assert.equal(
      await messageOf(() =>
        call(
          { from: SENDER, to: RECEIVER, value: "0x1" },
          { [SENDER]: { balance: "0x0" } }
        )
      ),
      poor.replace(toQrlChecksumAddress(X), toQrlChecksumAddress(SENDER))
    );

    // `state` is all the storage of the account, `stateDiff` changes slots.
    const reads = (code: string, storage: Record<string, any>) =>
      call({ to: storer }, { [storer]: { code, ...storage } });
    const seven = { [word(2)]: word(7) };
    assert.equal(await reads(CODE.slot1, {}), word(0x2a));
    assert.equal(await reads(CODE.slot1, { state: seven }), word(0));
    assert.equal(await reads(CODE.slot2, { state: seven }), word(7));
    assert.equal(await reads(CODE.slot1, { state: {} }), word(0));
    assert.equal(await reads(CODE.slot1, { stateDiff: seven }), word(0x2a));
    assert.equal(await reads(CODE.slot2, { stateDiff: seven }), word(7));
    assert.equal(await reads(CODE.slot1, { stateDiff: {} }), word(0x2a));
    assert.equal(
      await reads(CODE.slot1, { stateDiff: { [word(1)]: word(9) } }),
      word(9)
    );
    assert.equal(
      await messageOf(() => reads(CODE.slot1, { state: {}, stateDiff: {} })),
      `-32000 account ${toQrlChecksumAddress(
        storer
      )} has both 'state' and 'stateDiff'`
    );

    // The nonce of an account that makes a contract tells where it makes
    // it: the addresses are those a go-qrl node answered with.
    const made = (nonce?: string) =>
      call({ to: X }, { [X]: { code: CODE.creates, nonce } });
    assert.equal(
      await made(),
      "0x37cfe1b54e08ca93f9ca66cbea38ea1724b636e7830115eff5281fb35b1ebdaf79d90db3ccb7539ba8a0a4d6cb539cfb16754a4a8a934eff5b61a41892155f1d"
    );
    assert.equal(await made("0x0"), await made());
    assert.equal(
      await made("0x5"),
      "0x4673f0c503d9d55687f445d05506f969ae9bcd9a99e39e75f6b7eb21a08c001877c3dcf75d8c673d794cce180f2842df919d7d812eaf887b53f9fa023e32faeb"
    );

    // Whatever block the call names, or none: null names none.
    const head = await ask("qrl_getBlockByNumber", "latest", false);
    const overrides = { [X]: { code: CODE.fortyTwo } };
    for (const block of ["pending", "earliest", null, head.hash]) {
      assert.equal(
        await ask("qrl_call", { to: X }, block, overrides),
        word(42)
      );
    }
    assert.equal(await ask("qrl_call", { to: storer }, null), "0x");

    // Nothing of it is kept.
    assert.equal(await call({ to: X }), "0x");
    assert.equal(await ask("qrl_getCode", X, "latest"), "0x");
    assert.equal(await ask("qrl_getBalance", X, "latest"), "0x0");
    assert.equal(await ask("qrl_getStorageAt", storer, "0x1"), word(0x2a));
    assert.equal(await ask("qrl_getStorageAt", storer, "0x2"), word(0));

    // What is not read is refused as go-qrl refuses it.
    assert.equal(
      await messageOf(() => call({ to: X }, [])),
      "-32602 invalid argument 2: json: cannot unmarshal array into Go value of type qrlapi.StateOverride"
    );
    assert.equal(
      await messageOf(() => call({ to: X }, { number: "0x64" })),
      "-32602 invalid argument 2: json: cannot unmarshal hex string without Q prefix into Go value of type common.Address"
    );
    assert.equal(
      await messageOf(() => call({ to: X }, {}, {}, {})),
      "-32602 too many arguments, want at most 4"
    );
  });

  it("runs a call in the block it is told of, as go-qrl does", async function () {
    const { ask, call } = await createChain();
    const head = await ask("qrl_getBlockByNumber", "latest", false);
    const reads = (code: string, block?: any) =>
      call({ to: X }, { [X]: { code } }, block);
    const quantity = (value: string) => word(parseInt(value, 16));

    assert.equal(await reads(CODE.number), quantity(head.number));
    assert.equal(await reads(CODE.number, null), quantity(head.number));
    assert.equal(await reads(CODE.number, { number: "0x64" }), word(0x64));
    assert.equal(await reads(CODE.number, { Number: "0x64" }), word(0x64));
    assert.equal(await reads(CODE.time, { time: "0x64" }), word(0x64));
    assert.equal(await reads(CODE.gasLimit, { gasLimit: "0x64" }), word(0x64));
    assert.equal(await reads(CODE.gasLimit, { gasLimit: "0x0" }), word(0));
    assert.equal(
      await reads(CODE.coinbase, { coinbase: Y }),
      `0x${"0c".repeat(64)}`
    );
    assert.equal(await reads(CODE.random, { random: word(77) }), word(77));
    assert.equal(await reads(CODE.baseFee, { baseFee: "0x64" }), word(0x64));
    assert.equal(
      await reads(CODE.baseFee, { baseFeePerGas: "0x64" }),
      `0x${head.baseFeePerGas.slice(2).padStart(128, "0")}`
    );
    const all = {
      number: "0x65",
      time: "0x66",
      gasLimit: "0x67",
      coinbase: Y,
      random: word(78),
      baseFee: "0x68",
    };
    assert.equal(await reads(CODE.number, all), word(0x65));
    assert.equal(await reads(CODE.time, all), word(0x66));
    assert.equal(await reads(CODE.random, all), word(78));
    // Without other state.
    assert.equal(await call({ to: X }, null, { number: "0x64" }), "0x");

    // What the gas costs comes of the base fee the call is told of: the
    // tip over it, and no more than the fee cap. The answers are those of
    // a go-qrl node.
    const fees = { maxFeePerGas: "0x174876e8000", maxPriorityFeePerGas: "0x5" };
    const priced = (request: Record<string, any>, baseFee: string = "0x64") =>
      call(
        { from: SENDER, to: X, ...request },
        { [X]: { code: CODE.gasPrice } },
        { baseFee }
      );
    assert.equal(await priced(fees), word(0x69));
    assert.equal(await priced({ maxFeePerGas: fees.maxFeePerGas }), word(0x64));
    assert.equal(await priced({}), word(0));
    assert.equal(
      await priced({ maxFeePerGas: "0x100", maxPriorityFeePerGas: "0x5" }),
      word(0x69)
    );
    assert.equal(
      await priced({ maxFeePerGas: "0x64", maxPriorityFeePerGas: "0x5" }),
      word(0x64)
    );
    assert.equal(
      await priced(
        { maxFeePerGas: "0x64", maxPriorityFeePerGas: "0x5" },
        "0x0"
      ),
      word(5)
    );
    assert.equal(await priced({}, "0x0"), word(0));
    const tipAboveCap = (tip: number, cap: number) =>
      "-32000 err: max priority fee per gas higher than max fee per gas: " +
      `address ${toQrlChecksumAddress(
        SENDER
      )}, maxPriorityFeePerGas: ${tip}, maxFeePerGas: ${cap} (supplied gas 50000000)`;
    assert.equal(
      await messageOf(() => priced({ maxPriorityFeePerGas: "0x5" })),
      tipAboveCap(5, 0)
    );
    assert.equal(
      await messageOf(() =>
        priced({ maxFeePerGas: "0x70", maxPriorityFeePerGas: "0x71" })
      ),
      tipAboveCap(113, 112)
    );
    // And so does what the sender has paid for its gas when the call runs.
    const big = (value: any): bigint => (global as any).BigInt(value);
    const held = big(await ask("qrl_getBalance", SENDER, "latest"));
    const spent = async (request: Record<string, any>) =>
      (
        held -
        big(
          await call(
            { from: SENDER, to: X, gas: "0x186a0", ...request },
            { [X]: { code: CODE.balanceOfCaller } },
            { baseFee: "0x64" }
          )
        )
      ).toString();
    assert.equal(await spent(fees), "10500000");
    assert.equal(await spent({ maxFeePerGas: fees.maxFeePerGas }), "10000000");
    assert.equal(await spent({}), "0");

    // A fee is held against the base fee the call is told of.
    const fee = (maxFeePerGas: string) =>
      call(
        { from: SENDER, to: X, maxFeePerGas },
        { [X]: { code: CODE.baseFee } },
        { baseFee: "0x64" }
      );
    assert.equal(await fee("0x100"), word(0x64));
    assert.equal(
      await messageOf(() => fee("0x10")),
      "-32000 err: max fee per gas less than block base fee: address " +
        `${toQrlChecksumAddress(
          SENDER
        )}, maxFeePerGas: 16 baseFee: 100 (supplied gas 50000000)`
    );

    assert.equal(
      await messageOf(() => reads(CODE.number, [])),
      "-32602 invalid argument 3: json: cannot unmarshal array into Go value of type qrlapi.BlockOverrides"
    );
    assert.equal(
      await messageOf(() => reads(CODE.number, { number: "100" })),
      "-32602 invalid argument 3: json: cannot unmarshal hex string without 0x prefix into Go struct field BlockOverrides.Number of type *hexutil.Big"
    );
  });

  it("estimates on the state it is told of, as go-qrl does", async function () {
    const { ask, storer } = await createChain();
    const estimate = (request: Record<string, any>, ...rest: any[]) =>
      ask("qrl_estimateGas", request, "latest", ...rest);
    const funds = { balance: "0xde0b6b3a7640000" };

    assert.equal(await estimate({ to: X }), "0x5208");
    // What it takes to store in a slot that was empty.
    assert.equal(
      await estimate({ to: X }, { [X]: { code: CODE.stores } }),
      "0xa862"
    );
    for (const block of ["pending", null]) {
      assert.equal(
        await ask("qrl_estimateGas", { to: X }, block, {
          [X]: { code: CODE.stores },
        }),
        "0xa862"
      );
    }

    // Where a run needs more gas than it uses, the least it runs with, to
    // the unit: what a go-qrl node answered for each.
    const callsY = `0x5f5f5f5f5f9f${"0c".repeat(64)}5af1604c57fe5b00`;
    const clears = "0x5f60015500";
    assert.equal(await estimate({ to: storer }), "0x5b0b");
    assert.equal(
      await estimate({ to: storer }, { [storer]: { code: clears } }),
      "0x6595"
    );
    const called = { [X]: { code: callsY }, [Y]: { code: CODE.stores } };
    assert.equal(await estimate({ to: X }, called), "0xb3f7");
    assert.equal(await estimate({ to: X, gas: "0x186a0" }, called), "0xb3f7");
    assert.equal(
      await messageOf(() => estimate({ to: X, gas: "0x7530" }, called)),
      "-32000 invalid opcode: INVALID"
    );
    assert.equal(
      await estimate(
        { to: X },
        {
          [X]: { code: callsY },
          [Y]: { code: clears, stateDiff: { [word(1)]: word(5) } },
        }
      ),
      "0x701b"
    );

    // What the sender holds, and so how much gas it can pay for.
    const transfer = { from: X, to: RECEIVER, value: "0x1" };
    assert.equal(
      await messageOf(() => estimate(transfer)),
      "-32000 err: insufficient funds for gas * price + value: address " +
        `${toQrlChecksumAddress(X)} have 0 want 1 (supplied gas 20000000)`
    );
    assert.equal(await estimate(transfer, { [X]: funds }), "0x5208");
    const atAFee = { ...transfer, maxFeePerGas: "0x174876e8000" };
    assert.equal(await estimate(atAFee, { [X]: funds }), "0x5208");
    assert.equal(
      await messageOf(() =>
        estimate(atAFee, { [X]: { balance: "0x9184e72a000" } })
      ),
      "-32000 gas required exceeds allowance (6)"
    );

    assert.equal(
      await messageOf(() =>
        estimate({ to: X }, { [X]: { state: {}, stateDiff: {} } })
      ),
      `-32000 account ${toQrlChecksumAddress(
        X
      )} has both 'state' and 'stateDiff'`
    );
    assert.equal(
      await messageOf(() => estimate({ to: X }, [])),
      "-32602 invalid argument 2: json: cannot unmarshal array into Go value of type qrlapi.StateOverride"
    );
    // An estimation is not told of another block.
    assert.equal(
      await messageOf(() => estimate({ to: X }, {}, { number: "0x64" })),
      "-32602 too many arguments, want at most 3"
    );
  });

  it("takes the parameters of a call as go-qrl takes them", async function () {
    const { ask, storer } = await createChain();
    const refused = (method: string, ...params: any[]) =>
      messageOf(() => ask(method, ...params));
    const notACall = (kind: string) =>
      `-32602 invalid argument 0: json: cannot unmarshal ${kind} into Go value of type qrlapi.TransactionArgs`;
    const noBlock = (argument: number) =>
      `-32602 invalid argument ${argument}: must specify either BlockHash or BlockNumber`;

    // A null where the call is names a call of nothing: it makes a
    // contract of no code.
    assert.equal(await ask("qrl_call", null, "latest"), "0x");
    assert.equal(await ask("qrl_estimateGas", null, "latest"), "0xcf08");
    assert.equal((await ask("debug_traceCall", null, "latest")).gas, 53000);
    assert.equal(
      await refused("qrl_createAccessList", null),
      "-32000 contract creation without any data provided"
    );
    for (const method of [
      "qrl_call",
      "qrl_estimateGas",
      "qrl_createAccessList",
      "debug_traceCall",
    ]) {
      assert.equal(
        await refused(method),
        "-32602 missing value for required argument 0"
      );
      assert.equal(await refused(method, "0x", "latest"), notACall("string"));
      assert.equal(await refused(method, [], "latest"), notACall("array"));
      assert.equal(await refused(method, 5, "latest"), notACall("number"));
    }

    // A null where the block is names none, where go-qrl lets a request
    // name none, and is refused where it does not.
    assert.equal(await ask("qrl_call", { to: storer }, null), "0x");
    assert.equal(await ask("qrl_estimateGas", { to: storer }, null), "0x5b0b");
    assert.equal(
      (await ask("qrl_createAccessList", { from: SENDER, to: storer }, null))
        .accessList.length,
      1
    );
    // A trace that names no block is of the latest one, with what comes
    // after the block or with nothing after it.
    assert.equal((await ask("debug_traceCall", { to: X })).gas, 21000);
    assert.equal((await ask("debug_traceCall", { to: X }, null)).gas, 21000);
    assert.equal(
      (await ask("debug_traceCall", { to: X }, null, null)).gas,
      21000
    );
    assert.equal((await ask("debug_traceCall", null, null)).gas, 53000);
    assert.equal(
      (
        await ask("debug_traceCall", { to: X }, null, {
          stateOverrides: { [X]: { code: CODE.number } },
          blockOverrides: { number: "0x64" },
        })
      ).returnValue,
      word(0x64)
    );
    assert.equal(await refused("debug_traceCall", { to: X }, {}), noBlock(1));
    // What reads the state of a block reads that of the latest one when it
    // names none.
    const balance = await ask("qrl_getBalance", SENDER, "latest");
    const code = await ask("qrl_getCode", storer, "latest");
    const nonce = await ask("qrl_getTransactionCount", SENDER, "latest");
    const slot = await ask("qrl_getStorageAt", storer, "0x1", "latest");
    const proof = await ask("qrl_getProof", storer, ["0x1"], "latest");
    assert.notEqual(balance, await ask("qrl_getBalance", SENDER, "earliest"));
    assert.equal(code, CODE.stores);
    assert.equal(nonce, "0x2");
    assert.equal(slot, word(0x2a));
    assert.equal(proof.storageProof[0].value, "0x2a");
    for (const block of [[], [null]]) {
      assert.equal(await ask("qrl_getBalance", SENDER, ...block), balance);
      assert.equal(await ask("qrl_getCode", storer, ...block), code);
      assert.equal(
        await ask("qrl_getTransactionCount", SENDER, ...block),
        nonce
      );
      assert.equal(
        await ask("qrl_getStorageAt", storer, "0x1", ...block),
        slot
      );
      assert.deepEqual(
        await ask("qrl_getProof", storer, ["0x1"], ...block),
        proof
      );
      assert.deepEqual(await ask("qrl_getProof", storer, null, ...block), {
        ...proof,
        storageProof: [],
      });
    }
    assert.equal(await refused("qrl_getBalance", X, {}), noBlock(1));
    assert.equal(await refused("qrl_getStorageAt", X, "0x0", {}), noBlock(2));
    assert.equal(await refused("qrl_getProof", X, [], {}), noBlock(2));
    assert.equal(
      await refused("qrl_getProof", X),
      "-32602 missing value for required argument 1"
    );
    assert.equal(await refused("qrl_getBlockReceipts", null), noBlock(0));

    // More parameters than a method takes, and fewer.
    const tooMany = (most: number) =>
      `-32602 too many arguments, want at most ${most}`;
    assert.equal(
      await refused("qrl_createAccessList", { to: X }, "latest", {}),
      tooMany(2)
    );
    assert.equal(
      await refused("debug_traceCall", { to: X }, "latest", {}, {}),
      tooMany(3)
    );
    assert.equal(await refused("qrl_getBalance", X, "latest", {}), tooMany(2));
    assert.equal(
      await refused("qrl_getStorageAt", X, "0x0", "latest", {}),
      tooMany(3)
    );
    assert.equal(await refused("qrl_blockNumber", "0x1"), tooMany(0));
    assert.equal(
      await refused("qrl_getBlockReceipts"),
      "-32602 missing value for required argument 0"
    );
    assert.equal(
      await refused("qrl_getStorageAt", X),
      "-32602 missing value for required argument 1"
    );

    // The options of a trace that are no object.
    const hash = `0x${"00".repeat(64)}`;
    const notOptions = (argument: number, kind: string, type: string) =>
      `-32602 invalid argument ${argument}: json: cannot unmarshal ${kind} into Go value of type tracers.${type}`;
    assert.equal(
      await refused("debug_traceCall", { to: X }, "latest", "0x"),
      notOptions(2, "string", "TraceCallConfig")
    );
    assert.equal(
      await refused("debug_traceCall", { to: X }, "latest", []),
      notOptions(2, "array", "TraceCallConfig")
    );
    assert.equal(
      (await ask("debug_traceCall", { to: X }, "latest", null)).gas,
      21000
    );
    for (const [method, first] of [
      ["debug_traceTransaction", hash],
      ["debug_traceBlockByNumber", "latest"],
      ["debug_traceBlockByHash", hash],
      ["debug_traceBlock", "0x00"],
      ["debug_intermediateRoots", hash],
    ]) {
      assert.equal(
        await refused(method, first, "0x"),
        notOptions(1, "string", "TraceConfig")
      );
      assert.equal(
        await refused(method, first, []),
        notOptions(1, "array", "TraceConfig")
      );
    }
  });

  it("traces a call on the state and in the block it is told of, as go-qrl does", async function () {
    const { ask, storer } = await createChain();
    const trace = (request: Record<string, any>, config: any) =>
      ask("debug_traceCall", request, "latest", config);
    const ops = (traced: any) =>
      traced.structLogs.map((log: any) => log.op).join(" ");

    const plain = await trace({ to: X }, {});
    assert.deepEqual(
      [plain.gas, plain.failed, plain.returnValue, ops(plain)],
      [21000, false, "0x", ""]
    );
    const coded = await trace(
      { to: X },
      { stateOverrides: { [X]: { code: CODE.fortyTwo } } }
    );
    assert.deepEqual(
      [coded.gas, coded.failed, coded.returnValue, ops(coded)],
      [21016, false, word(0x2a), "PUSH1 PUSH0 MSTORE PUSH1 PUSH0 RETURN"]
    );

    // The storage a step has read is the storage the call was told of.
    const slotOf = (value: number) => ({
      [word(1).slice(2)]: word(value).slice(2),
    });
    const loaded = async (storage: Record<string, any>) => {
      const traced = await trace(
        { to: storer },
        { stateOverrides: { [storer]: { code: CODE.slot1, ...storage } } }
      );
      assert.equal(traced.gas, 23116);
      return [
        traced.returnValue,
        traced.structLogs.find((log: any) => log.op === "SLOAD").storage,
      ];
    };
    assert.deepEqual(await loaded({}), [word(0x2a), slotOf(0x2a)]);
    assert.deepEqual(await loaded({ stateDiff: { [word(1)]: word(9) } }), [
      word(9),
      slotOf(9),
    ]);
    assert.deepEqual(await loaded({ state: { [word(2)]: word(7) } }), [
      word(0),
      slotOf(0),
    ]);

    // What the gas costs comes of the base fee the call is told of, as in
    // a call that is not traced.
    const priced = await trace(
      {
        from: SENDER,
        to: X,
        maxFeePerGas: "0x174876e8000",
        maxPriorityFeePerGas: "0x5",
      },
      {
        stateOverrides: { [X]: { code: CODE.gasPrice } },
        blockOverrides: { baseFee: "0x64" },
      }
    );
    assert.equal(priced.returnValue, word(0x69));

    // The block, with the other options of a trace, and names in capitals.
    const numbered = await trace(
      { to: X },
      {
        disableStack: true,
        StateOverrides: { [X]: { code: CODE.number } },
        BLOCKOVERRIDES: { NUMBER: "0x64" },
      }
    );
    assert.equal(numbered.returnValue, word(0x64));
    assert.isTrue(
      numbered.structLogs.every((log: any) => log.stack === undefined)
    );
    // The name of the state overrides of a traced call ends with an s.
    assert.equal(
      (
        await trace(
          { to: X },
          { stateOverride: { [X]: { code: CODE.fortyTwo } } }
        )
      ).returnValue,
      "0x"
    );

    // What the sender holds, and the base fee.
    const transfer = { from: X, to: RECEIVER, value: "0x1" };
    assert.equal(
      await messageOf(() => trace(transfer, {})),
      "-32000 tracing failed: insufficient funds for gas * price + value: " +
        `address ${toQrlChecksumAddress(X)} have 0 want 1`
    );
    assert.equal(
      (
        await trace(transfer, {
          stateOverrides: { [X]: { balance: "0xde0b6b3a7640000" } },
        })
      ).gas,
      21000
    );
    assert.equal(
      await messageOf(() =>
        trace(
          { from: SENDER, to: X, maxFeePerGas: "0x10" },
          { blockOverrides: { baseFee: "0x64" } }
        )
      ),
      "-32000 tracing failed: max fee per gas less than block base fee: " +
        `address ${toQrlChecksumAddress(SENDER)}, maxFeePerGas: 16 baseFee: 100`
    );

    assert.equal(
      await messageOf(() =>
        trace(
          { to: X },
          { stateOverrides: { [X]: { state: {}, stateDiff: {} } } }
        )
      ),
      `-32000 account ${toQrlChecksumAddress(
        X
      )} has both 'state' and 'stateDiff'`
    );
    assert.equal(
      await messageOf(() => trace({ to: X }, { stateOverrides: [] })),
      "-32602 invalid argument 2: json: cannot unmarshal array into Go struct field TraceCallConfig.StateOverrides of type qrlapi.StateOverride"
    );
    assert.equal(
      await messageOf(() =>
        trace({ to: X }, { blockOverrides: { number: "100" } })
      ),
      "-32602 invalid argument 2: json: cannot unmarshal hex string without 0x prefix into Go struct field BlockOverrides.BlockOverrides.Number of type *hexutil.Big"
    );

    // Nothing of it is kept.
    assert.equal(await ask("qrl_getCode", X, "latest"), "0x");
    assert.equal(await ask("qrl_getStorageAt", storer, "0x1"), word(0x2a));
  });
});
