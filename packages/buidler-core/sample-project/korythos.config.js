task("accounts", "Prints the list of QRL accounts", async (_, { network }) => {
  const accounts = await network.provider.send("qrl_accounts");

  for (const address of accounts) {
    console.log(address);
  }
});

const accounts =
  process.env.QRL_ACCOUNT_SEED === undefined
    ? []
    : [process.env.QRL_ACCOUNT_SEED];

const localAccountAddress = `Q${"01".repeat(64)}`;

module.exports = {
  // korythosqrvm is the default because it runs tests in-process using the QRL VM
  // runtime bundled with this package. Use --network qrl /
  // KORYTHOS_DEFAULT_NETWORK=qrl to connect to a running HTTP node instead.
  defaultNetwork: process.env.KORYTHOS_DEFAULT_NETWORK || "korythosqrvm",
  networks: {
    qrl: {
      url: process.env.QRL_RPC_URL || "http://127.0.0.1:33462",
      accounts,
    },
    korythosqrvm: {
      chainId: 1,
      // Optional development override: point at a built qrljs-monorepo
      // checkout to replace the runtime bundled with the package.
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
  },
};
