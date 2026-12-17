import { assert } from "chai";

import { ERRORS } from "../../../../src/internal/core/errors-list";
import {
  createLocalAccountsProvider,
  createSenderProvider,
  JsonRpcTransactionData,
} from "../../../../src/internal/core/providers/accounts";
import { numberToRpcQuantity } from "../../../../src/internal/core/providers/provider-utils";
import { wrapSend } from "../../../../src/internal/core/providers/wrapper";
import { qrlAddressFromSeed } from "../../../../src/internal/qrl/address";
import { IQrlProvider } from "../../../../src/types";
import {
  expectKorythosError,
  expectKorythosErrorAsync,
} from "../../../helpers/errors";

import { MockedProvider } from "./mocks";

const QRL_SEEDS = [
  "0x0100002fa45cae7e96414b644715d0e29de4ca12864fe7d52f3260545ad7c280bd7ceee79627d99d3bf9a1bbb2bcd73d5be401",
  "0x0100002fa45cae7e96414b644715d0e29de4ca12864fe7d52f3260545ad7c280bd7ceee79627d99d3bf9a1bbb2bcd73d5be402",
];

function expectQrlAddress(address: string) {
  assert.match(address, /^Q[0-9a-fA-F]{128}$/);
}

function nonLocalAddress(): string {
  return `Q${"f".repeat(128)}`;
}

