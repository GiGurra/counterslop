// The sim's catch-up each frame: run the ticks the frame's time owes (acc s at dt
// each), but never let them cost more than the frame can afford. A slow tick (a
// costly step: the loop's stacked road hulls, tk_20e0417d) would otherwise make a
// frame longer, which owes more ticks next frame, which makes it longer still: a
// death spiral that looks like a frozen game. So: at most maxTicks, and once the
// ticks so far took over budgetMs (clock(): ms, injected; performance.now in the
// game), the rest of the backlog is dropped (the view shows the latest predicted
// state; the server's snapshots carry the truth on). Returns {acc, ticks, dropped}.
export const CATCHUP_BUDGET_MS = 8; // half a 60 Hz frame
export const CATCHUP_MAX_TICKS = 25;
export function catchUp(acc, dt, tick, clock, budgetMs = CATCHUP_BUDGET_MS, maxTicks = CATCHUP_MAX_TICKS) {
  const t0 = clock();
  let ticks = 0, dropped = 0;
  while (acc >= dt - 1e-9) {
    if (ticks >= maxTicks || (ticks > 0 && clock() - t0 > budgetMs)) { dropped = Math.floor((acc + 1e-9) / dt); acc -= dropped * dt; break; }
    acc -= dt;
    ticks++;
    tick(acc);
  }
  return { acc, ticks, dropped };
}
