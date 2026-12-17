/**
 * What a node answers when it is asked to trace with the tracers of go-qrl
 * that are written in Go. The same is asked of the local network and was
 * asked of a go-qrl node, whose answers are kept to compare with: so what
 * differs from chain to chain is written as a name, in place of what it is.
 *
 * An address is named for the contract or the account it is of, and a
 * contract a transaction makes by the order it is made in. A hash is not
 * told from another, and the number of a block not from another. What the
 * sender, the account the fees go to and the precompiles hold is checked
 * against what the node says they hold, and then said to be as it has it.
 * Long runs of zeros are cut short.
 */

export type Ask = (method: string, params: any[]) => Promise<any>;

// A contract that stores 42 in its slot 1, loads its slot 0, clears slot 1
// and returns a word that is 7.
const STORER = "602a6001555f54505f60015560075f5260405ff3";
// A contract that loads its slot 0 when it is given something, and without
// stores 5 there and reverts with a word.
const REVERTER = "3660105760055f5560aa5f5260405ffd5b5f545000";
// A contract that does a call of every kind. It calls the one that stores,
// reads the one that reverts, lets it revert and reads it again, runs the
// one that stores as its own code and loads what that stored, pays an
// account that is not there, tries to pay it more than it has, calls the
// one that stores with too little gas, twice, makes a contract that stores
// while it is made and calls it, makes another with a salt, reads the
// precompile that copies, and stores to a slot of its own twice.
const CALLER = (a: string, b: string, c: string) =>
  `60405f5f5f5f9f${a}5af1505f5f60015f9f${b}5afa505f5f5f5f5f9f${b}5af1505f5f60015f9f${b}5afa505f5f5f5f9f${a}5af450600154505f5f5f5f60019f${c}5ff1505f5f5f5f61ffff9f${c}611000f1505f5f5f5f5f9f${a}6064f1505f5f5f5f5f9f${a}610900f1506f635f5450005f5260095f556004603cf35f52601060305ff05f5f5f5f5fa55af150506001601060305ff5505f5f5f5f60045afa5060036002555f600255`;
// A contract that stores and comes to an instruction that is invalid.
const INVALID = "60015f55fe";
// A contract that takes more from the stack than is on it.
const UNDERFLOW = "5f5050";
// A contract that reads another with too little gas for it, and stores.
const STARVER = (a: string) => `5f5f5f5f9f${a}611388fa60015f55`;
// The code a contract is made from, which stores and reverts with 2 bytes.
const REVERTING_INIT = "0x60015f5560bb5f526002603efd";
// A contract that logs twice, the second time with two topics, and returns.
const LOGGER = "60aa5f5260405fc06002600160206020c2602a5f5260405ff3";
// A contract that logs and reverts.
const LOG_REVERTER = "60015f5fc15f5ffd";
// Contracts that revert with Error("nope") and with Panic(0x11).
const REASON =
  "632b24bd426101e01b5f5260406004526004604452636e6f70656101e01b60845260c45ffd";
const PANIC = "63137f82bd6101e01b5f52601160045260445ffd";
// A contract that logs, calls the one that logs, the one that logs and
// reverts and the one that reverts with a reason, runs the one that logs as
// its own code, pays the precompile that copies and logs again. The second
// one reverts after all that.
const parent = (a: string, b: string, c: string) =>
  `63aabbccdd6101e01b5f5260075f5fc15f5f60445f5f9f${a}5af1505f5f5f5f5f9f${b}5af1505f5f5f5f5f9f${c}5af1505f5f5f5f9f${a}5af4505f5f60035f600160045af15060085f5fc1`;
const PARENT = (a: string, b: string, c: string) => `${parent(a, b, c)}00`;
const REVERTING_PARENT = (a: string, b: string, c: string) =>
  `${parent(a, b, c)}5f5ffd`;
