import { EventEmitter } from "events";
import { DeepPartial, DeepReadonly, Omit } from "ts-essentials";

import * as types from "./internal/core/params/argumentTypes";

// Begin config types

// IMPORTANT: This t.types MUST be kept in sync with the actual types.

interface CommonNetworkConfig {
  chainId?: number;
  from?: string;
  gas?: "auto" | number;
  gasPrice?: "auto" | number;
  gasMultiplier?: number;
  /**
   * Contract console logging (development only). Meaningful on the
   * `korythosqrvm` network, where it defaults to enabled; accepted but inert
   * on HTTP networks so shared config files validate everywhere.
   */
  consoleLog?: boolean;
}

export interface OtherAccountsConfig {
  type: string;
}

export interface KorythosQrvmAccountConfig {
  /**
   * Optional extended seed of this account. With it the local network signs
   * what the account sends, as a go-qrl node signs for an account it holds
   * the keys of, and answers `qrl_sign` and `qrl_signTransaction`. Without
   * it the account still sends: the local network takes its transactions
   * unsigned. It is NEVER printed by `korythos node`.
   */
  seed?: string;
  address: string;
  balance?: string | number;
  nonce?: number;
}

export interface KorythosQrvmNetworkConfig extends CommonNetworkConfig {
  accounts?: KorythosQrvmAccountConfig[];
  automine?: boolean;
  loggingEnabled?: boolean;
  blockGasLimit?: number;
  /**
   * Base fee of the genesis block, in planck for a unit of gas: a number or
   * a decimal or 0x string. It defaults to the 100 Shor a go-qrl chain starts
   * at, and then moves with every block as go-qrl moves it. `0` turns the
   * base fee off: it stays 0 and a transaction may pay nothing.
   */
  initialBaseFeePerGas?: string | number;
  /**
   * The most a transaction sent to the node may pay in fees, in Quanta: its
   * gas limit times its `maxFeePerGas`. A go-qrl node refuses one that goes
   * above its `--rpc.txfeecap`, and as there it defaults to 1 and `0` means
   * no cap.
   */
  txFeeCap?: number;
  /**
   * Genesis block timestamp as an ISO 8601 date string. Later blocks are then
   * `parent + 1` second. Without it the chain keeps the time of the clock, as
   * a go-qrl node does. Either way `qrl_increaseTime` /
   * `qrl_setNextBlockTimestamp` shift the time.
   */
  initialDate?: string;
  /**
   * Throw from `qrl_sendTransaction` when an automined transaction reverts
   * (default `false`: like go-qrl, the hash is returned and the failure is
   * in the receipt). The transaction is mined either way; the error carries
   * the revert data and the transaction hash.
   */
  throwOnTransactionFailures?: boolean;
  /**
   * Throw from `qrl_call` when execution reverts (default `true`, as go-qrl
   * does). When disabled the raw revert return data is returned instead.
   */
  throwOnCallFailures?: boolean;
  /**
   * Skip the deployed-code size limit, e.g. for coverage-instrumented
   * contracts. Local testing only.
   */
  allowUnlimitedContractSize?: boolean;
  /**
   * Append Hyperion stack traces (contract, function, file:line) to failed
   * transaction/call errors. Enabled by default when the compile cache and a
   * tracing-capable qrljs build are available.
   */
  stackTraces?: boolean;
  qrlJsMonorepoPath?: string;
}

export type QrlExtendedSeed = string;

export type NetworkConfigAccounts =
  | "remote"
  | QrlExtendedSeed[]
  | OtherAccountsConfig;

export interface HttpNetworkConfig extends CommonNetworkConfig {
  url?: string;
  timeout?: number;
  httpHeaders?: { [name: string]: string };
  accounts?: NetworkConfigAccounts;
}

export type NetworkConfig = HttpNetworkConfig | KorythosQrvmNetworkConfig;

export interface Networks {
  [networkName: string]: NetworkConfig;
}

/**
 * The project paths:
 * * root: the project's root.
 * * configFile: Korythos config filepath.
 * * cache: project's cache directory.
 * * artifacts: artifact's directory.
 * * sources: project's sources directory.
 * * tests: project's tests directory.
 */
