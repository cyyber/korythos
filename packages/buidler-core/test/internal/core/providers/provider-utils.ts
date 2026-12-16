import { assert } from "chai";

import { ERRORS } from "../../../../src/internal/core/errors-list";
import {
  createChainIdGetter,
  normalizeQrlTransactionQuantities,
  numberToRpcQuantity,
  rpcQuantityToNumber,
} from "../../../../src/internal/core/providers/provider-utils";
import { expectKorythosError } from "../../../helpers/errors";

import { MockedProvider } from "./mocks";

describe("Provider utils", function () {
  describe("rpcQuantityToNumber", function () {
    it("Should decode valid quantities", function () {
      assert.equal(rpcQuantityToNumber("0x0"), 0);
      assert.equal(rpcQuantityToNumber("0x1"), 1);
      assert.equal(rpcQuantityToNumber("0x10"), 16);
      assert.equal(rpcQuantityToNumber("0x123"), 291);
    });

    it("Should not accept invalid quantities", function () {
      expectKorythosError(
        () => rpcQuantityToNumber("0x"),
        ERRORS.NETWORK.INVALID_RPC_QUANTITY_VALUE
      );

      expectKorythosError(
        () => rpcQuantityToNumber("0X1"),
        ERRORS.NETWORK.INVALID_RPC_QUANTITY_VALUE
      );

      expectKorythosError(
        () => rpcQuantityToNumber(""),
        ERRORS.NETWORK.INVALID_RPC_QUANTITY_VALUE
      );

      expectKorythosError(
        () => rpcQuantityToNumber("0x01"),
        ERRORS.NETWORK.INVALID_RPC_QUANTITY_VALUE
      );

      expectKorythosError(
        () => rpcQuantityToNumber("0xp"),
        ERRORS.NETWORK.INVALID_RPC_QUANTITY_VALUE
      );

      expectKorythosError(
        () => rpcQuantityToNumber("ff"),
        ERRORS.NETWORK.INVALID_RPC_QUANTITY_VALUE
      );
    });
  });

  describe("numberToRpcQuantity", function () {
    it("Should encode numbers correctly", function () {
      assert.equal(numberToRpcQuantity(0), "0x0");
      assert.equal(numberToRpcQuantity(1), "0x1");
      assert.equal(numberToRpcQuantity(16), "0x10");
      assert.equal(numberToRpcQuantity(291), "0x123");
    });
  });

  describe("normalizeQrlTransactionQuantities", function () {
    it("Should make quantities hex", function () {
      const tx: any = { gas: 21000, value: "16", nonce: "0x2", chainId: 1 };
      normalizeQrlTransactionQuantities(tx);

      assert.deepEqual(tx, {
        gas: "0x5208",
        value: "0x10",
        nonce: "0x2",
        chainId: "0x1",
      });
    });

    it("Should send gasLimit and gasPrice as the fields go-qrl reads", function () {
      const tx: any = { gasLimit: 21000, gasPrice: 7 };
      normalizeQrlTransactionQuantities(tx);

      assert.deepEqual(tx, {
        gas: "0x5208",
        maxFeePerGas: "0x7",
        maxPriorityFeePerGas: "0x7",
      });
    });

    it("Should keep the fields go-qrl reads where a request has both", function () {
      const tx: any = {
        gas: 30000,
        gasLimit: 21000,
        gasPrice: 7,
        maxFeePerGas: 9,
      };
      normalizeQrlTransactionQuantities(tx);

      assert.deepEqual(tx, {
        gas: "0x7530",
        maxFeePerGas: "0x9",
        maxPriorityFeePerGas: "0x7",
      });
    });
  });

  describe("createChainIdGetter", function () {
    it("Should call the provider only once", async function () {
      const mockedProvider = new MockedProvider();
      mockedProvider.setReturnValue("qrl_chainId", numberToRpcQuantity(1));

      const chainIdGetter = createChainIdGetter(mockedProvider);

      assert.equal(mockedProvider.getTotalNumberOfCalls(), 0);
      await chainIdGetter();
      assert.equal(mockedProvider.getTotalNumberOfCalls(), 1);
      await chainIdGetter();
      assert.equal(mockedProvider.getTotalNumberOfCalls(), 1);
      await chainIdGetter();
      assert.equal(mockedProvider.getTotalNumberOfCalls(), 1);
    });

    it("Should use qrl_chainId", async function () {
      const mockedProvider = new MockedProvider();
      mockedProvider.setReturnValue("qrl_chainId", numberToRpcQuantity(1));

      const chainIdGetter = createChainIdGetter(mockedProvider);

      assert.equal(await chainIdGetter(), 1);
    });

    it("Should throw if qrl_chainId fails", async function () {
      const mockedProvider = new MockedProvider();
      mockedProvider.setReturnValue("qrl_chainId", () => {
        throw new Error("Unsupported method");
      });

      const failingGetter = createChainIdGetter(mockedProvider);

      try {
        await failingGetter();
      } catch (error) {
        return;
      }

      assert.fail("Expected exception not thrown");
    });
  });
});