// A contract that asks for the balance of an account, for the size, the
// hash and the code of others, loads a slot and stores to another.
const TOUCHER = (a: string, b: string, c: string) =>
  `9f${a}31509f${b}3b509f${c}3f5060045f5f9f${b}3c60025450600960035500`;
// A contract that reads itself, and makes a contract when it is read.
const STATIC_MAKER = "36600e575f5f60015f305afa50005b5f5f5ff000";
// A contract that makes a contract with more than it holds, and one whose
// code is too long.
const POOR_MAKER = "5f5f61fffff050646160015ff35f526005603b5ff05000";

// The code that makes a contract of some code.
const deployable = (code: string) => {
  const size = (code.length / 2).toString(16).padStart(4, "0");
  return `0x61${size}61000d5f3961${size}5ff3${code}`;
};

const FRESH = `Q${"07".repeat(64)}`;
const OTHER = `Q${"09".repeat(64)}`;
const COPIER = `Q${"00".repeat(63)}04`;

type Tracer = [string, any?];

const TRACERS: Tracer[] = [
  ["callTracer"],
  ["callTracer", { onlyTopCall: true }],
  ["callTracer", { withLog: true }],
  ["callTracer", { withLog: true, onlyTopCall: true }],
  ["flatCallTracer"],
  ["flatCallTracer", { includePrecompiles: true }],
  ["prestateTracer"],
  ["prestateTracer", { diffMode: true }],
  ["4byteTracer"],
  ["noopTracer"],
  [
    "muxTracer",
    {
      callTracer: { onlyTopCall: true },
      prestateTracer: { diffMode: true },
      "4byteTracer": null,
    },
  ],
];
const FEW: Tracer[] = [
  ["callTracer"],
  ["flatCallTracer"],
  ["prestateTracer"],
  ["prestateTracer", { diffMode: true }],
];
const WITH_LOGS: Tracer[] = [["callTracer", { withLog: true }], ...FEW];

const configOf = ([tracer, tracerConfig]: Tracer) =>
  tracerConfig === undefined ? { tracer } : { tracer, tracerConfig };
const titleOf = ([tracer, tracerConfig]: Tracer) =>
  tracerConfig === undefined
    ? tracer
    : `${tracer} ${JSON.stringify(tracerConfig)}`;

const isAddress = (value: unknown): value is string =>
  typeof value === "string" && /^Q[0-9a-fA-F]{128}$/.test(value);
const hexOf = (address: string) => address.slice(1).toLowerCase();
// tslint:disable-next-line:strict-comparisons
const inOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const big = (value: string | number): bigint => (global as any).BigInt(value);
// The block before one, as the node names it.
const blockBefore = (block: string) =>
  `0x${((big(block) - big(1)) as any).toString(16)}`;

/**
 * Sends the transactions and asks for the traces, and gives what was
 * answered to each question, by what was asked.
 *
 * @param ask Asks the node.
 * @param sender An account of the node that has enough to send from.
 */
