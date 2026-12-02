// Prints world corners of every part present for each state (team, seeded variation), using web/gen/boxmodel.js.
// Usage: node testdata/pose.mjs states.json   (internal/game hitbox parity test)
import { readFileSync } from "node:fs";
import { partCorners, partsFor } from "../../../web/gen/boxmodel.js";
const model = JSON.parse(readFileSync(new URL("../../../web/assets/models/player.json", import.meta.url), "utf8"));
const states = JSON.parse(readFileSync(process.argv[2], "utf8"));
// Sim vectors (Float64Array: gojs's [N]float64) as JSON arrays, as Go reads them.
const vecJSON = (_, v) => (v instanceof Float64Array ? Array.from(v) : v);
process.stdout.write(JSON.stringify(states.map((st) => partsFor(model, st).map((pt) => partCorners(pt, st))), vecJSON));
