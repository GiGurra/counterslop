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
#   game (CI gate job game): internal/game without its bot tests ($bots: whole
#     bot matches, a rocket ride per link pattern, the per-map and per-track bot
#     walks, drives and races), against its gate floor (internal/game:gate in
#     coverage-floors.txt: the bots cover about 2 points more). In two processes
#     at once (tk_8338c680): the tests that fan out into parallel subtests
#     ($fan) beside the rest, which run one at a time; in one process the
#     serial chain left 4 cores half idle (151 s on 4 cores, 60 s so).
#   gamefull (the nightly's job game-full): every internal/game test, against
#     internal/game's floor.
bots='^(TestAI|TestRideLink|TestBotRuns)|^(TestBotsWalkFromEverySpawn|TestBotsRaceEveryTrack|TestBotsTakePickupsEveryTrack|TestBotsDriveEveryCar|TestCarPredictionLink|TestDefuserReachesEveryPlant)$'
fan='^(TestCasesDelta|TestCases|TestCasesAgree|TestSiteSpots|TestBotHitRateBands|TestBotRaceReplays|TestServerlessBots)$'
gamepkg=github.com/gigurra/counterslop/internal/game
part=${COVERAGE_PART:-all}
# go test's own timeout (default 10 min) times internal/game out on a loaded box;
# CI's job timeouts still bound the whole run.
tmo=${COVERAGE_TIMEOUT:-30m}
# pkgcover <profile...>: internal/game's statement coverage over go test profiles
# (a statement counts as covered if any run covered it).
pkgcover() {
  grep -h "^$gamepkg/[^/]*:" "$@" | awk '{ if (!($1 in n)) { n[$1] = $2; c[$1] = 0 } if ($3 > 0) c[$1] = 1 }
    END { for (k in n) { t += n[k]; if (c[k]) h += n[k] } printf "%.1f\n", t ? 100 * h / t : 0 }'
}
case "$part" in
  all) pkgs=(./...); args=() ;;
  core) mapfile -t pkgs < <(go list ./... | grep -vx "$gamepkg"); args=() ;;
  game) ;;
  gamefull) pkgs=(./internal/game); args=() ;;
  *) echo "COVERAGE_PART: all, core, game or gamefull (got $part)"; exit 2 ;;
esac
if [[ "$part" == game ]]; then
  # One test binary, two processes (see above), each with its profile, merged.
  dir=$(mktemp -d)
  go test -c -cover -o "$dir/game.test" ./internal/game || { echo "go test -c failed"; exit 1; }
  ( cd internal/game && "$dir/game.test" -test.count=1 -test.timeout "$tmo" -test.run "$fan" -test.coverprofile "$dir/fan.out" > "$dir/fan.log" 2>&1 ) &
  fanpid=$!
  ( cd internal/game && "$dir/game.test" -test.count=1 -test.timeout "$tmo" -test.skip "$bots|$fan" -test.coverprofile "$dir/rest.out" > "$dir/rest.log" 2>&1 ) || { echo "go test failed (the rest)"; fail=1; }
  wait $fanpid || { echo "go test failed (the fanned-out tests)"; fail=1; }
  cat "$dir/fan.log" "$dir/rest.log" > "$raw"
  echo "internal/game $(pkgcover "$dir/fan.out" "$dir/rest.out")" > "$out"
  rm -rf "$dir"
else
  # The JS unit tests run once, here, with coverage, beside go test (tk_8338c680): web's
  # TestJS runs the same node --test, so go test skips it.
  jsraw=$(mktemp)
  node --test --experimental-test-coverage --test-coverage-exclude='**/*.test.mjs' 'web/**/*.test.mjs' > "$jsraw" 2>&1 &
  jspid=$!
  # CI runs the tests only here (once, with coverage): a failing test fails the script.
  go test -count=1 -timeout "$tmo" -cover -skip '^TestJS$' "${args[@]}" "${pkgs[@]}" > "$raw" 2>&1 || { echo "go test failed"; fail=1; }
  grep -E '^(ok|FAIL)[[:space:]]' "$raw" # each package's time, for the log
  if ! wait $jspid; then echo "JS unit tests failed (node --test):"; grep -E '^not ok|^# (fail|pass)|Error' "$jsraw" | head -60; fail=1; fi
  sed -nE 's#^(ok|---)?[[:space:]]*github.com/gigurra/counterslop/?([^[:space:]]*)[[:space:]].*coverage: ([0-9.]+)% of statements.*#\2 \3#p' "$raw" > "$out"
fi
# A failing test reads as 0% coverage below: show which one, or the log hides it.
grep -E -- '^(--- FAIL|FAIL|panic:)|_test\.go:[0-9]+:' "$raw" | head -200
if [[ "$part" == all || "$part" == core ]]; then
  js=$(sed -nE 's/^ℹ all files +\| +([0-9.]+) .*/\1/p' "$jsraw")
  echo "web(js) ${js:-0}" >> "$out"
  rm -f "$jsraw"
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