export async function tracerAnswers(
  ask: Ask,
  sender: string
): Promise<{ [title: string]: any }> {
  const answers: { [title: string]: any } = {};

  const send = async (request: Record<string, any>) => {
    const hash = await ask("qrl_sendTransaction", [
      { from: sender, gas: "0xf4240", ...request },
    ]);
    for (let attempt = 0; attempt < 200; attempt++) {
      const receipt = await ask("qrl_getTransactionReceipt", [hash]);
      if (receipt !== null) {
        return receipt;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`transaction ${hash} was not mined`);
  };

  // The names of what differs from chain to chain.
  const names = new Map<string, string>();
  const name = (address: string, label: string) => {
    if (!names.has(hexOf(address))) {
      names.set(hexOf(address), label);
    }
  };
  let made = 0;
  const labelOf = (address: string): string => {
    const hex = hexOf(address);
    const known = names.get(hex);
    if (known !== undefined) {
      return known;
    }
    if (/^0{120}/.test(hex)) {
      return `<precompile ${parseInt(hex.slice(120), 16)}>`;
    }
    names.set(hex, `<made ${++made}>`);
    return names.get(hex)!;
  };
  const text = (value: string): string => {
    if (!/^0x[0-9a-fA-F]*$/.test(value)) {
      return value;
    }
    let out = value;
    names.forEach((label, hex) => {
      if (!/^0+$/.test(hex)) {
        out = out.split(hex).join(label);
      }
    });
    return out.replace(/0{24,}/g, "0…");
  };
  const isMap = (keys: string[]) =>
    keys.length > 0 &&
    keys.every(
      (key) =>
        isAddress(key) ||
        /^0x[0-9a-f]{128}$/.test(key) ||
        /^0x[0-9a-f]{8}-\d+$/.test(key)
    );

  const tidy = (value: any, key?: string): any => {
    if (value === null || value === undefined) {
      return value;
    }
    if (key === "blockHash" || key === "transactionHash" || key === "txHash") {
      return "<hash>";
    }
    if (key === "blockNumber" && typeof value === "number" && value > 0) {
      return "<number>";
    }
    if (isAddress(value)) {
      return labelOf(value);
    }
    if (typeof value === "string") {
      return text(value);
    }
    if (Array.isArray(value)) {
      return value.map((item) => tidy(item));
    }
    if (typeof value !== "object") {
      return value;
    }
    const keys = Object.keys(value);
    const entries = keys.map((one): [string, any] => [
      isAddress(one) ? labelOf(one) : text(one),
      tidy(value[one], one),
    ]);
    // What is named by an address, by a slot or by a function is written
    // in the order of those, which is not the order of their names here.
    if (isMap(keys)) {
      if (keys.join() !== keys.slice().sort(inOrder).join()) {
        throw new Error(`out of order: ${keys.join(", ")}`);
      }
      entries.sort(([a], [b]) => inOrder(a, b));
    }
    const out: any = {};
    for (const [one, tidied] of entries) {
      out[one] = tidied;
    }
    return out;
  };

  // What an account that does not hold the same from chain to chain holds
  // is said to be as the node has it at a block, or not.
  const checkBalances = async (state: any, block: string | undefined) => {
    for (const address of Object.keys(state)) {
      const who = labelOf(address);
      if (
        (who !== "<sender>" &&
          who !== "<coinbase>" &&
          !who.startsWith("<precompile")) ||
        state[address].balance === undefined
      ) {
        continue;
      }
      const held: string = state[address].balance;
      state[address].balance =
        block === undefined
          ? "<held>"
          : big(await ask("qrl_getBalance", [address, block])).toString() ===
            big(held).toString()
          ? "<as the node has it>"
          : `<not as the node has it: ${held}>`;
    }
  };
  const checkStates = async (
    result: any,
    blocks: { before?: string; after?: string }
  ) => {
    if (result === null || typeof result !== "object") {
      return;
    }
    if (Array.isArray(result)) {
      for (const one of result) {
        await checkStates(one?.result, blocks);
      }
    } else if (result.pre !== undefined && result.post !== undefined) {
      await checkBalances(result.pre, blocks.before);
      await checkBalances(result.post, blocks.after);
    } else if (Object.keys(result).some(isAddress)) {
      await checkBalances(result, blocks.before);
    } else if (result.prestateTracer !== undefined) {
      await checkStates(result.prestateTracer, blocks);
    }
  };

  // The contracts a run made, named in the order it made them.
  const nameMade = (frame: any) => {
    if (frame === null || typeof frame !== "object") {
      return;
    }
    if (
      (frame.type === "CREATE" || frame.type === "CREATE2") &&
      isAddress(frame.to)
    ) {
      labelOf(frame.to);
    }
    for (const call of frame.calls ?? []) {
      nameMade(call);
    }
  };

  const answer = async (
    title: string,
    method: string,
    params: any[],
    blocks: { before?: string; after?: string } = {}
  ) => {
    let result: any;
    try {
      result = await ask(method, params);
    } catch (error) {
      answers[title] = { error: { code: error.code, message: error.message } };
      return;
    }
    await checkStates(result, blocks);
    answers[title] = tidy(result);
  };

  const traced = async (
    title: string,
    request: Record<string, any>,
    tracers: Tracer[]
  ) => {
    const receipt = await send(request);
    const hash = receipt.transactionHash;
    nameMade(await ask("debug_traceTransaction", [hash, configOf(TRACERS[0])]));
    answers[title] = { status: receipt.status, gasUsed: receipt.gasUsed };
    const around = {
      before: blockBefore(receipt.blockNumber),
      after: receipt.blockNumber,
    };
    for (const tracer of tracers) {
      await answer(
        `${title}, ${titleOf(tracer)}`,
        "debug_traceTransaction",
        [hash, configOf(tracer)],
        around
      );
    }
    return receipt;
  };

  const calledWith = async (
    title: string,
    request: Record<string, any>,
    tracers: Tracer[],
    options: Record<string, any> = {}
  ) => {
    const params = (tracer: Tracer) => [
      request,
      "latest",
      { ...configOf(tracer), ...options },
    ];
    nameMade(await ask("debug_traceCall", params(TRACERS[0])));
    for (const tracer of tracers) {
      await answer(
        `${title}, ${titleOf(tracer)}`,
        "debug_traceCall",
        params(tracer),
        { before: "latest" }
      );
    }
  };

  name(sender, "<sender>");
  const latest = await ask("qrl_getBlockByNumber", ["latest", false]);
  name(latest.miner, "<coinbase>");
  name(FRESH, "<fresh>");
  name(OTHER, "<other>");
  const deploy = async (label: string, code: string): Promise<string> => {
    const address: string = (await send({ data: deployable(code) }))
      .contractAddress;
    name(address, `<${label}>`);
    return address;
  };

  // go-qrl starts a chain of its own with something at each precompile,
  // and what it costs to pay an account hangs on whether it has anything.
  await send({ to: COPIER, value: "0x1" });

  const storer = await deploy("storer", STORER);
  const reverter = await deploy("reverter", REVERTER);
  const caller = await deploy(
    "caller",
    CALLER(hexOf(storer), hexOf(reverter), hexOf(FRESH))
  );
  const invalid = await deploy("invalid", INVALID);
  const underflow = await deploy("underflow", UNDERFLOW);
  const starver = await deploy("starver", STARVER(hexOf(reverter)));
  const logger = await deploy("logger", LOGGER);
  const logReverter = await deploy("log reverter", LOG_REVERTER);
  const reason = await deploy("reason", REASON);
  const panic = await deploy("panic", PANIC);
  const logging = [hexOf(logger), hexOf(logReverter), hexOf(reason)];
  const parentOf = await deploy(
    "parent",
    PARENT(logging[0], logging[1], logging[2])
  );
  const revertingParent = await deploy(
    "reverting parent",
    REVERTING_PARENT(logging[0], logging[1], logging[2])
  );
  const toucher = await deploy(
    "toucher",
    TOUCHER(hexOf(storer), hexOf(reverter), hexOf(OTHER))
  );
  const staticMaker = await deploy("static maker", STATIC_MAKER);
  const poorMaker = await deploy("poor maker", POOR_MAKER);

  // What the transactions are given has nothing in it that differs.
  const data = `0x11223344${"ab".repeat(60)}`;
  const logged = `0x3697ba53${"cd".repeat(20)}`;
  const main = await traced(
    "every kind of call",
    { to: caller, data, value: "0x5" },
    TRACERS
  );
  await traced(
    "logs, reverts with reasons, a precompile",
    { to: parentOf, data: logged, value: "0x5" },
    TRACERS
  );
  await traced(
    "the same, reverted at the end",
    { to: revertingParent, data: logged, value: "0x5" },
    WITH_LOGS
  );
  await traced("a revert with a reason", { to: reason }, FEW);
  await traced("a panic", { to: panic }, FEW);
  await traced(
    "accounts that are looked at",
    { to: toucher, data: `0x5ea21e55${"ef".repeat(9)}` },
    [...FEW, ["4byteTracer"]]
  );
  await traced("an invalid opcode", { to: invalid }, FEW);
  await traced("a stack that is too small", { to: underflow }, FEW);
  await traced("a revert with data", { to: reverter }, FEW);
  await traced("out of gas at a store", { to: storer, gas: "0x65f4" }, FEW);
  await traced(
    "too little gas left to store",
    { to: storer, gas: "0x59d8" },
    FEW
  );
  await traced("out of gas at a push", { to: storer, gas: "0x520b" }, FEW);
  await traced(
    "a creation that stores its code",
    { data: deployable(STORER) },
    [...FEW, ["4byteTracer"]]
  );
  await traced("a creation that reverts", { data: REVERTING_INIT }, FEW);
  await traced(
    "a call out of gas, then a store",
    { to: starver, data: "0x00" },
    FEW
  );
  await traced(
    "a creation out of gas for its code",
    { data: deployable(STORER), gas: "0xd6d8" },
    FEW
  );
  await traced(
    "a transfer to an account that is not there",
    { to: `Q${"0a".repeat(64)}`, value: "0x7" },
    FEW
  );
  await traced(
    "a transfer of nothing to an account that is not there",
    { to: `Q${"0c".repeat(64)}` },
    FEW
  );
  await traced(
    "a transfer with data",
    { to: OTHER, value: "0x1", data: "0xaabbccddeeff" },
    [...FEW, ["4byteTracer"]]
  );
  await traced(
    "a call of a precompile",
    { to: COPIER, data: "0x01020304050607" },
    [...FEW, ["flatCallTracer", { includePrecompiles: true }], ["4byteTracer"]]
  );
  await traced(
    "a creation from a call that may change nothing",
    { to: staticMaker },
    FEW
  );
  await traced("a creation with more than there is", { to: poorMaker }, FEW);

  // The same as calls.
  await calledWith(
    "as a call",
    { from: sender, to: caller, data, value: "0x5", gas: "0xf4240" },
    TRACERS
  );
  await calledWith(
    "a call that makes a contract",
    { from: sender, data: deployable(STORER), gas: "0xf4240" },
    FEW
  );
  await calledWith(
    "a call without a sender",
    { to: toucher, data: `0x5ea21e55${"ef".repeat(9)}` },
    FEW
  );
  await calledWith(
    "a call with fees",
    {
      from: sender,
      to: storer,
      maxFeePerGas: "0x174876e800",
      maxPriorityFeePerGas: "0x5",
      gas: "0x186a0",
    },
    FEW
  );
  await calledWith(
    "a call on other state",
    { from: sender, to: OTHER, value: "0x3" },
    FEW,
    { stateOverrides: { [OTHER]: { code: `0x${STORER}`, balance: "0x10" } } }
  );
  await answer("a call from an account that has nothing", "debug_traceCall", [
    { from: FRESH, to: storer, value: "0x1" },
    "latest",
    { tracer: "callTracer" },
  ]);

  // A block.
  const aroundMain = {
    before: blockBefore(main.blockNumber),
    after: main.blockNumber,
  };
  const ofBlock: Tracer[] = [
    ["callTracer", { onlyTopCall: true }],
    ["prestateTracer", { diffMode: true }],
    ["4byteTracer"],
    ["noopTracer"],
    ["flatCallTracer"],
  ];
  for (const tracer of ofBlock) {
    await answer(
      `a block by its number, ${titleOf(tracer)}`,
      "debug_traceBlockByNumber",
      [main.blockNumber, configOf(tracer)],
      aroundMain
    );
  }
  await answer("a block by its hash", "debug_traceBlockByHash", [
    main.blockHash,
    { tracer: "callTracer", tracerConfig: { onlyTopCall: true } },
  ]);

  // What is said of options, and of ones that cannot be taken.
  const mainHash = main.transactionHash;
  const option = (title: string, config: any) =>
    answer(`options: ${title}`, "debug_traceTransaction", [mainHash, config]);
  const few = { disableStack: true, disableStorage: true, limit: 2 };
  await option("a tracer that is a number", { tracer: 5 });
  await option("a tracer that is null", { tracer: null, ...few });
  await option("no tracer, and options of one", {
    tracerConfig: { onlyTopCall: true },
    ...few,
  });
  await option("the options of the steps with a tracer", {
    tracer: "callTracer",
    tracerConfig: { onlyTopCall: true },
    disableStack: true,
    enableMemory: true,
    limit: 1,
  });
  await option("onlyTopCall that is no boolean", {
    tracer: "callTracer",
    tracerConfig: { onlyTopCall: "yes" },
  });
  await option("onlyTopCall that is a number", {
    tracer: "callTracer",
    tracerConfig: { onlyTopCall: 1 },
  });
  await option("onlyTopCall that is null", {
    tracer: "callTracer",
    tracerConfig: { onlyTopCall: null, withLog: null },
  });
  await option("an option that is not known", {
    tracer: "noopTracer",
    tracerConfig: { nope: true },
  });
  await option("names in capitals", {
    tracer: "callTracer",
    tracerConfig: { OnlyTopCall: true },
  });
  await option("options that are a string", {
    tracer: "callTracer",
    tracerConfig: "0x",
  });
  await option("options that are a list", {
    tracer: "callTracer",
    tracerConfig: [],
  });
  await option("options that are null", {
    tracer: "noopTracer",
    tracerConfig: null,
  });
  await option("options that are a number", {
    tracer: "prestateTracer",
    tracerConfig: 5,
  });
  await option("diffMode that is no boolean", {
    tracer: "prestateTracer",
    tracerConfig: { diffMode: "yes" },
  });
  await option("includePrecompiles that is no boolean", {
    tracer: "flatCallTracer",
    tracerConfig: { includePrecompiles: 1 },
  });
  await option("options of the 4byte tracer that are a string", {
    tracer: "4byteTracer",
    tracerConfig: "0x",
  });
  await option("options of the noop tracer that are a string", {
    tracer: "noopTracer",
    tracerConfig: "0x",
  });
  await option("a mux of nothing", { tracer: "muxTracer" });
  await option("a mux of no tracer", { tracer: "muxTracer", tracerConfig: {} });
  await option("a mux of a mux", {
    tracer: "muxTracer",
    tracerConfig: { muxTracer: { noopTracer: null } },
  });
  await option("a mux that is a list", {
    tracer: "muxTracer",
    tracerConfig: [],
  });
  await option("a mux with options that cannot be read", {
    tracer: "muxTracer",
    tracerConfig: { callTracer: { onlyTopCall: "yes" } },
  });
  await option("a timeout", {
    tracer: "callTracer",
    timeout: "5s",
    tracerConfig: { onlyTopCall: true },
  });
  await option("a timeout that cannot be read", {
    tracer: "callTracer",
    timeout: "soon",
  });
  await option("a timeout that is a number", {
    tracer: "callTracer",
    timeout: 5,
  });
  await option("a timeout without a tracer", { timeout: "soon", ...few });
  await option("a timeout of no unit", { timeout: "5" });
  await option("a timeout of a unit that is not known", { timeout: "5x" });
  await option("a timeout of nothing", { timeout: "" });
  await option("a timeout of two parts", {
    tracer: "noopTracer",
    timeout: "1h1.5m",
  });
  await option("a timeout below nothing", {
    tracer: "noopTracer",
    timeout: "-1s",
  });
  await option("a timeout of a point", { timeout: ".s" });
  await option("a timeout that is too long", { timeout: "9223372037s" });
  await option("a timeout with a sign of its own", { timeout: "é" });
  await option("a timeout that is null", {
    tracer: "noopTracer",
    timeout: null,
  });
  await option("a tracer and a timeout that cannot be read", {
    tracer: "callTracer",
    tracerConfig: 5,
    timeout: "soon",
  });
  await option("reexec", { tracer: "noopTracer", reexec: 5 });
  await option("Tracer in capitals", { Tracer: "noopTracer" });
  await option("TRACERCONFIG in capitals", {
    tracer: "callTracer",
    TRACERCONFIG: { onlyTopCall: true },
  });
  await option("disableStack that is no boolean", { disableStack: "yes" });
  await option("enableMemory that is a number", { enableMemory: 1 });
  await option("disableStorage that is a list", { disableStorage: [] });
  await option("enableReturnData that is an object", { enableReturnData: {} });
  await option("a limit that is a string", { limit: "5" });
  await option("a limit in hex", { limit: "0x5" });
  await option("a limit below nothing", { limit: -1 });
  await option("a limit that is a fraction", { limit: 1.5 });
  await option("a limit that is true", { limit: true });
  await option("a limit that is too large", { limit: 1e30 });
  await option("debug that is no boolean", { debug: "yes" });
  await option("reexec that is a string", { reexec: "5" });
  await option("reexec below nothing", { reexec: -1 });
  await option("two options that cannot be read", {
    limit: "5",
    disableStack: "yes",
  });
  await option("an option of the steps that is null", {
    disableStack: null,
    limit: null,
    enableMemory: null,
    ...few,
  });
  await option("an option of the steps in capitals", {
    DISABLESTACK: true,
    DisableStorage: true,
    Limit: 2,
  });

  const ofCall = (title: string, config: any) =>
    answer(`options of a call: ${title}`, "debug_traceCall", [
      { to: storer },
      "latest",
      config,
    ]);
  await ofCall("a tracer that is a number", { tracer: 5 });
  await ofCall("a timeout that is a number", { timeout: 5 });
  await ofCall("disableStack that is no boolean", { disableStack: "yes" });
  await ofCall("a limit that is a string", { limit: "5" });
  await ofCall("options that cannot be read", {
    tracer: "callTracer",
    tracerConfig: { withLog: [] },
  });
  await answer(
    "options of a call that is refused: options that cannot be read",
    "debug_traceCall",
    [
      { from: FRESH, to: storer, value: "0x1000000" },
      "latest",
      { tracer: "callTracer", tracerConfig: 5 },
    ]
  );
  await answer(
    "options of a block: options that cannot be read",
    "debug_traceBlockByNumber",
    [
      main.blockNumber,
      { tracer: "callTracer", tracerConfig: { onlyTopCall: "yes" } },
    ]
  );
  await answer(
    "options of a block: disableStack that is no boolean",
    "debug_traceBlockByNumber",
    [main.blockNumber, { disableStack: "yes" }]
  );

  // A transaction that is in no block has nothing to trace, whatever the
  // trace was to be made with.
  const unknown = `0x${"ab".repeat(64)}`;
  await answer("a transaction that is not there", "debug_traceTransaction", [
    unknown,
  ]);
  await answer(
    "a transaction that is not there, with a tracer",
    "debug_traceTransaction",
    [unknown, { tracer: "callTracer", tracerConfig: 5, timeout: "soon" }]
  );

  // No call is traced on top of the block that is being made.
  await answer("a call on the block that is being made", "debug_traceCall", [
    { to: storer },
    "pending",
  ]);
  await answer(
    "a call on the block that is being made, named by its number",
    "debug_traceCall",
    [{ to: storer }, { blockNumber: "pending" }, { tracer: "callTracer" }]
  );
  await answer(
    "a call on the block that is being made, with options that cannot be read",
    "debug_traceCall",
    [{ to: storer }, "pending", { limit: "5" }]
  );
  await answer(
    "a call on the block that is being made, with a tracer that cannot be made",
    "debug_traceCall",
    [{ to: storer }, "pending", { tracer: "callTracer", tracerConfig: 5 }]
  );

  return answers;
}
