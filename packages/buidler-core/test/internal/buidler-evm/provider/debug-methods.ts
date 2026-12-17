import { assert } from "chai";
import fsExtra from "fs-extra";
import { keccak_512 } from "js-sha3";
import path from "path";

import {
  bigintToBytes,
  MerkleProver,
  rlpEncode,
} from "../../../../src/internal/buidler-evm/provider/proof";
import { KorythosQrvmProvider } from "../../../../src/internal/buidler-evm/provider/provider";

const SENDER = `Q${"01".repeat(64)}`;
const RECEIVER = `Q${"02".repeat(64)}`;
const OTHER = `Q${"03".repeat(64)}`;
// A hash of no block and of no transaction.
const MISSING = `0x${"ab".repeat(64)}`;
// How Go writes the bytes of that hash.
const MISSING_AS_GO = `[${Array(64).fill("171").join(" ")}]`;
const RICH_BALANCE = "1000000000000000000000000";
const PACKAGE_ROOT = path.join(__dirname, "..", "..", "..", "..");
const QRLJS_MONOREPO_PATH =
  process.env.QRLJS_MONOREPO_PATH ??
  path.join(PACKAGE_ROOT, "..", "..", "..", "..", "qrljs-monorepo");

// A contract that keeps 7 in its slot 0 and 0x1234 in its slot 5, and whose
// code writes 42 to its slot 1.
const STORE_CODE =
  "0x60075f55611234600555600c60145f39600c5ff3602a6001555f545f5260405ff3";
// A contract that calls the address its input starts with, asks for the
// balance of the address after it, and reads its own slot 3.
const CALLER_CODE =
  "0x6014600a5f3960145ff35f5f5f5f5f5f355af15060403531506003545000";

// The storage roots a go-qrl node gave for the contract that stores: after
// it was made, and after its slot 1 was written.
const STORE_ROOT_MADE =
  "0x8e4a61ac7d5b2ae33a4fbe20f280bbd819dbdaa287c96cd51c17d2c7fd5fa15d76efd5f5ef2ee100300e780427acbd55da976a29e12111d4ce7c7191a3a85a07";
const STORE_ROOT_WRITTEN: string = fsExtra
  .readJsonSync(path.join(__dirname, "fixtures", "go-qrl-trie-proofs.json"))
  .find((one: any) => one.name === "storage").root;
const STORE_RUNTIME = "0x602a6001555f545f5260405f";
const CALLER_RUNTIME = "0x5f5f5f5f5f5f355af15060403531506003545000";

const size = (data: string) => (data.length - 2) / 2;
const word = (value: number) => `0x${value.toString(16).padStart(128, "0")}`;
// The hash go-qrl keeps an account under, and a storage slot.
const keyOf = (address: string) => hashOf(`0x${address.slice(1)}`);
// In the order of a trie: that of the hashes.
const inTrieOrder = (addresses: string[]) =>
  [...addresses].sort((left, right) =>
    Buffer.compare(
      Buffer.from(keyOf(left).slice(2), "hex"),
      Buffer.from(keyOf(right).slice(2), "hex")
    )
  );
const sameAddress = (left: string, right: string) =>
  left.toLowerCase() === right.toLowerCase();
const bytesOf = (data: string) =>
  new Uint8Array(Buffer.from(data.slice(2), "hex"));
const hashOf = (data: string) => `0x${keccak_512(bytesOf(data))}`;

function hasQrlJsMonorepoDist(): boolean {
  return fsExtra.pathExistsSync(
    path.join(QRLJS_MONOREPO_PATH, "packages", "vm", "dist", "cjs", "index.js")
  );
}

/**
 * The chain a go-qrl node was asked the same of: block 1 a transfer, block 2
 * the contract that stores, block 3 the one that calls, and block 4 a call of
 * that one, which makes the first write 42 to its slot 1.
 */
async function createChain(config: Record<string, any> = {}) {
  const provider = new KorythosQrvmProvider({
    chainId: 1337,
    qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
    accounts: [{ address: SENDER, balance: RICH_BALANCE }],
    ...config,
  });
  const ask = (method: string, ...params: any[]) =>
    provider.send(method, params);
  const refusal = async (method: string, ...params: any[]) => {
    try {
      await provider.send(method, params);
    } catch (error) {
      return error as any;
    }
    assert.fail(`${method} was answered`);
  };
  const send = async (request: Record<string, any>) =>
    ask(
      "qrl_getTransactionReceipt",
      await ask("qrl_sendTransaction", {
        from: SENDER,
        gas: "0x30d40",
        ...request,
      })
    );

  const receipts = [
    await send({ to: RECEIVER, value: "0x5", gas: "0x5208" }),
    await send({ data: STORE_CODE }),
    await send({ data: CALLER_CODE }),
  ];
  const store: string = receipts[1].contractAddress;
  const caller: string = receipts[2].contractAddress;
  const callData = `0x${store.slice(1).toLowerCase()}${OTHER.slice(1)}`;
  receipts.push(await send({ to: caller, data: callData }));

  const blocks: any[] = [];
  for (let height = 0; height <= 4; height++) {
    blocks.push(await ask("qrl_getBlockByNumber", `0x${height}`, true));
  }
  return { provider, ask, refusal, send, receipts, store, caller, blocks };
}