describe("Local accounts provider", () => {
  let mock: MockedProvider;
  let wrapper: IQrlProvider;
  let qrlAddresses: string[];

  beforeEach(() => {
    mock = new MockedProvider();
    mock.setReturnValue("qrl_chainId", numberToRpcQuantity(123));
    mock.setReturnValue("qrl_getTransactionCount", numberToRpcQuantity(0x8));
    mock.setReturnValue("qrl_accounts", []);

    qrlAddresses = QRL_SEEDS.map(qrlAddressFromSeed);
    wrapper = createLocalAccountsProvider(mock, QRL_SEEDS);
  });

  it("Should return QRL account addresses in qrl_accounts", async () => {
    const response = await wrapper.send("qrl_accounts");

    assert.deepEqual(response, qrlAddresses);
    response.forEach(expectQrlAddress);
  });

  it("Should return QRL account addresses in qrl_requestAccounts", async () => {
    const response = await wrapper.send("qrl_requestAccounts");

    assert.deepEqual(response, qrlAddresses);
    response.forEach(expectQrlAddress);
  });

  it("Should throw when calling sendTransaction without gas", async () => {
    const params = [
      {
        from: qrlAddresses[0],
        to: qrlAddresses[1],
        gasPrice: 0x3b9aca00,
        nonce: 0x8,
        chainId: 123,
      },
    ];

    await expectKorythosErrorAsync(
      () => wrapper.send("qrl_sendTransaction", params),
      ERRORS.NETWORK.MISSING_TX_PARAM_TO_SIGN_LOCALLY,
      "gas"
    );
  });

  it("Should throw when calling sendTransaction without fee fields", async () => {
    const params = [
      {
        from: qrlAddresses[0],
        to: qrlAddresses[1],
        nonce: 0x8,
        chainId: 123,
        gas: 123,
      },
    ];

    await expectKorythosErrorAsync(
      () => wrapper.send("qrl_sendTransaction", params),
      ERRORS.NETWORK.MISSING_TX_PARAM_TO_SIGN_LOCALLY,
      "maxFeePerGas"
    );
  });

  it("Should throw when locally signing without from", async () => {
    await expectKorythosErrorAsync(
      () =>
        wrapper.send("qrl_sendTransaction", [
          {
            to: qrlAddresses[1],
            gas: 21000,
            maxFeePerGas: 1,
            maxPriorityFeePerGas: 1,
            nonce: 0,
            value: 1,
          },
        ]),
      ERRORS.NETWORK.MISSING_TX_PARAM_TO_SIGN_LOCALLY,
      "from"
    );
  });

  it("Should reject invalid local transaction data", async () => {
    await expectKorythosErrorAsync(
      () =>
        wrapper.send("qrl_sendTransaction", [
          {
            from: qrlAddresses[0],
            to: qrlAddresses[1],
            gas: 21000,
            maxFeePerGas: 1,
            maxPriorityFeePerGas: 1,
            nonce: 0,
            value: 1,
            data: "0x123",
          },
        ]),
      ERRORS.NETWORK.INVALID_HEX_DATA,
      "0x123"
    );
  });

  it("Should sign and forward a QRL dynamic fee transaction", async () => {
    await wrapper.send("qrl_sendTransaction", [
      {
        from: qrlAddresses[0],
        to: qrlAddresses[1],
        gas: 21000,
        maxFeePerGas: 2250000007,
        maxPriorityFeePerGas: 2250000000,
        nonce: 0,
        chainId: 123,
        value: 1,
      },
    ]);

    const rawTransaction = mock.getLatestParams("qrl_sendRawTransaction")[0];

    assert.isString(rawTransaction);
    assert.match(rawTransaction, /^0x[0-9a-f]+$/i);
    assert.isAbove(rawTransaction.length, 1000);
  });

  it("Should sign the input and the access list of a transaction", async () => {
    const key = `0x${"ab".repeat(64)}`;
    const listed = `Q${"cd".repeat(64)}`;
    const send = async (fields: Partial<JsonRpcTransactionData>) => {
      await wrapper.send("qrl_sendTransaction", [
        {
          from: qrlAddresses[0],
          to: qrlAddresses[1],
          gas: 30000,
          maxFeePerGas: 2250000007,
          maxPriorityFeePerGas: 2250000000,
          nonce: 0,
          chainId: 123,
          ...fields,
        },
      ]);
      return mock.getLatestParams("qrl_sendRawTransaction")[0] as string;
    };

    const plain = await send({});
    assert.notInclude(plain, "cd".repeat(64));

    // As go-qrl reads a request: the call data is `input`, or `data` for
    // older clients, and `input` where a request has both.
    assert.include(
      await send({ input: "0x1122334455667788" }),
      "1122334455667788"
    );
    assert.include(
      await send({ data: "0x1122334455667788" }),
      "1122334455667788"
    );
    const both = await send({
      input: "0x1122334455667788",
      data: "0x8877665544332211",
    });
    assert.include(both, "1122334455667788");
    assert.notInclude(both, "8877665544332211");

    const withList = await send({
      accessList: [{ address: listed, storageKeys: [key] }],
    });
    assert.include(withList, "cd".repeat(64));
    assert.include(withList, "ab".repeat(64));
  });

  it("Should not take gasLimit for the gas of a transaction", async () => {
    await expectKorythosErrorAsync(
      () =>
        wrapper.send("qrl_sendTransaction", [
          {
            from: qrlAddresses[0],
            to: qrlAddresses[1],
            gasLimit: 21000,
            maxFeePerGas: 2250000007,
            maxPriorityFeePerGas: 2250000000,
            nonce: 0,
            chainId: 123,
          },
        ]),
      ERRORS.NETWORK.MISSING_TX_PARAM_TO_SIGN_LOCALLY,
      "gas"
    );
  });

  it("Should throw if trying to send from an account that isnt local", async () => {
    await expectKorythosErrorAsync(
      () =>
        wrapper.send("qrl_sendTransaction", [
          {
            from: nonLocalAddress(),
            to: qrlAddresses[1],
            gas: 21000,
            gasPrice: 678912,
            nonce: 0,
            chainId: 123,
            value: 1,
          },
        ]),
      ERRORS.NETWORK.NOT_LOCAL_ACCOUNT,
      nonLocalAddress()
    );
  });

  it("Should reject invalid mixed-case QRL recipient addresses", async () => {
    await expectKorythosErrorAsync(
      () =>
        wrapper.send("qrl_sendTransaction", [
          {
            from: qrlAddresses[0],
            to:
              "QA73C065F7018CC0cFFf98028D8Ef1Ff746f5Cb425bC8840A4CDC2A6Eb717faa121A2e959A6A0Dac2D7C38252d70E4541397b0967880f00b9bD0c4C5d0FC46b2d",
            gas: 21000,
            maxFeePerGas: 1,
            maxPriorityFeePerGas: 1,
          },
        ]),
      ERRORS.NETWORK.INVALID_QRL_ADDRESS
    );
  });

  it("Should forward other methods", async () => {
    const input = [1, 2];
    await wrapper.send("qrl_sarasa", input);

    assert.deepEqual(mock.getLatestParams("qrl_sarasa"), input);
  });

  it("Should get the nonce if not provided", async () => {
    await wrapper.send("qrl_sendTransaction", [
      {
        from: qrlAddresses[0],
        to: qrlAddresses[1],
        gas: 21000,
        gasPrice: 678912,
        chainId: 123,
        value: 1,
      },
    ]);

    assert.equal(mock.getNumberOfCalls("qrl_getTransactionCount"), 1);
  });

  describe("qrl_sign", () => {
    it("Should sign message data with the local QRL account", async () => {
      const result = await wrapper.send("qrl_sign", [
        qrlAddresses[0],
        "0x41206d657373616765",
      ]);

      assert.isString(result);
      assert.match(result, /^0x[0-9a-f]+$/i);
      assert.isAbove(result.length, 1000);
    });

    it("Should throw if no data is given", async () => {
      await expectKorythosErrorAsync(
        () => wrapper.send("qrl_sign", [qrlAddresses[0]]),
        ERRORS.NETWORK.QRLSIGN_MISSING_DATA_PARAM
      );
    });

    it("Should reject invalid qrl_sign data", async () => {
      await expectKorythosErrorAsync(
        () => wrapper.send("qrl_sign", [qrlAddresses[0], "0xz"]),
        ERRORS.NETWORK.INVALID_HEX_DATA,
        "0xz"
      );
    });

    it("Should reject odd-length qrl_sign data", async () => {
      await expectKorythosErrorAsync(
        () => wrapper.send("qrl_sign", [qrlAddresses[0], "0x1"]),
        ERRORS.NETWORK.INVALID_HEX_DATA,
        "0x1"
      );
    });

    it("Should throw if the address isnt one of the local ones", async () => {
      await expectKorythosErrorAsync(
        () => wrapper.send("qrl_sign", [nonLocalAddress(), "0x00"]),
        ERRORS.NETWORK.NOT_LOCAL_ACCOUNT
      );
    });

    it("Should just forward if no address is given", async () => {
      await wrapper.send("qrl_sign");
      assert.deepEqual(mock.getLatestParams("qrl_sign"), []);
    });
  });
});

