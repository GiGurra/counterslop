// The shader hash on this machine's GPU, read back bit for bit: a W x H grid of hash()
// and hash3() values (gen/glsl/noise.js) drawn into an RGBA32UI target by WebGL 2 and,
// where there is one, by WebGPU (the same GLSL through engine/gpu/wgsl.js), each
// compared with hashRef / hashRef3, the JS copy. Equal on SwiftShader and on a real GPU
// means every client puts the procedural details (wall damage, puddles, stars) in the
// same place. The test API's expectHashBits runs it (sim/scenarios/hash-probe.json).
import { NOISE, hashRef, hashRef3 } from "../gen/glsl/noise.js";
import { translateProgram } from "./gpu/wgsl.js";

export const W = 64, H = 32;

const VS = `#version 300 es
void main(){ vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0); gl_Position = vec4(p, 0.0, 1.0); }`;

// Per pixel (x, y): four hashes over integer cells (large, negative), fractional inputs
// (as faceHash and the shelves pass them) and a 3-D star cell. Every input expression is
// exact or one rounding (no a*b+c a GPU may fuse), so the JS reference sees the same floats.
const FS = `#version 300 es
precision highp float;
precision highp int;
${NOISE}
layout(location = 0) out uvec4 oHash;
void main(){
  vec2 c = floor(gl_FragCoord.xy);
  vec2 big = c*vec2(4099.0, -2053.0) - vec2(70000.0, 9000.0);
  oHash = uvec4(
    uint(hash(c)*16777216.0),
    uint(hash(big)*16777216.0),
    uint(hash(c*0.37)*16777216.0),
    uint(hash3(vec3(c - 16.0, c.x*7.0 - c.y))*16777216.0));
}`;

const f32 = Math.fround;
// The expected uvec4 of pixel (x, y), as FS computes it.
export function expected(x, y) {
  return [
    hashRef(x, y),
    hashRef(f32(x * 4099 - 70000), f32(y * -2053 - 9000)),
    hashRef(f32(x * 0.37), f32(y * 0.37)),
    hashRef3(x - 16, y - 16, x * 7 - y),
  ];
}

// The first few pixels whose readback differs from expected(), and how many do.
export function compare(px) {
  const bad = [];
  let n = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const e = expected(x, y), i = (y * W + x) * 4;
    for (let k = 0; k < 4; k++) if (px[i + k] !== e[k]) { n++; if (bad.length < 8) bad.push({ x, y, k, got: px[i + k], want: e[k] }); }
  }
  return { mismatches: n, first: bad };
}

export function probeWebGL() {
  const gl = new OffscreenCanvas(W, H).getContext("webgl2");
  if (!gl) return { error: "no webgl2" };
  const sh = (type, src) => {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, W, H);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.viewport(0, 0, W, H);
  gl.useProgram(p);
  gl.bindVertexArray(gl.createVertexArray());
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  const px = new Uint32Array(W * H * 4);
  gl.readPixels(0, 0, W, H, gl.RGBA_INTEGER, gl.UNSIGNED_INT, px);
  const out = { renderer: gl.getParameter(gl.RENDERER), ...compare(px) };
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return out;
}

export async function probeWebGPU() {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return { error: "no webgpu adapter" };
  const device = await adapter.requestDevice();
  try {
    const t = translateProgram({ vs: VS, fs: FS, name: "hashprobe" });
    const module = device.createShaderModule({ code: t.code });
    const ub = (size) => device.createBuffer({ size: Math.max(size, 256), usage: GPUBufferUsage.UNIFORM });
    const bgl = device.createBindGroupLayout({ entries: [0, 1].map((binding) => ({ binding, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { hasDynamicOffset: true } })) });
    const pipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
      vertex: { module, entryPoint: "_vs" },
      fragment: { module, entryPoint: "_fs", targets: [{ format: "rgba32uint" }] },
      primitive: { topology: "triangle-list" },
    });
    const bg = device.createBindGroup({ layout: bgl, entries: [ub(t.U.size), ub(t.D.size)].map((buffer, binding) => ({ binding, resource: { buffer, size: 256 } })) });
    const tex = device.createTexture({ size: [W, H], format: "rgba32uint", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const bpr = W * 16; // 1024: a multiple of 256
    const buf = device.createBuffer({ size: bpr * H, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }] });
    pass.setPipeline(pipe); pass.setBindGroup(0, bg, [0, 0]); pass.draw(3); pass.end();
    enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, [W, H]);
    device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const px = new Uint32Array(buf.getMappedRange().slice(0));
    buf.unmap();
    const info = adapter.info || {};
    return { renderer: [info.vendor, info.architecture, info.description].filter(Boolean).join(" ") || "webgpu", ...compare(px) };
  } finally {
    device.destroy();
  }
}
