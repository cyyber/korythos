import "@theqrl/korythos/types";

declare module "@theqrl/korythos/types" {
  interface HardhatRuntimeEnvironment {
    Web3: any;
    web3: any;
  }
}
