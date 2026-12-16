import { assert } from "chai";
import * as t from "io-ts";

import { InvalidArgumentsError } from "../../../../src/internal/buidler-evm/provider/errors";
import {
  blockTag,
  logTopics,
  optionalBlockTag,
  optionalBoolean,
  rpcAddress,
  rpcCallRequest,
  rpcData,
  rpcHash,
  rpcQuantity,
  rpcStorageKey,
  rpcTopic,
  rpcTransactionRequest,
  validateParams,
} from "../../../../src/internal/buidler-evm/provider/input";

const QRL_ADDRESS = `Q${"1".repeat(128)}`;
const RPC_HASH = `0x${"2".repeat(128)}`;
const RPC_TOPIC = `0x${"3".repeat(128)}`;
const RPC_STORAGE_KEY = `0x${"4".repeat(128)}`;
const bigint = (value: string | number): bigint =>
  (global as any).BigInt(value);

describe("validateParams", function () {
  describe("0-arguments", function () {
    it("Should return an empty array if no argument is given", function () {
      assert.deepEqual(validateParams([]), []);
    });

    it("Should throw if params are given", function () {
      assert.throws(() => validateParams([1]), InvalidArgumentsError);
      assert.throws(() => validateParams([1, true]), InvalidArgumentsError);
      assert.throws(() => validateParams([{}]), InvalidArgumentsError);
      assert.throws(
        () => validateParams(["ASD", 123, false]),
        InvalidArgumentsError
      );
    });
  });

  describe("With multiple params", function () {
    it("Should throw if the number of params and arguments doesn't match", function () {
      assert.throws(
        () => validateParams([1], rpcHash, rpcQuantity),
        InvalidArgumentsError
      );
      assert.throws(
        () => validateParams([1, true], rpcHash),
        InvalidArgumentsError
      );
      assert.throws(
        () => validateParams([{}], rpcQuantity, rpcQuantity),
        InvalidArgumentsError
      );
      assert.throws(
        () => validateParams(["ASD", 123, false], rpcQuantity),
        InvalidArgumentsError
      );
    });

    it("Should return the right values", function () {
      assert.deepEqual(validateParams([QRL_ADDRESS], rpcAddress), [
        Uint8Array.from(Buffer.from(QRL_ADDRESS.slice(1), "hex")),
      ]);

      assert.deepEqual(validateParams([RPC_HASH, true], rpcHash, t.boolean), [
        Uint8Array.from(Buffer.from(RPC_HASH.slice(2), "hex")),
        true,
      ]);
    });
  });

  describe("Optional params", function () {
    it("Should fail if less than the minimum number of params are received", function () {
      assert.throws(
        () => validateParams([], rpcHash, optionalBlockTag),
        InvalidArgumentsError
      );
    });

    it("Should fail if more than the maximum number of params are received", function () {
      assert.throws(
        () =>
          validateParams([RPC_HASH, "latest", 123], rpcHash, optionalBlockTag),
        InvalidArgumentsError
      );
    });

    it("Should return undefined if optional params are missing", function () {
      assert.deepEqual(validateParams([RPC_HASH], rpcHash, optionalBlockTag), [
        Uint8Array.from(Buffer.from(RPC_HASH.slice(2), "hex")),
        undefined,
      ]);

      assert.deepEqual(
        validateParams([QRL_ADDRESS], rpcAddress, optionalBlockTag),
        [Uint8Array.from(Buffer.from(QRL_ADDRESS.slice(1), "hex")), undefined]
      );
    });
  });

  describe("QRL RPC values", function () {
    it("Decodes canonical quantities and even-length data", function () {
      assert.deepEqual(validateParams(["0x2a"], rpcQuantity), [bigint(42)]);
      assert.deepEqual(validateParams(["0x002a"], rpcData), [
        new Uint8Array([0, 42]),
      ]);
    });

    it("Rejects non-canonical quantities and malformed data", function () {
      assert.throws(
        () => validateParams(["0x00"], rpcQuantity),
        InvalidArgumentsError
      );
      assert.throws(
        () => validateParams(["0x1"], rpcData),
        InvalidArgumentsError
      );
    });

    it("Uses 64-byte hashes and 64-byte QRL topics", function () {
      const shortValue = `0x${"2".repeat(64)}`;

      assert.deepEqual(validateParams([RPC_TOPIC], rpcTopic), [
        Uint8Array.from(Buffer.from(RPC_TOPIC.slice(2), "hex")),
      ]);
      assert.doesNotThrow(() => validateParams([[RPC_TOPIC]], logTopics));
      assert.deepEqual(validateParams([RPC_HASH], rpcHash), [
        Uint8Array.from(Buffer.from(RPC_HASH.slice(2), "hex")),
      ]);
      assert.throws(
        () => validateParams([shortValue], rpcTopic),
        InvalidArgumentsError
      );
      assert.throws(
        () => validateParams([shortValue], rpcHash),
        InvalidArgumentsError
      );
    });

    it("Validates block lookup params and storage keys", function () {
      assert.deepEqual(validateParams(["latest"], blockTag, optionalBoolean), [
        "latest",
        undefined,
      ]);
      assert.deepEqual(
        validateParams(["0x2", true], blockTag, optionalBoolean),
        [bigint(2), true]
      );
      assert.deepEqual(validateParams([RPC_STORAGE_KEY], rpcStorageKey), [
        Uint8Array.from(Buffer.from(RPC_STORAGE_KEY.slice(2), "hex")),
      ]);

      // Like go-qrl, a shorter key is padded on the left to 64 bytes. The 0x
      // prefix is optional and the number of digits may be odd.
      const slotOne = new Uint8Array(64);
      slotOne[63] = 1;
      for (const key of ["0x01", "0x1", "0X1", "1", `0x${"0".repeat(63)}1`]) {
        assert.deepEqual(validateParams([key], rpcStorageKey), [slotOne]);
      }
      for (const key of ["0x", "", "0x0"]) {
        assert.deepEqual(validateParams([key], rpcStorageKey), [
          new Uint8Array(64),
        ]);
      }
      assert.deepEqual(validateParams([`0x${"4".repeat(64)}`], rpcStorageKey), [
        Uint8Array.from(Buffer.from("0".repeat(64) + "4".repeat(64), "hex")),
      ]);

      for (const key of [`0x${"4".repeat(130)}`, "0xzz", "0x 1", 1]) {
        assert.throws(
          () => validateParams([key], rpcStorageKey),
          InvalidArgumentsError
        );
      }
    });

    it("Decodes QRL transaction fee and gas fields", function () {
      const [request] = validateParams(
        [
          {
            from: QRL_ADDRESS,
            to: QRL_ADDRESS,
            gas: "0x5208",
            maxFeePerGas: "0x2",
            maxPriorityFeePerGas: "0x1",
            value: "0x3",
            nonce: "0x0",
            chainId: "0x1",
            data: "0x1234",
          },
        ],
        rpcTransactionRequest
      );

      assert.deepEqual(request.from, request.to);
      assert.equal(request.gas, bigint(21000));
      assert.equal(request.maxFeePerGas, bigint(2));
      assert.equal(request.maxPriorityFeePerGas, bigint(1));
      assert.equal(request.value, bigint(3));
      assert.equal(request.nonce, bigint(0));
      assert.equal(request.chainId, bigint(1));
      assert.deepEqual(request.data, new Uint8Array([0x12, 0x34]));
    });

    it("Decodes the input and the access list of a request", function () {
      const key = `0x${"ab".repeat(64)}`;
      for (const type of [rpcTransactionRequest, rpcCallRequest]) {
        const [request] = validateParams(
          [
            {
              from: QRL_ADDRESS,
              to: QRL_ADDRESS,
              input: "0x5678",
              accessList: [
                { address: QRL_ADDRESS, storageKeys: [key] },
                { address: QRL_ADDRESS, storageKeys: [] },
              ],
            },
          ],
          type as any
        ) as any[];

        assert.deepEqual(request.input, new Uint8Array([0x56, 0x78]));
        assert.lengthOf(request.accessList, 2);
        assert.deepEqual(request.accessList[0].address, request.from);
        assert.deepEqual(request.accessList[0].storageKeys, [
          new Uint8Array(64).fill(0xab),
        ]);
        assert.deepEqual(request.accessList[1].storageKeys, []);
      }
    });

    it("Takes an access list only as go-qrl takes one", function () {
      for (const accessList of [
        // go-qrl wants both fields of an entry, and every byte of a key
        [{ address: QRL_ADDRESS }],
        [{ storageKeys: [] }],
        [{ address: QRL_ADDRESS, storageKeys: ["0x01"] }],
        [{ address: "0x1234", storageKeys: [] }],
        { address: QRL_ADDRESS, storageKeys: [] },
      ]) {
        assert.throws(
          () =>
            validateParams(
              [{ from: QRL_ADDRESS, to: QRL_ADDRESS, accessList }],
              rpcTransactionRequest
            ),
          InvalidArgumentsError
        );
      }
    });

    it("Passes over the fields go-qrl does not know", function () {
      const [request] = validateParams(
        [
          {
            from: QRL_ADDRESS,
            to: QRL_ADDRESS,
            gasLimit: "0x5208",
            gasPrice: "not even a quantity",
          },
        ],
        rpcTransactionRequest
      ) as any[];

      // They are neither checked nor read: the request names no gas limit.
      assert.isUndefined(request.gas);
      assert.equal(request.gasLimit, "0x5208");
    });
  });
});
