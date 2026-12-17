import { assert } from "chai";
import fsExtra from "fs-extra";
import path from "path";

import { KorythosQrvmProvider } from "../../../../src/internal/buidler-evm/provider/provider";

const SENDER = `Q${"01".repeat(64)}`;
const RICH_BALANCE = "1000000000000000000000000";
const PACKAGE_ROOT = path.join(__dirname, "..", "..", "..", "..");
const QRLJS_MONOREPO_PATH =
  process.env.QRLJS_MONOREPO_PATH ??
  path.join(PACKAGE_ROOT, "..", "..", "..", "..", "qrljs-monorepo");

// The address and the hash that most of the requests name, which the file
// has a name for in their place.
const ADDRESS = `Q${"0b".repeat(64)}`;
const HASH = `0x${"00".repeat(64)}`;

/**
 * What a go-qrl node (7fc5375) said of the parameters it refused, method by
 * method: each of them given what cannot be read as what it is to be, one
 * parameter too many, or one too few. Every one is a request and the words
 * it was refused in, with the code -32602.
 */
const GO_QRL: { [method: string]: Array<[any[], string]> } = JSON.parse(
  fsExtra
    .readFileSync(
      path.join(__dirname, "fixtures", "go-qrl-refusals.json"),
      "utf8"
    )
    .split('"<address>"')
    .join(JSON.stringify(ADDRESS))
    .split('"<hash>"')
    .join(JSON.stringify(HASH))
);

function hasQrlJsMonorepoDist(): boolean {
  return fsExtra.pathExistsSync(
    path.join(QRLJS_MONOREPO_PATH, "packages", "vm", "dist", "cjs", "index.js")
  );
}

describe("Korythos QRVM provider, the parameters go-qrl refuses", function () {
  this.timeout(120000);

  before(function () {
    if (!hasQrlJsMonorepoDist()) {
      this.skip();
    }
  });

  const provider = new KorythosQrvmProvider({
    chainId: 1337,
    qrlJsMonorepoPath: QRLJS_MONOREPO_PATH,
    accounts: [{ address: SENDER, balance: RICH_BALANCE }],
  });

  for (const method of Object.keys(GO_QRL)) {
    it(`refuses the parameters of ${method} in the words of go-qrl`, async () => {
      const differing: string[] = [];
      for (const [params, words] of GO_QRL[method]) {
        // A request is changed by nothing that reads it: a copy is sent all
        // the same, so that the next one is what the file has.
        const sent = JSON.parse(JSON.stringify(params));
        let said: string;
        try {
          await provider.send(method, sent);
          said = "an answer";
        } catch (error) {
          said = `${error.code} ${error.message}`;
        }
        if (said !== `-32602 ${words}`) {
          differing.push(
            `${JSON.stringify(params).slice(0, 200)}: ${said}, and not ${words}`
          );
        }
      }
      assert.deepEqual(differing, []);
    });
  }
});
