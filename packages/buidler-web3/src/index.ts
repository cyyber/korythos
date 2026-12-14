import { extendEnvironment } from "@theqrl/korythos/config";
import {
  KORYTHOS_QRVM_NETWORK_NAME,
  lazyFunction,
  lazyObject,
} from "@theqrl/korythos/plugins";

import { Web3HTTPProviderAdapter } from "./web3-provider-adapter";

export default function () {
  extendEnvironment((env) => {
    env.Web3 = lazyFunction(() => require("@theqrl/web3").Web3);
    env.web3 = lazyObject(() => {
      const Web3 = require("@theqrl/web3").Web3;
      const supportsSubscriptions =
        env.network.name === KORYTHOS_QRVM_NETWORK_NAME;
      return new Web3(
        new Web3HTTPProviderAdapter(env.network.provider, supportsSubscriptions)
      );
    });
  });
}
