# Running a standalone local node

`korythos node` starts an HTTP and WebSocket JSON-RPC server on top of the
in-process local QRL network, so external clients — frontends, wallets,
scripts in other languages, or a second Korythos process — can connect to it.

~~~sh
$ npx korythos node
Started HTTP and WebSocket JSON-RPC server at http://localhost:8545/

Accounts
========
Account #0: Q0101…0101 (1000000000000 wei)
~~~

The process keeps running and serves the chain until stopped (Ctrl+C shuts it
down gracefully). State lives as long as the process: deploy once, then keep
interacting from any number of clients.

## What it serves

The endpoint is the same `korythosqrvm` provider used by `korythos test`/`run`, so
the network's full config applies: accounts, `initialDate`, failure flags,
`allowUnlimitedContractSize`, `consoleLog`, `stackTraces`. Everything the
local network supports works over the wire:

- the `qrl_*` method surface plus the go-qrl compatibility probes
  (`net_*`, `web3_*`),
- local helpers: `qrl_mine`, `qrl_snapshot`/`qrl_revert`,
  `qrl_increaseTime`, `qrl_setNextBlockTimestamp`,
- log, block, and pending-transaction filters (`qrl_newFilter`,
  `qrl_newBlockFilter`, `qrl_newPendingTransactionFilter`,
  `qrl_getFilterChanges`, `qrl_getFilterLogs`, `qrl_uninstallFilter`),
- pending transaction inspection through `qrl_pendingTransactions`,
- signed transaction submission through `qrl_sendRawTransaction`,
- signing through `qrl_sign` and `qrl_signTransaction` for accounts
  configured with a seed, whose transactions are signed as a go-qrl node
  signs them,
- `debug_traceCall` / `debug_traceTransaction`, and the other `debug_*`
  methods of a go-qrl node that are about the chain: block traces, raw
  blocks, state dumps and `debug_setHead`,
- a failed call returns the code `3` and its revert `data` through the
  JSON-RPC error object, as go-qrl does; a failed transaction returns its
  hash, and the failure is in its receipt,
- contract `console.log` output prints in the **node's** terminal.

Batches are executed per-request (one failing entry does not abort the
batch); ids map 1:1.

## Options

~~~sh
npx korythos node --hostname 127.0.0.1 --port 8545
~~~

- `--hostname` (default `localhost`) — note `localhost` may resolve to the
  IPv6 `::1`; pass `127.0.0.1` explicitly for IPv4-only clients.
- `--port` (default `8545`; `0` picks a free port, printed in the startup
  line).

The node always serves the reserved `korythosqrvm` network from your config.
Passing another name through `--network` is rejected; the task never proxies to
an HTTP network.

## Connecting a second Korythos process

Add an HTTP network pointing at the node; with `accounts: "remote"` the
node's local accounts are used and transactions need no local signing:

~~~js
networks: {
  nodeHttp: {
    url: "http://127.0.0.1:8545",
    accounts: "remote",
  },
},
~~~

~~~sh
npx korythos test --network nodeHttp
~~~

## Local signing

`qrl_sendRawTransaction` verifies the ML-DSA signature and public key before
executing a transaction. The signed transaction must use the local chain id
and the sender's current nonce.

An account can optionally include its extended QRL seed. With it, what the
account sends with `qrl_sendTransaction` is signed, as a go-qrl node signs
for an account it holds the keys of, and `qrl_sign` and
`qrl_signTransaction` are answered for it:

~~~js
accounts: [
  {
    address: process.env.KORYTHOS_QRVM_ADDRESS,
    seed: process.env.KORYTHOS_QRVM_SEED,
    balance: "1000000000000000000000000",
  },
],
~~~

The seed must derive the configured address. Accounts without a seed continue
to support normal local transactions, which are then not signed, but cannot
be used with `qrl_sign` or `qrl_signTransaction`. Two signatures of one
transaction differ, so the hash of a transaction a seeded account sends is
not the same from run to run. The node banner never prints the seed.

## WebSocket subscriptions

WebSocket clients can subscribe to push notifications with `qrl_subscribe`
(go-qrl wire format; notifications arrive as `qrl_subscription` messages):

- `newHeads` — every mined block header,
- `newPendingTransactions` — pending pool admissions as hashes, or full
  transaction objects when the optional second parameter is `true`,
- `logs` — logs matching optional `address`/`topics` criteria, of the
  blocks that are mined after the subscription is made,
- `syncing` — accepted as on a go-qrl node, and told nothing: a network of
  one node never catches up with another.

Subscriptions belong to the WebSocket connection that created them: other
connections cannot observe or remove them, and closing the connection cleans
them up. `qrl_unsubscribe` of a subscription the connection does not have
is refused as go-qrl refuses it, with `subscription not found`. Over plain
HTTP there is no connection to push through: `qrl_subscribe` is refused with
`notifications not supported`, and `qrl_unsubscribe` finds no subscription.

## Limitations

- Installed polling filters expire after five minutes of inactivity (as in
  go-qrl); each `qrl_getFilterChanges`/`qrl_getFilterLogs` call refreshes
  the deadline. WebSocket subscriptions do not expire — they live until
  unsubscribed or disconnected.
