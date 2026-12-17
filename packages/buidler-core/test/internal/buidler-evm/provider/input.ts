import { assert } from "chai";

import { InvalidArgumentsError } from "../../../../src/internal/buidler-evm/provider/errors";
import {
  blockTag,
  optionalBlockTag,
  readParam,
  rpcAddress,
  rpcBlock,
  rpcBoolean,
  rpcCallRequest,
  rpcData,
  rpcFilterRequest,
  rpcHash,
  rpcQuantity,
  rpcString,
  rpcTransactionRequest,
  validateParams,
} from "../../../../src/internal/buidler-evm/provider/input";

const QRL_ADDRESS = `Q${"1".repeat(128)}`;
const RPC_HASH = `0x${"2".repeat(128)}`;
const RPC_TOPIC = `0x${"3".repeat(128)}`;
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

      assert.deepEqual(validateParams([RPC_HASH, true], rpcHash, rpcBoolean), [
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
      const topic = Uint8Array.from(Buffer.from(RPC_TOPIC.slice(2), "hex"));

      assert.deepEqual(validateParams([RPC_HASH], rpcHash), [
        Uint8Array.from(Buffer.from(RPC_HASH.slice(2), "hex")),
      ]);
      assert.throws(
        () => validateParams([shortValue], rpcHash),
        InvalidArgumentsError,
        "invalid argument 0: hex string has length 64, want 128 for common.Hash512"
      );

      // The topics of a filter: one, any of some, or any at all.
      assert.deepEqual(
        readParam(rpcFilterRequest, { topics: [RPC_TOPIC] }, 0).topics,
        [topic]
      );
      assert.deepEqual(
        readParam(rpcFilterRequest, { topics: [null, [RPC_TOPIC]] }, 0).topics,
        [null, [topic]]
      );
      assert.throws(
        () => readParam(rpcFilterRequest, { topics: [shortValue] }, 0),
        InvalidArgumentsError,
        "invalid argument 0: hex has invalid length 32 after decoding; expected 64 for topic"
      );
    });

    it("Validates block lookup params", function () {
      assert.deepEqual(
        validateParams(["latest", false], blockTag, rpcBoolean),
        ["latest", false]
      );
      assert.deepEqual(validateParams(["0x2", true], blockTag, rpcBoolean), [
        bigint(2),
        true,
      ]);
      // As to go-qrl, a null is a bool that says no, and no bool is missing.
      assert.deepEqual(validateParams(["0x2", null], blockTag, rpcBoolean), [
        bigint(2),
        false,
      ]);
      assert.throws(
        () => validateParams(["latest"], blockTag, rpcBoolean),
        InvalidArgumentsError,
        "missing value for required argument 1"
      );
    });

    it("Refuses a parameter in the words of go-qrl", function () {
      const refused = (type: any, value: unknown, words: string) =>
        assert.throws(
          () => readParam(type, value, 3),
          InvalidArgumentsError,
          `invalid argument 3: ${words}`
        );
      const unmarshal = "json: cannot unmarshal";

      refused(
        rpcAddress,
        5,
        `${unmarshal} non-string into Go value of type common.Address`
      );
      refused(
        rpcAddress,
        "0x12",
        `${unmarshal} hex string without Q prefix into Go value of type common.Address`
      );
      refused(
        rpcAddress,
        "Q12",
        "hex string has length 2, want 128 for common.Address"
      );
      refused(
        rpcHash,
        `0x${"zz".repeat(64)}`,
        `${unmarshal} invalid hex string into Go value of type common.Hash512`
      );
      refused(
        rpcData,
        "0x1",
        `${unmarshal} hex string of odd length into Go value of type hexutil.Bytes`
      );
      refused(
        rpcQuantity,
        "0x00",
        `${unmarshal} hex number with leading zero digits into Go value of type hexutil.Uint64`
      );
      refused(
        rpcQuantity,
        `0x1${"0".repeat(16)}`,
        `${unmarshal} hex number > 64 bits into Go value of type hexutil.Uint64`
      );
      refused(
        rpcBoolean,
        "true",
        `${unmarshal} string into Go value of type bool`
      );
      refused(rpcString, 5, `${unmarshal} number into Go value of type string`);
      refused(blockTag, "5", "hex string without 0x prefix");
      refused(blockTag, "0x", 'hex string "0x"');
      refused(blockTag, "0xffffffffffffffff", "block number larger than int64");
      refused(
        rpcBlock,
        { blockNumber: "0x1", blockHash: RPC_HASH },
        "cannot specify both BlockHash and BlockNumber, choose one or the other"
      );
      refused(rpcBlock, {}, "must specify either BlockHash or BlockNumber");

      // A field of a request is named with the request it is of.
      refused(
        rpcCallRequest,
        { to: 5 },
        `${unmarshal} non-string into Go struct field TransactionArgs.to of type common.Address`
      );
      refused(
        rpcCallRequest,
        { accessList: [{ address: QRL_ADDRESS, storageKeys: [5] }] },
        `${unmarshal} non-string into Go struct field TransactionArgs.accessList.storageKeys of type common.Hash512`
      );
      refused(
        rpcCallRequest,
        { accessList: [{ address: QRL_ADDRESS }] },
        "missing required field 'storageKeys' for AccessTuple"
      );
      refused(
        rpcCallRequest,
        [],
        `${unmarshal} array into Go value of type qrlapi.TransactionArgs`
      );
      refused(
        rpcFilterRequest,
        { blockHash: RPC_HASH, fromBlock: "0x1" },
        "cannot specify both BlockHash and FromBlock/ToBlock, choose one or the other"
      );
      refused(
        rpcFilterRequest,
        { address: [QRL_ADDRESS, 5] },
        "non-string address at index 1"
      );
      refused(
        rpcFilterRequest,
        { topics: [[], [], [], [], []] },
        "exceed max topics"
      );
    });

    it("Reads what go-qrl reads", function () {
      // An address in any case of its letters, and a null as nothing.
      assert.deepEqual(
        readParam(rpcAddress, `Q${"aB".repeat(64)}`, 0),
        new Uint8Array(64).fill(0xab)
      );
      assert.deepEqual(readParam(rpcData, "", 0), new Uint8Array(0));
      assert.equal(String(readParam(rpcQuantity, "", 0)), "0");
      assert.equal(readParam(rpcString, null, 0), "");
      assert.deepEqual(readParam(rpcCallRequest, null, 0), {} as any);
      assert.equal(String(readParam(blockTag, "0X10", 0)), "16");
      for (const tag of [
        "earliest",
        "latest",
        "pending",
        "safe",
        "finalized",
      ]) {
        assert.equal(String(readParam(blockTag, tag, 0)), tag);
      }
      assert.deepEqual(
        readParam(rpcBlock, { blockHash: RPC_HASH }, 0),
        Uint8Array.from(Buffer.from(RPC_HASH.slice(2), "hex"))
      );
      assert.equal(String(readParam(rpcBlock, { blockNumber: "0x2" }, 0)), "2");
      // The fields of a request are known by their names in any case.
      assert.deepEqual(
        readParam(rpcCallRequest, { GAS: "0x5208" }, 0).gas,
        bigint(21000)
      );
    });

    it("Reads the parameters in their order, as go-qrl does", function () {
      // What cannot be read comes before what is too many, and that before
      // what is missing.
      assert.throws(
        () => validateParams([5, "extra"], rpcHash),
        InvalidArgumentsError,
        "invalid argument 0: json: cannot unmarshal non-string into Go value of type common.Hash512"
      );
      assert.throws(
        () => validateParams([RPC_HASH, "extra"], rpcHash),
        InvalidArgumentsError,
        "too many arguments, want at most 1"
      );
      assert.throws(
        () => validateParams([5], rpcHash, rpcBoolean),
        InvalidArgumentsError,
        "invalid argument 0: json: cannot unmarshal non-string into Go value of type common.Hash512"
      );
      assert.throws(
        () => validateParams([], rpcHash, rpcBoolean),
        InvalidArgumentsError,
        "missing value for required argument 0"
      );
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
      assert.isUndefined(request.gasLimit);
      assert.isUndefined(request.gasPrice);
    });
  });
});