export interface ProjectPaths {
  root: string;
  configFile: string;
  cache: string;
  artifacts: string;
  sources: string;
  tests: string;
}

export interface HyperionConfig {
  version: string;
  compilerPath?: string;
  compilerRepositoryUrl?: string;
  optimizer: HyperionOptimizerConfig;
}

export interface HyperionOptimizerConfig {
  enabled: boolean;
  runs: number;
}

export interface KorythosConfig {
  defaultNetwork?: string;
  networks?: Networks;
  paths?: Omit<Partial<ProjectPaths>, "configFile">;
  hyperion?: DeepPartial<HyperionConfig>;
  mocha?: Mocha.MochaOptions;
}

export interface ResolvedKorythosConfig extends KorythosConfig {
  defaultNetwork: string;
  paths: ProjectPaths;
  networks: Networks;
  hyperion: HyperionConfig;
}

// End config types

export interface CompilerInput {
  settings: {
    metadata: { useLiteralContent: boolean };
    optimizer: HyperionOptimizerConfig;
    outputSelection: { "*": { "": string[]; "*": string[] } };
  };
  sources: { [p: string]: { content: string } };
  language: string;
}

/**
 * A function that receives a KorythosRuntimeEnvironment and
 * modify its properties or add new ones.
 */
export type EnvironmentExtender = (env: KorythosRuntimeEnvironment) => void;

export type ConfigExtender = (
  config: ResolvedKorythosConfig,
  userConfig: DeepReadonly<KorythosConfig>
) => void;

export interface TasksMap {
  [name: string]: TaskDefinition;
}

export interface ConfigurableTaskDefinition {
  setDescription(description: string): this;

  setAction(action: ActionType<TaskArguments>): this;

  addParam<T>(
    name: string,
    description?: string,
    defaultValue?: T,
    type?: types.ArgumentType<T>,
    isOptional?: boolean
  ): this;

  addOptionalParam<T>(
    name: string,
    description?: string,
    defaultValue?: T,
    type?: types.ArgumentType<T>
  ): this;

  addPositionalParam<T>(
    name: string,
    description?: string,
    defaultValue?: T,
    type?: types.ArgumentType<T>,
    isOptional?: boolean
  ): this;

  addOptionalPositionalParam<T>(
    name: string,
    description?: string,
    defaultValue?: T,
    type?: types.ArgumentType<T>
  ): this;

  addVariadicPositionalParam<T>(
    name: string,
    description?: string,
    defaultValue?: T[],
    type?: types.ArgumentType<T>,
    isOptional?: boolean
  ): this;

  addOptionalVariadicPositionalParam<T>(
    name: string,
    description?: string,
    defaultValue?: T[],
    type?: types.ArgumentType<T>
  ): this;

  addFlag(name: string, description?: string): this;
}

export interface ParamDefinition<T> {
  name: string;
  defaultValue?: T;
  type: types.ArgumentType<T>;
  description?: string;
  isOptional: boolean;
  isFlag: boolean;
  isVariadic: boolean;
}

export interface OptionalParamDefinition<T> extends ParamDefinition<T> {
  defaultValue: T;
  isOptional: true;
}

export interface ParamDefinitionsMap {
  [paramName: string]: ParamDefinition<any>;
}

/**
 * Korythos arguments:
 * * network: the network to be used.
 * * showStackTraces: flag to show stack traces.
 * * version: flag to show Korythos version.
 * * help: flag to show Korythos help message.
 * * emoji:
 * * config: used to specify Korythos config file.
 */
export interface KorythosArguments {
  network?: string;
  showStackTraces: boolean;
  version: boolean;
  help: boolean;
  emoji: boolean;
  config?: string;
  verbose: boolean;
  maxMemory?: number;
}

export type KorythosParamDefinitions = {
  [param in keyof Required<KorythosArguments>]: OptionalParamDefinition<
    KorythosArguments[param]
  >;
};

export interface TaskDefinition extends ConfigurableTaskDefinition {
  readonly name: string;
  readonly description?: string;
  readonly action: ActionType<TaskArguments>;
  readonly isInternal: boolean;

