// expectState's matcher (testapi.js), pure: each dotted path of want against state,
// as [op, value] or a value (==, numbers within 1e-3). Ops: == != > < ~ [v, tol] has lacks.
// A path the state doesn't have fails as unknown (a key missing from an object on the
// way; a null or undefined parent stays a value): "lacks" and "!=" would pass on it, so a
// typo'd path (consoleText for consoleLog) would assert nothing. Returns the failures.
export function stateMismatches(st, want) {
  const bad = [];
  for (const [path, w] of Object.entries(want)) {
    let got = st, unknown = null;
    for (const k of path.split(".")) {
      if (got !== null && typeof got === "object" && !(k in got)) { unknown = k; break; }
      got = got?.[k];
    }
    if (unknown != null) { bad.push(`${path}: unknown state path (no "${unknown}")`); continue; }
    const [op, v] = Array.isArray(w) ? w : ["==", w];
    const ok = op === "==" ? (typeof v === "number" ? Math.abs(got - v) < 1e-3 : got === v)
      : op === "!=" ? got !== v : op === ">" ? got > v : op === "<" ? got < v
      : op === "~" ? Math.abs(got - v[0]) <= v[1] : op === "has" ? String(got).includes(v) : op === "lacks" ? !String(got).includes(v) : false;
    if (!ok) bad.push(`${path}: got ${JSON.stringify(got)}, want ${op} ${JSON.stringify(v)}`);
  }
  return bad;
}
