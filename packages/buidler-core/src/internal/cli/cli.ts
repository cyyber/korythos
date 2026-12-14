#!/usr/bin/env node
import chalk from "chalk";
import debug from "debug";
import semver from "semver";
import "source-map-support/register";

import { TASK_HELP } from "../../builtin-tasks/task-names";
import { TaskArguments } from "../../types";
import { KORYTHOS_NAME } from "../constants";
import { KorythosContext } from "../context";
import { loadConfigAndTasks } from "../core/config/config-loading";
import { KorythosError, KorythosPluginError } from "../core/errors";
import { ERRORS, getErrorCode } from "../core/errors-list";
import { getEnvKorythosArguments } from "../core/params/env-variables";
import { KORYTHOS_PARAM_DEFINITIONS } from "../core/params/korythos-params";
import { isCwdInsideProject } from "../core/project-structure";
import { Environment } from "../core/runtime-environment";
import { loadTsNodeIfPresent } from "../core/typescript-support";
import { getPackageJson, PackageJson } from "../util/packageInfo";

import { ArgumentsParser } from "./ArgumentsParser";
import { enableEmoji } from "./emoji";
import { createProject } from "./project-creation";

const log = debug("korythos:core:cli");

async function printVersionMessage(packageJson: PackageJson) {
  console.log(packageJson.version);
}

function ensureValidNodeVersion(packageJson: PackageJson) {
  const requirement = packageJson.engines.node;
  if (!semver.satisfies(process.version, requirement)) {
    throw new KorythosError(ERRORS.GENERAL.INVALID_NODE_VERSION, {
      requirement,
    });
  }
}

async function main() {
  // We first accept this argument anywhere, so we know if the user wants
  // stack traces before really parsing the arguments.
  let showStackTraces = process.argv.includes("--show-stack-traces");

  try {
    const packageJson = await getPackageJson();

    ensureValidNodeVersion(packageJson);

    const envVariableArguments = getEnvKorythosArguments(
      KORYTHOS_PARAM_DEFINITIONS,
      process.env
    );

    const argumentsParser = new ArgumentsParser();

    const {
      korythosArguments,
      taskName: parsedTaskName,
      unparsedCLAs,
    } = argumentsParser.parseKorythosArguments(
      KORYTHOS_PARAM_DEFINITIONS,
      envVariableArguments,
      process.argv.slice(2)
    );

    if (korythosArguments.verbose) {
      debug.enable("korythos*");
    }

    if (korythosArguments.emoji) {
      enableEmoji();
    }

    showStackTraces = korythosArguments.showStackTraces;

    if (
      korythosArguments.config === undefined &&
      !isCwdInsideProject() &&
      process.stdout.isTTY === true
    ) {
      await createProject();
      return;
    }

    // --version is a special case
    if (korythosArguments.version) {
      await printVersionMessage(packageJson);
      return;
    }

    loadTsNodeIfPresent();

    const ctx = KorythosContext.createKorythosContext();
    const config = loadConfigAndTasks(korythosArguments);

    const envExtenders = ctx.extendersManager.getExtenders();
    const taskDefinitions = ctx.tasksDSL.getTaskDefinitions();

    let taskName = parsedTaskName !== undefined ? parsedTaskName : "help";

    let taskArguments: TaskArguments;

    // --help is a also special case
    if (korythosArguments.help && taskName !== TASK_HELP) {
      taskArguments = { task: taskName };
      taskName = TASK_HELP;
    } else {
      const taskDefinition = taskDefinitions[taskName];

      if (taskDefinition === undefined) {
        throw new KorythosError(ERRORS.ARGUMENTS.UNRECOGNIZED_TASK, {
          task: taskName,
        });
      }

      taskArguments = argumentsParser.parseTaskArguments(
        taskDefinition,
        unparsedCLAs
      );
    }

    // TODO: This is here for backwards compatibility
    // There are very few projects using this.
    if (korythosArguments.network === undefined) {
      korythosArguments.network = config.defaultNetwork;
    }

    const env = new Environment(
      config,
      korythosArguments,
      taskDefinitions,
      envExtenders
    );

    ctx.setKorythosRuntimeEnvironment(env);

    await env.run(taskName, taskArguments);

    log(`Killing Korythos after successfully running task ${taskName}`);
  } catch (error) {
    let isKorythosError = false;

    if (KorythosError.isKorythosError(error)) {
      isKorythosError = true;
      console.error(chalk.red(`Error ${error.message}`));
    } else if (KorythosPluginError.isKorythosPluginError(error)) {
      isKorythosError = true;
      console.error(
        chalk.red(`Error in plugin ${error.pluginName}: ${error.message}`)
      );
    } else if (error instanceof Error) {
      console.error(chalk.red("An unexpected error occurred:"));
      showStackTraces = true;
    } else {
      console.error(chalk.red("An unexpected error occurred."));
      showStackTraces = true;
    }

    console.log("");

    if (showStackTraces) {
      console.error(error.stack);
    } else {
      if (!isKorythosError) {
        console.error(
          `If you think this is a bug in Korythos, please report it to the QRL Korythos maintainers`
        );
      }

      if (KorythosError.isKorythosError(error)) {
        const errorCode = getErrorCode(error.errorDescriptor);

        console.error(
          `For more info, check the QRL Korythos error code documentation for ${errorCode} or run ${KORYTHOS_NAME} with --show-stack-traces`
        );
      } else {
        console.error(
          `For more info run ${KORYTHOS_NAME} with --show-stack-traces`
        );
      }
    }

    process.exit(1);
  }
}

main()
  .then(() => process.exit(process.exitCode))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