  // TODO: Rename this to something better. It doesn't include the positional
  // params, and that's not clear.
  readonly paramDefinitions: ParamDefinitionsMap;

  readonly positionalParamDefinitions: Array<ParamDefinition<any>>;
}

/**
 * @type TaskArguments {object-like} - the input arguments for a task.
 *
 * TaskArguments type is set to 'any' because it's interface is dynamic.
 * It's impossible in TypeScript to statically specify a variadic
 * number of fields and at the same time define specific types for\
 * the argument values.
 *
 * For example, we could define:
 * type TaskArguments = Record<string, any>;
 *
 * ...but then, we couldn't narrow the actual argument value's type in compile time,
 * thus we have no other option than forcing it to be just 'any'.
 */
export type TaskArguments = any;

export type RunTaskFunction = (
  name: string,
  taskArguments?: TaskArguments
) => Promise<any>;

export interface RunSuperFunction<ArgT extends TaskArguments> {
  (taskArguments?: ArgT): Promise<any>;
  isDefined: boolean;
}

export type ActionType<ArgsT extends TaskArguments> = (
  taskArgs: ArgsT,
  env: KorythosRuntimeEnvironment,
  runSuper: RunSuperFunction<ArgsT>
) => Promise<any>;

export interface QrlProvider extends EventEmitter {
  send(method: string, params?: any[]): Promise<any>;
}

export type IQrlProvider = QrlProvider;

export interface Network {
  name: string;
  config: NetworkConfig;
  provider: QrlProvider;
}

export interface KorythosRuntimeEnvironment {
  readonly config: ResolvedKorythosConfig;
  readonly korythosArguments: KorythosArguments;
  readonly tasks: TasksMap;
  readonly run: RunTaskFunction;
  readonly network: Network;
  qrl: QrlRuntimeHelpers;
}

export interface Artifact {
  sourceName?: string;
  contractName: string;
  abi: any;
  bytecode: string; // "0x"-prefixed hex string
  deployedBytecode: string; // "0x"-prefixed hex string
  linkReferences: LinkReferences;
  deployedLinkReferences: LinkReferences;
}

export interface LinkReferences {
  [libraryFileName: string]: {
    [libraryName: string]: Array<{ length: number; start: number }>;
  };
}

export interface QrlTransactionRequest {
  from?: string;
  to?: string;
  gas?: string | number;
  /** Another name for `gas`, which is the one a go-qrl node reads. */
  gasLimit?: string | number;
  /**
   * What the transaction both offers and pays for a unit of gas: it stands
   * for `maxFeePerGas` and `maxPriorityFeePerGas` where they are left out.
   */
  gasPrice?: string | number;
  maxFeePerGas?: string | number;
  maxPriorityFeePerGas?: string | number;
  value?: string | number;
  /** The call data, by the name older clients use. */
  data?: string;
  /** The call data, by the name go-qrl prefers. */
  input?: string;
  /** The accounts and storage slots the transaction says it will touch. */
  accessList?: Array<{ address: string; storageKeys: string[] }>;
  nonce?: string | number;
  chainId?: string | number;
}

export interface QrlDeploymentResult {
  hash: string;
  receipt: any;
  address?: string;
}

export interface QrlWaitOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
}

export interface QrlLibraryAddresses {
  /**
   * Deployed addresses of external libraries, keyed by bare library name
   * (`MathLib`) or fully qualified name (`contracts/MathLib.hyp:MathLib`).
   */
  [libraryName: string]: string;
}

export interface QrlDeployOptions extends QrlWaitOptions {
  libraries?: QrlLibraryAddresses;
}

export interface QrlFactoryOptions {
  libraries?: QrlLibraryAddresses;
}

export interface QrlTransactionReceipt {
  transactionHash: string;
  blockHash?: string;
  blockNumber?: string | number;
  contractAddress?: string | null;
  status?: string | number | boolean;
  logs?: any[];
  [key: string]: any;
}

export interface QrlTransactionResponse {
  hash: string;
  wait(
    timeoutMs?: number,
    pollIntervalMs?: number
  ): Promise<QrlTransactionReceipt>;
}

