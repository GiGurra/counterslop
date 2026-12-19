import { test } from "node:test";
import assert from "node:assert/strict";
import { mapLoaded } from "./mapready.js";

test("a load is done only with a ready program built for this map's material set", () => {
  const last = { ready: true };
  // right after setMap: the last map's program (ready) for another material set
  assert.equal(mapLoaded(last, "3", "5,7"), false);
  // the new set's program picked, still compiling
  assert.equal(mapLoaded({ ready: false }, "5,7", "5,7"), false);
  assert.equal(mapLoaded(null, null, "5,7"), false);
  // compiled
  assert.equal(mapLoaded({ ready: true }, "5,7", "5,7"), true);
});
