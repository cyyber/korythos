import fsExtra from "fs-extra";
import isEqual from "lodash/isEqual";
import path from "path";

import {
  COMPILER_INPUT_FILENAME,
  COMPILER_OUTPUT_FILENAME,
} from "../../internal/constants";
import { CompilerIdentity } from "../../internal/hyperion/compiler-types";
import { glob } from "../../internal/util/glob";
import { getPackageJson } from "../../internal/util/packageInfo";
import { HyperionConfig, ProjectPaths } from "../../types";

// Checks the earliest date of modification for compiled files against the latest date for source files (including libraries).
// Furthermore, cache is invalidated if Korythos's version changes, a different
// compiler config is set in the config, or the resolved hypc binary changes
// (path, mtime, size or detected version — the config's `version` string
// alone cannot tell two local builds apart).
export async function areArtifactsCached(
  sourceTimestamps: number[],
  newHyperionConfig: HyperionConfig,
  paths: ProjectPaths,
  compilerIdentity?: CompilerIdentity
): Promise<boolean> {
  // No resolvable hypc binary means nothing can be verified — never report
  // a cache hit (a legacy cache without a stored fingerprint would otherwise
  // compare equal to an undefined one). The compile itself then surfaces
  // the real "binary not found" error.
  if (compilerIdentity === undefined) {
    return false;
  }

  const oldConfig = await getLastUsedConfig(paths.cache);

  if (
    oldConfig === undefined ||
    !compareHyperionConfigs(oldConfig.hyperion, newHyperionConfig) ||
    !isEqual(oldConfig.compiler, compilerIdentity) ||
    !(await compareKorythosVersion(oldConfig.korythosVersion))
  ) {
    return false;
  }

  const maxSourceDate = getMaxSourceDate(sourceTimestamps);
  const minArtifactDate = await getMinArtifactDate(paths.artifacts);

  if (
    !(await fsExtra.pathExists(path.join(paths.cache, COMPILER_INPUT_FILENAME)))
  ) {
    return false;
  }

  if (
    !(await fsExtra.pathExists(
      path.join(paths.cache, COMPILER_OUTPUT_FILENAME)
    ))
  ) {
    return false;
  }

  return isCompiledAfterSources(
    maxSourceDate,
    minArtifactDate,
    await getLastUsedConfigTimestamp(paths.cache)
  );
}

/**
 * Whether what was compiled was written after the last change to a source.
 *
 * The date of a source comes as whole milliseconds, and the dates of what
 * was written keep the fraction the clock of the system had. Held against
 * each other as they are, a source that was changed in the same tick of
 * that clock as the compilation was written in read as the older of the
 * two whenever the fraction was under a half, and the cache was taken for
 * fresh. So the dates of what was written are read to the millisecond too.
 * Two dates that are then the same do not tell which came first, and that
 * is no hit: compiling once more costs less than not compiling a change.
 */
export function isCompiledAfterSources(
  maxSourceDate: number,
  minArtifactDate: number,
  lastConfigTimestamp?: number
): boolean {
  if (
    lastConfigTimestamp !== undefined &&
    Math.round(lastConfigTimestamp) > maxSourceDate
  ) {
    return true;
  }

  return maxSourceDate < Math.round(minArtifactDate);
}

async function getModificationDatesInDir(dir: string): Promise<number[]> {
  const pattern = path.join(dir, "**", "*");
  const files = await glob(pattern);

  return Promise.all(
    files.map(async (file) => (await fsExtra.stat(file)).ctimeMs)
  );
}

function getMaxSourceDate(sourceTimestamps: number[]): number {
  return Math.max(...sourceTimestamps);
}

async function getMinArtifactDate(artifactsPath: string): Promise<number> {
  const timestamps = await getModificationDatesInDir(artifactsPath);

  if (timestamps.length === 0) {
    return 0;
  }

  return Math.min(...timestamps);
}

const LAST_CONFIG_USED_FILENAME = "last-compiler-config.json";

function getPathToCachedLastConfigPath(cachePath: string) {
  const pathToLastConfigUsed = path.join(cachePath, LAST_CONFIG_USED_FILENAME);

  return pathToLastConfigUsed;
}

async function getLastUsedConfig(
  cachePath: string
): Promise<
  | {
      hyperion: HyperionConfig;
      korythosVersion: string;
      compiler?: CompilerIdentity;
    }
  | undefined
> {
  const pathToConfig = getPathToCachedLastConfigPath(cachePath);

  if (!(await fsExtra.pathExists(pathToConfig))) {
    return undefined;
  }

  return fsExtra.readJson(pathToConfig);
}

async function getLastUsedConfigTimestamp(
  cachePath: string
): Promise<number | undefined> {
  const pathToConfig = getPathToCachedLastConfigPath(cachePath);

  if (!(await fsExtra.pathExists(pathToConfig))) {
    return undefined;
  }

  return (await fsExtra.stat(pathToConfig)).ctimeMs;
}

export async function cacheKorythosConfig(
  paths: ProjectPaths,
  config: HyperionConfig,
  compilerIdentity?: CompilerIdentity
) {
  const pathToLastConfigUsed = getPathToCachedLastConfigPath(paths.cache);
  const newJson = {
    hyperion: config,
    korythosVersion: await getCurrentKorythosVersion(),
    compiler: compilerIdentity,
  };

  await fsExtra.ensureDir(path.dirname(pathToLastConfigUsed));

  return fsExtra.writeFile(
    pathToLastConfigUsed,
    JSON.stringify(newJson, undefined, 2),
    "utf-8"
  );
}

function compareHyperionConfigs(
  oldConfig: HyperionConfig,
  newConfig: HyperionConfig
): boolean {
  return isEqual(oldConfig, newConfig);
}

async function getCurrentKorythosVersion(): Promise<string> {
  const packageJson = await getPackageJson();

  return packageJson.version;
}

async function compareKorythosVersion(
  lastKorythosVersion: string
): Promise<boolean> {
  const currentVersion = await getCurrentKorythosVersion();

  return lastKorythosVersion === currentVersion;
}
