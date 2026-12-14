import debug from "debug";

import { KorythosContext } from "./internal/context";
import { loadConfigAndTasks } from "./internal/core/config/config-loading";
import { getEnvKorythosArguments } from "./internal/core/params/env-variables";
import { KORYTHOS_PARAM_DEFINITIONS } from "./internal/core/params/korythos-params";
import { Environment } from "./internal/core/runtime-environment";
import { loadTsNodeIfPresent } from "./internal/core/typescript-support";
import {
  disableReplWriterShowProxy,
  isNodeCalledWithoutAScript,
} from "./internal/util/console";

if (!KorythosContext.isCreated()) {
  // tslint:disable-next-line no-var-requires
  require("source-map-support/register");

  const ctx = KorythosContext.createKorythosContext();

  if (isNodeCalledWithoutAScript()) {
    disableReplWriterShowProxy();
  }

  loadTsNodeIfPresent();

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

  const env = new Environment(
    config,
    korythosArguments,
    ctx.tasksDSL.getTaskDefinitions(),
    ctx.extendersManager.getExtenders()
  );

  ctx.setKorythosRuntimeEnvironment(env);

  env.injectToGlobal();
}
