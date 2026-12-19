// When a map load is done on WebGPU (renderer.js isLoading): the map program drawn is ready AND
// was built for this map's material set. Right after setMap the program in hand is still the
// last map's (the next frame picks the new one, as gl.js pickPrograms), so readiness alone ended
// every load at once: the loading screen dropped before the new program compiled, and the
// material probe (dev/matprobe.js) measured the sky while a wall's program compiled.
export function mapLoaded(prog, progKey, usedKey) {
  return !!prog?.ready && progKey === usedKey;
}
