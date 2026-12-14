import {
  HttpNetworkConfig,
  IQrlProvider,
  KorythosQrvmNetworkConfig,
  NetworkConfig,
  ProjectPaths,
  QrlProvider,
} from "../../../types";
import { KorythosQrvmProvider } from "../../buidler-evm/provider/provider";
import { KORYTHOS_QRVM_NETWORK_NAME } from "../../constants";

import { HttpProvider } from "./http";

export function createProvider(
  networkName: string,
  networkConfig: NetworkConfig,
  paths?: ProjectPaths
): IQrlProvider {
  let provider: QrlProvider;

  if (networkName === KORYTHOS_QRVM_NETWORK_NAME) {
    const korythosQrvmConfig = networkConfig as KorythosQrvmNetworkConfig;
    provider = new KorythosQrvmProvider(korythosQrvmConfig, paths);
  } else {
    const httpNetConfig = networkConfig as HttpNetworkConfig;

    provider = new HttpProvider(
      httpNetConfig.url!,
      networkName,
      httpNetConfig.httpHeaders,
      httpNetConfig.timeout
    );
  }

  return wrapQrlProvider(provider, networkConfig);
}

export function wrapQrlProvider(
  provider: IQrlProvider,
  netConfig: Partial<NetworkConfig>
): IQrlProvider {
  // These dependencies are lazy-loaded because they are really big.
  // We use require() instead of import() here, because we need it to be sync.

  const {
    createLocalAccountsProvider,
    createSenderProvider,
  } = require("./accounts");

  const {
    createAutomaticGasPriceProvider,
    createAutomaticGasProvider,
    createFixedGasPriceProvider,
    createFixedGasProvider,
  } = require("./gas-providers");

  const { createChainIdValidationProvider } = require("./chainId");
  const isHttpNetworkConfig = "url" in netConfig;

  if (isHttpNetworkConfig) {
    const httpNetConfig = netConfig as Partial<HttpNetworkConfig>;

    const accounts = httpNetConfig.accounts;
    if (Array.isArray(accounts)) {
      provider = createLocalAccountsProvider(provider, accounts);
    }
  }

  provider = createSenderProvider(provider, netConfig.from);

  if (netConfig.gas === undefined || netConfig.gas === "auto") {
    provider = createAutomaticGasProvider(provider, netConfig.gasMultiplier);
  } else {
    provider = createFixedGasProvider(provider, netConfig.gas);
  }

  if (netConfig.gasPrice === undefined || netConfig.gasPrice === "auto") {
    provider = createAutomaticGasPriceProvider(provider);
  } else {
    provider = createFixedGasPriceProvider(provider, netConfig.gasPrice);
  }

  if (isHttpNetworkConfig) {
    if (netConfig.chainId !== undefined) {
      return createChainIdValidationProvider(provider, netConfig.chainId);
    }
  }

  return provider;
}
