import { assert } from "chai";

import { ERRORS } from "../../../../src/internal/core/errors-list";
import {
  getEnvKorythosArguments,
  getEnvVariablesMap,
  paramNameToEnvVariable,
} from "../../../../src/internal/core/params/env-variables";
import { KORYTHOS_PARAM_DEFINITIONS } from "../../../../src/internal/core/params/korythos-params";
import { expectKorythosError } from "../../../helpers/errors";

// This is testing an internal function, which may seem unusual, but its behaviour
// is 100% user facing.
describe("paramNameToEnvVariable", () => {
  it("should convert camelCase to UPPER_CASE and prepend KORYTHOS_", () => {
    assert.equal(paramNameToEnvVariable("a"), "KORYTHOS_A");
    assert.equal(paramNameToEnvVariable("B"), "KORYTHOS_B");
    assert.equal(paramNameToEnvVariable("AC"), "KORYTHOS_A_C");
    assert.equal(paramNameToEnvVariable("aC"), "KORYTHOS_A_C");
    assert.equal(
      paramNameToEnvVariable("camelCaseRight"),
      "KORYTHOS_CAMEL_CASE_RIGHT"
    );
    assert.equal(
      paramNameToEnvVariable("somethingAB"),
      "KORYTHOS_SOMETHING_A_B"
    );
  });
});

describe("Env vars arguments parsing", () => {
  it("Should use the default values if arguments are not defined", () => {
    const args = getEnvKorythosArguments(KORYTHOS_PARAM_DEFINITIONS, {
      IRRELEVANT_ENV_VAR: "123",
    });
    assert.equal(args.help, KORYTHOS_PARAM_DEFINITIONS.help.defaultValue);
    assert.equal(args.network, KORYTHOS_PARAM_DEFINITIONS.network.defaultValue);
    assert.equal(args.emoji, KORYTHOS_PARAM_DEFINITIONS.emoji.defaultValue);
    assert.equal(
      args.showStackTraces,
      KORYTHOS_PARAM_DEFINITIONS.showStackTraces.defaultValue
    );
    assert.equal(args.version, KORYTHOS_PARAM_DEFINITIONS.version.defaultValue);
  });

  it("Should accept values", () => {
    const args = getEnvKorythosArguments(KORYTHOS_PARAM_DEFINITIONS, {
      IRRELEVANT_ENV_VAR: "123",
      KORYTHOS_NETWORK: "asd",
      KORYTHOS_SHOW_STACK_TRACES: "true",
      KORYTHOS_EMOJI: "true",
      KORYTHOS_VERSION: "true",
      KORYTHOS_HELP: "true",
    });

    assert.equal(args.network, "asd");

    // These are not really useful, but we test them anyway
    assert.equal(args.showStackTraces, true);
    assert.equal(args.emoji, true);
    assert.equal(args.version, true);
    assert.equal(args.help, true);
  });

  it("Should accept config path", () => {
    const args = getEnvKorythosArguments(KORYTHOS_PARAM_DEFINITIONS, {
      KORYTHOS_CONFIG: __filename,
    });

    assert.equal(args.config, __filename);
  });

  it("should throw if an invalid value is passed", () => {
    expectKorythosError(
      () =>
        getEnvKorythosArguments(KORYTHOS_PARAM_DEFINITIONS, {
          KORYTHOS_HELP: "123",
        }),
      ERRORS.ARGUMENTS.INVALID_ENV_VAR_VALUE
    );
  });
});

describe("getEnvVariablesMap", () => {
  it("Should return the right map", () => {
    assert.deepEqual(
      getEnvVariablesMap({
        network: "asd",
        emoji: false,
        help: true,
        showStackTraces: true,
        version: false,
        verbose: true,
        config: undefined, // config is optional
      }),
      {
        KORYTHOS_NETWORK: "asd",
        KORYTHOS_EMOJI: "false",
        KORYTHOS_HELP: "true",
        KORYTHOS_SHOW_STACK_TRACES: "true",
        KORYTHOS_VERSION: "false",
        KORYTHOS_VERBOSE: "true",
      }
    );
  });
});
