import { assert } from "chai";

import {
  createAutomaticGasPriceProvider,
  createAutomaticGasProvider,
  createFixedGasPriceProvider,
  createFixedGasProvider,
  DEFAULT_GAS_MULTIPLIER,
} from "../../../../src/internal/core/providers/gas-providers";
import {
  numberToRpcQuantity,
  rpcQuantityToNumber,
} from "../../../../src/internal/core/providers/provider-utils";
import { IQrlProvider } from "../../../../src/types";

import { MockedProvider } from "./mocks";

const QRL_TEST_ADDRESS = `Q${"0".repeat(126)}11`;

describe("createAutomaticGasProvider", () => {
  const FIXED_GAS_LIMIT = 1231;
  const GAS_MULTIPLIER = 1.337;

  let mockedProvider: MockedProvider;
  let provider: IQrlProvider;

  beforeEach(() => {
    mockedProvider = new MockedProvider();
    mockedProvider.setReturnValue("qrl_getBlockByNumber", {
      gasLimit: numberToRpcQuantity(FIXED_GAS_LIMIT * 1000),
    });
    mockedProvider.setReturnValue(
      "qrl_estimateGas",
      numberToRpcQuantity(FIXED_GAS_LIMIT)
    );

    provider = createAutomaticGasProvider(mockedProvider, GAS_MULTIPLIER);
  });

  it("Should estimate gas automatically if not present", async () => {
    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");

    assert.equal(tx.gas, Math.floor(FIXED_GAS_LIMIT * GAS_MULTIPLIER));
  });

  it("Should support different gas multipliers", async () => {
    const GAS_MULTIPLIER2 = 123;
    provider = createAutomaticGasProvider(mockedProvider, GAS_MULTIPLIER2);

    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");

    assert.equal(tx.gas, Math.floor(FIXED_GAS_LIMIT * GAS_MULTIPLIER2));
  });

  it("Should have a default multiplier", async () => {
    provider = createAutomaticGasProvider(mockedProvider);

    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");

    assert.equal(
      rpcQuantityToNumber(tx.gas),
      FIXED_GAS_LIMIT * DEFAULT_GAS_MULTIPLIER
    );
  });

  it("Shouldn't replace the provided gas", async () => {
    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
        gas: 567,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");

    assert.equal(tx.gas, 567);
  });

  it("Should forward the other calls", async () => {
    const input = [1, 2, 3];
    await provider.send("A", input);

    const params = mockedProvider.getLatestParams("A");
    assert.deepEqual(params, input);
  });
});

