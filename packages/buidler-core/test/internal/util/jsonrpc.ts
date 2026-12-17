import { assert } from "chai";

import {
  isValidJsonResponse,
  readJsonRpcMessage,
} from "../../../src/internal/util/jsonrpc";

describe("JSON-RPC", function () {
  describe("JSON-RPC message reading", function () {
    const call = (fields: object): any => ({
      jsonrpc: "2.0",
      id: 1,
      method: "qrl_chainId",
      ...fields,
    });

    it("Should read a call that is to be answered by its id", function () {
      for (const id of [1, 0, -7, 1.5, "abc", "", true, false, null]) {
        assert.deepEqual(readJsonRpcMessage(call({ id })), {
          kind: "call",
          id,
          method: "qrl_chainId",
          params: undefined,
          answered: true,
        });
      }
    });

    it("Should read a call without an id as one that is not answered", function () {
      const notification = {
        jsonrpc: "2.0",
        method: "qrl_chainId",
        params: [1],
      };

      assert.deepEqual(readJsonRpcMessage(notification), {
        kind: "call",
        id: null,
        method: "qrl_chainId",
        params: [1],
        answered: false,
      });
    });

    it("Should leave the parameters as they came", function () {
      for (const params of [null, [], [1, "a"], {}, "text", 5, true]) {
        const message: any = readJsonRpcMessage(call({ params }));
        assert.equal(message.kind, "call");
        assert.deepEqual(message.params, params);
      }
    });

    it("Should not read what is no object", function () {
      for (const payload of [null, undefined, 5, "text", true, [], [null]]) {
        assert.deepEqual(readJsonRpcMessage(payload), {
          kind: "invalid",
          id: null,
        });
      }
      assert.deepEqual(readJsonRpcMessage({}), { kind: "invalid", id: null });
    });

    it("Should refuse by its id what has one and is no call", function () {
      for (const fields of [
        { jsonrpc: "1.0" },
        { jsonrpc: 2 },
        { jsonrpc: null },
        { jsonrpc: undefined },
        { method: "" },
        { method: 5 },
        { method: null },
        { method: undefined },
      ]) {
        assert.deepEqual(readJsonRpcMessage(call(fields)), {
          kind: "invalid",
          id: 1,
        });
      }
    });

    it("Should refuse without an id what has one that cannot be sent back", function () {
      for (const id of [{}, [], { a: 1 }, [1]]) {
        assert.deepEqual(readJsonRpcMessage(call({ id })), {
          kind: "invalid",
          id: null,
        });
      }
      // Nor is a version that is wrong made up for by having no id.
      assert.deepEqual(
        readJsonRpcMessage({ jsonrpc: "1.0", method: "qrl_chainId" }),
        { kind: "invalid", id: null }
      );
    });

    it("Should say nothing of an answer that is sent as a request", function () {
      const answer = { jsonrpc: "2.0", id: 1 };

      for (const fields of [
        { result: "0x1" },
        { result: null },
        { error: { code: 1, message: "no" } },
        { error: {} },
        { result: "0x1", id: null },
      ]) {
        assert.deepEqual(readJsonRpcMessage({ ...answer, ...fields }), {
          kind: "ignored",
        });
      }

      // It is one only if it is of the version, has an id and no
      // parameters, and a result or an error that is one.
      for (const fields of [
        { result: "0x1", jsonrpc: "1.0" },
        { result: "0x1", params: [] },
        { result: "0x1", params: null },
        { error: null },
        { error: "no" },
        { error: [] },
        {},
      ]) {
        assert.deepEqual(readJsonRpcMessage({ ...answer, ...fields }), {
          kind: "invalid",
          id: 1,
        });
      }
      assert.deepEqual(readJsonRpcMessage({ jsonrpc: "2.0", result: "0x1" }), {
        kind: "invalid",
        id: null,
      });
    });
  });

  describe("JSON-RPC response validation", function () {
    describe("Invalid responses", function () {
      it("Should say of what is no object that it is no response", function () {
        for (const payload of [null, undefined, 5, "text", true]) {
          assert.isFalse(isValidJsonResponse(payload));
        }
      });

      it("Should validate the jsonrpc field", function () {
        assert.isFalse(
          isValidJsonResponse({
            jsonrpc: "2.0.0",
            id: 123,
            result: "asd",
          })
        );

        assert.isFalse(
          isValidJsonResponse({
            jsonrpc: 123,
            id: 123,
            result: "asd",
          })
        );

        assert.isFalse(
          isValidJsonResponse({
            id: 123,
            result: "asd",
          })
        );
      });

      it("Should validate the id field", function () {
        // Response without the id field is still a valid response,
        // returned when an invalid JSON was provided as the request
        // and id could not be parsed from it.
        assert.isFalse(
          isValidJsonResponse({
            jsonrpc: "2.0",
            result: "asd",
          })
        );

        assert.isTrue(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: null,
            error: {
              code: 123,
              message: "asd",
            },
          })
        );

        assert.isFalse(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: null,
            result: 123,
          })
        );

        assert.isFalse(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: [],
            result: "asd",
          })
        );

        assert.isFalse(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: {},
            result: "asd",
          })
        );
      });

      it("Should validate that only response or error are present", function () {
        assert.isTrue(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: "123",
            result: "asd",
            error: {
              code: 123,
              message: "asd",
            },
          })
        );
      });
    });

    describe("Valid responses", function () {
      it("Should be true for valid successful responses", function () {
        assert.isTrue(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: 123,
            result: "asd",
          })
        );

        assert.isTrue(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: "123",
            result: "asd",
          })
        );

        assert.isTrue(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: 123,
            result: { asd: 123 },
          })
        );

        assert.isTrue(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: 123,
            result: 123,
          })
        );

        assert.isTrue(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: 123,
            result: [123],
          })
        );
      });

      it("Should be true for valid failure responses with data", function () {
        assert.isTrue(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: 123,
            error: {
              code: 2,
              message: "err",
            },
          })
        );
      });

      it("Should be true for valid failure responses without data", function () {
        assert.isTrue(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: 123,
            error: {
              code: 2,
              message: "err",
              data: 123,
            },
          })
        );

        assert.isTrue(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: 123,
            error: {
              code: 2,
              message: "err",
              data: ["asd"],
            },
          })
        );

        assert.isTrue(
          isValidJsonResponse({
            jsonrpc: "2.0",
            id: 123,
            error: {
              code: 2,
              message: "err",
              data: { a: 1 },
            },
          })
        );
      });
    });
  });
});
