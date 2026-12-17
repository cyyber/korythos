import { assert } from "chai";

import { ERRORS } from "../../../../src/internal/core/errors-list";
import {
  createProvider,
  wrapQrlProvider,
} from "../../../../src/internal/core/providers/construction";
import { DEFAULT_GAS_MULTIPLIER } from "../../../../src/internal/core/providers/gas-providers";
import { HttpProvider } from "../../../../src/internal/core/providers/http";
import { numberToRpcQuantity } from "../../../../src/internal/core/providers/provider-utils";
import { qrlAddressFromSeed } from "../../../../src/internal/qrl/address";
import {
  expectKorythosError,
  expectKorythosErrorAsync,
} from "../../../helpers/errors";

import { MockedProvider } from "./mocks";

const QRL_SEEDS = [
  "0x0100002fa45cae7e96414b644715d0e29de4ca12864fe7d52f3260545ad7c280bd7ceee79627d99d3bf9a1bbb2bcd73d5be401",
  "0x0100002fa45cae7e96414b644715d0e29de4ca12864fe7d52f3260545ad7c280bd7ceee79627d99d3bf9a1bbb2bcd73d5be402",
  "0x0100002fa45cae7e96414b644715d0e29de4ca12864fe7d52f3260545ad7c280bd7ceee79627d99d3bf9a1bbb2bcd73d5be403",
];
describe("Base provider creation", () => {
  it("Should create a valid HTTP provider and wrap it", () => {
    const provider = createProvider("net", { url: "http://localhost:8545" });

    assert.instanceOf(provider, HttpProvider);
  });
});