describe("createAutomaticGasPriceProvider", () => {
  const SUGGESTED_TIP = 7;
  const BASE_FEE = 1232;
  let baseFee: number;
  let provider: IQrlProvider;
  let mockedProvider: MockedProvider;

  beforeEach(() => {
    baseFee = BASE_FEE;
    mockedProvider = new MockedProvider();
    mockedProvider.setReturnValue(
      "qrl_maxPriorityFeePerGas",
      numberToRpcQuantity(SUGGESTED_TIP)
    );
    mockedProvider.setReturnValue("qrl_getBlockByNumber", () => ({
      baseFeePerGas: numberToRpcQuantity(baseFee),
    }));
    provider = createAutomaticGasPriceProvider(mockedProvider);
  });

  it("Should give a transaction the fee go-qrl gives it if not present", async () => {
    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
    assert.equal(tx.maxPriorityFeePerGas, numberToRpcQuantity(SUGGESTED_TIP));
    assert.equal(
      tx.maxFeePerGas,
      numberToRpcQuantity(SUGGESTED_TIP + 2 * BASE_FEE)
    );
    assert.isUndefined(tx.gasPrice);
    assert.deepEqual(mockedProvider.getLatestParams("qrl_getBlockByNumber"), [
      "latest",
      false,
    ]);
  });

  it("Should ask the node again for every transaction", async () => {
    const request = { from: QRL_TEST_ADDRESS, to: QRL_TEST_ADDRESS, value: 1 };
    await provider.send("qrl_sendTransaction", [request]);

    baseFee = 2 * BASE_FEE;
    await provider.send("qrl_sendTransaction", [request]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
    assert.equal(
      tx.maxFeePerGas,
      numberToRpcQuantity(SUGGESTED_TIP + 4 * BASE_FEE)
    );
  });

  it("Should put the most a transaction pays over the tip it names", async () => {
    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
        maxPriorityFeePerGas: 100,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
    assert.equal(tx.maxPriorityFeePerGas, 100);
    assert.equal(tx.maxFeePerGas, numberToRpcQuantity(100 + 2 * BASE_FEE));
    assert.equal(
      mockedProvider.getNumberOfCalls("qrl_maxPriorityFeePerGas"),
      0
    );
  });

  it("Should offer the price the node quotes where blocks have no base fee", async () => {
    mockedProvider.setReturnValue("qrl_getBlockByNumber", {});
    mockedProvider.setReturnValue("qrl_gasPrice", numberToRpcQuantity(999));

    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
    assert.equal(tx.maxFeePerGas, numberToRpcQuantity(999));
    assert.equal(tx.maxPriorityFeePerGas, numberToRpcQuantity(SUGGESTED_TIP));
  });

  it("Should only suggest the tip when the most to pay is named", async () => {
    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
        maxFeePerGas: 456,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
    assert.equal(tx.maxFeePerGas, 456);
    assert.equal(tx.maxPriorityFeePerGas, numberToRpcQuantity(SUGGESTED_TIP));
    assert.equal(mockedProvider.getNumberOfCalls("qrl_getBlockByNumber"), 0);
  });

  it("Shouldn't replace provided EIP-1559 fee fields", async () => {
    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
        maxFeePerGas: 456,
        maxPriorityFeePerGas: 789,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
    assert.equal(tx.maxFeePerGas, 456);
    assert.equal(tx.maxPriorityFeePerGas, 789);
    assert.equal(mockedProvider.getTotalNumberOfCalls(), 1);
  });

  it("Should forward the other calls", async () => {
    const input = [1, 2, 3, 4];
    await provider.send("A", input);

    const params = mockedProvider.getLatestParams("A");
    assert.deepEqual(params, input);
  });
});

describe("What is no request of a transaction", () => {
  it("Should be left as it is, for the node to refuse", async () => {
    const mockedProvider = new MockedProvider();
    mockedProvider.setReturnValue("qrl_estimateGas", "0x5208");
    mockedProvider.setReturnValue("qrl_maxPriorityFeePerGas", "0x1");
    mockedProvider.setReturnValue("qrl_gasPrice", "0x9");

    for (const provider of [
      createAutomaticGasProvider(mockedProvider),
      createAutomaticGasPriceProvider(mockedProvider),
      createFixedGasProvider(mockedProvider, 21000),
      createFixedGasPriceProvider(mockedProvider, 7),
    ]) {
      for (const params of [
        ["nope"],
        [5],
        [null],
        [[]],
        [],
        [{ to: QRL_TEST_ADDRESS }, "extra"],
      ]) {
        await provider.send("qrl_sendTransaction", params);
        assert.deepEqual(
          mockedProvider.getLatestParams("qrl_sendTransaction"),
          JSON.parse(JSON.stringify(params))
        );
      }
    }
    assert.equal(mockedProvider.getNumberOfCalls("qrl_estimateGas"), 0);
  });

  it("Should estimate the gas of the request, and of nothing else", async () => {
    const mockedProvider = new MockedProvider();
    mockedProvider.setReturnValue("qrl_estimateGas", "0x5208");
    const provider = createAutomaticGasProvider(mockedProvider);

    await provider.send("qrl_sendTransaction", [{ to: QRL_TEST_ADDRESS }]);
    assert.deepEqual(mockedProvider.getLatestParams("qrl_estimateGas"), [
      { to: QRL_TEST_ADDRESS, gas: "0x5208" },
    ]);
  });

  it("Should leave a tip that is no number for the node to refuse", async () => {
    const mockedProvider = new MockedProvider();
    mockedProvider.setReturnValue("qrl_getBlockByNumber", {
      baseFeePerGas: "0x7",
    });
    const provider = createAutomaticGasPriceProvider(mockedProvider);

    for (const tip of [{}, "nope", [], true]) {
      await provider.send("qrl_sendTransaction", [
        { to: QRL_TEST_ADDRESS, maxPriorityFeePerGas: tip },
      ]);
      assert.deepEqual(mockedProvider.getLatestParams("qrl_sendTransaction"), [
        { to: QRL_TEST_ADDRESS, maxPriorityFeePerGas: tip },
      ]);
    }
  });
});

describe("createFixedGasProvider", () => {
  const FIXED_GAS_LIMIT = 1233;
  let mockedProvider: MockedProvider;
  let provider: IQrlProvider;

  const MOCKED_GAS_ESTIMATION_VALUE = {};

  beforeEach(() => {
    mockedProvider = new MockedProvider();
    mockedProvider.setReturnValue(
      "qrl_estimateGas",
      MOCKED_GAS_ESTIMATION_VALUE
    );
    provider = createFixedGasProvider(mockedProvider, FIXED_GAS_LIMIT);
  });

  it("Should set the fixed gas if not present", async () => {
    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
    assert.equal(tx.gas, FIXED_GAS_LIMIT);
  });

  it("Shouldn't replace the provided gas", async () => {
    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
        gas: 1456,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
    assert.equal(tx.gas, 1456);
  });

  it("Should forward direct calls to qrl_estimateGas", async () => {
    const estimated = await provider.send("qrl_estimateGas", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
        gas: 1456123,
      },
    ]);

    assert.equal(estimated, MOCKED_GAS_ESTIMATION_VALUE);
  });

  it("Should forward the other calls", async () => {
    const input = [1, 2, 3, 4, 5];
    await provider.send("A", input);

    const params = mockedProvider.getLatestParams("A");
    assert.deepEqual(params, input);
  });
});

