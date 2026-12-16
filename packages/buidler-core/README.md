# Korythos

Korythos is a QRL-only smart contract development tool based on the upstream
Hardhat/Buidler `v1.3.3` codebase.

It targets Hyperion `.hyp` contracts, QRL addresses, `qrl_*` JSON-RPC methods, local
in-process tests through `korythosqrvm`, and live go-qrl HTTP networks.

## Installation

~~~sh
npm install --save-dev @theqrl/korythos
~~~

## Getting Started

See the documentation index:

~~~text
docs/README.md
~~~

See the repository guide:

~~~text
docs/getting-started.md
~~~

The guide covers:

- prerequisites and installation,
- project layout,
- `korythosqrvm` configuration,
- HTTP go-qrl network configuration,
- Hyperion `.hyp` compilation,
- tests and deployment scripts,
- `kre.qrl` runtime helpers,
- overloaded function signatures,
- common troubleshooting.

For the full configuration reference, see:

~~~text
docs/config/README.md
~~~

For project setup, see:

~~~text
docs/guides/project-setup.md
~~~

For korythosqrvm details, see:

~~~text
docs/korythos-qrvm/README.md
~~~

For compile details, see:

~~~text
docs/guides/compile-contracts.md
~~~

For deployment details, see:

~~~text
docs/guides/deploying.md
~~~

For script usage, see:

~~~text
docs/guides/scripts.md
~~~

For the interactive console, see:

~~~text
docs/guides/buidler-console.md
~~~

For TypeScript projects, see:

~~~text
docs/guides/typescript.md
~~~

For VS Code debugging, see:

~~~text
docs/guides/vscode-tests.md
~~~

For task automation, see:

~~~text
docs/guides/create-task.md
~~~

For plugin creation, see:

~~~text
docs/guides/create-plugin.md
~~~

For plugin development, see:

~~~text
docs/advanced/building-plugins.md
~~~

For plugin status and compatibility notes, see:

~~~text
docs/plugins/README.md
~~~

For troubleshooting, see:

~~~text
docs/troubleshooting/common-problems.md
~~~

For error codes, see:

~~~text
docs/troubleshooting/error-codes.md
~~~

For verbose logging, see:

~~~text
docs/troubleshooting/verbose-logging.md
~~~

For runtime helper details, see:

~~~text
docs/advanced/korythos-runtime-environment.md
~~~

## Minimal Configuration

~~~js
const accounts =
  process.env.QRL_ACCOUNT_SEED === undefined
    ? []
    : [process.env.QRL_ACCOUNT_SEED];

const localAccountAddress = "Q" + "01".repeat(64);

module.exports = {
  defaultNetwork: process.env.KORYTHOS_DEFAULT_NETWORK || "korythosqrvm",
  networks: {
    korythosqrvm: {
      chainId: 1,
      qrlJsMonorepoPath: process.env.QRLJS_MONOREPO_PATH,
      from: localAccountAddress,
      accounts: [
        {
          address: localAccountAddress,
          balance: "1000000000000000000000000",
        },
      ],
      blockGasLimit: 20000000,
    },
    qrl: {
      url: process.env.QRL_RPC_URL || "http://127.0.0.1:33462",
      accounts,
    },
  },
};
~~~

Run tasks with:

~~~sh
npx korythos compile
npx korythos test --network korythosqrvm
npx korythos run scripts/deploy.js --network qrl
~~~

Local signing uses QRL extended seeds and ML-DSA-87 via
`@theqrl/web3-qrl-accounts`. Legacy mnemonic and raw-key account configs are
intentionally unsupported.
