import { assert } from "chai";
import { keccak_256, keccak_512 } from "js-sha3";

import {
  InvalidArgumentsError,
  InvalidInputError,
} from "../../../../src/internal/buidler-evm/provider/errors";
import {
  bloomFilter,
  collectMatchingLogs,
  filterLogs,
  LATEST_BLOCK,
  matchesLogFilter,
  numberOfBlockTag,
  parseLogFilter,
  QRL_FILTER_DEADLINE_MS,
  refuseInstalledRange,
  resolveInstalledFilterMinimum,
  resolveLogFilterBlock,
  serializeLogCriteria,
  topicMatched,
} from "../../../../src/internal/buidler-evm/provider/filter";
import { RpcLogOutput } from "../../../../src/internal/buidler-evm/provider/output";

// tslint:disable no-bitwise

const bigint = (value: string | number): bigint =>
  (global as any).BigInt(value);
const QRL_ADDRESS = `Q${"1".repeat(128)}`;
const OTHER_QRL_ADDRESS = `Q${"2".repeat(128)}`;
const TOPIC = `0x${"03".repeat(64)}`;
const OTHER_TOPIC = `0x${"04".repeat(64)}`;

describe("QRL filters", function () {
  it("Normalizes QRL addresses, topics, and block tags", function () {
    const filter = parseLogFilter({
      fromBlock: "0x2",
      toBlock: "latest",
      address: [QRL_ADDRESS],
      topics: [TOPIC, [OTHER_TOPIC, null], null],
    });

    assert.equal(filter.fromBlock, bigint(2));
    assert.equal(filter.toBlock, "latest");
    assert.deepEqual(filter.addresses, [QRL_ADDRESS]);
    assert.deepEqual(Array.from(filter.topics![0]!), [TOPIC]);
    assert.isNull(filter.topics![1]);
    assert.isNull(filter.topics![2]);

    const reparsed = parseLogFilter(serializeLogCriteria(filter));
    assert.equal(reparsed.fromBlock, bigint(2));
    assert.deepEqual(reparsed.addresses, filter.addresses);
    assert.deepEqual(
      Array.from(reparsed.topics![0]!),
      Array.from(filter.topics![0]!)
    );
  });

  it("Rejects invalid filter combinations and topic limits", function () {
    assert.throws(
      () =>
        parseLogFilter({
          blockHash: `0x${"01".repeat(64)}`,
          fromBlock: "latest",
        }),
      InvalidArgumentsError
    );
    assert.throws(
      () => parseLogFilter({ topics: [null, null, null, null, null] }),
      InvalidArgumentsError
    );
    assert.throws(
      () =>
        parseLogFilter({
          topics: [new Array(1001).fill(TOPIC)],
        }),
      InvalidArgumentsError
    );
  });

  it("Matches addresses and positional topic alternatives", function () {
    const log = {
      address: { toString: () => QRL_ADDRESS },
      topics: [
        Uint8Array.from(Buffer.from(TOPIC.slice(2), "hex")),
        Uint8Array.from(Buffer.from(OTHER_TOPIC.slice(2), "hex")),
      ],
    };

    assert.isTrue(
      matchesLogFilter(log, {
        addresses: [QRL_ADDRESS],
        topics: [new Set([TOPIC]), null],
      })
    );
    assert.isTrue(
      matchesLogFilter(log, {
        topics: [new Set([OTHER_TOPIC, TOPIC])],
      })
    );
    assert.isFalse(
      matchesLogFilter(log, {
        addresses: [OTHER_QRL_ADDRESS],
      })
    );
    assert.isFalse(
      matchesLogFilter(log, {
        topics: [null, null, new Set([TOPIC])],
      })
    );
  });

  it("Collects matching logs from block receipts", function () {
    const matching = {
      address: { toString: () => QRL_ADDRESS },
      topics: [Uint8Array.from(Buffer.from(TOPIC.slice(2), "hex"))],
    };
    const other = {
      address: { toString: () => OTHER_QRL_ADDRESS },
      topics: [Uint8Array.from(Buffer.from(OTHER_TOPIC.slice(2), "hex"))],
    };

    assert.deepEqual(
      collectMatchingLogs(
        { receipts: [{ logs: [matching] }, { logs: [other] }] },
        { addresses: [QRL_ADDRESS] }
      ),
      [matching]
    );
  });

  it("Filters formatted logs by block, address, and topics", function () {
    const logs: RpcLogOutput[] = [
      rpcLog("0x1", QRL_ADDRESS, TOPIC),
      rpcLog("0x2", OTHER_QRL_ADDRESS, TOPIC),
      rpcLog("0x3", QRL_ADDRESS, OTHER_TOPIC),
    ];

    assert.deepEqual(
      filterLogs(logs, {
        fromBlock: bigint(1),
        toBlock: bigint(2),
        addresses: [QRL_ADDRESS],
        normalizedTopics: [new Set([TOPIC])],
      }),
      [logs[0]]
    );
    assert.deepEqual(
      filterLogs(logs, {
        fromBlock: bigint(2),
        toBlock: LATEST_BLOCK,
        addresses: [],
        normalizedTopics: [],
      }),
      [logs[1], logs[2]]
    );
  });

  it("Uses QRL bloom entries as a pre-filter", function () {
    const addressBytes = Uint8Array.from(
      Buffer.from(QRL_ADDRESS.slice(1), "hex")
    );
    const topicBytes = Uint8Array.from(Buffer.from(TOPIC.slice(2), "hex"));
    const bloom = new Uint8Array(256);
    addToBloom(bloom, addressBytes);
    addToBloom(bloom, topicBytes);

    assert.isTrue(bloomFilter(bloom, [addressBytes], [[topicBytes]]));
    assert.isFalse(
      bloomFilter(
        bloom,
        [Uint8Array.from(Buffer.from(OTHER_QRL_ADDRESS.slice(1), "hex"))],
        [[topicBytes]]
      )
    );
  });

  it("Derives bloom bits as go-qrl does", function () {
    // The entries and the hash of the resulting bloom are those of go-qrl's
    // TestBloomExtensively (core/types/bloom9_test.go).
    const entries: Uint8Array[] = [];
    for (let index = 0; index < 100; index++) {
      entries.push(
        Uint8Array.from(
          Buffer.from(`xxxxxxxxxx data ${index} yyyyyyyyyyyyyy`, "utf8")
        )
      );
    }
    const bloom = new Uint8Array(256);
    for (const entry of entries) {
      addToBloom(bloom, entry);
    }

    assert.equal(
      keccak_256(bloom),
      "36dc45254e10fd57a8cddb1d520adf6116b91e5167fada69e326e1bec6845e9d"
    );
    for (const entry of entries) {
      assert.isTrue(bloomFilter(bloom, [], [[entry]]));
    }
    assert.isFalse(
      bloomFilter(bloom, [], [[Uint8Array.from(Buffer.from("absent", "utf8"))]])
    );
  });

  it("Resolves the blocks of a query and of an installed filter", function () {
    const latest = bigint(40);
    // A query that names no block means the latest, as in go-qrl.
    for (const [value, number] of [
      [undefined, 40],
      ["latest", 40],
      ["safe", 40],
      ["finalized", 32],
      ["earliest", 0],
      [bigint(7), 7],
      [bigint(99), 99],
    ] as Array<[any, number]>) {
      assert.equal(
        String(resolveLogFilterBlock(value, latest)),
        String(number)
      );
    }
    assert.equal(String(resolveInstalledFilterMinimum("latest")), "0");
    assert.equal(String(resolveInstalledFilterMinimum(undefined)), "0");
    assert.equal(String(resolveInstalledFilterMinimum("earliest")), "0");
    assert.equal(String(resolveInstalledFilterMinimum(bigint(6))), "6");
    assert.equal(String(numberOfBlockTag("earliest")), "0");
    assert.equal(String(numberOfBlockTag(bigint(6))), "6");
    assert.isUndefined(numberOfBlockTag("latest"));
    assert.isUndefined(numberOfBlockTag(undefined));
    assert.equal(QRL_FILTER_DEADLINE_MS, 300000);
    assert.isTrue(topicMatched([new Set([TOPIC])], [TOPIC]));
  });

  it("Installs a filter of the blocks go-qrl installs one of", function () {
    // Of the logs to come; from a number on; from a number to another that
    // is not before it. A filter of a block by its hash names no blocks.
    for (const criteria of [
      {},
      { fromBlock: "latest", toBlock: "latest" },
      { fromBlock: "earliest" },
      { fromBlock: bigint(5) },
      { fromBlock: bigint(5), toBlock: "latest" },
      { fromBlock: bigint(5), toBlock: bigint(5) },
      { fromBlock: "earliest", toBlock: bigint(9) },
    ] as any[]) {
      assert.doesNotThrow(() => refuseInstalledRange(criteria));
    }
    for (const criteria of [
      { toBlock: bigint(5) },
      { fromBlock: "latest", toBlock: "earliest" },
      { fromBlock: bigint(5), toBlock: bigint(4) },
      { fromBlock: "safe" },
      { toBlock: "finalized" },
      { fromBlock: bigint(5), toBlock: "safe" },
    ] as any[]) {
      assert.throws(
        () => refuseInstalledRange(criteria),
        InvalidInputError,
        "invalid block range params"
      );
    }
    for (const criteria of [
      { fromBlock: "pending" },
      { toBlock: "pending" },
      { fromBlock: bigint(5), toBlock: "pending" },
    ] as any[]) {
      assert.throws(
        () => refuseInstalledRange(criteria),
        InvalidInputError,
        "pending logs are not supported"
      );
    }
  });
});

function rpcLog(
  blockNumber: string,
  address: string,
  topic: string
): RpcLogOutput {
  return {
    address,
    topics: [topic],
    data: "0x",
    blockNumber,
    removed: false,
  };
}

function addToBloom(bloom: Uint8Array, value: Uint8Array): void {
  const hash = new Uint8Array(keccak_512.arrayBuffer(value));
  for (let index = 0; index < 6; index += 2) {
    const bit = ((hash[index] << 8) | hash[index + 1]) & 0x7ff;
    const byteIndex = bloom.length - (bit >> 3) - 1;
    bloom[byteIndex] |= 1 << (hash[index + 1] & 0x07);
  }
}
