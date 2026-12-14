# TypeScript projects

QRL Korythos can load TypeScript config files, discover TypeScript tests, and run
TypeScript scripts when `typescript` and `ts-node` are installed in the project.
This support is for QRL and Hyperion workflows; it does not add Ethers, Waffle,
Truffle, Solidity, or Ethereum-specific plugins.

## Install TypeScript support

Install QRL Korythos together with TypeScript and ts-node:

~~~sh
npm install --save-dev @theqrl/korythos typescript ts-node
~~~

Add Node.js and Mocha types if your config, tests, or scripts use Node
globals such as `process`, or Mocha globals such as `describe` and `it`:

~~~sh
npm install --save-dev @types/node @types/mocha
~~~

TypeScript support is detected from the local project installation. Do not rely
on a global Korythos installation for TypeScript projects.

## tsconfig.json

A small project config is enough for Korythos config files, tests, and scripts:

~~~json
{
  "compilerOptions": {
    "target": "es2019",
    "module": "commonjs",
    "moduleResolution": "node",
    "esModuleInterop": true,
    "resolveJsonModule": true,
    "strict": true,
    "types": ["node", "mocha"]
  },
  "include": ["korythos.config.ts", "scripts", "test"]
}
~~~

QRL Korythos sets `TS_NODE_FILES=true` when it loads TypeScript support, so
`ts-node` reads files from `tsconfig.json` during config, task, and script
execution.

## korythos.config.ts

Use `korythos.config.ts` instead of `korythos.config.js`:

~~~ts
import { task } from "@theqrl/korythos/config";

const localAccountAddress = "Q" + "01".repeat(64);
const accounts =
  process.env.QRL_ACCOUNT_SEED === undefined
    ? []
    : [process.env.QRL_ACCOUNT_SEED];

task("accounts", "Prints QRL accounts", async (_, { network }) => {
  const qrlAccounts = await network.provider.send("qrl_accounts");
  for (const address of qrlAccounts) {
    console.log(address);
  }
});

export default {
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
      blockGasLimit: 30000000,
    },
    qrl: {
      url: process.env.QRL_RPC_URL || "http://127.0.0.1:33462",
      accounts,
    },
  },
};
~~~

QRL Korythos looks for `korythos.config.ts` before `korythos.config.js` when
TypeScript support is available.

## TypeScript tests

The `test` task discovers both `.js` and `.ts` files under the configured tests
path:

~~~text
test/
  sample-test.ts
~~~

For type-checked tests, import the runtime object explicitly:

~~~ts
import { strict as assert } from "assert";
import hre from "@theqrl/korythos";

describe("network", function () {
  it("returns QRL accounts", async function () {
    const accounts = await hre.network.provider.send("qrl_accounts");
    assert.ok(Array.isArray(accounts));
  });
});
~~~

Run it like any other QRL Korythos test:

~~~sh
npx korythos test --network korythosqrvm
~~~

Korythos also injects runtime globals such as `network` and `qrl` when tests
run, but explicit `hre` imports are easier to type-check in strict projects.

## TypeScript scripts

TypeScript scripts can be run with `korythos run`:

~~~ts
import hre from "@theqrl/korythos";

async function main() {
  const Sample = await hre.qrl.getContractFactory("Sample");
  const sample = await Sample.deploy();

  console.log("Contract:", sample.address);
  console.log("Transaction:", sample.deployTransactionHash);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
~~~

Run the script with the selected QRL network:

~~~sh
npx korythos run scripts/deploy.ts --network korythosqrvm

QRL_RPC_URL=http://127.0.0.1:33462 \
QRL_ACCOUNT_SEED=<qrl-extended-seed> \
npx korythos run scripts/deploy.ts --network qrl
~~~

## Limitations

- TypeScript support depends on local `typescript` and `ts-node` packages.
- The global Korythos execution mode does not enable TypeScript project support.
- This fork does not provide Ethereum plugin type extensions such as Ethers or
  Waffle helpers.
- QRL contract helpers live under `hre.qrl` and use QRL addresses and `qrl_*`
  JSON-RPC methods.
