#!/usr/bin/env bash
# Coverage ratchet: per-package Go statement coverage and the JS unit tests' line
# coverage must stay at or above the floors in coverage-floors.txt. Raise a floor
# when you raise coverage; never lower one to make CI pass (fix the tests).
# Writes a markdown table to $GITHUB_STEP_SUMMARY when set.
set -uo pipefail
cd "$(dirname "$0")/.."
floors=coverage-floors.txt
out=$(mktemp)
fail=0
raw=$(mktemp)
# COVERAGE_PART picks what this run does (tk_8338c680):
#   all (default, local): every test, every floor (internal/game's full one).
#   core (CI gate job go): every package but internal/game, their floors and
#     the JS unit tests' line coverage.
#   game (CI gate job game): internal/game without its long bot tests ($long:
#     whole bot matches, a rocket ride per link pattern), against its gate floor
#     (internal/game:gate in coverage-floors.txt: the bots cover ~2 points more).
#   gamefull (the nightly's job game-full): every internal/game test, against
#     internal/game's floor.
long='^(TestAI|TestRideLink|TestBotRuns)'
gamepkg=github.com/gigurra/counterslop/internal/game
part=${COVERAGE_PART:-all}
# go test's own timeout (default 10 min) times internal/game out on a loaded box;
# CI's job timeouts still bound the whole run.
tmo=${COVERAGE_TIMEOUT:-30m}
case "$part" in
  all) pkgs=(./...); args=() ;;
  core) mapfile -t pkgs < <(go list ./... | grep -vx "$gamepkg"); args=() ;;
  game) pkgs=(./internal/game); args=(-skip "$long") ;;
  gamefull) pkgs=(./internal/game); args=() ;;
  *) echo "COVERAGE_PART: all, core, game or gamefull (got $part)"; exit 2 ;;
esac
# CI runs the tests only here (once, with coverage): a failing test fails the script.
go test -count=1 -timeout "$tmo" -cover "${args[@]}" "${pkgs[@]}" > "$raw" 2>&1 || { echo "go test failed"; fail=1; }
sed -nE 's#^(ok|---)?[[:space:]]*github.com/gigurra/counterslop/?([^[:space:]]*)[[:space:]].*coverage: ([0-9.]+)% of statements.*#\2 \3#p' "$raw" > "$out"
# A failing test reads as 0% coverage below: show which one, or the log hides it.
grep -E -- '^(--- FAIL|FAIL|panic:)|_test\.go:[0-9]+:' "$raw" | head -200
if [[ "$part" == all || "$part" == core ]]; then
  js=$(node --test --experimental-test-coverage --test-coverage-exclude='**/*.test.mjs' 'web/**/*.test.mjs' 2>&1 | sed -nE 's/^ℹ all files +\| +([0-9.]+) .*/\1/p')
  echo "web(js) ${js:-0}" >> "$out"
fi
rm -f "$raw"
md="### Coverage\n\n| package | coverage | floor | |\n|---|---|---|---|\n"
while read -r pkg floor; do
  [[ -z "$pkg" || "$pkg" == \#* ]] && continue
  # Which floors this part checks: internal/game's gate floor only in game, its full one in all and gamefull.
  case "$part:$pkg" in
    game:internal/game:gate | all:internal/game | gamefull:internal/game) ;;
    game:* | gamefull:* | *:internal/game:gate | core:internal/game) continue ;;
  esac
  key=${pkg%:gate}; [[ "$key" == "." ]] && key=""
  got=$(awk -v p="$key" '$1==p {print $2}' "$out")
  got=${got:-0}
  if awk -v g="$got" -v f="$floor" 'BEGIN{exit !(g+0 < f+0)}'; then
    md+="| $pkg | $got% | $floor% | ❌ below the floor |\n"; fail=1
    echo "coverage: $pkg $got% < floor $floor%"
  else
    md+="| $pkg | $got% | $floor% | ✅ |\n"
  fi
done < "$floors"
printf "%b" "$md"
[[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && printf "%b" "$md" >> "$GITHUB_STEP_SUMMARY"
rm -f "$out"
exit $fail