describe("Korythos QRVM provider, the debug methods of go-qrl", function () {
  this.timeout(60000);

  beforeEach(function () {
    if (!hasQrlJsMonorepoDist()) {
      this.skip();
    }
  });

  it("answers with the bytes go-qrl keeps of a block", async () => {
    const { ask, refusal, blocks, receipts } = await createChain();

    // The header: its hash is the hash of the block.
    for (const block of blocks) {
      const header = await ask("debug_getRawHeader", block.number);
      assert.equal(hashOf(header), block.hash);
      for (const named of [
        block.hash,
        { blockHash: block.hash },
        { blockNumber: block.number },
      ]) {
        assert.equal(await ask("debug_getRawHeader", named), header);
      }
    }
    assert.equal(
      await ask("debug_getRawHeader", "latest"),
      await ask("debug_getRawHeader", "0x4")
    );
    assert.equal(
      await ask("debug_getRawHeader", "safe"),
      await ask("debug_getRawHeader", "0x4")
    );
    for (const tag of ["earliest", "finalized"]) {
      assert.equal(
        await ask("debug_getRawHeader", tag),
        await ask("debug_getRawHeader", "0x0")
      );
    }

    // The block: its size is the length of it, and it starts with its header.
    for (const block of blocks) {
      const raw = await ask("debug_getRawBlock", block.number);
      assert.equal(size(raw), parseInt(block.size, 16));
      assert.equal(await ask("debug_getRawBlock", block.hash), raw);
      const header = await ask("debug_getRawHeader", block.number);
      assert.include(raw, header.slice(2));
      for (const transaction of block.transactions) {
        const sent = await ask("debug_getRawTransaction", transaction.hash);
        assert.include(raw, sent.slice(2));
      }
    }

    // The receipts. That of a transfer is the one go-qrl gave.
    assert.deepEqual(await ask("debug_getRawReceipts", "0x1"), [
      `0x02f9010801825208b90100${"00".repeat(256)}c0`,
    ]);
    assert.deepEqual(await ask("debug_getRawReceipts", "0x0"), []);
    for (const block of blocks) {
      const raw: string[] = await ask("debug_getRawReceipts", block.number);
      assert.lengthOf(raw, block.transactions.length);
      assert.deepEqual(await ask("debug_getRawReceipts", block.hash), raw);
      // The root of the receipts of the block is taken of these bytes.
      const root = new MerkleProver(
        raw.map((receipt, index) => [
          rlpEncode(bigintToBytes((global as any).BigInt(index))),
          bytesOf(receipt),
        ])
      ).root();
      assert.equal(
        `0x${Buffer.from(root).toString("hex")}`,
        block.receiptsRoot
      );
    }
    assert.equal(size((await ask("debug_getRawReceipts", "0x2"))[0]), 269);

    // A transaction, as qrl_getRawTransactionByHash answers with it.
    const hash: string = receipts[3].transactionHash;
    const bytes = await ask("debug_getRawTransaction", hash);
    assert.equal(hashOf(bytes), hash);
    assert.equal(await ask("qrl_getRawTransactionByHash", hash), bytes);
    assert.equal(await ask("debug_getRawTransaction", MISSING), "0x");

    // What the chain has not come to, and what it never had.
    assert.equal(await ask("debug_getRawHeader", "0x99"), "0x");
    assert.equal(await ask("debug_getRawBlock", "0x99"), "0x");
    assert.isNull(await ask("debug_getRawReceipts", "0x99"));
    assert.deepEqual(await ask("debug_getRawReceipts", MISSING), []);
    for (const [method, message] of [
      ["debug_getRawHeader", `header #${MISSING_AS_GO} not found`],
      ["debug_getRawBlock", `block #${MISSING_AS_GO} not found`],
    ]) {
      const error = await refusal(method, MISSING);
      assert.equal(error.message, message);
      assert.equal(error.code, -32000);
    }

    // The pending block is of no chain yet: it is answered as a hash of no
    // block is, with the hash it would have.
    assert.match(
      (await refusal("debug_getRawHeader", "pending")).message,
      /^header #\[([0-9]+ ){63}[0-9]+\] not found$/
    );
    assert.match(
      (await refusal("debug_getRawBlock", "pending")).message,
      /^block #\[([0-9]+ ){63}[0-9]+\] not found$/
    );
    assert.deepEqual(await ask("debug_getRawReceipts", "pending"), []);

    // Too few parameters, and too many.
    for (const method of [
      "debug_getRawHeader",
      "debug_getRawBlock",
      "debug_getRawReceipts",
      "debug_getRawTransaction",
    ]) {
      const none = await refusal(method);
      assert.equal(none.message, "missing value for required argument 0");
      assert.equal(none.code, -32602);
      const many = await refusal(
        method,
        method === "debug_getRawTransaction" ? MISSING : "0x1",
        "0x2"
      );
      assert.equal(many.message, "too many arguments, want at most 1");
      assert.equal(many.code, -32602);
    }
    // As in go-qrl, what cannot be read comes before what is too many.
    const unread = await refusal("debug_getRawTransaction", "0x1", "0x2");
    assert.equal(
      unread.message,
      "invalid argument 0: json: cannot unmarshal hex string of odd length into Go value of type common.Hash512"
    );
    assert.equal(unread.code, -32602);
  });

  it("traces the transactions of a block, as go-qrl does", async () => {
    const { ask, refusal, blocks, receipts } = await createChain();
    const traceOf = (receipt: any) =>
      ask("debug_traceTransaction", receipt.transactionHash);

    // Block 4 has the call, block 2 the contract, block 1 the transfer.
    const traced = await ask("debug_traceBlockByNumber", "0x4");
    assert.lengthOf(traced, 1);
    assert.deepEqual(Object.keys(traced[0]), ["txHash", "result"]);
    assert.equal(traced[0].txHash, receipts[3].transactionHash);
    assert.deepEqual(traced[0].result, await traceOf(receipts[3]));
    assert.equal(traced[0].result.gas, parseInt(receipts[3].gasUsed, 16));
    assert.isFalse(traced[0].result.failed);
    assert.equal(traced[0].result.returnValue, "0x");

    const [creation] = await ask("debug_traceBlockByNumber", "0x2");
    assert.equal(creation.txHash, receipts[1].transactionHash);
    assert.equal(creation.result.gas, parseInt(receipts[1].gasUsed, 16));
    assert.equal(creation.result.returnValue, "0x602a6001555f545f5260405f");
    assert.lengthOf(creation.result.structLogs, 13);
    assert.deepEqual(creation.result, await traceOf(receipts[1]));

    const [transfer] = await ask("debug_traceBlockByNumber", "0x1");
    assert.deepEqual(transfer, {
      txHash: receipts[0].transactionHash,
      result: { gas: 21000, failed: false, returnValue: "0x", structLogs: [] },
    });

    // The block is named by its number or a tag, by its hash, or it is given
    // as the bytes of it.
    assert.deepEqual(await ask("debug_traceBlockByNumber", "latest"), traced);
    assert.deepEqual(await ask("debug_traceBlockByNumber", "safe"), traced);
    assert.deepEqual(
      await ask("debug_traceBlockByHash", blocks[4].hash),
      traced
    );
    assert.deepEqual(
      await ask("debug_traceBlock", await ask("debug_getRawBlock", "0x4")),
      traced
    );
    // The block that is being made has nothing in it.
    assert.deepEqual(await ask("debug_traceBlockByNumber", "pending"), []);

    // What a transaction is traced with, each of a block is.
    const steps = traced[0].result.structLogs.length;
    for (const method of [
      "debug_traceBlockByNumber",
      "debug_traceBlockByHash",
    ]) {
      const block = method.endsWith("Hash") ? blocks[4].hash : "0x4";
      const [bare] = await ask(method, block, {
        disableStack: true,
        enableMemory: true,
      });
      assert.lengthOf(bare.result.structLogs, steps);
      for (const log of bare.result.structLogs) {
        assert.notProperty(log, "stack");
      }
      assert.isTrue(
        bare.result.structLogs.some((log: any) => log.memory !== undefined)
      );
      const [cut] = await ask(method, block, { limit: 3 });
      assert.lengthOf(cut.result.structLogs, 3);
    }

    // What cannot be traced, in the words of go-qrl.
    for (const [method, params, message] of [
      ["debug_traceBlockByNumber", ["0x0"], "genesis is not traceable"],
      ["debug_traceBlockByNumber", ["earliest"], "genesis is not traceable"],
      ["debug_traceBlockByNumber", ["finalized"], "genesis is not traceable"],
      ["debug_traceBlockByNumber", ["0x99"], "block #153 not found"],
      ["debug_traceBlockByHash", [blocks[0].hash], "genesis is not traceable"],
      ["debug_traceBlockByHash", [MISSING], `block ${MISSING} not found`],
      ["debug_traceBadBlock", [MISSING], `bad block ${MISSING} not found`],
      [
        "debug_traceBadBlock",
        [blocks[4].hash],
        `bad block ${blocks[4].hash} not found`,
      ],
      [
        "debug_traceBlock",
        [await ask("debug_getRawBlock", "0x0")],
        "genesis is not traceable",
      ],
      ["debug_intermediateRoots", [blocks[0].hash], "genesis is not traceable"],
      ["debug_intermediateRoots", [MISSING], `block ${MISSING} not found`],
    ] as Array<[string, any[], string]>) {
      const error = await refusal(method, ...params);
      assert.equal(error.message, message, `${method} ${params[0]}`);
      assert.equal(error.code, -32000);
    }
    const undecoded = await refusal("debug_traceBlock", "0x1234");
    assert.match(undecoded.message, /^could not decode block: /);
    assert.equal(undecoded.code, -32000);
    // What go-qrl says of no bytes at all, and of bytes that are no list.
    assert.equal(
      (await refusal("debug_traceBlock", "0x")).message,
      "could not decode block: EOF"
    );
    assert.equal(
      (await refusal("debug_traceBlock", "0x80")).message,
      "could not decode block: rlp: expected input list for types.extblock"
    );
    for (const method of [
      "debug_traceBlockByNumber",
      "debug_traceBlockByHash",
      "debug_traceBlock",
      "debug_traceBadBlock",
      "debug_intermediateRoots",
    ]) {
      const error = await refusal(method);
      assert.equal(error.message, "missing value for required argument 0");
      assert.equal(error.code, -32602);
    }

    // The local network makes its blocks itself: none of them is bad.
    assert.deepEqual(await ask("debug_getBadBlocks"), []);

    // The root of the state after each transaction: that of the block,
    // after its only one.
    for (const height of [1, 2, 3, 4]) {
      assert.deepEqual(
        await ask("debug_intermediateRoots", blocks[height].hash),
        [blocks[height].stateRoot]
      );
    }

    // A block that mined nothing.
    await ask("qrl_mine");
    const empty = await ask("qrl_getBlockByNumber", "latest", false);
    assert.deepEqual(empty.transactions, []);
    assert.deepEqual(await ask("debug_traceBlockByNumber", "latest"), []);
    assert.deepEqual(await ask("debug_traceBlockByHash", empty.hash), []);
    assert.isNull(await ask("debug_intermediateRoots", empty.hash));
  });

  it("traces the STOP that ends code running off its end, as go-qrl does", async () => {
    const { ask, refusal, send, receipts, store, caller } = await createChain();
    const ops = (traced: any) => traced.structLogs.map((log: any) => log.op);
    const traceOf = (receipt: any) =>
      ask("debug_traceTransaction", receipt.transactionHash);

    // The code of the contract that stores has no STOP and no RETURN at its
    // end. Where it runs off it, go-qrl reads a STOP, and traces it as the
    // step it is: at the place after the last byte of the code.
    const direct = await send({ to: store });
    const trace = await traceOf(direct);
    assert.deepEqual(ops(trace), [
      "PUSH1",
      "PUSH1",
      "SSTORE",
      "PUSH0",
      "SLOAD",
      "PUSH0",
      "MSTORE",
      "PUSH1",
      "PUSH0",
      "STOP",
    ]);
    const last = trace.structLogs[9];
    assert.deepEqual(
      { ...last, gas: undefined },
      {
        pc: 12,
        op: "STOP",
        gas: undefined,
        gasCost: 0,
        depth: 1,
        stack: ["0x40", "0x0"],
      }
    );
    // It costs nothing: the gas is the one a go-qrl node used for the same.
    assert.equal(last.gas, trace.structLogs[8].gas - 2);
    assert.equal(trace.gas, 25321);
    assert.equal(direct.gasUsed, "0x62e9");
    assert.equal(direct.status, "0x1");
    assert.equal(
      await ask("qrl_estimateGas", { from: SENDER, to: store }),
      "0x62e9"
    );

    // The same as a call, in the trace of its block, and cut short.
    const asCall = await ask(
      "debug_traceCall",
      { from: SENDER, to: store },
      "latest"
    );
    assert.deepEqual(ops(asCall), ops(trace));
    assert.equal(asCall.gas, 25321);
    const [inBlock] = await ask("debug_traceBlockByNumber", direct.blockNumber);
    assert.deepEqual(inBlock.result, trace);
    assert.deepEqual(
      ops(
        await ask("debug_traceTransaction", direct.transactionHash, {
          limit: 3,
        })
      ),
      ["PUSH1", "PUSH1", "SSTORE"]
    );

    // Called by another contract, it ends the same way, one call deep, and
    // the one that called goes on from there.
    const nested = await traceOf(receipts[3]);
    assert.lengthOf(nested.structLogs, 28);
    assert.deepEqual(ops(nested).slice(8, 20), [
      "CALL",
      "PUSH1",
      "PUSH1",
      "SSTORE",
      "PUSH0",
      "SLOAD",
      "PUSH0",
      "MSTORE",
      "PUSH1",
      "PUSH0",
      "STOP",
      "POP",
    ]);
    assert.include(nested.structLogs[18], {
      pc: 12,
      op: "STOP",
      gasCost: 0,
      depth: 2,
    });
    assert.lengthOf(nested.structLogs[18].stack, 2);
    // The contract that calls says its own STOP: that one was always traced.
    assert.include(nested.structLogs[27], { pc: 19, op: "STOP", depth: 1 });
    assert.equal(nested.gas, parseInt(receipts[3].gasUsed, 16));

    // Code that makes a contract and runs off its end makes one without
    // code.
    const bare = await send({ data: "0x6001" });
    const made = await traceOf(bare);
    assert.deepEqual(
      made.structLogs.map((log: any) => [log.pc, log.op, log.depth]),
      [
        [0, "PUSH1", 1],
        [2, "STOP", 1],
      ]
    );
    assert.deepEqual(made.structLogs[1].stack, ["0x1"]);
    assert.equal(made.gas, 53037);
    assert.equal(bare.status, "0x1");
    assert.equal(
      await ask("qrl_getCode", bare.contractAddress, "latest"),
      "0x"
    );

    // No code is not run at all: it has no step, and no STOP.
    const plain = await send({ to: OTHER, value: "0x1", gas: "0x5208" });
    assert.deepEqual(await traceOf(plain), {
      gas: 21000,
      failed: false,
      returnValue: "0x",
      structLogs: [],
    });
    assert.deepEqual(
      await ask(
        "debug_traceCall",
        { from: SENDER, to: bare.contractAddress },
        "latest"
      ),
      { gas: 21000, failed: false, returnValue: "0x", structLogs: [] }
    );
    // Nor is the trace of what a contract that is called for nothing does.
    assert.deepEqual(
      ops(
        await ask("debug_traceCall", { from: SENDER, to: caller }, "latest")
      ).slice(-1),
      ["STOP"]
    );
    // A call on a block that is not there is refused in the words go-qrl
    // has for a trace, which are not those of a call.
    for (const [block, words] of [
      [MISSING, `block ${MISSING} not found`],
      [{ blockHash: MISSING }, `block ${MISSING} not found`],
      ["0x99", "block #153 not found"],
    ] as Array<[any, string]>) {
      const noBlock = await refusal("debug_traceCall", { to: caller }, block);
      assert.equal(noBlock.message, words);
      assert.equal(noBlock.code, -32000);
    }
  });

  it("traces a block of several transactions, and the one being made", async () => {
    // The transactions of the chain of these tests, in one block: the
    // contracts are at the addresses they are at there.
    const { store, caller } = await createChain();
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
      automine: false,
    });
    const ask = (method: string, ...params: any[]) =>
      provider.send(method, params);
    const pendingHashes: string[] = [];
    for (const request of [
      { to: RECEIVER, value: "0x5", gas: "0x5208" },
      { data: STORE_CODE },
      { data: CALLER_CODE },
      {
        to: caller,
        data: `0x${store.slice(1).toLowerCase()}${OTHER.slice(1)}`,
      },
    ]) {
      pendingHashes.push(
        await ask("qrl_sendTransaction", {
          from: SENDER,
          gas: "0x30d40",
          ...request,
        })
      );
    }
    // Nothing is mined by itself.
    assert.equal(await ask("qrl_blockNumber"), "0x0");
    assert.deepEqual(
      (await ask("qrl_getBlockByNumber", "pending", false)).transactions,
      pendingHashes
    );

    // The block that is being made is traced as it stands.
    const pending = await ask("debug_traceBlockByNumber", "pending");
    assert.deepEqual(
      pending.map((trace: any) => trace.txHash),
      pendingHashes
    );
    assert.lengthOf(pending[1].result.structLogs, 13);
    assert.isAbove(pending[3].result.structLogs.length, 20);

    await ask("qrl_mine");
    const block = await ask("qrl_getBlockByNumber", "0x1", false);
    assert.deepEqual(block.transactions, pendingHashes);

    // Mined, it is traced the same, and each transaction as by itself.
    const traced = await ask("debug_traceBlockByNumber", "0x1");
    assert.deepEqual(traced, pending);
    for (const trace of traced) {
      assert.deepEqual(
        trace.result,
        await ask("debug_traceTransaction", trace.txHash)
      );
      assert.equal(
        trace.result.gas,
        parseInt(
          (await ask("qrl_getTransactionReceipt", trace.txHash)).gasUsed,
          16
        )
      );
    }
    assert.deepEqual(await ask("debug_traceBlockByHash", block.hash), traced);
    assert.deepEqual(
      await ask("debug_traceBlock", await ask("debug_getRawBlock", "0x1")),
      traced
    );

    // The state has another root after each of them, and that of the block
    // after the last.
    const roots: string[] = await ask("debug_intermediateRoots", block.hash);
    assert.lengthOf(roots, 4);
    assert.lengthOf(new Set(roots), 4);
    assert.equal(roots[3], block.stateRoot);
    assert.notInclude(
      roots,
      (await ask("qrl_getBlockByNumber", "0x0", false)).stateRoot
    );

    // The storage each transaction of the block found: none before the
    // contract was made, and what it was made with before it was called.
    const slots = async (index: number) => {
      const range = await ask(
        "debug_storageRangeAt",
        block.hash,
        index,
        store,
        "0x",
        10
      );
      return range.storage === null
        ? null
        : Object.values(range.storage)
            .map((held: any) => held.key)
            .sort();
    };
    assert.isNull(await slots(0));
    assert.isNull(await slots(1));
    assert.deepEqual(await slots(2), [word(0), word(5)]);
    assert.deepEqual(await slots(3), [word(0), word(5)]);
    await ask("qrl_mine");
    assert.deepEqual(
      Object.values(
        (await ask("debug_storageRangeAt", "latest", 0, store, "0x", 10))
          .storage
      )
        .map((held: any) => held.key)
        .sort(),
      [word(0), word(1), word(5)]
    );
  });

  it("traces a block the chain does not have, on the block before it", async () => {
    const seed = `0x010000${"07".repeat(48)}`;
    const { seedToAccount } = require("@theqrl/web3-qrl-accounts");
    const signer: string = seedToAccount(seed).address;
    const { ask, refusal } = await createChain({
      accounts: [
        { address: SENDER, balance: RICH_BALANCE },
        { address: signer, balance: RICH_BALANCE, seed },
      ],
    });
    const transfer = { to: RECEIVER, value: "0x1", gas: "0x5208" };

    const snapshot = await ask("qrl_snapshot");
    // Block 5 has a signed transaction, block 6 one that is not signed.
    const signed = await ask("qrl_sendTransaction", {
      ...transfer,
      from: signer,
    });
    await ask("qrl_sendTransaction", { ...transfer, from: SENDER });
    const traced = await ask("debug_traceBlockByNumber", "0x5");
    const fifth = await ask("debug_getRawBlock", "0x5");
    const sixth = await ask("debug_getRawBlock", "0x6");
    const fifthHash = (await ask("qrl_getBlockByNumber", "0x5", false)).hash;

    assert.isTrue(await ask("qrl_revert", snapshot));
    assert.equal(await ask("qrl_blockNumber"), "0x4");
    assert.isNull(await ask("qrl_getTransactionByHash", signed));

    // The chain has block 4, which block 5 came after: so it is run on it,
    // and its transaction is known to be of the one that signed it.
    assert.deepEqual(await ask("debug_traceBlock", fifth), traced);
    assert.equal(traced[0].txHash, signed);
    // Nothing of it stays.
    assert.equal(await ask("qrl_blockNumber"), "0x4");
    assert.equal(await ask("qrl_getBalance", RECEIVER, "latest"), "0x5");

    // The chain has no block 5 for block 6 to come after.
    assert.equal(
      (await refusal("debug_traceBlock", sixth)).message,
      "block #5 not found"
    );

    // It has another block 5 then, with a transaction that is not signed.
    const again = await ask("qrl_snapshot");
    await ask("qrl_sendTransaction", {
      ...transfer,
      value: "0x2",
      from: SENDER,
    });
    const other = await ask("debug_getRawBlock", "0x5");
    assert.notEqual(other, fifth);
    assert.equal(
      (await refusal("debug_traceBlock", sixth)).message,
      `block ${fifthHash} not found`
    );
    // A block of the chain is traced, signed or not.
    assert.lengthOf(await ask("debug_traceBlock", other), 1);

    // Of a block that is not of the chain, who sent a transaction that is
    // not signed is not known.
    assert.isTrue(await ask("qrl_revert", again));
    assert.match(
      (await refusal("debug_traceBlock", other)).message,
      /^invalid sender: /
    );
  });

  it("dumps the state of a block, as go-qrl does", async () => {
    const { ask, refusal, blocks, store, caller } = await createChain();
    const find = (from: any, address: string) =>
      from.accounts[
        Object.keys(from.accounts).find((one) => sameAddress(one, address))!
      ];

    const dump = await ask("debug_dumpBlock", "0x4");
    assert.deepEqual(Object.keys(dump), ["root", "accounts"]);
    // go-qrl writes this root without 0x.
    assert.equal(`0x${dump.root}`, blocks[4].stateRoot);
    const named = Object.keys(dump.accounts);
    for (const address of [SENDER, RECEIVER, store, caller]) {
      assert.isTrue(
        named.some((one) => sameAddress(one, address)),
        address
      );
    }
    assert.isFalse(named.some((one) => sameAddress(one, OTHER)));
    // As go-qrl writes them: in the order of the addresses.
    assert.deepEqual(
      named,
      [...named].sort((left, right) =>
        Buffer.compare(Buffer.from(left), Buffer.from(right))
      )
    );

    // The accounts, as a go-qrl node dumped them after the same.
    const madeStore = {
      balance: "0",
      nonce: 1,
      root: STORE_ROOT_MADE,
      codeHash: hashOf(STORE_RUNTIME),
      code: STORE_RUNTIME,
      storage: { [word(0)]: "07", [word(5)]: "1234" },
      key: keyOf(store),
    };
    const writtenStore = {
      ...madeStore,
      root: STORE_ROOT_WRITTEN,
      storage: { [word(0)]: "07", [word(1)]: "2a", [word(5)]: "1234" },
    };
    assert.deepEqual(find(dump, store), writtenStore);
    assert.deepEqual(Object.keys(find(dump, store)), [
      "balance",
      "nonce",
      "root",
      "codeHash",
      "code",
      "storage",
      "key",
    ]);
    assert.deepEqual(Object.keys(find(dump, store).storage), [
      word(0),
      word(1),
      word(5),
    ]);
    const emptyRoot = (await ask("qrl_getProof", RECEIVER, [], "latest"))
      .storageHash;
    assert.deepEqual(find(dump, RECEIVER), {
      balance: "5",
      nonce: 0,
      root: emptyRoot,
      codeHash: hashOf("0x"),
      key: keyOf(RECEIVER),
    });
    assert.deepEqual(find(dump, caller), {
      balance: "0",
      nonce: 1,
      root: emptyRoot,
      codeHash: hashOf(CALLER_RUNTIME),
      code: CALLER_RUNTIME,
      key: keyOf(caller),
    });
    const sender = find(dump, SENDER);
    assert.equal(sender.nonce, 4);
    assert.equal(
      sender.balance,
      (global as any)
        .BigInt(await ask("qrl_getBalance", SENDER, "latest"))
        .toString()
    );

    // The state of each block.
    assert.deepEqual(
      find(await ask("debug_dumpBlock", "0x2"), store),
      madeStore
    );
    assert.deepEqual(
      find(await ask("debug_dumpBlock", "0x3"), store),
      madeStore
    );
    assert.isUndefined(find(await ask("debug_dumpBlock", "0x1"), store));
    assert.equal(
      find(await ask("debug_dumpBlock", "0x1"), RECEIVER).balance,
      "5"
    );
    assert.isUndefined(find(await ask("debug_dumpBlock", "0x0"), RECEIVER));
    for (let height = 0; height <= 4; height++) {
      assert.equal(
        `0x${(await ask("debug_dumpBlock", `0x${height}`)).root}`,
        blocks[height].stateRoot
      );
    }
    for (const tag of ["latest", "safe", "pending"]) {
      assert.deepEqual(await ask("debug_dumpBlock", tag), dump);
    }
    assert.deepEqual(
      await ask("debug_dumpBlock", "earliest"),
      await ask("debug_dumpBlock", "0x0")
    );

    const beyond = await refusal("debug_dumpBlock", "0x99");
    assert.equal(beyond.message, "block #153 not found");
    assert.equal(beyond.code, -32000);
    const none = await refusal("debug_dumpBlock");
    assert.equal(none.message, "missing value for required argument 0");
    assert.equal(none.code, -32602);
    // It takes a number, and no hash: one is read as a number in hex, and
    // is refused as go-qrl refuses such a number, for its digits first and
    // then for how large it is.
    for (const [block, reason] of [
      [MISSING, "hex number > 64 bits"],
      [`0x0${"ab".repeat(63)}c`, "hex number with leading zero digits"],
      ["0x01", "hex number with leading zero digits"],
      ["0x10000000000000000", "hex number > 64 bits"],
      ["0xffffffffffffffff", "block number larger than int64"],
      ["0x8000000000000000", "block number larger than int64"],
    ]) {
      for (const method of ["debug_dumpBlock", "debug_traceBlockByNumber"]) {
        const error = await refusal(method, block);
        assert.equal(error.message, `invalid argument 0: ${reason}`);
        assert.equal(error.code, -32602);
      }
    }
    const byHash = await refusal("debug_dumpBlock", blocks[4].hash);
    assert.match(
      byHash.message,
      /^invalid argument 0: hex number (> 64 bits|with leading zero digits)$/
    );
    assert.equal(byHash.code, -32602);
    // The largest number go-qrl takes for a block is one of no block.
    assert.equal(
      (await refusal("debug_dumpBlock", "0x7fffffffffffffff")).message,
      "block #9223372036854775807 not found"
    );
    assert.equal(
      (await refusal("debug_getAccessibleState", "0x0", blocks[4].hash)).code,
      -32602
    );

    // Some of the accounts, in the order of their hashes.
    const all = inTrieOrder(named);
    const firstTwo = await ask(
      "debug_accountRange",
      "latest",
      "0x",
      2,
      false,
      false,
      false
    );
    assert.deepEqual(Object.keys(firstTwo), ["root", "accounts", "next"]);
    assert.equal(firstTwo.root, dump.root);
    assert.sameMembers(Object.keys(firstTwo.accounts), all.slice(0, 2));
    for (const address of Object.keys(firstTwo.accounts)) {
      assert.deepEqual(firstTwo.accounts[address], dump.accounts[address]);
    }
    // Where the ones after them start: Go writes these bytes in base64.
    assert.equal(
      `0x${Buffer.from(firstTwo.next, "base64").toString("hex")}`,
      keyOf(all[2])
    );

    // All of them, two at a time.
    const paged: string[] = [];
    let start = "0x";
    for (let page = 0; start !== ""; page++) {
      assert.isBelow(page, 10);
      const range = await ask(
        "debug_accountRange",
        "0x4",
        start,
        2,
        false,
        false,
        false
      );
      paged.push(...inTrieOrder(Object.keys(range.accounts)));
      start =
        range.next === undefined
          ? ""
          : `0x${Buffer.from(range.next, "base64").toString("hex")}`;
    }
    assert.deepEqual(paged, all);

    // Without the code and the storage.
    const bare = await ask(
      "debug_accountRange",
      "0x4",
      "0x",
      300,
      true,
      true,
      false
    );
    assert.sameMembers(Object.keys(bare.accounts), named);
    assert.notProperty(bare, "next");
    assert.deepEqual(Object.keys(find(bare, store)), [
      "balance",
      "nonce",
      "root",
      "codeHash",
      "key",
    ]);
    assert.equal(find(bare, store).root, STORE_ROOT_WRITTEN);
    // No count, or one above the most there is, asks for the most.
    for (const count of [0, -1, 257]) {
      const range = await ask(
        "debug_accountRange",
        "0x4",
        "0x",
        count,
        false,
        false,
        true
      );
      assert.deepEqual(range.accounts, dump.accounts);
    }

    // The block is named as a state is asked for.
    for (const block of [
      blocks[2].hash,
      { blockHash: blocks[2].hash },
      "0x2",
    ]) {
      const range = await ask(
        "debug_accountRange",
        block,
        "0x",
        300,
        false,
        false,
        false
      );
      assert.deepEqual(find(range, store), madeStore);
      assert.equal(`0x${range.root}`, blocks[2].stateRoot);
    }
    assert.deepEqual(
      (
        await ask(
          "debug_accountRange",
          "pending",
          "0x",
          300,
          false,
          false,
          false
        )
      ).accounts,
      dump.accounts
    );

    // Where it starts: at the first hash that is not before the start.
    const past = await ask(
      "debug_accountRange",
      "latest",
      `0x${"ff".repeat(64)}`,
      2,
      false,
      false,
      false
    );
    assert.deepEqual(past, { root: dump.root, accounts: {} });
    const half = await ask(
      "debug_accountRange",
      "latest",
      "0x80",
      300,
      true,
      true,
      false
    );
    assert.sameMembers(
      Object.keys(half.accounts),
      all.filter((address) => parseInt(keyOf(address).slice(2, 4), 16) >= 0x80)
    );
    assert.isNotEmpty(Object.keys(half.accounts));
    assert.isBelow(Object.keys(half.accounts).length, all.length);

    for (const [params, message, code] of [
      [["0x99", "0x", 2, false, false, false], "block #153 not found", -32000],
      [
        [MISSING, "0x", 2, false, false, false],
        `block ${MISSING} not found`,
        -32000,
      ],
      [["latest", "0x", 2], "missing value for required argument 3", -32602],
      [[], "missing value for required argument 0", -32602],
      [
        ["latest", "0x", "0x2", false, false, false],
        "invalid argument 2: json: cannot unmarshal string into Go value of type int",
        -32602,
      ],
      [
        ["latest", "0x", 2, "no", false, false],
        "invalid argument 3: json: cannot unmarshal string into Go value of type bool",
        -32602,
      ],
    ] as Array<[any[], string, number]>) {
      const error = await refusal("debug_accountRange", ...params);
      assert.equal(error.message, message);
      assert.equal(error.code, code);
    }
  });

  it("answers with the storage a transaction found, as go-qrl does", async () => {
    const { ask, refusal, blocks, store, caller } = await createChain();
    const slotHashes = [word(0), word(5)]
      .map((slot) => [hashOf(slot), slot])
      .sort(([left], [right]) => left.localeCompare(right));
    const [[firstHash, firstSlot], [secondHash, secondSlot]] = slotHashes;
    const valueOf = (slot: string) =>
      slot === word(0) ? word(7) : word(0x1234);

    // What the call of block 4 found: the slots the contract was made with,
    // each under the hash of it, in the order of the hashes.
    const found = await ask(
      "debug_storageRangeAt",
      blocks[4].hash,
      0,
      store,
      "0x",
      10
    );
    assert.deepEqual(found, {
      storage: {
        [firstHash]: { key: firstSlot, value: valueOf(firstSlot) },
        [secondHash]: { key: secondSlot, value: valueOf(secondSlot) },
      },
      nextKey: null,
    });
    assert.deepEqual(Object.keys(found), ["storage", "nextKey"]);
    assert.deepEqual(Object.keys(found.storage), [firstHash, secondHash]);
    for (const block of ["0x4", "latest", { blockHash: blocks[4].hash }]) {
      assert.deepEqual(
        await ask("debug_storageRangeAt", block, 0, store, "0x", 10),
        found
      );
    }
    // Block 3 left the contract alone.
    assert.deepEqual(
      await ask("debug_storageRangeAt", blocks[3].hash, 0, store, "0x", 10),
      found
    );

    // One slot at a time.
    const one = await ask("debug_storageRangeAt", "0x4", 0, store, "0x", 1);
    assert.deepEqual(Object.keys(one.storage), [firstHash]);
    assert.equal(one.nextKey, secondHash);
    const next = await ask(
      "debug_storageRangeAt",
      "0x4",
      0,
      store,
      one.nextKey,
      2
    );
    assert.deepEqual(Object.keys(next.storage), [secondHash]);
    assert.isNull(next.nextKey);
    // None of them: only where they start.
    assert.deepEqual(
      await ask("debug_storageRangeAt", "0x4", 0, store, "0x", 0),
      {
        storage: {},
        nextKey: firstHash,
      }
    );
    // From the first bytes of a hash.
    const cut = `0x${secondHash.slice(2, 4)}`;
    assert.deepEqual(
      Object.keys(
        (await ask("debug_storageRangeAt", "0x4", 0, store, cut, 10)).storage
      ),
      [secondHash]
    );

    // The transaction that made the contract found none of it, and neither
    // has an account that stores nothing, nor an address of no account.
    const nothing = { storage: null, nextKey: null };
    assert.deepEqual(
      await ask("debug_storageRangeAt", "0x2", 0, store, "0x", 10),
      nothing
    );
    for (const address of [caller, RECEIVER, OTHER]) {
      assert.deepEqual(
        await ask("debug_storageRangeAt", blocks[4].hash, 0, address, "0x", 10),
        nothing
      );
    }

    // A block that mined nothing is asked for its transaction 0: the state
    // it started from, which has what the call wrote.
    await ask("qrl_mine");
    const after = await ask(
      "debug_storageRangeAt",
      "latest",
      0,
      store,
      "0x",
      10
    );
    assert.lengthOf(Object.keys(after.storage), 3);
    assert.deepEqual(after.storage[hashOf(word(1))], {
      key: word(1),
      value: word(0x2a),
    });
    // So is the block that is being made.
    assert.deepEqual(
      await ask("debug_storageRangeAt", "pending", 0, store, "0x", 10),
      after
    );

    for (const [params, message, code] of [
      [
        [blocks[4].hash, 1, store, "0x", 10],
        `transaction index 1 out of range for block ${blocks[4].hash}`,
        -32000,
      ],
      [
        ["0x2", 5, store, "0x", 10],
        `transaction index 5 out of range for block ${blocks[2].hash}`,
        -32000,
      ],
      [
        [blocks[4].hash, -1, store, "0x", 10],
        `transaction index -1 out of range for block ${blocks[4].hash}`,
        -32000,
      ],
      [
        [blocks[0].hash, 0, store, "0x", 10],
        "no transaction in genesis",
        -32000,
      ],
      [[MISSING, 0, store, "0x", 10], "header for hash not found", -32000],
      // go-qrl says how the block was named, as Go writes that.
      [
        ["0x99", 0, store, "0x", 10],
        "block {0x99 <nil> false} not found",
        -32000,
      ],
      [[], "missing value for required argument 0", -32602],
      [
        ["0x4", 0, store, "0x"],
        "missing value for required argument 4",
        -32602,
      ],
      [
        ["0x4", "0x0", store, "0x", 10],
        "invalid argument 1: json: cannot unmarshal string into Go value of type int",
        -32602,
      ],
    ] as Array<[any[], string, number]>) {
      const error = await refusal("debug_storageRangeAt", ...params);
      assert.equal(error.message, message);
      assert.equal(error.code, code);
    }
  });

  it("names the accounts a block changed, as go-qrl does", async () => {
    const { ask, refusal, blocks, store, caller } = await createChain();
    // Who mines is paid by a transaction that tips.
    const miner: string = blocks[4].miner;
    const minerIsPaid = async (height: number) =>
      (await ask("qrl_getBalance", miner, `0x${height}`)) !==
      (await ask("qrl_getBalance", miner, `0x${height - 1}`));
    const changedBy = async (height: number, addresses: string[]) =>
      inTrieOrder(
        (await minerIsPaid(height)) ? [...addresses, miner] : addresses
      ).map((address) => address.toLowerCase());
    const lower = (addresses: string[]) =>
      addresses.map((address) => address.toLowerCase());

    // As from go-qrl: the contract that was called, who called it, and who
    // mined; in the order of the state trie.
    const fourth = await ask("debug_getModifiedAccountsByNumber", 4);
    assert.deepEqual(lower(fourth), await changedBy(4, [store, SENDER]));
    assert.deepEqual(
      lower(await ask("debug_getModifiedAccountsByNumber", 1)),
      await changedBy(1, [SENDER, RECEIVER])
    );
    assert.deepEqual(
      lower(await ask("debug_getModifiedAccountsByNumber", 3)),
      await changedBy(3, [SENDER, caller])
    );
    // From one block to another: what the blocks after the first changed.
    const span = await ask("debug_getModifiedAccountsByNumber", 1, 4);
    assert.deepEqual(lower(span), await changedBy(4, [store, caller, SENDER]));
    assert.deepEqual(
      lower(await ask("debug_getModifiedAccountsByNumber", 0, 4)),
      await changedBy(4, [store, caller, SENDER, RECEIVER])
    );

    // The same, with the blocks named by their hashes.
    assert.deepEqual(
      await ask("debug_getModifiedAccountsByHash", blocks[4].hash),
      fourth
    );
    assert.deepEqual(
      await ask(
        "debug_getModifiedAccountsByHash",
        blocks[1].hash,
        blocks[4].hash
      ),
      span
    );

    // A block that changed no account: as from go-qrl, no list.
    await ask("qrl_mine");
    assert.isNull(await ask("debug_getModifiedAccountsByNumber", 5));
    assert.deepEqual(
      await ask("debug_getModifiedAccountsByNumber", 3, 5),
      fourth
    );

    const bare = MISSING.slice(2);
    for (const [method, params, message, code] of [
      [
        "debug_getModifiedAccountsByNumber",
        [0],
        "block 0 has no parent",
        -32000,
      ],
      [
        "debug_getModifiedAccountsByNumber",
        [4, 1],
        "start block height (4) must be less than end block height (1)",
        -32000,
      ],
      [
        "debug_getModifiedAccountsByNumber",
        [2, 2],
        "start block height (2) must be less than end block height (2)",
        -32000,
      ],
      // The number of the first block is written in hex, that of the last
      // in decimal.
      [
        "debug_getModifiedAccountsByNumber",
        [153],
        "start block 99 not found",
        -32000,
      ],
      [
        "debug_getModifiedAccountsByNumber",
        [1, 153],
        "end block 153 not found",
        -32000,
      ],
      [
        "debug_getModifiedAccountsByNumber",
        ["0x4"],
        "invalid argument 0: json: cannot unmarshal string into Go value of type uint64",
        -32602,
      ],
      [
        "debug_getModifiedAccountsByNumber",
        [-1],
        "invalid argument 0: json: cannot unmarshal number -1 into Go value of type uint64",
        -32602,
      ],
      [
        "debug_getModifiedAccountsByNumber",
        [],
        "missing value for required argument 0",
        -32602,
      ],
      [
        "debug_getModifiedAccountsByHash",
        [MISSING],
        `start block ${bare} not found`,
        -32000,
      ],
      [
        "debug_getModifiedAccountsByHash",
        [blocks[1].hash, MISSING],
        `end block ${bare} not found`,
        -32000,
      ],
      [
        "debug_getModifiedAccountsByHash",
        [blocks[0].hash],
        "block 0 has no parent",
        -32000,
      ],
      [
        "debug_getModifiedAccountsByHash",
        [blocks[4].hash, blocks[1].hash],
        "start block height (4) must be less than end block height (1)",
        -32000,
      ],
      [
        "debug_getModifiedAccountsByHash",
        [],
        "missing value for required argument 0",
        -32602,
      ],
    ] as Array<[string, any[], string, number]>) {
      const error = await refusal(method, ...params);
      assert.equal(error.message, message, `${method} ${params}`);
      assert.equal(error.code, code);
    }
  });

  it("knows what the hashes of its state are the hashes of", async () => {
    const { ask, refusal, store, caller } = await createChain();

    // The addresses of its accounts, and the slots they wrote to.
    for (const address of [SENDER, RECEIVER, store, caller]) {
      assert.equal(
        await ask("debug_preimage", keyOf(address)),
        `0x${address.slice(1).toLowerCase()}`
      );
    }
    for (const slot of [0, 1, 5]) {
      assert.equal(await ask("debug_preimage", hashOf(word(slot))), word(slot));
    }
    for (const unknown of [keyOf(OTHER), hashOf(word(3)), MISSING]) {
      const error = await refusal("debug_preimage", unknown);
      assert.equal(error.message, "unknown preimage");
      assert.equal(error.code, -32000);
    }
    assert.equal(
      (await refusal("debug_preimage")).message,
      "missing value for required argument 0"
    );

    // The first block, from one to another, that the state of is there: the
    // local network has that of every block.
    assert.strictEqual(await ask("debug_getAccessibleState", "0x0", "0x4"), 0);
    assert.strictEqual(await ask("debug_getAccessibleState", "0x2", "0x99"), 2);
    assert.strictEqual(
      await ask("debug_getAccessibleState", "latest", "0x0"),
      4
    );
    assert.strictEqual(
      await ask("debug_getAccessibleState", "pending", "earliest"),
      4
    );
    for (const [from, to, message] of [
      ["0x1", "0x1", "from and to needs to be different"],
      ["latest", "pending", "from and to needs to be different"],
      ["0x99", "0x0", "missing header 153"],
    ]) {
      const error = await refusal("debug_getAccessibleState", from, to);
      assert.equal(error.message, message);
      assert.equal(error.code, -32000);
    }
    assert.equal(
      (await refusal("debug_getAccessibleState", "0x1")).message,
      "missing value for required argument 1"
    );
  });

  it("takes the chain back to an older block, as go-qrl does", async () => {
    const {
      ask,
      refusal,
      blocks,
      receipts,
      store,
      caller,
    } = await createChain();

    for (const [params, message, code] of [
      [["0x99"], "not allowed to rewind to a future block", -32000],
      // The latest block is no older one.
      [["0x4"], "not allowed to rewind to a future block", -32000],
      [[], "missing value for required argument 0", -32602],
      [
        [2],
        "invalid argument 0: json: cannot unmarshal non-string into Go value of type hexutil.Uint64",
        -32602,
      ],
    ] as Array<[any[], string, number]>) {
      const error = await refusal("debug_setHead", ...params);
      assert.equal(error.message, message);
      assert.equal(error.code, code);
    }
    assert.equal(await ask("qrl_blockNumber"), "0x4");

    // A filter that has seen the blocks that go, and a snapshot of them.
    const filter = await ask("qrl_newBlockFilter");
    assert.deepEqual(await ask("qrl_getFilterChanges", filter), []);
    const early = await ask("qrl_snapshot");
    await ask("qrl_mine");
    const late = await ask("qrl_snapshot");
    assert.equal(await ask("qrl_blockNumber"), "0x5");

    assert.isNull(await ask("debug_setHead", "0x2"));

    // The chain ends at block 2, as it was.
    assert.equal(await ask("qrl_blockNumber"), "0x2");
    assert.deepEqual(
      await ask("qrl_getBlockByNumber", "latest", true),
      blocks[2]
    );
    assert.isNull(await ask("qrl_getBlockByNumber", "0x3", false));
    assert.isNull(await ask("qrl_getBlockByHash", blocks[3].hash, false));
    // The transactions of the blocks that are gone are gone, and do not
    // wait to be mined again.
    for (const gone of receipts.slice(2)) {
      const goneHash = gone.transactionHash;
      assert.isNull(await ask("qrl_getTransactionReceipt", goneHash));
      assert.isNull(await ask("qrl_getTransactionByHash", goneHash));
      assert.equal(await ask("qrl_getRawTransactionByHash", goneHash), "0x");
    }
    assert.deepEqual(await ask("txpool_status"), {
      pending: "0x0",
      queued: "0x0",
    });
    assert.deepEqual(
      await ask("qrl_getTransactionReceipt", receipts[1].transactionHash),
      receipts[1]
    );

    // The state is the one block 2 left.
    for (const tag of ["latest", "pending"]) {
      assert.equal(await ask("qrl_getTransactionCount", SENDER, tag), "0x2");
    }
    assert.equal(await ask("qrl_getCode", caller, "latest"), "0x");
    assert.equal(await ask("qrl_getCode", store, "latest"), STORE_RUNTIME);
    assert.equal(
      await ask("qrl_getStorageAt", store, "0x1", "latest"),
      word(0)
    );
    assert.equal(
      await ask("qrl_getStorageAt", store, "0x0", "latest"),
      word(7)
    );
    assert.equal(
      `0x${(await ask("debug_dumpBlock", "latest")).root}`,
      blocks[2].stateRoot
    );
    // The blocks before are answered for as they were.
    assert.equal(await ask("qrl_getBalance", RECEIVER, "0x0"), "0x0");
    assert.equal(await ask("qrl_getBalance", RECEIVER, "0x1"), "0x5");
    assert.deepEqual(
      (await ask("debug_traceBlockByNumber", "0x2"))[0].txHash,
      receipts[1].transactionHash
    );

    // The snapshots of the blocks that are gone have nothing to go back to.
    assert.isFalse(await ask("qrl_revert", late));
    assert.isFalse(await ask("qrl_revert", early));
    assert.equal(await ask("qrl_blockNumber"), "0x2");

    // The chain goes on from there, with the nonce the sender is at.
    const hash = await ask("qrl_sendTransaction", {
      from: SENDER,
      to: RECEIVER,
      value: "0x3",
      gas: "0x5208",
    });
    const receipt = await ask("qrl_getTransactionReceipt", hash);
    assert.equal(receipt.blockNumber, "0x3");
    assert.equal(receipt.status, "0x1");
    assert.equal((await ask("qrl_getTransactionByHash", hash)).nonce, "0x2");
    assert.equal(await ask("qrl_getBalance", RECEIVER, "latest"), "0x8");
    const third = await ask("qrl_getBlockByNumber", "0x3", false);
    assert.equal(third.parentHash, blocks[2].hash);
    assert.notEqual(third.hash, blocks[3].hash);
    // The filter is told of the new block, and of none that went.
    assert.deepEqual(await ask("qrl_getFilterChanges", filter), [third.hash]);

    // Back to the first block of all.
    assert.isNull(await ask("debug_setHead", "0x0"));
    assert.equal(await ask("qrl_blockNumber"), "0x0");
    assert.equal(await ask("qrl_getTransactionCount", SENDER, "latest"), "0x0");
    assert.equal(await ask("qrl_getBalance", RECEIVER, "latest"), "0x0");
    assert.equal(
      (await refusal("debug_setHead", "0x0")).message,
      "not allowed to rewind to a future block"
    );
  });

  it("drops what waits to be mined when the chain is taken back", async () => {
    const provider = new KorythosQrvmProvider({
      chainId: 1337,
      qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
      accounts: [{ address: SENDER, balance: RICH_BALANCE }],
      automine: false,
    });
    const ask = (method: string, ...params: any[]) =>
      provider.send(method, params);
    const transfer = {
      from: SENDER,
      to: RECEIVER,
      value: "0x1",
      gas: "0x5208",
    };

    await ask("qrl_sendTransaction", transfer);
    await ask("qrl_mine");
    await ask("qrl_sendTransaction", transfer);
    await ask("qrl_mine");
    const waiting = await ask("qrl_sendTransaction", transfer);
    assert.equal(await ask("qrl_blockNumber"), "0x2");
    assert.equal(
      await ask("qrl_getTransactionCount", SENDER, "pending"),
      "0x3"
    );

    assert.isNull(await ask("debug_setHead", "0x1"));

    assert.equal(await ask("qrl_blockNumber"), "0x1");
    assert.isNull(await ask("qrl_getTransactionByHash", waiting));
    assert.deepEqual(await ask("txpool_status"), {
      pending: "0x0",
      queued: "0x0",
    });
    assert.deepEqual(
      (await ask("qrl_getBlockByNumber", "pending", false)).transactions,
      []
    );
    for (const tag of ["latest", "pending"]) {
      assert.equal(await ask("qrl_getTransactionCount", SENDER, tag), "0x1");
      assert.equal(await ask("qrl_getBalance", RECEIVER, tag), "0x1");
    }

    // What is sent then is mined on the block the chain was taken back to.
    const again = await ask("qrl_sendTransaction", transfer);
    await ask("qrl_mine");
    assert.equal(
      (await ask("qrl_getTransactionReceipt", again)).blockNumber,
      "0x2"
    );
    assert.equal(await ask("qrl_getBalance", RECEIVER, "latest"), "0x2");
  });
});
