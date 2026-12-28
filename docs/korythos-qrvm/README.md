# korythosqrvm network

`korythosqrvm` is the in-process QRL VM network used by Korythos for fast local
tests, scripts, and contract development. It is the QRL replacement for the old
Ethereum in-memory network docs; it does not emulate `eth_*` JSON-RPC or the old
Buidler EVM.

Use `korythosqrvm` when you want local execution without starting a go-qrl node. Use
an HTTP go-qrl network when you need to test node-managed accounts, private
network behavior, external RPC infrastructure, or raw transaction submission.

## Requirements

`@theqrl/korythos` depends on the released QRL runtime packages
(`@theqrl/block`, `@theqrl/qrvm`, `@theqrl/statemanager`, `@theqrl/tx`,
`@theqrl/util` and `@theqrl/vm`), which npm installs with it, so `korythosqrvm`
works out of the box — no extra repositories or environment variables:

~~~sh
npx korythos test --network korythosqrvm
~~~

For qrljs or Korythos development you can optionally override the released
packages with a locally built `qrljs-monorepo` checkout:

~~~sh
cd /path/to/qrljs-monorepo
npm install
npm run build --workspaces --if-present

cd /path/to/korythos-project
export QRLJS_MONOREPO_PATH=/path/to/qrljs-monorepo
npx korythos test --network korythosqrvm
~~~

A set override is authoritative: when the checkout is missing or unbuilt the
error surfaces instead of silently falling back to the released packages. The path can
also be set in `korythos.config.js` with `networks.korythosqrvm.qrlJsMonorepoPath`.

## Configuration

A typical `korythosqrvm` config looks like this:

~~~js
const localAccountAddress = "Q" + "01".repeat(64);

module.exports = {
  defaultNetwork: "korythosqrvm",
  networks: {
    korythosqrvm: {
      chainId: 1337,
      qrlJsMonorepoPath: process.env.QRLJS_MONOREPO_PATH,
      from: localAccountAddress,
      accounts: [
        {
          address: localAccountAddress,
          balance: "1000000000000000000000000",
          nonce: 0,
        },
      ],
      gas: "auto",
      gasPrice: "auto",
      gasMultiplier: 1,
      blockGasLimit: 20000000,
      automine: true,
    },
  },
};
~~~

The in-process provider is selected by the reserved network name `korythosqrvm`.

`chainId` defaults to `1337`, the chain id of a go-qrl development chain. It is
deliberately not that of a live chain (QRL mainnet is `1` and the QRL v2.0 RC1
testnet is `32382`): a development node must not sign transactions that are
valid on a live network.

`qrlJsMonorepoPath` optionally points at a built `qrljs-monorepo` checkout to
override the released runtime packages (a development feature). If omitted,
Korythos reads `QRLJS_MONOREPO_PATH`; when neither is set, the released
`@theqrl` packages Korythos depends on are used.

`accounts` is an array of local account objects. Each account needs a QRL
address. `balance` can be a decimal string, hex string, or safe non-negative
number. `nonce` is optional. The final genesis balances together may use at
most 105,000,000 quanta (10^18 planck per quantum). The in-process network
has no beacon rewards.

Access lists and traces follow the precompiles provided by the loaded QRLJS
runtime. To test the SHA-512 precompile at `0x08` and 64-byte deposit roots
with an older installed runtime, set `QRLJS_MONOREPO_PATH` to a built checkout
that supports them.

`from` sets the default sender for transactions on this network.

`blockGasLimit` defaults to `20000000`, the most go-qrl allows a block. A
transaction that fits in a larger local block may not fit in a block of a
go-qrl network.

`automine` defaults to `true`.

