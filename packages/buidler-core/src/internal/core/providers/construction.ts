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

/**
 * The provider of a network. One that is made to serve a node, as
 * `korythos node` serves the local network, answers a call as it comes: see
 * `wrapQrlProvider`.
 */
export function createProvider(
  networkName: string,
  networkConfig: NetworkConfig,
  paths?: ProjectPaths,
  servesANode: boolean = false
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

  return wrapQrlProvider(provider, networkConfig, servesANode);
}

/**
 * Gives a provider what the configuration of its network says: its
 * accounts, the sender, the gas and the fee of a transaction that names
 * none.
 *
 * A script of a project that calls without naming a sender calls from the
 * `from` of the network, or from its first account. A node does not: a call
 * that names no sender comes from the zero address, as from a go-qrl node.
 * So a provider that serves a node leaves the calls it is asked to make,
 * and the estimations, as they come.
 */
export function wrapQrlProvider(
  provider: IQrlProvider,
  netConfig: Partial<NetworkConfig>,
  servesANode: boolean = false
): IQrlProvider {
  // These dependencies are lazy-loaded because they are really big.
  // We use require() instead of import() here, because we need it to be sync.

  const {
    createCallsAsTheyComeProvider,
    createLocalAccountsProvider,
    createSenderProvider,
  } = require("./accounts");

  const {
    createAutomaticGasPriceProvider,
    createAutomaticGasProvider,
    createFixedGasPriceProvider,
    createFixedGasProvider,
    DEFAULT_GAS_MULTIPLIER,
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

  const belowSender = provider;
  // A node says of a sender or a receiver that is no address what it says:
  // a provider that serves one leaves them to it.
  provider = createSenderProvider(provider, netConfig.from, !servesANode);

  // A node gives a transaction that names no gas the gas it is estimated to
  // need, and one that names no fee the fee it suggests, once it has seen
  // who sends it: as a go-qrl node does. So a provider that serves a node
  // leaves them to it, where the network is configured for nothing else,
  // and the node refuses what it refuses in the order it does.
  const multiplier = netConfig.gasMultiplier ?? DEFAULT_GAS_MULTIPLIER;
  if (netConfig.gas === undefined || netConfig.gas === "auto") {
    if (!servesANode || multiplier !== DEFAULT_GAS_MULTIPLIER) {
      provider = createAutomaticGasProvider(provider, netConfig.gasMultiplier);
    }
  } else {
    provider = createFixedGasProvider(provider, netConfig.gas);
  }

  if (netConfig.gasPrice === undefined || netConfig.gasPrice === "auto") {
    if (!servesANode) {
      provider = createAutomaticGasPriceProvider(provider);
    }
  } else {
    provider = createFixedGasPriceProvider(provider, netConfig.gasPrice);
  }

  if (servesANode) {
    provider = createCallsAsTheyComeProvider(provider, belowSender);
  }

  if (isHttpNetworkConfig) {
    if (netConfig.chainId !== undefined) {
      return createChainIdValidationProvider(provider, netConfig.chainId);
    }
  }

  return provider;
}
