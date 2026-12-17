# Hyperion stack traces

When a call or a gas estimation reverts on `korythosqrvm`, Korythos appends a
Hyperion stack trace to the error: the chain of contracts and functions that
led to the revert, with source file and line for every frame.

```text
Error: execution reverted: too small
  at Inner.fail (contracts/Nested.hyp:6)
  at Outer.callInner (contracts/Nested.hyp:19)
```

A transaction that reverts does not throw by default: as on a go-qrl node it
is mined, its hash is returned, and the failure is in its receipt. Set
`throwOnTransactionFailures: true` on the network to have it throw, with the
stack trace on the error and the transaction hash after the reason
(`execution reverted: too small (tx: 0x3f8a…)`).

The innermost frame (where the `require`/`revert` fired) comes first, like a
conventional stack trace. The decoded revert reason and the raw revert data
(`error.data`) stay available as before.

## How it works

- The local VM records executed bytecode, ordered opcode positions, native
  precompile markers, and nested frames. For transactions this is a replay of
  the mined transaction on retained pre-block state, so historical transactions
  and contracts created inside reverted executions remain traceable.
- The compiler instruction source maps, ASTs, method identifiers, immutable
  references, and version metadata are cached during compilation. They identify
  runtime/init bytecode, map instructions to `.hyp` locations, reconstruct
  internal calls, and recognize compiler-generated dispatch failures.

## Requirements and degradation

Stack traces need:

1. a QRL runtime with execution tracing support (the runtime bundled with
   installed packages supports it; a qrljs-monorepo override must be a
   recent-enough build), and
2. the compile cache produced by this project's compilation (`cache/`).

When either is missing (e.g. artifacts copied from elsewhere, or after
`korythos clean` without recompiling), errors degrade gracefully to the plain
decoded-reason message — nothing breaks.

## Configuration

Stack traces are on by default for `korythosqrvm` networks. Disable per network:

```js
korythosqrvm: {
  qrlJsMonorepoPath: process.env.QRLJS_MONOREPO_PATH,
  stackTraces: false,
},
```

## debug_traceCall and debug_traceTransaction

The underlying tracer is also exposed as the go-qrl-compatible `debug`
namespace on `korythosqrvm`:

```js
const trace = await network.provider.send("debug_traceTransaction", [txHash]);
// { gas, failed, returnValue,
//   structLogs: [{ pc, op, gas, gasCost, depth, error, stack, storage, refund }] }

const callTrace = await network.provider.send("debug_traceCall", [
  { from, to, data },
  "latest",
  { disableStack: true },
]);
```

Notes:

- `structLogs` follows the go-qrl/geth shape; stack values are **512-bit**
  hex words and memory is chunked into **64-byte** words (the QRL VM word
  size), matching go-qrl.
- Historical transactions are traceable: the local chain retains the
  pre-block state of every mined block. `qrl_revert` drops the retained
  states of rolled-back blocks.
- `gasCost` is what go-qrl says an instruction costs: for one that calls
  (CALL, STATICCALL, DELEGATECALL) it has the gas that is handed over, and
  for one that makes a contract (CREATE, CREATE2) it does not have the gas
  the making takes, nor does the RETURN that ends the making have what it
  costs to keep the code.
- `storage` is on each SLOAD and SSTORE step, as go-qrl has it: the slots
  the contract has loaded and stored so far in the transaction. A slot and
  its value are each written as their 128 hex digits, without `0x`.
  `disableStorage: true` leaves it out.
- `refund` is the gas that is to be given back, on each step from the store
  that first earns some.
- `enableReturnData: true` adds `returnData` to each step: what the last
  call the contract made returned.
- `stateOverrides` and `blockOverrides`, in the options of
  `debug_traceCall`, trace the call on other state and in another block
  than the chain has, as go-qrl does: see
  [the local network](../korythos-qrvm/README.md).
- `enableMemory` is supported (64-byte word chunks); `limit` stops
  collection as soon as it is reached. It is a number: 0 is no limit, and
  below 0 no step is kept, as on go-qrl.
- The options are read as go-qrl reads them: the name of one is taken in
  any case, `null` is none, and one that cannot be read is refused in the
  words of go-qrl, such as `invalid argument 1: json: cannot unmarshal
  string into Go struct field TraceConfig.Config.Limit of type int`.
- The step at which a call fails has what go-qrl says of it. Its `gasCost`
  is what the instruction would have cost, and it has an `error` field if
  the instruction failed before it ran: `out of gas`,
  `stack underflow (0 <=> 1)`, `stack limit reached 1024 (1023)` or
  `gas uint64 overflow`. An instruction that fails while it runs, such as a
  store in a static call or a jump to where none may go, has its cost and
  no `error`. With a QRL runtime that does not yet tell of the step a call
  fails at, that step has all the gas that was left as its `gasCost`, and
  no `error`.