`gas` and `gasPrice` can be fixed numbers or `"auto"`. With `"auto"` Korythos
estimates the gas and gives a transaction the fee a go-qrl node gives it, as
it does on a go-qrl network; see [Fees](#fees).

## Fees

`korythosqrvm` has the base fee of a go-qrl chain. The genesis block starts at
100 Shor (`100000000000` planck) for a unit of gas. Every block after it has
the base fee go-qrl would give it: the same where its parent used half of its
gas limit, and up to an eighth more or less with what the parent used above or
below that. A transaction pays the base fee, which is burned, and its tip,
which goes to the coinbase, so:

- an account needs a balance that covers its fees: a transfer costs about
  `0.002` Quanta at the starting base fee, so give test accounts whole Quanta
  (`"1000000000000000000000000"` planck is a million of them),
- a transaction that offers less than the base fee of its block is refused
  (`max fee per gas less than block base fee`); a go-qrl node keeps it
  waiting instead, which on a test network would only look like a hang,
- `qrl_gasPrice` answers the base fee of the latest block plus the suggested
  tip, and `qrl_maxPriorityFeePerGas` answers the suggested tip. That tip is
  always 1 planck, which is what go-qrl's developer mode suggests on a new
  chain; a go-qrl node then follows the tips of recent transactions,
- a transaction with a tip below 1 planck is refused (`transaction
  underpriced: gas tip cap 0, minimum needed 1`), as go-qrl's developer mode
  refuses it; a go-qrl node that is not in that mode wants 1 Shor,
- a `qrl_sendTransaction` that leaves a fee out gets what go-qrl gives it: the
  suggested tip, and that tip over twice the base fee as the most it pays;
  one that leaves `gas` out gets the gas it is estimated to need,
- a `qrl_estimateGas` that names a fee tries no more gas than the sender can
  pay for at that fee, as in go-qrl, so an account that holds little can
  still send what it can afford; where that is not enough it fails with
  `gas required exceeds allowance (N)`,
- a `qrl_estimateGas` answers with the least gas the transaction runs with,
  to the unit, as go-qrl does. Where a run needs more gas than it uses, as
  one that is given gas back or that hands gas to a call does, it is looked
  for between a run that fails and one that does not until one more gas is
  what tells them apart,
- a `qrl_call` or `qrl_estimateGas` that names no fee pays none.

A `qrl_call` is run as go-qrl runs one: as a transaction of which nothing is
kept. So a call:

- pays for the gas it takes to start a transaction (21000, and more for its
  call data and its access list) out of the gas it names. A contract has that
  much less gas than the call was given, as on a node,
- has 50 million gas if it names none, and no more than that if it names
  more, which is the `--rpc.gascap` of a go-qrl node,
- comes from the zero address if it names no sender, and creates a contract
  that is not kept, answering with its code, if it names no receiver,
- is refused before it runs if its sender does not hold the value it moves
  and the fee it names, or if it names less gas than it takes to start, or a
  `maxFeePerGas` below the base fee. The answer is that of go-qrl, e.g.
  `err: insufficient funds for gas * price + value: address Q… have 0 want 1
  (supplied gas 50000000)`.

`qrl_estimateGas` and `debug_traceCall` run the same way; a traced call that
is refused answers `tracing failed: …`.

That is how the network answers, and so how `korythos node` answers a client
that asks it. A script of a project that calls through `network.provider`
and names no sender still calls from the `from` of the network's
configuration, or from its first account, as it does when the network is a
go-qrl node.

`korythos node` leaves a transaction it is sent to the network too, which
gives it the gas it is estimated to need and the fee the node suggests, as a
go-qrl node does, and refuses what it cannot read of it in the words of
go-qrl. A `gas`, a `gasMultiplier` or a `gasPrice` in the configuration of
the network is still given to a transaction that names none. One thing is
not as on a go-qrl node: a transaction that names no sender is sent from the
`from` of the network's configuration, or from its first account, where a
go-qrl node refuses it (`unknown account`).

A call can be told of other state and of another block than the chain has,
as a go-qrl node takes it. `qrl_call` takes the state as its third parameter
and the block as its fourth, `qrl_estimateGas` takes the state as its third,
and `debug_traceCall` takes both in its options, as `stateOverrides` and
`blockOverrides`:

```js
await network.provider.send("qrl_call", [
  { to: token, data },
  "latest",
  {
    [holder]: { balance: "0xde0b6b3a7640000" },
    [token]: { stateDiff: { [slot]: value } },
  },
  { number: "0x64", time: "0x65" },
]);
```

- Of an account, by its address: its `nonce`, its `code`, its `balance`, and
  either `state`, which is all the storage it has, or `stateDiff`, which
  changes the slots it names and leaves the others. A slot and its value
  are 64 bytes each. Naming both is refused
  (`account Q… has both 'state' and 'stateDiff'`).
- Of the block: its `number`, its `time`, its `gasLimit`, its `coinbase`,
  its `random` value, which is what PREVRANDAO answers, and its `baseFee`.
  What the gas of the call costs, which is what GASPRICE answers, comes of
  the base fee that is named, as a fee is held against it.
- To name them and not the block the call runs on, put `null` where the
  block goes.
- Nothing of it is kept. What cannot be read is refused in the words of
  go-qrl, e.g. `invalid argument 2: json: cannot unmarshal hex string
  without 0x prefix into Go struct field OverrideAccount.code of type
  hexutil.Bytes`.

A request for state (`qrl_call`, `qrl_estimateGas`, `qrl_getBalance`,
`qrl_getCode`, `qrl_getStorageAt`, `qrl_getTransactionCount`, `qrl_getProof`,
`qrl_createAccessList`, `debug_traceCall`) is answered for any block the chain
has: the state each block left is kept. What runs in an older block runs in
that block, on the state it left. As with a go-qrl node, the block is named
by its number, by a tag, by its hash, or as EIP-1898 has it, with
`{ "blockHash": "0x…" }` or `{ "blockNumber": "0x…" }`. A number above the
latest block is answered with `header not found`, and a hash of no block with
`header for hash not found`. Each of them is answered for the latest block
when it names none, or has `null` where the block goes, as a go-qrl node
answers it. `debug_traceCall` does not trace on `pending`, the block that is
being made, as a go-qrl node does not (`tracing on top of pending is not
supported`): a call is traced as one to come with `stateOverrides` and
`blockOverrides` instead.

The tags are `latest`, `pending`, `earliest`, `safe` and `finalized`. As on a
go-qrl chain that mines by itself (`gqrl --dev`), the latest block is the
safe one, and the finalized one is the last that ended an epoch of 32 blocks:
block 0 until block 32 is mined, block 32 until block 64 is, and so on. A
filter or a subscription cannot start or end at `safe` or `finalized`
(`invalid block range params`); `qrl_getLogs` can.

`qrl_getLogs` answers for the blocks a go-qrl node answers for: from the
latest block to the latest block, unless the filter names others. So a
filter that names no `fromBlock` has the logs of the latest block only, and
`fromBlock: "earliest"` asks for those of every block. Blocks that are named
by their numbers have to be in their order (`invalid block range params`),
and the block that is being made has no logs to ask for (`pending logs are
not supported`).

A filter that is installed with `qrl_newFilter`, and a `logs` subscription,
tell of the logs of the blocks that come after they are made, and of none
that were there before. They can be of the logs to come, of those of the
blocks from a number on, or of those from a number to another that is not
before it: anything else is refused (`invalid block range params`), as on a
go-qrl node. `qrl_getFilterLogs` answers what `qrl_getLogs` answers for the
blocks of the filter. A filter of one block by its `blockHash` can be
installed too: it tells of the logs to come, and `qrl_getFilterLogs` answers
the logs of that block.

As a go-qrl node does, `korythosqrvm` refuses a transaction that could pay
more than 1 Quanta in fees: its gas limit times its `maxFeePerGas`. At the
fee of a new chain that is a gas limit of five million. It answers
`tx fee (N quanta) exceeds the configured cap (1.00 quanta)`. Leave `gas` out
for Korythos to estimate it, or name a lower one. `txFeeCap` sets another cap
for the local network, and `0` none, as `--rpc.txfeecap` does for a go-qrl
node.

Set `initialBaseFeePerGas` to start at another base fee. `0` turns the base
fee off: it stays `0`, `qrl_gasPrice` answers `0x0`, and a transaction may pay
nothing, which suits tests that count every planck of a balance:

~~~js
korythosqrvm: {
  qrlJsMonorepoPath: process.env.QRLJS_MONOREPO_PATH,
  initialBaseFeePerGas: 0,
},
~~~

## Running tests and scripts

To expose the local network to external clients (frontends, wallets, other
processes), run it as a standalone endpoint with
[`korythos node`](../guides/node.md).

Run tests against the in-process network:

~~~sh
npx korythos test --network korythosqrvm
~~~

Run a script:

~~~sh
npx korythos run scripts/deploy.js --network korythosqrvm
~~~

Inside tests and scripts, use the same runtime APIs as with HTTP networks:

~~~js
const [from] = await network.provider.send("qrl_accounts");
const chainId = await network.provider.send("qrl_chainId");
const balance = await network.provider.send("qrl_getBalance", [from, "latest"]);
~~~

Contract helpers use `kre.qrl`:

~~~js
const Sample = await qrl.getContractFactory("Sample");
const sample = await Sample.deploy();
console.log(sample.address);
~~~

`deploy()` returns a ready-to-use contract wrapper. On `korythosqrvm`, the sender
defaults to the network's `from` config field.

### Who the node answers

A development node signs with the accounts it is given, so a page of some
other site that is open in a browser on the same machine must not be able to
use it. A page that is served from this machine, such as an application under
development at `http://localhost:3000`, is trusted and can.
`korythos node` therefore checks where a request comes from:

- A request with no `Origin` header (scripts, `curl`, other tools) is
  answered.
- A browser page is answered only if its origin is on this machine
  (`http://localhost:*`, `*.localhost`, `127.0.0.0/8`, `[::1]`) or was allowed
  with `--allowed-origins`: exact origins separated by commas, such as
  `https://app.example`; `*` allows any origin. Any other origin gets HTTP 403
  `origin not allowed`, and its WebSocket handshake is refused. The CORS
  header echoes the allowed origin; it is no longer `*`.
- The `Host` header must be an IP address, `localhost`, the `--hostname` the
  node was started with, or a name given with `--allowed-hosts` (separated by
  commas; `*` allows any). Otherwise the answer is HTTP 403
  `invalid host specified`. This protects against DNS rebinding.
- An HTTP request body of more than 5 MiB gets HTTP 413, and a WebSocket
  message of more than 32 MiB closes the connection. These are the limits of
  go-qrl.

~~~sh
npx korythos node --allowed-origins https://app.example --allowed-hosts dev.example
~~~

## Contract console logging

`korythosqrvm` can print debug logs emitted from Hyperion contracts through
`@theqrl/korythos/console.hyp`:

~~~solidity
import "@theqrl/korythos/console.hyp";

contract Sample {
    function store(uint256 value) public {
        console.log("value", value);
    }
}
~~~

Logs are enabled by default on `korythosqrvm`. Disable them with
`networks.korythosqrvm.consoleLog: false`. HTTP go-qrl networks accept the same
config field for shared config compatibility, but they do not print contract
console logs.

See [Contract console logging](../guides/console-log.md) for supported
signatures, formatting, and limitations.

## Supported local RPC behavior

`korythosqrvm` supports the QRL JSON-RPC methods implemented by the underlying local
VM provider. Korythos handles these methods directly:

- `qrl_chainId`
- `qrl_accounts`
- `qrl_requestAccounts`
- `qrl_gasPrice`, `qrl_maxPriorityFeePerGas`
- `qrl_sendRawTransaction`
- `qrl_sign` (for accounts configured with a seed)
- `qrl_signTransaction` (for accounts configured with a seed): the
  transaction of a request, signed and not sent, as `tx` and as its bytes
  `raw`, which `qrl_sendRawTransaction` takes. As a go-qrl node does, it wants
  `gas`, `maxFeePerGas`, `maxPriorityFeePerGas` and `nonce` named, and checks
  nothing of them but that the fee is not above the cap of the node
- `qrl_pendingTransactions`
- `qrl_newFilter`, `qrl_newBlockFilter`,
  `qrl_newPendingTransactionFilter`
- `qrl_getFilterChanges`, `qrl_getFilterLogs`, `qrl_uninstallFilter`
  (polling filters expire after five minutes of inactivity, as in go-qrl)
- `qrl_subscribe`, `qrl_unsubscribe` (push notifications; served to
  WebSocket clients by `korythos node`)

The provider mirrors the go-qrl node's compatibility surface, so tooling that
probes the connection on startup works against `korythosqrvm` too:

- `net_version`, `net_listening`, `net_peerCount`
- `web3_clientVersion`, `web3_sha3` (keccak-256, like go-qrl)
- `rpc_modules`: the modules of methods the network has (`debug`, `net`,
  `qrl`, `rpc`, `txpool`, `web3`), each with its version
- `qrl_syncing`
- `qrl_getBlockReceipts`, by the number, the tag or the hash of a block
- `qrl_getHeaderByNumber` and `qrl_getHeaderByHash`: the header of a block,
  which is the block without its size, its transactions and its withdrawals
- `qrl_getProof`: an account with the nodes of the state trie that prove it
  against the state root of a block, and the storage slots asked for, each
  with its value and the nodes of the storage trie that prove it. An account
  or a slot that is not there is proven not to be. As a go-qrl node does, it
  wants the account and the slots (which may be `[]` or `null`), and takes
  the block after them, by its number, a tag or its hash
- `qrl_getRawTransactionByHash`, `qrl_getRawTransactionByBlockNumberAndIndex`
  and `qrl_getRawTransactionByBlockHashAndIndex`: the bytes of a transaction,
  as `qrl_sendRawTransaction` takes them, and `0x` where there is no such
  transaction. A transaction that came by `qrl_sendRawTransaction` is
  answered as it came. One that `qrl_sendTransaction` sent for an account
  without a seed was never signed, so its bytes hold zeros for its signature
  and its public key, and cannot be sent again
- `qrl_createAccessList`: the accounts and the storage slots a transaction
  touches, but for its sender, its receiver and the precompiles, with the gas
  it uses when it is given that list. A transaction that fails is answered
  with its list and its failure as `error`. The block may be named by its
  number, a tag or its hash, and is the pending one if none is named
- `qrl_fillTransaction`: the transaction `qrl_sendTransaction` would send for
  a request, with its fees, its nonce and its gas filled in, as `tx` and as
  its bytes `raw`. It is not signed and not sent: its signature and its
  public key are zeros
- `txpool_status`, `txpool_content`, `txpool_contentFrom` and
  `txpool_inspect`: the transactions that wait to be mined, by their sender
  and their nonce. With `automine` on there are none, since each is mined as
  it comes; and none is ever `queued`, since a transaction with a nonce above
  the next one is refused
- `qrl_feeHistory`: the base fee and the share of its gas that was used, block
  by block, and what the transactions of each block paid the coinbase at the
  percentiles asked for. As a go-qrl node does, it wants all three
  parameters (the percentiles may be `[]` or `null`), answers for no more
  than 1024 blocks, and counts the pending block as the last one when asked
  for `pending`
- `qrl_getBlockTransactionCountByNumber` / `...ByHash`
- `qrl_getTransactionByBlockNumberAndIndex` / `...ByBlockHashAndIndex`
- `debug_traceCall`, `debug_traceTransaction` (go-qrl-shaped `structLogs`,
  or what one of the native tracers of go-qrl answers when `tracer` names
  it: `callTracer`, `flatCallTracer`, `prestateTracer`, `4byteTracer`,
  `noopTracer` or `muxTracer`; see the
  [stack traces guide](../guides/stack-traces.md))
- `debug_traceBlockByNumber`, `debug_traceBlockByHash`, `debug_traceBlock`:
  the trace of every transaction of a block, as `{ txHash, result }`, each
  run on the state the one before it left. `debug_traceBlock` takes the
  bytes of a block, and takes one the chain does not have if it has the
  block before it and the transactions are signed. `pending` is the block
  that is being made. The first block of the chain has nothing to trace
  (`genesis is not traceable`)
- `debug_intermediateRoots`: the state root after each transaction of a
  block
- `debug_getRawHeader`, `debug_getRawBlock`, `debug_getRawReceipts`,
  `debug_getRawTransaction`: the bytes go-qrl keeps a header, a block, the
  receipts of a block and a transaction in. The hash of the bytes of a
  header is the hash of the block, and the `size` of a block is the length
  of its bytes
- `debug_dumpBlock`, `debug_accountRange`: the accounts of the state a block
  left, each with its balance, nonce, storage root, code and storage.
  `debug_accountRange` answers with some of them at a time, in the order of
  the state trie, and with where the next ones start as `next`
- `debug_storageRangeAt`: the storage of an account as a transaction of a
  block found it, some slots at a time
- `debug_getModifiedAccountsByNumber`, `debug_getModifiedAccountsByHash`:
  the accounts a block changed, or the blocks from one to another
- `debug_preimage`: what a hash is the hash of, for the addresses of the
  accounts of the state and the storage slots they wrote to
- `debug_getAccessibleState`: the first block, from one to another, whose
  state is there. `korythosqrvm` keeps the state of every block
- `debug_setHead`: takes the chain back to an older block. The blocks after
  it are gone with their transactions, what waited to be mined is dropped,
  and the snapshots of `qrl_snapshot` that were taken after that block have
  nothing to go back to
- `debug_getBadBlocks`, `debug_traceBadBlock`: the local network makes its
  blocks itself and has no bad one, so the first answers with `[]` and the
  second with `bad block 0x… not found`

The `debug_*` methods take their parameters as go-qrl does. Some of them are
numbers of JSON and not numbers in hex: the index of the transaction and the
count of `debug_storageRangeAt`, the count of `debug_accountRange`, and the
blocks of `debug_getModifiedAccountsByNumber`.

As in go-qrl, block hashes, transaction hashes and storage keys are 64 bytes.
A method that takes a hash, such as `qrl_getBlockByHash` or
`qrl_getTransactionReceipt`, rejects a 32-byte value. `qrl_getStorageAt` also
takes a shorter key, such as `0x0`, and pads it on the left to 64 bytes.

Blocks, transactions and receipts carry the fields go-qrl gives them. A
transaction has `gasPrice`, `accessList`, `descriptor`, `extraParams`,
`publicKey` and `signature`, a receipt has `type`, and a block has `size` and
`withdrawals`. Where go-qrl answers `null`, so does the local network: `to`
for a deployment, `contractAddress` for a transaction that deploys nothing,
`blockHash`, `blockNumber` and `transactionIndex` for a pending
transaction, and `hash` and `miner` for the pending block and its header,
which is not sealed yet. No other field is given: the input of a transaction is `input`,
its gas limit is `gas`, its fees are `maxFeePerGas` and
`maxPriorityFeePerGas`, and a receipt is read with
`qrl_getTransactionReceipt`.

The local provider also supports local test helpers such as:

- `qrl_snapshot`
- `qrl_revert`
- `qrl_mine`
- `qrl_increaseTime`
- `qrl_setNextBlockTimestamp`

For example:

~~~js
const snapshot = await network.provider.send("qrl_snapshot");
await network.provider.send("qrl_mine");
await network.provider.send("qrl_revert", [snapshot]);
~~~

## Time manipulation

`korythosqrvm` keeps the time of the clock, as a go-qrl node does: the genesis
block has the time the network was started at, and a mined block has the time
it is mined at, or `parent + 1` second where the clock is not past its parent.
Time-dependent contracts (vesting, timelocks, deadlines) are tested with the
time helpers:

~~~js
// Shift the next block (and, through parent chaining, all later blocks)
// forward by one hour. Returns the cumulative total of all increases as a
// decimal string.
const total = await network.provider.send("qrl_increaseTime", [3600]);

// One-shot absolute timestamp for the next mined block. Must be greater
// than the latest block timestamp.
const latest = await network.provider.send("qrl_getBlockByNumber", [
  "latest",
  false,
]);
const now = parseInt(latest.timestamp, 16);
await network.provider.send("qrl_setNextBlockTimestamp", [now + 86400]);

// Explicit qrl_mine timestamps take precedence over both helpers.
await network.provider.send("qrl_mine", [{ timestamp: now + 90000 }]);
~~~

To start the chain at a date of your choice, set `initialDate` (ISO 8601) on
the network config. The chain then leaves the clock: every mined block gets
`parent + 1` second, so a run gives the same timestamps every time.

~~~js
korythosqrvm: {
  qrlJsMonorepoPath: process.env.QRLJS_MONOREPO_PATH,
  initialDate: "2026-01-01T00:00:00Z",
},
~~~

`qrl_increaseTime` shifts the next mined block: its time is the increase on
top of the time it would have had. Later blocks follow from their parent, so
the chain stays ahead of the clock until the clock catches up.
`qrl_snapshot`/`qrl_revert` also restore pending time state.

With `automine: false`, the timestamp of the block under assembly is FROZEN
the moment its first transaction executes (so the mined header always
matches what the contracts observed). Time manipulation performed after that
point applies to the FOLLOWING block, is validated against the frozen
timestamp, and explicit `qrl_mine` options are rejected while transactions
are pending.

## Transaction failures

`korythosqrvm` reports a failed execution the way a go-qrl node does:

- `qrl_sendTransaction` returns the hash of a transaction that reverts. The
  transaction is mined, and the failure is in its receipt (status `0x0`).
- `qrl_call` and `qrl_estimateGas` throw a provider error. A revert that left
  data has the code `3` and the raw revert payload in `error.data`; a revert
  without data, or any other failure, has the code `-32000` and no data.
- The message of a revert is `execution reverted`. When the payload is a
  standard `Error(string)` or `Panic(uint512)`, the reason follows it, e.g.
  `execution reverted: locked` or
  `execution reverted: arithmetic underflow or overflow`. Custom errors stay
  decodable from `error.data`.
- A Hyperion stack trace (`at Contract.function (file:line)` per frame) is
  appended below the message; see the
  [stack traces guide](../guides/stack-traces.md).
- Gas estimation of a reverting transaction fails before anything is sent;
  pass an explicit `gas` value to submit a transaction you expect to revert.
- A request is read as go-qrl reads one. The call data is `input`, or `data`
  for older clients; a request with both that differ is refused. The gas
  limit is `gas`: `gasLimit` and `gasPrice` are not fields go-qrl knows, and
  are passed over on both networks. An `accessList` is taken, and charged
  for. A `chainId` that is not the network's is refused, and so is a
  transaction with neither `to` nor call data.
- A transaction that is refused before it runs is refused as go-qrl refuses
  it, in its words and with the code `-32000`:
  `insufficient funds for gas * price + value: balance 1000, tx cost
  4200000000021001, overshot 4200000000020001`,
  `nonce too low: next nonce 6, tx nonce 0`,
  `intrinsic gas too low: gas 1, minimum needed 21000`,
  `exceeds block gas limit`,
  `tx fee (4.00 quanta) exceeds the configured cap (1.00 quanta)`,
  `oversized data: transaction size 138394, limit 131072`,
  `max initcode size exceeded: code size 49153, limit 49152`,
  `transaction underpriced: gas tip cap 0, minimum needed 1`,
  `invalid sender: invalid chain id for signer: have 5 want 1337`, and so on.
  A transaction with more than one thing wrong is refused for the one go-qrl
  looks at first: the fee it could pay, its size, the size of the code it
  makes a contract from, its gas limit, its tip against its fee cap, the gas
  it takes to start, its tip against the least the node takes, who signed
  it, and then its nonce and what its sender holds.
- A call or an estimation that fails without reverting says what go-qrl says:
  `out of gas`, `invalid opcode: INVALID`, `invalid jump destination`,
  `stack underflow` (go-qrl adds the sizes it compared), and so on. A method
  the network does not have is answered with
  `the method qrl_x does not exist/is not available`, and a `qrl_getLogs`
  range that ends before it starts with `invalid block range params`.
- `qrl_coinbase` and `qrl_mining` are answered by `korythosqrvm` only. A
  go-qrl node has neither; the coinbase of a block is its `miner` field.
- The methods a go-qrl node has that `korythosqrvm` does not are about the
  node itself and not about the chain: `admin_*`, `miner_*`, `engine_*`, and
  the `debug_*` methods that read its database, profile its process or write
  to its disk (`debug_chaindbProperty`, `debug_dbGet`, `debug_gcStats`,
  `debug_cpuProfile`, `debug_printBlock`, `debug_traceChain`,
  `debug_standardTraceBlockToFile`, and so on).
- A trace is made of `structLogs`, or by one of the tracers of go-qrl that
  are written in Go, which answer here what they answer on a go-qrl node. A
  go-qrl node also runs a tracer that is written in JavaScript: one it has
  by name (`opcountTracer`, `bigramTracer`, `trigramTracer`,
  `unigramTracer`, `qrvmdisTracer`), or the code of one given as `tracer`.
  `korythosqrvm` refuses those. The `timeout` of a trace is read, and
  refused if Go would not read it as a duration, but a trace is not cut
  short at it.
- The steps of a trace are those of go-qrl, each with the same `gasCost`,
  `storage`, `refund` and `returnData`, and the step at which a call fails
  with what its instruction would have cost and the `error` go-qrl has
  there. One thing is not the same: a `gasCost` of more than 2^53 - 1 is
  rounded to the nearest number JavaScript can hold. Only the step at which
  a run fails for asking for more than 128 GiB of memory has such a cost.
- The bytes of a header and of a block are made up as those of go-qrl, and
  are not the same length: a go-qrl node that mines by itself writes 24
  bytes of `extraData` into each block, and `korythosqrvm` writes none.
- `debug_getAccessibleState` and `debug_storageRangeAt` answer where a
  go-qrl node with its default settings does not: that one has no answer to
  the first (`state history is not yet available in path-based scheme`), and
  none to the second for a contract the block itself changed (`missing trie
  node`).
- `debug_preimage` knows the addresses and the storage slots of the state. A
  go-qrl node knows the ones it has written to its database, if it was
  started with `--cache.preimages`, and without that `debug_dumpBlock` and
  `debug_accountRange` name no account there. `korythosqrvm` names them all.
- A method that is given too many parameters or too few says what go-qrl
  says: `too many arguments, want at most 2`,
  `missing value for required argument 0`. A parameter that cannot be read
  is refused in the words of go-qrl too, with its code `-32602`:
  `invalid argument 0: json: cannot unmarshal non-string into Go value of
  type common.Address`, `invalid argument 1: hex string without 0x prefix`,
  `invalid argument 0: json: cannot unmarshal hex number with leading zero
  digits into Go struct field TransactionArgs.gas of type hexutil.Uint64`.
  The parameters are read as go-qrl reads them. They are read in their
  order, so the first that cannot be read is the one that is refused, and
  that before one that is too many. A `null` is what Go makes of one: no
  block where the block may be left out, `false`, a request of nothing. And
  what go-qrl reads without asking more of it is read here: an address in
  any case of its letters, which is not held to its checksum, a quantity or
  some bytes of no digits at all. `qrl_getBlockByNumber` and
  `qrl_getBlockByHash` want their second parameter, as on a go-qrl node.
- Bytes that are no transaction or no block are refused as go-qrl refuses
  them, but not always in the words of the decoder of Go
  (`rlp: expected input list for types.DynamicFeeTx`).
- The names of filters and of subscriptions count up from `0x1`. Those of a
  go-qrl node are 16 bytes it draws at random.
- A go-qrl node signs the transaction it sends for one of its accounts, and
  so does `korythosqrvm` for an account that is configured with its `seed`.
  An account without a seed still sends, which a go-qrl node has no way to
  do: its transaction has a `descriptor` of `0x000000` and zeros for its
  `signature` and its `publicKey`.
- A transaction with a nonce above the next one is refused (`nonce too
  high`), as is one that offers less than the base fee. A go-qrl node takes
  both and keeps them waiting, which a chain that mines every transaction
  as it comes cannot do.

Two network options change this, for tests that want it otherwise:

~~~js
korythosqrvm: {
  qrlJsMonorepoPath: process.env.QRLJS_MONOREPO_PATH,
  throwOnTransactionFailures: true,
  throwOnCallFailures: false,
},
~~~

With `throwOnTransactionFailures: true`, `qrl_sendTransaction` (with automine)
throws when the transaction reverts. The transaction IS still mined: the error
carries `error.transactionHash`, which also follows the reason in the message
(`execution reverted: locked (tx: 0x…)`), so the receipt stays queryable, and
the stack trace is appended. With `automine: false` nothing throws; the failure
is only visible in the receipt after `qrl_mine`.

With `throwOnCallFailures: false`, `qrl_call` returns the raw revert data
instead of throwing. A call that is refused before it runs throws all the
same: it has run nothing, and has nothing to return.

## Differences from HTTP go-qrl networks

`korythosqrvm` does not connect to a go-qrl node and does not use node-managed
accounts. Accounts are configured in `korythos.config.js`.

HTTP networks can use locally signed QRL extended seeds or `accounts: "remote"`.
A transaction that is signed locally for an HTTP network is checked before it
is signed; see [Accounts](../config/README.md#accounts).
`korythosqrvm` uses configured local account objects instead. A local account can
optionally include a seed. With it, what the account sends with
`qrl_sendTransaction` is signed, and `qrl_sign` and `qrl_signTransaction` are
answered for it; the seed must derive the configured address. Two signatures
of one transaction differ, as those of go-qrl do, so the hash of a
transaction a seeded account sends is not the same from run to run.

`korythosqrvm` rejects `eth_*` RPC methods. Use `qrl_*` methods only.

`korythosqrvm` accepts signed QRL transactions through `qrl_sendRawTransaction`.
It verifies the ML-DSA signature and public key, then validates the local chain
id and current account nonce before execution.

Chain id validation is applied to HTTP networks with configured `chainId`.
`korythosqrvm` exposes its configured chain id directly from the in-process provider.

go-qrl takes the `prevRandao` of a block from the beacon chain. `korythosqrvm`
has none, so every block derives its own from the block before it:
`block.prevrandao` differs from block to block, and is the same in every run.

`blockhash` answers for the 256 blocks before the current one, as in go-qrl.

## Common errors

If the QRL runtime cannot be loaded, Korythos throws `BDLR123`. With installed
packages this normally means the development override (`QRLJS_MONOREPO_PATH`
/ `qrlJsMonorepoPath`) points at a missing or unbuilt checkout — a set
override never falls back to the released packages. Unset the override or build
the checkout it points to (see Requirements above). Without an override the
released `@theqrl` runtime packages are missing from `node_modules`; run
`npm install` again.

If a config includes `url` under a `korythosqrvm` network, config validation fails.
`korythosqrvm` is not an HTTP network.

If a local account address is malformed, config validation fails. Use native QRL
addresses, not Ethereum-style `0x` addresses.

If deployment fails because the sender is not managed, set `from` to one of the
addresses in `networks.korythosqrvm.accounts` or pass `{ from }` explicitly.

If a transaction fails with `insufficient funds for gas * price + value`, the
balance of the sender does not cover the value and the fee (the gas limit times the most
the transaction pays for a unit of gas). Give the account a larger `balance`,
or set `initialBaseFeePerGas: 0` to have no base fee; see [Fees](#fees).

## When to use HTTP instead

Use an HTTP go-qrl network instead of `korythosqrvm` when you need to validate:

- private-network ports and connectivity,
- node-managed accounts,
- remote-node account management and signing behavior,
- consensus and transaction-pool behavior of the actual node,
- behavior that depends on the actual go-qrl node.
