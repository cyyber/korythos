import { resetKorythosContext } from "@theqrl/korythos/plugins-testing";
import { KorythosRuntimeEnvironment } from "@theqrl/korythos/types";
import path from "path";

declare module "mocha" {
  interface Context {
    env: KorythosRuntimeEnvironment;
  }
}

export function useEnvironment(
  projectPath: string,
  networkName = "korythosqrvm"
) {
  let previousConfig: string | undefined;
  let previousCwd: string;
  let previousNetwork: string | undefined;

  beforeEach("Loading Korythos environment", function () {
    previousConfig = process.env.KORYTHOS_CONFIG;
    previousCwd = process.cwd();
    previousNetwork = process.env.KORYTHOS_NETWORK;
    process.chdir(projectPath);
    process.env.KORYTHOS_CONFIG = path.join(projectPath, "buidler.config.js");
    process.env.KORYTHOS_NETWORK = networkName;

    this.env = require("@theqrl/korythos");
  });

  afterEach("Resetting Korythos", function () {
    try {
      if (this.env !== undefined) {
        const currentProvider = this.env.web3.currentProvider;
        if (
          currentProvider !== undefined &&
          typeof currentProvider.disconnect === "function"
        ) {
          currentProvider.disconnect();
        }
      }
    } finally {
      resetKorythosContext();
      process.chdir(previousCwd);
      if (previousConfig === undefined) {
        delete process.env.KORYTHOS_CONFIG;
      } else {
        process.env.KORYTHOS_CONFIG = previousConfig;
      }
      if (previousNetwork === undefined) {
        delete process.env.KORYTHOS_NETWORK;
      } else {
        process.env.KORYTHOS_NETWORK = previousNetwork;
      }
    }
  });
}