- A byte that is no instruction is named as go-qrl names it, such as
  `opcode 0xc not defined`.
- One difference is left: a `gasCost` of more than 2^53 - 1 is rounded to
  the nearest number JavaScript can hold. Only the step at which a run
  fails for asking for more than 128 GiB of memory has such a cost.
- `tracer` names another tracer to trace with: see below.

### Tracers

`tracer`, in the options of a trace, names one of the tracers of go-qrl that
are written in Go, to have what it answers in place of the `structLogs`.
`tracerConfig` has its options. Each answers what it answers on a go-qrl
node, for `debug_traceTransaction`, `debug_traceCall` and the traces of a
block:

```js
const calls = await network.provider.send("debug_traceTransaction", [
  txHash,
  { tracer: "callTracer", tracerConfig: { withLog: true } },
]);
// { from, gas, gasUsed, to, input, output, calls: [...], logs: [...], value, type: "CALL" }

const changed = await network.provider.send("debug_traceCall", [
  { from, to, data },
  "latest",
  { tracer: "prestateTracer", tracerConfig: { diffMode: true } },
]);
// { post: { Q...: { balance, nonce, storage } }, pre: { Q...: { balance, nonce, code } } }
```

- `callTracer`: the calls of a run, each with the calls it made in `calls`.
  A call has its `type` (`CALL`, `STATICCALL`, `DELEGATECALL`, `CREATE` or
  `CREATE2`), `from`, `to`, `input`, `output`, `gas`, `gasUsed` and `value`,
  and one that failed has the `error` go-qrl has for it, and the
  `revertReason` if it reverted with an `Error(string)` or a
  `Panic(uint512)`. `onlyTopCall: true` leaves out the calls within the
  first one. `withLog: true` adds to each call the `logs` it made, unless it
  failed or a call it was made in did.
- `flatCallTracer`: the same calls in one list, as the traces of Parity are:
  each with its `action`, its `result`, the `traceAddress` that leads to it
  and how many `subtraces` it has. The calls of precompiles are left out
  unless `includePrecompiles: true` asks for them.
- `prestateTracer`: the accounts a run looked at, each with the balance, the
  nonce, the code and the storage slots it had before the transaction. With
  `diffMode: true` it answers what the transaction changed of them instead:
  what they had in `pre`, and what they have now in `post`.
- `4byteTracer`: how many times each function was called, by its selector
  and the size of what it was given, such as `"0x2b24bd42-128": 1`.
- `noopTracer`: nothing, as `{}`.
- `muxTracer`: several of these at once. Its `tracerConfig` names each with
  its options, and it answers what each answers, under its name.

A tracer is made when there is a transaction to trace, as on go-qrl: options
it cannot read are refused then, in the words of go-qrl, and a block without
transactions refuses nothing. `timeout` is read as go-qrl reads it, and
refused if it is no duration (`time: invalid duration "soon"`), but a trace
is not cut short at it.

go-qrl runs a `tracer` that is none of these as JavaScript, which
`korythosqrvm` does not do: the tracers go-qrl has in JavaScript
(`opcountTracer`, `bigramTracer`, `trigramTracer`, `unigramTracer`,
`qrvmdisTracer`) and the code of a tracer are refused.

## Diagnostic failure accounting

Stack-trace generation is isolated from contract execution. If the collector,
decoder, or inference pipeline fails internally, Korythos preserves the original
contract error and increments a diagnostic counter. The `korythos test` task
prints a warning when that counter is non-zero.

The current value is available on `korythosqrvm` for tooling and regression tests:

```js
const failures = await network.provider.send("qrl_getStackTraceFailuresCount");
```

A non-zero value reports a Korythos/qrljs diagnostic failure, not a contract
revert and not an unrecognized third-party contract.

## Limitations

- Bytecode that is not present in the current compilation cache is rendered as
  `<UnrecognizedContract>` with its QRL address. Its nested failure chain and
  revert data are retained, but source file/function information is unavailable.
- Source-level inference depends on compiler source maps and AST output. Missing
  cache data degrades to the original provider error without affecting
  execution.
- Unlike Solidity/EVM library runtime code, current Hyperion library runtime
  code permits direct calls. The three upstream direct-library-call errors
  therefore have no QRL failure equivalent and ordinary library reverts are
  not mislabeled.
- Exact go-qrl `debug_trace*` storage capture and CALL/CREATE opcode gas-cost
  semantics remain outside source-level stack-trace diagnostics; the deliberate
  differences are listed above.
