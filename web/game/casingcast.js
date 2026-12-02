// Which casings cast shadows (r_casing_shadow_dist, r_casing_shadow_max): those within dist
// metres of the camera, the nearest max of them (0: no limit, every casing). Drawing keeps
// them all; only the shadows (sun, lamps, dynamic lights, the ray tracer) get this subset.
//
//   createCasingCasters() -> pick(marks, eye, {dist, max}) -> marks with bits: the casters
//
// The subset is a ring of its own (data, stride, count, version: what the renderers read)
// whose version changes only when its members do: the lamp shadows re-bake their static
// tiles on a new version, so it must not change every frame. It is chosen again when the
// casings change or the camera has moved REPICK metres since. Its versions are strings
// ("c<n>"), never equal to a ring's numbers: the renderers' upload caches share one buffer
// between drawing (every casing) and the shadows (this subset), keyed by version.
export const REPICK = 1.0; // metres the camera moves before the nearest are chosen again

export function createCasingCasters() {
  let data = new Float32Array(0), count = 0, n = 0, version = "c0";
  let srcVersion = null, at = null, lim = "", members = "";
  const ring = { stride: 0, get data() { return data; }, get count() { return count; }, get version() { return version; } };
  function pick(marks, eye, { dist = 0, max = 0 } = {}) {
    const bits = marks?.bits;
    if (!bits || (!(dist > 0) && !(max > 0))) return marks; // no limits: every casing casts
    const key = `${dist}/${max}`;
    const moved = !at || Math.hypot(eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]) > REPICK;
    if (bits.version === srcVersion && key === lim && !moved) return { ...marks, bits: ring };
    srcVersion = bits.version; lim = key; at = [eye[0], eye[1], eye[2]];
    const st = bits.stride, d = bits.data, r2 = dist > 0 ? dist * dist : Infinity, near = [];
    for (let i = 0; i < bits.count; i++) {
      const o = i * st, dx = d[o] - eye[0], dy = d[o + 1] - eye[1], dz = d[o + 2] - eye[2], q = dx * dx + dy * dy + dz * dz;
      if (q <= r2) near.push([q, i]);
    }
    near.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (max > 0 && near.length > max) near.length = max;
    near.sort((a, b) => a[1] - b[1]); // the ring's own order (stable across picks)
    if (data.length < bits.data.length) data = new Float32Array(bits.data.length);
    ring.stride = st;
    let same = near.length === count;
    near.forEach(([, i], k) => {
      for (let j = 0; j < st; j++) {
        const v = d[i * st + j];
        if (data[k * st + j] !== v) { same = false; data[k * st + j] = v; }
      }
    });
    const m = near.map(([, i]) => i).join(",");
    if (!same || m !== members) { version = `c${++n}`; members = m; }
    count = near.length;
    return { ...marks, bits: ring };
  }
  return { pick };
}
