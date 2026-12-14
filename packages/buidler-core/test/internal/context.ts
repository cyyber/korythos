import { assert } from "chai";

import { KorythosContext } from "../../src/internal/context";
import { ERRORS } from "../../src/internal/core/errors-list";
import { resetKorythosContext } from "../../src/internal/reset";
import { useEnvironment } from "../helpers/environment";
import { expectKorythosError } from "../helpers/errors";
import { useFixtureProject } from "../helpers/project";

describe("Korythos context", async function () {
  describe("no context", () => {
    it("context is not defined", async function () {
      assert.isFalse(KorythosContext.isCreated());
    });

    it("should throw when context isn't created", async function () {
      expectKorythosError(
        () => KorythosContext.getKorythosContext(),
        ERRORS.GENERAL.CONTEXT_NOT_CREATED
      );
    });
  });

  describe("create context but no environment", async function () {
    afterEach("reset context", function () {
      resetKorythosContext();
    });

    it("context is defined", async function () {
      KorythosContext.createKorythosContext();
      assert.isTrue(KorythosContext.isCreated());
    });

    it("context initialize properly", async function () {
      const ctx = KorythosContext.createKorythosContext();
      assert.isDefined(ctx.extendersManager);
      assert.isDefined(ctx.tasksDSL);
      assert.isUndefined(ctx.environment);
    });

    it("should throw when recreating Korythos context", async function () {
      KorythosContext.createKorythosContext();
      expectKorythosError(
        () => KorythosContext.createKorythosContext(),
        ERRORS.GENERAL.CONTEXT_ALREADY_CREATED
      );
    });

    it("should delete context", async function () {
      assert.isFalse(KorythosContext.isCreated());
      KorythosContext.createKorythosContext();
      assert.isTrue(KorythosContext.isCreated());
      KorythosContext.deleteKorythosContext();
      assert.isFalse(KorythosContext.isCreated());
    });

    it("should throw when BRE is not defined", async function () {
      const ctx = KorythosContext.createKorythosContext();
      expectKorythosError(
        () => ctx.getKorythosRuntimeEnvironment(),
        ERRORS.GENERAL.CONTEXT_BRE_NOT_DEFINED
      );
    });
  });

  describe("environment creates context", async function () {
    useFixtureProject("config-project");
    useEnvironment();
    it("should create context and set BRE into context", async function () {
      assert.equal(
        KorythosContext.getKorythosContext().getKorythosRuntimeEnvironment(),
        this.env
      );
    });
    it("should throw when trying to set BRE", async function () {
      expectKorythosError(
        () =>
          KorythosContext.getKorythosContext().setKorythosRuntimeEnvironment(
            this.env
          ),
        ERRORS.GENERAL.CONTEXT_BRE_ALREADY_DEFINED
      );
    });
  });
});