describe("Base providers wrapping", () => {
  let mockedProvider: MockedProvider;

  beforeEach(() => {
    mockedProvider = new MockedProvider();
    mockedProvider.setReturnValue("qrl_chainId", numberToRpcQuantity(1337));
    mockedProvider.setReturnValue("qrl_getBlockByNumber", {
      gasLimit: numberToRpcQuantity(8000000),
      baseFeePerGas: numberToRpcQuantity(100),
    });
    mockedProvider.setReturnValue(
      "qrl_maxPriorityFeePerGas",
      numberToRpcQuantity(1)
    );
    mockedProvider.setReturnValue("qrl_accounts", [
      qrlAddressFromSeed(QRL_SEEDS[0]),
    ]);
  });

  describe("Accounts wrapping", () => {
    it("Should leave a call as it comes when it serves a node", async () => {
      const receiver = qrlAddressFromSeed(QRL_SEEDS[1]);
      const first = qrlAddressFromSeed(QRL_SEEDS[0]);
      mockedProvider.setReturnValue("qrl_call", "0x");
      mockedProvider.setReturnValue("qrl_estimateGas", "0x5208");
      const sentTo = async (provider: any, method: string) => {
        await provider.send(method, [{ to: receiver }, "latest"]);
        return mockedProvider.getLatestParams(method);
      };

      // The provider of a project names the sender of a call that names
      // none, and a node does not.
      const ofAProject = wrapQrlProvider(mockedProvider, {});
      const ofANode = wrapQrlProvider(mockedProvider, {}, true);
      for (const method of ["qrl_call", "qrl_estimateGas"]) {
        assert.deepEqual(await sentTo(ofAProject, method), [
          { to: receiver, from: first },
          "latest",
        ]);
        assert.deepEqual(await sentTo(ofANode, method), [
          { to: receiver },
          "latest",
        ]);
      }
      assert.deepEqual(
        await ofANode.send("qrl_call", [{ from: receiver, to: receiver }]),
        "0x"
      );
      assert.deepEqual(mockedProvider.getLatestParams("qrl_call"), [
        { from: receiver, to: receiver },
      ]);

      // Both name the sender of a transaction. A project gives it its gas
      // and its fee before it sends it, for that sender.
      mockedProvider.setReturnValue("qrl_sendTransaction", "0x01");
      await ofAProject.send("qrl_sendTransaction", [{ to: receiver }]);
      assert.deepEqual(mockedProvider.getLatestParams("qrl_sendTransaction"), [
        {
          to: receiver,
          from: first,
          gas: "0x5208",
          maxPriorityFeePerGas: "0x1",
          // The tip over twice the base fee of the latest block.
          maxFeePerGas: "0xc9",
        },
      ]);
      assert.equal(
        mockedProvider.getLatestParams("qrl_estimateGas")[0].from,
        first
      );

      // A node gives a transaction its gas and its fee itself, as a go-qrl
      // node does: what serves one asks for no estimate and no fee, and the
      // node refuses what it refuses of the request in its own order.
      const estimates = mockedProvider.getNumberOfCalls("qrl_estimateGas");
      await ofANode.send("qrl_sendTransaction", [{ to: receiver }]);
      assert.deepEqual(mockedProvider.getLatestParams("qrl_sendTransaction"), [
        { to: receiver, from: first },
      ]);
      assert.equal(
        mockedProvider.getNumberOfCalls("qrl_estimateGas"),
        estimates
      );

      // Unless the network is configured for something else than what the
      // node would give.
      const multiplied = wrapQrlProvider(
        mockedProvider,
        { gasMultiplier: 2, gasPrice: 7 },
        true
      );
      await multiplied.send("qrl_sendTransaction", [{ to: receiver }]);
      const [sent] = mockedProvider.getLatestParams("qrl_sendTransaction");
      assert.equal(sent.gas, "0xa410");
      assert.equal(sent.maxFeePerGas, "0x7");
    });

    it("Should leave what is no request for a node to refuse", async () => {
      const receiver = qrlAddressFromSeed(QRL_SEEDS[1]);
      mockedProvider.setReturnValue("qrl_sendTransaction", "0x01");
      mockedProvider.setReturnValue("qrl_estimateGas", "0x5208");

      for (const provider of [
        wrapQrlProvider(mockedProvider, {}),
        wrapQrlProvider(mockedProvider, { gas: 21000, gasPrice: 7 }),
        wrapQrlProvider(mockedProvider, {}, true),
        wrapQrlProvider(mockedProvider, { gas: 21000, gasPrice: 7 }, true),
      ]) {
        for (const params of [
          ["nope"],
          [5],
          [null],
          [true],
          [[]],
          [],
          [{ to: receiver, from: receiver, gas: "0x1" }, "extra"],
        ]) {
          await provider.send("qrl_sendTransaction", params);
          assert.deepEqual(
            mockedProvider.getLatestParams("qrl_sendTransaction"),
            params
          );
        }
      }

      // What serves a node leaves a sender and a receiver that are no
      // addresses to it too, and a tip that is no number.
      const ofANode = wrapQrlProvider(
        mockedProvider,
        { gasPrice: "auto" },
        true
      );
      for (const request of [
        { from: 5 },
        { from: "nope", to: receiver },
        { from: receiver, to: "0x12" },
        { from: receiver, to: receiver.toLowerCase().replace(/^q/, "Q") },
      ]) {
        await ofANode.send("qrl_sendTransaction", [{ ...request }]);
        assert.deepEqual(
          mockedProvider.getLatestParams("qrl_sendTransaction"),
          [request]
        );
      }
      const ofAProject = wrapQrlProvider(mockedProvider, {});
      await ofAProject.send("qrl_sendTransaction", [
        { from: receiver, to: receiver, maxPriorityFeePerGas: {} },
      ]);
      assert.deepEqual(mockedProvider.getLatestParams("qrl_sendTransaction"), [
        {
          from: receiver,
          to: receiver,
          maxPriorityFeePerGas: {},
          gas: "0x5208",
        },
      ]);
    });

    it("Should wrap with a list of QRL extended seeds as accounts", async () => {
      const provider = wrapQrlProvider(mockedProvider, {
        accounts: QRL_SEEDS,
        url: "",
      });

      const accounts = await provider.send("qrl_accounts");

      assert.deepEqual(accounts, QRL_SEEDS.map(qrlAddressFromSeed));
      accounts.forEach((account: string) =>
        assert.match(account, /^Q[0-9a-fA-F]{128}$/)
      );
    });

    it("Should compose sender, gas and local signing wrappers", async () => {
      const txHash = `0x${"1".repeat(128)}`;
      mockedProvider.setReturnValue("qrl_getTransactionCount", "0x0");
      mockedProvider.setReturnValue("qrl_gasPrice", numberToRpcQuantity(123));
      mockedProvider.setReturnValue(
        "qrl_estimateGas",
        numberToRpcQuantity(21000)
      );
      mockedProvider.setReturnValue("qrl_sendRawTransaction", txHash);

      const provider = wrapQrlProvider(mockedProvider, {
        accounts: QRL_SEEDS,
        url: "",
      });

      const result = await provider.send("qrl_sendTransaction", [
        {
          to: qrlAddressFromSeed(QRL_SEEDS[1]),
          value: 1,
        },
      ]);

      assert.equal(result, txHash);

      const [rawTransaction] = mockedProvider.getLatestParams(
        "qrl_sendRawTransaction"
      );
      assert.isString(rawTransaction);
      assert.match(rawTransaction, /^0x[0-9a-f]+$/i);
      assert.isAbove(rawTransaction.length, 1000);
    });

    it("Shouldn't wrap with an accounts-managing provider if not necessary", async () => {
      const provider = wrapQrlProvider(mockedProvider, {
        url: "",
      });

      await provider.send("qrl_accounts", ["param1", "param2"]);
      const params = mockedProvider.getLatestParams("qrl_accounts");
      assert.deepEqual(params, ["param1", "param2"]);
    });
  });

  describe("Sender wrapping", () => {
    beforeEach(() => {
      mockedProvider.setReturnValue(
        "qrl_estimateGas",
        numberToRpcQuantity(123)
      );
    });

    it("Should wrap with a fixed sender param", async () => {
      const provider = wrapQrlProvider(mockedProvider, {
        url: "",
        from: qrlAddressFromSeed(QRL_SEEDS[1]),
      });

      await provider.send("qrl_sendTransaction", [{}]);

      const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
      assert.equal(tx.from, qrlAddressFromSeed(QRL_SEEDS[1]));
    });

    it("Should wrap without a fixed sender param, using the default one", async () => {
      const provider = wrapQrlProvider(mockedProvider, {
        url: "",
      });

      await provider.send("qrl_sendTransaction", [{}]);
      const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
      assert.equal(tx.from, qrlAddressFromSeed(QRL_SEEDS[0]));
    });
  });

  describe("Gas wrapping", () => {
    const OTHER_GAS_MULTIPLIER = 1.337;

    beforeEach(() => {
      mockedProvider.setReturnValue(
        "qrl_estimateGas",
        numberToRpcQuantity(123)
      );

      mockedProvider.setReturnValue("qrl_gasPrice", numberToRpcQuantity(123));
    });

    it("Should wrap with an auto gas provider if 'auto' is used", async () => {
      const provider = wrapQrlProvider(mockedProvider, {
        url: "",
        gas: "auto",
      });

      await provider.send("qrl_sendTransaction", [
        { from: qrlAddressFromSeed(QRL_SEEDS[0]) },
      ]);
      const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
      assert.equal(tx.gas, numberToRpcQuantity(123));
    });

    it("Should wrap with an auto gas provider if undefined is used", async () => {
      const provider = wrapQrlProvider(mockedProvider, {
        url: "",
      });

      await provider.send("qrl_sendTransaction", [
        { from: qrlAddressFromSeed(QRL_SEEDS[0]) },
      ]);
      const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
      assert.equal(
        tx.gas,
        numberToRpcQuantity(Math.floor(123 * DEFAULT_GAS_MULTIPLIER))
      );
    });

    it("Should use the gasMultiplier", async () => {
      const provider = wrapQrlProvider(mockedProvider, {
        url: "",
        gasMultiplier: OTHER_GAS_MULTIPLIER,
      });

      await provider.send("qrl_sendTransaction", [
        { from: qrlAddressFromSeed(QRL_SEEDS[0]) },
      ]);
      const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
      assert.equal(
        tx.gas,
        numberToRpcQuantity(Math.floor(123 * OTHER_GAS_MULTIPLIER))
      );
    });

    it("Should wrap with a fixed gas provider if a number is used", async () => {
      const provider = wrapQrlProvider(mockedProvider, {
        url: "",
        gas: 678,
      });

      await provider.send("qrl_sendTransaction", [
        { from: qrlAddressFromSeed(QRL_SEEDS[0]) },
      ]);
      const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
      assert.equal(tx.gas, numberToRpcQuantity(678));
    });
  });

  describe("Gas price wrapping", () => {
    beforeEach(() => {
      mockedProvider.setReturnValue("qrl_gasPrice", numberToRpcQuantity(123));
      mockedProvider.setReturnValue(
        "qrl_estimateGas",
        numberToRpcQuantity(21000)
      );
    });

    // The mocked network suggests a tip of 1 over a base fee of 100.
    function assertFeeOfTheNetwork() {
      const [tx] = mockedProvider.getLatestParams("qrl_sendTransaction");
      assert.equal(tx.maxPriorityFeePerGas, numberToRpcQuantity(1));
      assert.equal(tx.maxFeePerGas, numberToRpcQuantity(201));
    }

    it("Should wrap with an auto gas price provider if 'auto' is used", async () => {
      const provider = wrapQrlProvider(mockedProvider, {
        url: "",
        gasPrice: "auto",
      });

      const gasPrice = await provider.send("qrl_gasPrice");
      assert.equal(gasPrice, numberToRpcQuantity(123));

      await provider.send("qrl_sendTransaction", [{}]);
      assertFeeOfTheNetwork();
    });

    it("Should wrap with an auto gas price provider if undefined is used", async () => {
      const provider = wrapQrlProvider(mockedProvider, {
        url: "",
      });

      const gasPrice = await provider.send("qrl_gasPrice");
      assert.equal(gasPrice, numberToRpcQuantity(123));

      await provider.send("qrl_sendTransaction", [{}]);
      assertFeeOfTheNetwork();
    });

    it("Should wrap with a fixed gas price provider if a number is used", async () => {
      const provider = wrapQrlProvider(mockedProvider, {
        url: "",
        gasPrice: 789,
      });

      await provider.send("qrl_sendTransaction", [{}]);
      const [{ gasPrice }] = mockedProvider.getLatestParams(
        "qrl_sendTransaction"
      );

      assert.equal(gasPrice, numberToRpcQuantity(789));
    });
  });

  describe("Chain ID wrapping", () => {
    it("Should wrap with a chain id validation provider if a chainId is used", async () => {
      const provider = wrapQrlProvider(mockedProvider, {
        url: "",
        chainId: 2,
      });

      await expectKorythosErrorAsync(
        () => provider.send("qrl_getAccounts", []),
        ERRORS.NETWORK.INVALID_GLOBAL_CHAIN_ID
      );
    });
  });
});
