# Creating a plugin

Plugins are reusable Korythos configuration. They are useful when a task,
runtime helper, or config extension should be shared across multiple projects.

This guide creates a small QRL-compatible plugin that:

- adds a task,
- reads QRL accounts through `qrl_accounts`,
- adds a helper to the Korythos Runtime Environment.

For a deeper reference, see [Building plugins](../advanced/building-plugins.md).

## Start in your config

Before publishing a plugin, prototype the behavior in `korythos.config.js`:

~~~js
task("qrl-accounts", "Prints QRL accounts").setAction(async (_, { network }) => {
  const accounts = await network.provider.send("qrl_accounts");

  for (const account of accounts) {
    console.log(account);
  }
});

module.exports = {
  defaultNetwork: "korythosqrvm",
};
~~~

Run it with:

~~~sh
npx korythos qrl-accounts --network korythosqrvm
~~~

If the behavior is useful in more than one project, move it into a plugin.

## Create the package

Create a new package:

~~~sh
mkdir korythos-example-plugin
cd korythos-example-plugin
npm init --yes
~~~

Add Korythos as a peer dependency and development dependency:

~~~json
{
  "name": "korythos-example-plugin",
  "version": "0.1.0",
  "main": "index.js",
  "peerDependencies": {
    "@theqrl/korythos": "^1.3.3"
  },
  "devDependencies": {
    "@theqrl/korythos": "^1.3.3"
  }
}
~~~

## Add a plugin entrypoint

Create `index.js`:

~~~js
const { extendEnvironment, task } = require("@theqrl/korythos/config");

module.exports = function qrlExamplePlugin() {
  task("qrl-accounts", "Prints QRL accounts").setAction(
    async (_, { network }) => {
      const accounts = await network.provider.send("qrl_accounts");

      for (const account of accounts) {
        console.log(account);
      }
    }
  );

  extendEnvironment((kre) => {
    kre.qrlExample = {
      async accounts() {
        return kre.network.provider.send("qrl_accounts");
      },
    };
  });
};
~~~

The exported function is called when the plugin is loaded with `usePlugin()`.

## Load the plugin

Install the plugin in a Korythos project and load it from
`korythos.config.js`:

~~~js
usePlugin("korythos-example-plugin");

module.exports = {
  defaultNetwork: "korythosqrvm",
  networks: {
    korythosqrvm: {
      qrlJsMonorepoPath: process.env.QRLJS_MONOREPO_PATH,
      accounts: [
        {
          address: "Q" + "01".repeat(64),
          balance: "1000000000000000000000000",
        },
      ],
    },
  },
};
~~~

Run the plugin task:

~~~sh
npx korythos qrl-accounts --network korythosqrvm
~~~

Use the runtime helper from a task, script, test, or console:

~~~js
const accounts = await qrlExample.accounts();
~~~

## Add parameters

Plugins can use the same task parameter API as project configs:

~~~js
const { task, types } = require("@theqrl/korythos/config");

task("qrl-balance", "Prints a QRL account balance")
  .addParam("account", "QRL address")
  .addOptionalParam("block", "Block tag", "latest", types.string)
  .setAction(async ({ account, block }, { network }) => {
    const [balance] = await network.provider.send("qrl_getBalance", [
      account,
      block,
    ]);

    console.log(balance);
  });
~~~

Run it with:

~~~sh
npx korythos qrl-balance --account Q... --network qrl
~~~

## Official environment extension example

`@theqrl/korythos-web3` is an official plugin that extends the KRE with the
`Web3` constructor and a connected `web3` instance. Its network API is available
under `web3.qrl`.

~~~js
usePlugin("@theqrl/korythos-web3");

task("web3-accounts", "Prints QRL accounts", async (_, { web3 }) => {
  console.log(await web3.qrl.getAccounts());
});
~~~

## Keep it QRL-compatible

QRL-compatible plugins should prefer:

- `qrl_*` JSON-RPC methods,
- `kre.qrl` helpers,
- Hyperion `.hyp` artifacts,
- QRL addresses,
- korythosqrvm and HTTP go-qrl networks.

Avoid assuming Ethereum private keys, Ethers.js signers, or Ethereum Web3
providers, Ganache, Truffle, Waffle, Buidler EVM, or Solidity-only compiler behavior unless
your plugin explicitly implements and documents a compatibility layer.

