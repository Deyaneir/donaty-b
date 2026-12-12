import test from "node:test";
import assert from "node:assert/strict";
import {
  buildGeneralDeliveryFilter,
  buildPointDeliveryFilter,
} from "../src/utils/campaignDeliveryScope.js";

test("point delivery lookup includes historical records scoped to that point", () => {
  assert.deepEqual(
    buildPointDeliveryFilter("campaign-1", "point-1"),
    {
      campana: "campaign-1",
      puntoRecoleccionRef: "point-1",
      tipoEntrega: { $in: ["punto", "general", null] },
    },
  );
});

test("general delivery lookup remains limited to general and legacy records", () => {
  assert.deepEqual(buildGeneralDeliveryFilter({ campana: "campaign-1" }), {
    campana: "campaign-1",
    tipoEntrega: { $in: ["general", null] },
  });
});
