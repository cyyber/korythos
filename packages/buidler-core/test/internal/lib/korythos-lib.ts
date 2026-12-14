import { assert } from "chai";

import { resetKorythosContext } from "../../../src/internal/reset";
import { useEnvironment } from "../../helpers/environment";
import { useFixtureProject } from "../../helpers/project";

describe("Korythos lib", () => {
  useFixtureProject("config-project");
  useEnvironment();

  before(() => {
    process.env.KORYTHOS_NETWORK = "qrl";
  });

  it("should load environment", function () {
    assert.isDefined(this.env.config!.networks!.custom);
  });

  it("should load task user defined task", async function () {
    assert.isDefined(this.env.tasks.example2);
    assert.equal(await this.env.run("example2"), 28);
  });

  it("should reuse global state", async function () {
    let environment = require("../../../src/internal/lib/korythos-lib");
    assert.isTrue(this.env === environment);

    resetKorythosContext();

    environment = require("../../../src/internal/lib/korythos-lib");
    assert.equal(await environment.run("example"), 28);
    assert.isFalse(this.env === environment);
  });
});
