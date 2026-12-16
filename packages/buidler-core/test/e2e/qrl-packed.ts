import { assert } from "chai";
import { exec, execFile } from "child_process";
import crypto from "crypto";
import fsExtra from "fs-extra";
import path from "path";
import { promisify } from "util";

import { useTmpDir } from "../helpers/fs";

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

const PACKAGE_ROOT = path.join(__dirname, "..", "..");
const KORYTHOS_ROOT = path.join(PACKAGE_ROOT, "..", "..");
const ZOND_ROOT = path.dirname(KORYTHOS_ROOT);
const LOCAL_QRLJS_MONOREPO_PATH = path.join(
  path.dirname(ZOND_ROOT),
  "qrljs-monorepo"
);

// Proves the packed @theqrl/korythos artifact is self-contained for
// `korythosqrvm`: npm pack (prepack bundles the qrljs runtime), install the
// tarball into a clean project, and run a transfer WITHOUT
// QRLJS_MONOREPO_PATH or any qrljs checkout on a resolvable path.
describe("QRL packed artifact e2e", function () {
  useTmpDir("qrl-packed-e2e");

  it("starts korythosqrvm from the packed artifact without a qrljs checkout", async function () {
    this.timeout(420000);

    const qrlJsMonorepoPath = resolveQrlJsMonorepoPath();
    if (qrlJsMonorepoPath === undefined) {
      // Packing itself needs a built checkout to bundle from.
      this.skip();
      return;
    }

    // npm pack runs prepack (build + bundle-qrljs-runtime).
    const packResult = await runNpm(["pack", "--json"], {
      cwd: PACKAGE_ROOT,
      env: { ...process.env, QRLJS_MONOREPO_PATH: qrlJsMonorepoPath },
      maxBuffer: 1024 * 1024 * 20,
    });
    const packInfo = JSON.parse(packResult.stdout);
    // Older npm versions report the scoped filename (@theqrl/korythos-x.tgz)
    // while the file on disk is theqrl-korythos-x.tgz.
    const reportedName: string = packInfo[0].filename;
    const normalizedName = reportedName.replace("@", "").replace("/", "-");
    const reportedPath = path.join(PACKAGE_ROOT, reportedName);
    const resolvedTarball = (await fsExtra.pathExists(reportedPath))
      ? reportedPath
      : path.join(PACKAGE_ROOT, normalizedName);

    try {
      // The tarball must carry the bundled runtime (files-field regression).
      const fileList = packInfo[0].files.map((f: any) => f.path);
      assert.include(fileList, "qrljs-runtime/runtime.cjs");
      assert.include(fileList, "qrljs-runtime/manifest.json");
      assert.include(fileList, "qrljs-runtime/THIRD_PARTY_LICENSES");

      // Real consumer flow: npm install the tarball into a clean project so
      // a missing dependency in the published manifest fails the test.
      const projectDir = path.join(this.tmpDir, "project");
      await prepareProject(projectDir);

      await runNpm(
        [
          "install",
          resolvedTarball,
          "--no-audit",
          "--no-fund",
          "--loglevel=error",
        ],
        { cwd: projectDir, maxBuffer: 1024 * 1024 * 20 }
      );

      // Scrub every path that could leak the developer's checkout. No
      // NODE_PATH: the installed package must stand on its own manifest.
      const env = { ...process.env };
      delete env.QRLJS_MONOREPO_PATH;
      delete env.KORYTHOS_NETWORK;
      delete env.NODE_PATH;

      const result = await execFileAsync(
        process.execPath,
        [
          path.join(
            projectDir,
            "node_modules",
            "@theqrl",
            "korythos",
            "internal",
            "cli",
            "cli.js"
          ),
          "run",
          "--no-compile",
          "scripts/transfer.js",
        ],
        { cwd: projectDir, env, maxBuffer: 1024 * 1024 * 20 }
      );

      assert.include(result.stdout, "TRANSFER-OK balance=0x64");

      // The installed manifest must describe the bundle unambiguously: a
      // well-formed package list, the exact artifact hash, and MPL-2.0
      // license texts. Multi-version handling is covered by the synthetic
      // bundler guard-rail tests — the real dependency graph may legally
      // converge to a single version of everything.
      const installedRuntimeDir = path.join(
        projectDir,
        "node_modules",
        "@theqrl",
        "korythos",
        "qrljs-runtime"
      );
      const manifest = await fsExtra.readJson(
        path.join(installedRuntimeDir, "manifest.json")
      );
      assert.isArray(manifest.packages);
      assert.isNotEmpty(manifest.packages);
      for (const pkg of manifest.packages) {
        assert.isString(pkg.name);
        assert.isString(pkg.version);
      }
      assert.isTrue(
        manifest.packages.some((pkg: any) => pkg.name === "@theqrl/vm")
      );

      const runtimeSha = crypto
        .createHash("sha256")
        .update(
          await fsExtra.readFile(path.join(installedRuntimeDir, "runtime.cjs"))
        )
        .digest("hex");
      assert.equal(manifest.runtimeSha256, runtimeSha);

      const licenses = await fsExtra.readFile(
        path.join(installedRuntimeDir, "THIRD_PARTY_LICENSES"),
        "utf8"
      );
      assert.include(licenses, "MPL-2.0");
    } finally {
      await fsExtra.remove(resolvedTarball);
    }
  });
});

// On Windows npm is a .cmd file, which Node only starts through a shell. The
// shell splits its command line on spaces, so every argument is quoted.
function runNpm(
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; maxBuffer: number }
): Promise<{ stdout: string; stderr: string }> {
  if (process.platform !== "win32") {
    return execFileAsync("npm", args, options);
  }

  const quotedArgs = args.map((arg) => `"${arg}"`);
  return execAsync(["npm", ...quotedArgs].join(" "), options);
}

async function prepareProject(projectDir: string) {
  await fsExtra.ensureDir(path.join(projectDir, "scripts"));

  await fsExtra.writeJson(path.join(projectDir, "package.json"), {
    name: "qrl-packed-e2e-consumer",
    version: "1.0.0",
    private: true,
  });

  await fsExtra.writeFile(
    path.join(projectDir, "korythos.config.js"),
    `module.exports = {
  defaultNetwork: "korythosqrvm",
  networks: {
    korythosqrvm: {
      chainId: 1,
      accounts: [
        {
          address: "Q${"01".repeat(64)}",
          balance: "1000000000000000000000000",
        },
      ],
    },
  },
};
`
  );

  await fsExtra.writeFile(
    path.join(projectDir, "scripts", "transfer.js"),
    `async function main() {
  const from = "Q${"01".repeat(64)}";
  const to = "Q${"02".repeat(64)}";
  const hash = await network.provider.send("qrl_sendTransaction", [
    { from, to, value: "0x64" },
  ]);
  const receipt = await network.provider.send("qrl_getTransactionReceipt", [
    hash,
  ]);
  if (receipt.status !== "0x1") {
    throw new Error("transfer failed");
  }
  const balance = await network.provider.send("qrl_getBalance", [
    to,
    "latest",
  ]);
  console.log("TRANSFER-OK balance=" + balance);
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(error);
  process.exit(1);
});
`
  );
}

function resolveQrlJsMonorepoPath(): string | undefined {
  if (process.env.QRLJS_MONOREPO_PATH !== undefined) {
    return process.env.QRLJS_MONOREPO_PATH;
  }

  if (
    fsExtra.pathExistsSync(
      path.join(LOCAL_QRLJS_MONOREPO_PATH, "packages", "vm", "dist")
    )
  ) {
    return LOCAL_QRLJS_MONOREPO_PATH;
  }

  return undefined;
}
