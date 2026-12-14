import { ConfigExtender, KorythosRuntimeEnvironment } from "../types";

import { ExtenderManager } from "./core/config/extenders";
import { KorythosError } from "./core/errors";
import { ERRORS } from "./core/errors-list";
import { TasksDSL } from "./core/tasks/dsl";

export type GlobalWithKorythosContext = NodeJS.Global & {
  __korythosContext: KorythosContext;
};

export class KorythosContext {
  public static isCreated(): boolean {
    const globalWithKorythosContext = global as GlobalWithKorythosContext;
    return globalWithKorythosContext.__korythosContext !== undefined;
  }

  public static createKorythosContext(): KorythosContext {
    if (this.isCreated()) {
      throw new KorythosError(ERRORS.GENERAL.CONTEXT_ALREADY_CREATED);
    }
    const globalWithKorythosContext = global as GlobalWithKorythosContext;
    const ctx = new KorythosContext();
    globalWithKorythosContext.__korythosContext = ctx;
    return ctx;
  }

  public static getKorythosContext(): KorythosContext {
    const globalWithKorythosContext = global as GlobalWithKorythosContext;
    const ctx = globalWithKorythosContext.__korythosContext;
    if (ctx === undefined) {
      throw new KorythosError(ERRORS.GENERAL.CONTEXT_NOT_CREATED);
    }
    return ctx;
  }

  public static deleteKorythosContext() {
    const globalAsAny = global as any;
    globalAsAny.__korythosContext = undefined;
  }

  public readonly tasksDSL = new TasksDSL();
  public readonly extendersManager = new ExtenderManager();
  public environment?: KorythosRuntimeEnvironment;
  public readonly loadedPlugins: string[] = [];
  public readonly configExtenders: ConfigExtender[] = [];

  public setKorythosRuntimeEnvironment(env: KorythosRuntimeEnvironment) {
    if (this.environment !== undefined) {
      throw new KorythosError(ERRORS.GENERAL.CONTEXT_BRE_ALREADY_DEFINED);
    }
    this.environment = env;
  }

  public getKorythosRuntimeEnvironment(): KorythosRuntimeEnvironment {
    if (this.environment === undefined) {
      throw new KorythosError(ERRORS.GENERAL.CONTEXT_BRE_NOT_DEFINED);
    }
    return this.environment;
  }

  public setPluginAsLoaded(pluginName: string) {
    this.loadedPlugins.push(pluginName);
  }
}
