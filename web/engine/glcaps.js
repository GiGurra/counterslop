// What a WebGL 2 context can do (engine/gl.js), read once, and the checks that keep a
// texture inside those limits. A texture past a limit fails to allocate (GL_INVALID_VALUE)
// and then samples as black; mobile GPUs have the lowest limits, and their mediump ints
// are 16 bits (desktop ones: 32). The overlay shows the readout (cl_showfps 1, the
// renderer lines), so one screenshot from a phone says what its GPU has.

// caps(gl): the limits and formats that matter to our renderer. getParameter is a
// synchronous round trip to the GPU process: call it once per context.
export function readCaps(gl) {
  const p = (k) => { try { return gl.getParameter(k); } catch { return 0; } };
  const prec = (shader, type) => {
    try { const f = gl.getShaderPrecisionFormat(shader, type); return f ? { min: f.rangeMin, max: f.rangeMax, precision: f.precision } : null; } catch { return null; }
  };
  const ext = (n) => { try { return !!gl.getExtension(n); } catch { return false; } };
  const hf = prec(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT), hi = prec(gl.FRAGMENT_SHADER, gl.HIGH_INT), mi = prec(gl.FRAGMENT_SHADER, gl.MEDIUM_INT);
  return {
    maxTexture: p(gl.MAX_TEXTURE_SIZE) | 0, maxLayers: p(gl.MAX_ARRAY_TEXTURE_LAYERS) | 0, max3D: p(gl.MAX_3D_TEXTURE_SIZE) | 0,
    maxRenderbuffer: p(gl.MAX_RENDERBUFFER_SIZE) | 0, maxSamples: p(gl.MAX_SAMPLES) | 0, maxUniformVectors: p(gl.MAX_FRAGMENT_UNIFORM_VECTORS) | 0,
    floatTargets: ext("EXT_color_buffer_float"), floatLinear: ext("OES_texture_float_linear"),
    highpFloat: !!hf && hf.precision > 0, // a fragment shader's highp float (0: not there)
    highpIntRange: hi ? hi.max : 0, mediumpIntRange: mi ? mi.max : 0, // ints reach ±2^this (desktop: ~30 for both; mobile mediump: 15)
  };
}

// One line for the overlay: "max tex 4096 · layers 256 · ... · highp float yes · int range highp 2^30 / mediump 2^15".
export function capsText(c) {
  if (!c) return "";
  const yn = (b) => (b ? "yes" : "NO");
  return `max tex ${c.maxTexture} · layers ${c.maxLayers} · 3d ${c.max3D} · rb ${c.maxRenderbuffer} · samples ${c.maxSamples} · float RT ${yn(c.floatTargets)} · float linear ${yn(c.floatLinear)} · highp float ${yn(c.highpFloat)} · int range highp 2^${c.highpIntRange} / mediump 2^${c.mediumpIntRange}`;
}

// The light grid's textures (gl.js createLightGrid) against the limits. Returns
// {sky, lights, reasons}: whether the sky-visibility array and the light textures (cells,
// list, data) fit; reasons says which limit each one passed. Pure (tests).
// grid: {nx, ny, nz}; cDims: [x, y, z] of the cells' sub-box (null: no lights);
// listRows: the light list's rows (LIST_W wide), lights: the light count.
export function gridFits(c, grid, cDims, listW, listRows, lights) {
  const reasons = [];
  const tex = (what, w, h) => { if (w > c.maxTexture || h > c.maxTexture) reasons.push(`${what} ${w}x${h} > MAX_TEXTURE_SIZE ${c.maxTexture}`); };
  const layers = (what, n) => { if (n > c.maxLayers) reasons.push(`${what} ${n} layers > MAX_ARRAY_TEXTURE_LAYERS ${c.maxLayers}`); };
  tex("sky", grid.nx, grid.nz);
  layers("sky", grid.ny);
  const sky = !reasons.length;
  const n0 = reasons.length;
  if (cDims) { tex("light cells", cDims[0], cDims[2]); layers("light cells", cDims[1]); tex("light list", listW, listRows); }
  tex("light data", 4, lights);
  return { sky, lights: reasons.length === n0, reasons };
}
