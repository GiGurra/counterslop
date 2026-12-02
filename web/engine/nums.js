// The simulation's vectors from outside it, as Float64Arrays (tk_ddfe6309).
//
// V8 keeps an array's elements as unboxed doubles (PACKED_DOUBLE) until it
// sees otherwise; holey arrays (made by length: new Array(n), .map) and
// generic ones (a site that once held an object) store each number as a heap
// object. The generated sim's small vector helpers are shared by everything
// (the body's step, the car's eight sub-steps, the replays): fed one such
// array, V8 widens every vector they touch to match, the World's scratch
// included, and from then on every write into a vector allocates. On the
// page that made the stunt car's step ~5x slower than the same code in node
// (perf-stunt-pack replayAll: a correction's replay). So the generated sim's
// [N]float64 are Float64Arrays (cmd/gojs), which hold unboxed doubles
// whatever they meet, and every vector handed to it from outside (a
// snapshot's, a JSON file's) is copied into one here. The same numbers: the
// same bits.

// nums: the numbers of a as a Float64Array, as the generated sim makes its
// own vectors (cmd/gojs: [N]float64 is a Float64Array): one kind at every
// site, never boxed.
export function nums(a) {
  return Float64Array.from(a);
}

// packNums: v with every array of only numbers in it a nums copy (objects and
// other arrays copied around them). For data loaded once (cars.json). Read
// them as numbers (index, length, for-of): a Float64Array's .map stays one.
export function packNums(v) {
  if (Array.isArray(v)) return v.length && v.every((x) => typeof x === "number") ? nums(v) : v.map(packNums);
  if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v)) o[k] = packNums(v[k]); return o; }
  return v;
}