describe("Account provider", () => {
  let mock: MockedProvider;
  let provider: IQrlProvider;
  let wrapper: IQrlProvider;
  let tx: JsonRpcTransactionData;
  let qrlAddresses: string[];

  beforeEach(() => {
    qrlAddresses = QRL_SEEDS.map(qrlAddressFromSeed);
    tx = {
      to: qrlAddresses[1],
      gas: 21000,
      gasPrice: 678912,
      nonce: 0,
      value: 1,
    };

    mock = new MockedProvider();

    provider = wrapSend(mock, async (method, params) => {
      if (method === "qrl_accounts") {
        return [qrlAddresses[0]];
      }
      return mock.send(method, params);
    });

    wrapper = createSenderProvider(provider, qrlAddresses[0]);
  });

  it("Should set the from value into the transaction", async () => {
    await wrapper.send("qrl_sendTransaction", [tx]);

    const params = mock.getLatestParams("qrl_sendTransaction");

    assert.equal(params[0].from, qrlAddresses[0]);
  });

  it("Should normalize fixed sender addresses", async () => {
    const lowercaseSender = qrlAddresses[0].toLowerCase().replace(/^q/, "Q");
    wrapper = createSenderProvider(provider, lowercaseSender);

    await wrapper.send("qrl_sendTransaction", [tx]);

    const params = mock.getLatestParams("qrl_sendTransaction");
    assert.equal(params[0].from, qrlAddresses[0]);
  });

  it("Should not replace transaction from", async () => {
    tx.from = nonLocalAddress();
    await wrapper.send("qrl_sendTransaction", [tx]);

    const params = mock.getLatestParams("qrl_sendTransaction");

    assert.equal(params[0].from, nonLocalAddress());
  });

  it("Should reject invalid transaction from addresses", async () => {
    tx.from = "0x0001";

    await expectKorythosErrorAsync(
      () => wrapper.send("qrl_sendTransaction", [tx]),
      ERRORS.NETWORK.INVALID_QRL_ADDRESS,
      "0x0001"
    );
  });

  it("Should reject invalid transaction to addresses", async () => {
    tx.to = "0x0001";

    await expectKorythosErrorAsync(
      () => wrapper.send("qrl_call", [tx]),
      ERRORS.NETWORK.INVALID_QRL_ADDRESS,
      "0x0001"
    );
  });

  it("Should leave the addresses to the node when told to", async () => {
    wrapper = createSenderProvider(provider, qrlAddresses[0], false);
    tx.to = "0x0001";

    await wrapper.send("qrl_sendTransaction", [tx]);
    const [sent] = mock.getLatestParams("qrl_sendTransaction");
    assert.equal(sent.to, "0x0001");
    // It still names the sender of a request that names none.
    assert.equal(sent.from, qrlAddresses[0]);
  });

  it("Should use the first account if from is missing", async () => {
    wrapper = createSenderProvider(provider);

    await wrapper.send("qrl_sendTransaction", [tx]);

    const params = mock.getLatestParams("qrl_sendTransaction");
    assert.equal(params[0].from, qrlAddresses[0]);
  });

  it("Should normalize remote sender accounts", async () => {
    const lowercaseRemoteAccount = qrlAddresses[0]
      .toLowerCase()
      .replace(/^q/, "Q");
    provider = wrapSend(mock, async (method, requestParams) => {
      if (method === "qrl_accounts") {
        return [lowercaseRemoteAccount];
      }
      return mock.send(method, requestParams);
    });
    wrapper = createSenderProvider(provider);

    await wrapper.send("qrl_sendTransaction", [tx]);

    const params = mock.getLatestParams("qrl_sendTransaction");
    assert.equal(params[0].from, qrlAddresses[0]);
  });

  it("Should not fail if provider doesnt have any accounts", async () => {
    mock.setReturnValue("qrl_accounts", []);
    wrapper = createSenderProvider(mock);

    tx.value = "asd";
    await wrapper.send("qrl_call", [tx]);

    const params = mock.getLatestParams("qrl_call");
    assert.equal(params[0].value, "asd");
  });
});
