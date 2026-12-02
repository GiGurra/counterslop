// Compiles roads with web/gen/road.gen.js (the generated internal/road) for
// internal/road's TestRoadParityWithJS. Usage: node roadparity.mjs roads.json
import { readFileSync } from "node:fs";
import { Compile, Frames } from "../../../web/gen/road.gen.js";

const roads = JSON.parse(readFileSync(process.argv[2], "utf8"));
// Sim vectors (Float64Array: gojs's [N]float64) as JSON arrays, as Go reads them.
const vecJSON = (_, v) => (v instanceof Float64Array ? Array.from(v) : v);
process.stdout.write(JSON.stringify({ hulls: Compile(roads), frames: roads.map((r) => Frames(r)) }, vecJSON));
