# QRL Korythos

QRL Korythos is a QRL-only smart contract development toolchain based on
Hardhat/Buidler `v1.3.3`.

This repository is intentionally a new project, not a GitHub fork. The first
commit imports the exact upstream `v1.3.3` source tree, and QRL support is added
on top as focused commits.

## Getting Started

Start with [docs/README.md](docs/README.md) for the documentation index, [docs/tutorial/README.md](docs/tutorial/README.md) for a step-by-step walkthrough, or [docs/getting-started.md](docs/getting-started.md) for the compact setup guide. The getting-started guide covers
installation, `korythosqrvm`, HTTP go-qrl networks, Hyperion `.hyp` contracts, tests,
scripts, and the `kre.qrl` runtime helpers. For the korythosqrvm guide, see
[docs/korythos-qrvm/README.md](docs/korythos-qrvm/README.md). For the full configuration reference,
see [docs/config/README.md](docs/config/README.md). For project setup, see
[docs/guides/project-setup.md](docs/guides/project-setup.md). For compile details, see
[docs/guides/compile-contracts.md](docs/guides/compile-contracts.md). For deployment, see
[docs/guides/deploying.md](docs/guides/deploying.md). For scripts, see
[docs/guides/scripts.md](docs/guides/scripts.md). For TypeScript projects, see
[docs/guides/typescript.md](docs/guides/typescript.md). For VS Code debugging, see
[docs/guides/vscode-tests.md](docs/guides/vscode-tests.md). For task automation, see
[docs/guides/create-task.md](docs/guides/create-task.md). For plugin development, see
[docs/guides/create-plugin.md](docs/guides/create-plugin.md) and
[docs/advanced/building-plugins.md](docs/advanced/building-plugins.md). For the interactive console, see
[docs/guides/buidler-console.md](docs/guides/buidler-console.md). For troubleshooting, see
[docs/troubleshooting/common-problems.md](docs/troubleshooting/common-problems.md). For error codes, see
[docs/troubleshooting/error-codes.md](docs/troubleshooting/error-codes.md).
For verbose logging, see
[docs/troubleshooting/verbose-logging.md](docs/troubleshooting/verbose-logging.md).
For runtime details, see [docs/advanced/korythos-runtime-environment.md](docs/advanced/korythos-runtime-environment.md).

## Direction

- Target QRL/Zond, not Ethereum compatibility.
- Prefer direct `qrl_*` JSON-RPC methods over `eth_*` compatibility fallbacks.
- Use QRL addresses (`Q` + 128 hex characters) as the native address format.
- Use ML-DSA-87 wallet signing for local accounts.
- Keep external-library compatibility shims only where avoiding them would
  require forking that external dependency.

## Current State

This branch contains the QRL-specific runtime, Hyperion compilation flow,
QRL address handling, ML-DSA-87 signing, `korythosqrvm` in-process testing, and live
go-qrl HTTP provider support. Legacy Ethereum/EVM/Solidity surfaces have been
removed where they are not needed, or rejected explicitly where preserving the
old input boundary makes configuration errors clearer.
