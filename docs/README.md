# QRL Korythos documentation

This directory contains the QRL Korythos documentation. QRL Korythos targets
Hyperion `.hyp` contracts, QRL addresses, `qrl_*` JSON-RPC methods, local
in-process tests through `korythosqrvm`, and live go-qrl HTTP networks.

## Start here

- [Tutorial](tutorial/README.md): a step-by-step walkthrough for a new QRL
  Korythos project.
- [Getting started](getting-started.md): a compact setup guide with one sample
  contract, test, and deployment script.
- [Project setup](guides/project-setup.md): project layout, sample project
  files, generated folders, and network choices.
- [Configuration](config/README.md): network, compiler, path, and account
  configuration.

## Core workflows

- [Compiling contracts](guides/compile-contracts.md): Hyperion `.hyp`
  compilation, artifacts, cache files, and compiler options.
- [Writing scripts](guides/scripts.md): deployment and maintenance scripts that
  use `kre.qrl`.
- [Deploying contracts](guides/deploying.md): korythosqrvm and HTTP go-qrl
  deployment flows.
- [Using the Korythos console](guides/buidler-console.md): interactive REPL
  usage with QRL helpers and direct `qrl_*` RPC calls.
- [Running a standalone local node](guides/node.md): `korythos node` — an
  HTTP/WebSocket JSON-RPC endpoint over the local QRL network.
- [Hyperion stack traces](guides/stack-traces.md): source-mapped stack
  traces for reverts and the `debug_trace*` RPC on `korythosqrvm`.
- [Contract console logging](guides/console-log.md): `console.log` from
  Hyperion contracts on `korythosqrvm`.
- [Creating tasks](guides/create-task.md): custom CLI tasks for QRL projects.
- [Creating plugins](guides/create-plugin.md): a small QRL-compatible plugin walkthrough.
- [QRL Korythos plugins](plugins/README.md): plugin status, loading, and QRL compatibility expectations.

## Networks and tooling

- [korythosqrvm](korythos-qrvm/README.md): in-process QRL VM network for local tests.
- [TypeScript projects](guides/typescript.md): TypeScript setup and runtime
  imports.
- [VS Code tests and scripts](guides/vscode-tests.md): debugging test and script
  runs from VS Code.
- [Korythos Runtime Environment](advanced/korythos-runtime-environment.md):
  runtime globals, `network.provider`, and `kre.qrl`.
- [Building plugins](advanced/building-plugins.md): extending tasks, config, and runtime helpers.

## Troubleshooting

- [Common problems](troubleshooting/common-problems.md): common QRL Korythos
  setup, network, account, ABI, and gas issues.
- [Error codes](troubleshooting/error-codes.md): QRL-focused `BDLRxxx` reference and fixes.
- [Verbose logging](troubleshooting/verbose-logging.md): collecting detailed
  logs from tasks, providers, and RPC calls.

## Removed upstream documentation

This fork intentionally does not include the old Ethereum-specific Buidler
documentation for Buidler EVM, Ganache, Truffle, Waffle, Web3.js, Ethers.js,
Infura, or Solidity-only workflows. Use the QRL-specific guides above instead.

