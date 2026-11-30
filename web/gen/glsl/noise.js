// Hash and value-noise building blocks. Deterministic: same input, same output on every
// client, bit for bit, on every GPU. The hash is integer arithmetic (a PCG permutation on
// uint, Jarzynski & Olano 2020), never a sine hash: fract of sin(x) times 43758 amplifies the last bits
// of a GPU's sin approximation, so wall damage, puddles and stars landed elsewhere on an
// AMD iGPU than on SwiftShader. hashRef below is the same function in JS, the reference
// the tests and the GPU probe (testapi expectHashBits) hold every GPU to.
//
// Inputs are floats: integer cells (floor(...)) as a rule, but some callers pass
// fractions (faceHash's o*0.37, slot*1.7): the input is quantised to 1/256 first, so
// the last-bit differences of a fused multiply-add upstream don't change the cell.
// |p| up to 8e6 (the int range over 256).
export const NOISE = `
uint pcg(uint v){ uint s = v*747796405u + 2891336453u; uint w = ((s >> ((s >> 28u) + 4u)) ^ s)*277803737u; return (w >> 22u) ^ w; }
uint hashQ(float x){ return uint(int(floor(x*256.0 + 0.5))); }
float hashU(uint h){ return float(h >> 8u) * (1.0/16777216.0); }
float hash(vec2 p){ return hashU(pcg(hashQ(p.x) + pcg(hashQ(p.y)))); }
float hash3(vec3 p){ return hashU(pcg(hashQ(p.x) + pcg(hashQ(p.y) + pcg(hashQ(p.z))))); }
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y);
}
float fbm(vec2 p){ float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a*noise(p); p = p*2.03 + 7.1; a *= 0.5; } return s; }
`;

// The same hash in JS (float32 inputs as the GPU sees them): hashRef(x, y) / hashRef3(x, y, z)
// return the 24-bit integer k of hash() = k / 2^24.
const f32 = Math.fround;
export function pcg(v) {
  const s = (Math.imul(v >>> 0, 747796405) + 2891336453) >>> 0;
  const w = Math.imul(((s >>> ((s >>> 28) + 4)) ^ s) >>> 0, 277803737) >>> 0;
  return ((w >>> 22) ^ w) >>> 0;
}
export const hashQ = (x) => Math.floor(f32(f32(f32(x) * 256) + 0.5)) >>> 0;
export const hashRef = (x, y) => pcg((hashQ(x) + pcg(hashQ(y))) >>> 0) >>> 8;
export const hashRef3 = (x, y, z) => pcg((hashQ(x) + pcg((hashQ(y) + pcg(hashQ(z))) >>> 0)) >>> 0) >>> 8;
