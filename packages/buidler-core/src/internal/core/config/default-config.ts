import { KorythosConfig } from "../../../types";

const defaultConfig: KorythosConfig = {
  defaultNetwork: "qrl",
  hyperion: {
    version: "local",
    optimizer: {
      enabled: false,
      runs: 200,
    },
  },
  networks: {
    qrl: {
      url: "http://127.0.0.1:33462",
    },
    korythosqrvm: {
      chainId: 1,
      accounts: [],
      automine: true,
      blockGasLimit: 30000000,
    },
  },
  mocha: {
    timeout: 20000,
  },
};

export default defaultConfig;
