import { resetKorythosContext } from "../../src/internal/reset";
import { KorythosRuntimeEnvironment } from "../../src/types";

declare module "mocha" {
  interface Context {
    env: KorythosRuntimeEnvironment;
  }
}

export function useEnvironment() {
  beforeEach("Load environment", function () {
    this.env = require("../../src/internal/lib/korythos-lib");
  });

  afterEach("reset Korythos context", function () {
    resetKorythosContext();
  });
}
