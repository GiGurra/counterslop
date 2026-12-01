// The sim's catch-up each frame: run the ticks the frame's time owes (acc s at dt
// each), but never let them cost more than the frame can afford. A slow tick (a
// costly step: the loop's stacked road hulls, tk_20e0417d) would otherwise make a
// frame longer, which owes more ticks next frame, which makes it longer still: a
// death spiral that looks like a frozen game. So: at most maxTicks, and once the
// ticks so far took over budgetMs (clock(): ms, injected; performance.now in the
// game) the rest waits for the next frame (behind: the game skips drawing frames
// while it is, main.js, so they go to the sim). Ticks are dropped only past
// maxBacklogS behind (a tick costing more than its own sim time: nothing catches
// up): every tick the server runs for us is a command we send (tk_e6e1b1f1: on a
// phone the old budget dropped ~2 of every 3, and the car crawled in slow motion).
// Returns {acc, ticks, dropped, behind}.
export const CATCHUP_BUDGET_MS = 8; // half a 60 Hz frame
export const CATCHUP_BEHIND_BUDGET_MS = 14; // a frame we won't draw (behind): most of it
export const CATCHUP_MAX_TICKS = 25;
export const CATCHUP_MAX_BACKLOG_S = 0.25;
export function catchUp(acc, dt, tick, clock, budgetMs = CATCHUP_BUDGET_MS, maxTicks = CATCHUP_MAX_TICKS, maxBacklogS = CATCHUP_MAX_BACKLOG_S) {
  const t0 = clock();
  let ticks = 0, dropped = 0;
  while (acc >= dt - 1e-9) {
    if (ticks >= maxTicks || (ticks > 0 && clock() - t0 > budgetMs)) break;
    acc -= dt;
    ticks++;
    tick(acc);
  }
  if (acc > maxBacklogS + 1e-9) { dropped = Math.ceil((acc - maxBacklogS) / dt - 1e-9); acc -= dropped * dt; }
  return { acc, ticks, dropped, behind: acc >= dt - 1e-9 };
}