describe("createFixedGasPriceProvider", () => {
  const FIXED_GAS_PRICE = 1234;
  let mockedProvider: MockedProvider;
  let provider: IQrlProvider;

  const MOCKED_GAS_PRICE_VALUE = {};
  beforeEach(() => {
    mockedProvider = new MockedProvider();
    mockedProvider.setReturnValue("qrl_gasPrice", MOCKED_GAS_PRICE_VALUE);
    provider = createFixedGasPriceProvider(mockedProvider, FIXED_GAS_PRICE);
  });

  it("Should set the fixed gasPrice if not present", async () => {
    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
    assert.equal(tx.gasPrice, FIXED_GAS_PRICE);
    assert.equal(tx.maxFeePerGas, FIXED_GAS_PRICE);
    assert.equal(tx.maxPriorityFeePerGas, FIXED_GAS_PRICE);
  });

  it("Shouldn't replace the provided gasPrice", async () => {
    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
        gasPrice: 14567,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
    assert.equal(tx.gasPrice, 14567);
  });

  it("Shouldn't replace provided fixed EIP-1559 fee fields", async () => {
    await provider.send("qrl_sendTransaction", [
      {
        from: QRL_TEST_ADDRESS,
        to: QRL_TEST_ADDRESS,
        value: 1,
        maxFeePerGas: 4567,
        maxPriorityFeePerGas: 8910,
      },
    ]);

    const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
    assert.equal(tx.maxFeePerGas, 4567);
    assert.equal(tx.maxPriorityFeePerGas, 8910);
  });

  it("Should forward direct calls to qrl_gasPrice", async () => {
    const price = await provider.send("qrl_gasPrice");

    assert.equal(price, MOCKED_GAS_PRICE_VALUE);
  });

  it("Should forward the other calls", async () => {
    const input = [1, 2, 3, 4, 5, 6];
    await provider.send("A", input);

    const params = mockedProvider.getLatestParams("A");
    assert.deepEqual(params, input);
  });
});
