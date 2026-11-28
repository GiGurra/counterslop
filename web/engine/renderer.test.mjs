import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RENDERER_API, BACKENDS } from "./renderer.js";
import { CVARS } from "../ui/settings.js";

// The object each backend's factory returns: its last `return { ... };` of the factory
// (neither backend can start in Node, so the source is read).
function returned(file, fn) {
  const src = readFileSync(new URL(file, import.meta.url), "utf8");
  const body = src.slice(src.indexOf(`function ${fn}(`));
  const m = [...body.matchAll(/\n {2}return \{([^}]*)\};\n\}/g)][0];
  assert.ok(m, `${file}: ${fn}'s returned object`);
  return m[1].split(",").map((s) => s.trim().split(":")[0].trim()).filter(Boolean);
}

test("both backends return every function of the renderer API", () => {
  for (const [file, fn] of [["./gl.js", "createRenderer"], ["./gpu/renderer.js", "build"]]) {
    const keys = returned(file, fn);
    for (const k of RENDERER_API) assert.ok(keys.includes(k), `${file} lacks ${k}`);
  }
});

test("r_renderer offers exactly the backends, WebGL by default", () => {
  assert.deepEqual(CVARS.r_renderer.enum, BACKENDS);
  assert.equal(CVARS.r_renderer.def, "webgl");
});
