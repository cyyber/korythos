import { fork } from "child_process";

import { getEnvKorythosArguments } from "../core/params/env-variables";
import { KORYTHOS_PARAM_DEFINITIONS } from "../core/params/korythos-params";

import { ArgumentsParser } from "./ArgumentsParser";

const nodeArgs = [...process.execArgv];

if (process.env.DISABLE_KORYTHOS_OPTIMIZATIONS === undefined) {
  nodeArgs.push("--max-semi-space-size=100");
}

const envVariableArguments = getEnvKorythosArguments(
  KORYTHOS_PARAM_DEFINITIONS,
  process.env
);

const argumentsParser = new ArgumentsParser();

const { korythosArguments } = argumentsParser.parseKorythosArguments(
  KORYTHOS_PARAM_DEFINITIONS,
  envVariableArguments,
  process.argv.slice(2)
);

if (korythosArguments.maxMemory !== undefined) {
  nodeArgs.push(`--max-old-space-size=${korythosArguments.maxMemory}`);
}

const childProcess = fork(`${__dirname}/cli`, process.argv.slice(2), {
  stdio: "inherit" as any, // There's an error in the TS definition of ForkOptions
  execArgv: nodeArgs,
});

childProcess.once("close", (status) => {
  process.exit(status);
});
