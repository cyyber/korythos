import debug from "debug";

import { KorythosRuntimeEnvironment } from "../../types";
import { KorythosContext } from "../context";
import { loadConfigAndTasks } from "../core/config/config-loading";
import { KorythosError } from "../core/errors";
import { ERRORS } from "../core/errors-list";
import { getEnvKorythosArguments } from "../core/params/env-variables";
import { KORYTHOS_PARAM_DEFINITIONS } from "../core/params/korythos-params";
import { Environment } from "../core/runtime-environment";

let ctx: KorythosContext;
let env: KorythosRuntimeEnvironment;

if (KorythosContext.isCreated()) {
  ctx = KorythosContext.getKorythosContext();

  // The most probable reason for this to happen is that this file was imported
  // from the config file
  if (ctx.environment === undefined) {
    throw new KorythosError(ERRORS.GENERAL.LIB_IMPORTED_FROM_THE_CONFIG);
  }

  env = ctx.environment;
} else {
  ctx = KorythosContext.createKorythosContext();

  const korythosArguments = getEnvKorythosArguments(
    KORYTHOS_PARAM_DEFINITIONS,
    process.env
  );

  if (korythosArguments.verbose) {
    debug.enable("korythos*");
  }

  const config = loadConfigAndTasks(korythosArguments);

  // TODO: This is here for backwards compatibility.
  // There are very few projects using this.
  if (korythosArguments.network === undefined) {
    korythosArguments.network = config.defaultNetwork;
  }

  env = new Environment(
    config,
    korythosArguments,
    ctx.tasksDSL.getTaskDefinitions(),
    ctx.extendersManager.getExtenders()
  );

  ctx.setKorythosRuntimeEnvironment(env);
}

export = env;