export interface QrlRuntimeHelpers {
  readArtifact(contractName: string): Promise<Artifact>;
  getContractFactory(
    contractName: string,
    options?: QrlFactoryOptions
  ): Promise<QrlContractFactory>;
  getContractAt(contractName: string, address: string): Promise<QrlContract>;
  sendTransaction(tx: QrlTransactionRequest): Promise<string>;
  call(tx: QrlTransactionRequest, blockTag?: string): Promise<string>;
  waitForTransaction(
    txHash: string,
    timeoutMs?: number,
    pollIntervalMs?: number
  ): Promise<QrlTransactionReceipt>;
  deployContract(
    contractName: string,
    tx?: QrlTransactionRequest,
    constructorDataOrArgs?: string | any[],
    deployOptions?: QrlDeployOptions
  ): Promise<QrlDeploymentResult>;
}

export interface QrlContractFactory {
  readonly contractName: string;
  readonly artifact: Artifact;
  /**
   * The deploy bytecode with the factory's `libraries` applied. Contains
   * `__$...$__` placeholders while libraries remain unresolved.
   */
  readonly bytecode: string;
  /**
   * Deploys the contract and returns a ready-to-use contract wrapper with
   * deployment metadata attached (`deployTransactionHash`, `deployReceipt`,
   * plus transitional `hash`/`receipt` aliases). Use `qrl.deployContract()`
   * for the raw `QrlDeploymentResult` metadata.
   *
   * Note the QRL argument order, which differs from ethers: transaction
   * overrides come first and constructor arguments second, e.g.
   * `deploy({ from }, ["Hello"])`. This avoids the ambiguity of
   * `deploy(...args, overrides)` with object/tuple constructor arguments.
   */
  deploy(
    tx?: QrlTransactionRequest,
    constructorDataOrArgs?: string | any[],
    waitOptions?: QrlWaitOptions
  ): Promise<QrlContract>;
  attach(address: string): QrlContract;
}

export interface QrlBaseContract {
  readonly address: string;
  readonly contractName: string;
  readonly artifact: Artifact;

  /**
   * Deployment metadata, present only on contracts returned by
   * `factory.deploy()`.
   */
  readonly deployTransactionHash?: string;
  readonly deployReceipt?: QrlTransactionReceipt;

  /**
   * @deprecated Transitional alias for `deployTransactionHash`, kept so
   * existing code destructuring `factory.deploy()` results keeps working.
   * Removal target: next major version.
   */
  readonly hash?: string;

  /**
   * @deprecated Transitional alias for `deployReceipt`, kept so existing
   * code destructuring `factory.deploy()` results keeps working. Removal
   * target: next major version.
   */
  readonly receipt?: QrlTransactionReceipt;

  readonly functions: QrlContractFunctionMap;
  readonly callStatic: QrlContractFunctionMap;
  readonly send: QrlContractFunctionMap;

  deployed?(): Promise<QrlContract>;
  waitForDeployment?(): Promise<QrlContract>;
  encodeFunctionData(functionName: string, args?: any[]): string;
  decodeFunctionResult(functionName: string, data: string): any[];
  decodeEventLog(eventName: string, log: any): any;
  decodeReceiptLogs(receipt: any): any[];
  callFunction(
    functionName: string,
    args?: any[],
    tx?: Omit<QrlTransactionRequest, "to" | "data">,
    blockTag?: string
  ): Promise<any[]>;
  sendFunction(
    functionName: string,
    args?: any[],
    tx?: Omit<QrlTransactionRequest, "to" | "data">
  ): Promise<string>;
  call(
    data: string,
    tx?: Omit<QrlTransactionRequest, "to" | "data">,
    blockTag?: string
  ): Promise<string>;
  sendTransaction(
    data: string,
    tx?: Omit<QrlTransactionRequest, "to" | "data">
  ): Promise<string>;
}

/**
 * Contract wrapper with dynamically attached direct method aliases for
 * unambiguous ABI functions. Use `QrlBaseContract` to type a variable when
 * strict field typing is preferred over the dynamic method surface.
 */
export type QrlContract = QrlBaseContract & {
  [functionNameAlias: string]: any;
};

export interface QrlContractFunctionMap {
  [functionName: string]: (...args: any[]) => Promise<any>;
}
