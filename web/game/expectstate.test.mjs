import { test } from "node:test";
import assert from "node:assert/strict";
import { stateMismatches } from "./expectstate.js";

const st = { consoleLog: { text: "hello\nrunning WebGPU", lines: 2 }, round: null, renderer: { backend: "webgpu", gpuErrors: [] } };

test("an unknown path fails, even with lacks and != (renderer-default-touch's consoleText)", () => {
  assert.match(stateMismatches(st, { consoleText: ["lacks", "running WebGL"] })[0], /consoleText: unknown state path/);
  assert.match(stateMismatches(st, { "renderer.program": ["!=", null] })[0], /no "program"/);
  assert.match(stateMismatches(st, { "renderer.gpuErrors.3": ["!=", 1] })[0], /no "3"/);
});

test("known paths match by op; a null parent is a value, not unknown", () => {
  assert.deepEqual(stateMismatches(st, { "consoleLog.text": ["lacks", "running WebGL"], "consoleLog.lines": [">", 1],
    "renderer.backend": "webgpu", "renderer.gpuErrors.length": 0, "round.ph": ["!=", "live"] }), []);
  assert.equal(stateMismatches(st, { "consoleLog.text": ["lacks", "WebGPU"] }).length, 1);
  assert.equal(stateMismatches(st, { "consoleLog.lines": ["~", [2.5, 0.4]] }).length, 1);
});
