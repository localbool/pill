#!/usr/bin/env bash
# Tests of pill/scripts/tear-cover-calibrate.mjs, offline: a stand-in tear (TEAR_RUN_BIN) that logs its arguments
# and prints a canned `tear test --json` report per --seed (FAKE_DIR/<seed>.json, exit FAKE_DIR/<seed>.exit), so
# nothing here needs tear, Bun or node_modules. Checks: the floor formula (⌊min − 300·√(p(1−p)/runs)⌋, p = min/100)
# and its --runs; bare labels only (a categorized one never floors); a label a seed never collected counting 0%;
# rare labels (floor 0, or under 5% on a seed) flagged omit_or_reweight; a multi-test `tests[]` report and a one-test
# report; held-out seeds that hold (exit 0) and that dip under a floor or lose a label (exit 1, with the seed, label,
# share and floor); tear's exit 1 with a report still counting, a run with no report failing (exit 1); --dry-run
# printing every command and running nothing; --json, with every tear run in `seed_runs`; tear's float noise rounded
# off; a run through a symlink still running; usage faults (exit 2, nothing run); --help; tear run without
# TEAR_RUN_BIN, so TEAR_RUN_BIN=tear-browser.sh (the real script, a stand-in browser and tear-run.sh beside it)
# calibrates instead of nesting without end; each run noted on stderr as it starts and ends; a floor of 100 at 0
# misses flagged zero_miss with its nonstructural floor (rule of three over runs·seeds trials, p = 1 − 3/(runs·seeds),
# ⌊100·p − 300·√(p(1−p)/runs)⌋ within 0..99, the 99 ceiling clamping an unclamped 100, 0 when p ≤ 0 or runs is 0,
# null for a share under 100% or none: NaN, undefined).
#
#   bash pill/scripts/tests/tear-cover-calibrate.sh
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
script="$here/tear-cover-calibrate.mjs"
# Each step fails closed before the trap is set: bash 3.2's `cd ""` succeeds
# where it is, so a failed mktemp would make tmp this folder, and the trap
# remove it.
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pill-tear-cover-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
tmp="$(cd "$tmp" && pwd -P)" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0

ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
is() { # <name> <got> <want>
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: '$2', not '$3'"; fi
}
says() { # <name> <file> <text>
  if grep -qF -- "$3" "$2"; then ok "$1"; else bad "$1: '$3' not in output: $(tail -n 5 "$2" | tr '\n' ' ')"; fi
}
lacks() { # <name> <file> <text>
  if grep -qF -- "$3" "$2"; then bad "$1: '$3' in output"; else ok "$1"; fi
}
q() { # <json file> <js expression over `r`>: prints its value
  node -e 'const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const v = eval(process.argv[2]); process.stdout.write(typeof v === "string" ? v : JSON.stringify(v));' "$1" "$2"
}

# The stand-in tear: one line per call in $FAKE_LOG, then the seed's canned report and exit code.
fake="$tmp/fake-tear"
cat >"$fake" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$FAKE_LOG"
[ -z "${TEAR_RUN_BIN:-}" ] || printf '%s\n' "$TEAR_RUN_BIN" >>"$FAKE_LOG.leak"
seed="" prev=""
for a in "$@"; do
  [ "$prev" != --seed ] || seed="$a"
  prev="$a"
done
echo "fake tear: progress on stderr, never stdout" >&2
[ ! -f "$FAKE_DIR/$seed.json" ] || cat "$FAKE_DIR/$seed.json"
[ ! -f "$FAKE_DIR/$seed.exit" ] || exit "$(cat "$FAKE_DIR/$seed.exit")"
exit 0
EOF
chmod +x "$fake"

target="$tmp/model.tear.ts"
: >"$target"

# multi <dir> <seed> <a%> <b%> <r%> <m%|-> <x%>: a two-test report. alpha: bare a, b, r (rare), z (1%), m (absent
# when "-"), and a categorized "c" at 90%; beta: bare x.
multi() {
  local m=""
  [ "$6" = - ] || m=", { \"tag\": \"m\", \"trials\": 1, \"steps\": 1, \"percent\": $6 }"
  mkdir -p "$1"
  cat >"$1/$2.json" <<EOF
{
  "status": "pass",
  "masked": false,
  "tests": [
    { "test": "alpha", "status": "pass", "report": { "labels": [
      { "tag": "a", "trials": 1, "steps": 1, "percent": $3 },
      { "tag": "b", "trials": 1, "steps": 1, "percent": $4 },
      { "tag": "r", "trials": 1, "steps": 1, "percent": $5 },
      { "tag": "z", "trials": 1, "steps": 1, "percent": 1 },
      { "tag": "c", "category": "phase", "trials": 1, "steps": 1, "percent": 90 }$m
    ] } },
    { "test": "beta", "status": "pass", "report": { "labels": [ { "tag": "x", "trials": 1, "steps": 1, "percent": $7 } ] } }
  ],
  "elapsedMs": 5
}
EOF
}

calib="$tmp/calib"
multi "$calib" 1 40 10 3 50 100
multi "$calib" 2 45 12 4 55 100
multi "$calib" 3 50 9 6 - 100
# Held out: 4 and 5 hold every floor; 6 dips alpha/a under 29; 7 loses beta/x altogether.
multi "$calib" 4 31 5 1 - 100
multi "$calib" 5 29 2 0 - 100
multi "$calib" 6 20 40 40 40 100
cat >"$calib/7.json" <<'EOF'
{ "status": "pass", "tests": [ { "test": "alpha", "status": "pass", "report": { "labels": [ { "tag": "a", "percent": 60 }, { "tag": "b", "percent": 60 } ] } }, { "test": "beta", "status": "pass", "report": {} } ] }
EOF

run() { # <log> <args...>: runs the script with the fake; stdout in <log>, stderr in <log>.err; prints the exit code
  local log="$1"
  shift
  : >"$tmp/calls"
  rm -f "$tmp/calls.leak"
  FAKE_LOG="$tmp/calls" FAKE_DIR="${FAKE_DIR:-$calib}" TEAR_RUN_BIN="$fake" node "$script" "$@" >"$log" 2>"$log.err"
  echo "$?"
}
calls() { wc -l <"$tmp/calls" | tr -d ' '; }

# --- Math, bare labels, rare labels -------------------------------------------------------------------------
code="$(run "$tmp/j1" "$target" --seeds 1..3 --json)"
is "calibrate: exit 0" "$code" 0
is "calibrate: one tear run per seed" "$(calls)" 3
is "calibrate: tear's arguments" "$(head -n 1 "$tmp/calls")" "test $target --fixed --runs 200 --seed 1 --json"
is "calibrate: seeds in order" "$(cut -d' ' -f7 "$tmp/calls" | tr '\n' ,)" "1,2,3,"
is "status ok" "$(q "$tmp/j1" 'r.status')" ok
is "alpha/a min" "$(q "$tmp/j1" 'r.labels.find(l => l.test === "alpha" && l.label === "a").min_pct')" 40
is "alpha/a max" "$(q "$tmp/j1" 'r.labels.find(l => l.test === "alpha" && l.label === "a").max_pct')" 50
# p = .4: 300·√(.24/200) = 10.392 → ⌊29.608⌋
is "alpha/a sd" "$(q "$tmp/j1" 'r.labels.find(l => l.label === "a").sd')" 10.39
is "alpha/a floor 29" "$(q "$tmp/j1" 'r.cover.alpha.a')" 29
# p = .09: 300·√(.0819/200) = 6.071 → ⌊2.929⌋ = 2
is "alpha/b floor 2" "$(q "$tmp/j1" 'r.cover.alpha.b')" 2
is "beta/x at 100% floors 100 (sd 0)" "$(q "$tmp/j1" 'r.cover.beta.x')" 100
is "alpha/r under 5%: omit_or_reweight" "$(q "$tmp/j1" 'r.labels.find(l => l.label === "r").action')" omit_or_reweight
is "alpha/z floor 0: omit_or_reweight" "$(q "$tmp/j1" 'r.labels.find(l => l.label === "z").action')" omit_or_reweight
is "alpha/m missing on seed 3 counts 0%" "$(q "$tmp/j1" 'r.labels.find(l => l.label === "m").min_pct')" 0
is "alpha/m missing seeds" "$(q "$tmp/j1" 'r.labels.find(l => l.label === "m").missing_seeds')" "[3]"
is "rare labels never in cover" "$(q "$tmp/j1" 'Object.keys(r.cover.alpha).sort().join(",")')" "a,b"
is "categorized label never counted" "$(q "$tmp/j1" 'r.labels.some(l => l.label === "c")')" false
is "per-seed shares" "$(q "$tmp/j1" 'r.labels.find(l => l.label === "a").percents')" '{"1":40,"2":45,"3":50}'
is "no verify without --verify-seeds" "$(q "$tmp/j1" 'r.verify')" null
is "seed_runs: every calibration run" "$(q "$tmp/j1" 'r.seed_runs')" '[{"phase":"calibrate","seed":1,"exit":0,"status":"pass"},{"phase":"calibrate","seed":2,"exit":0,"status":"pass"},{"phase":"calibrate","seed":3,"exit":0,"status":"pass"}]'
lacks "stdout is the JSON alone" "$tmp/j1" "fake tear"
is "tear runs without TEAR_RUN_BIN" "$([ -e "$tmp/calls.leak" ] && cat "$tmp/calls.leak" || echo unset)" unset
says "progress: each run noted as it starts" "$tmp/j1.err" "calibrate seed 2 (2/3): tear test --runs 200"
says "progress: and as it ends" "$tmp/j1.err" "calibrate seed 3: tear exited 0 after "
# beta/x is 100% on every seed (0 misses): floor 100 stands, flagged, with the floor for a label not certain by
# construction, over all 200·3 trials: p = 1 − 3/600 = .995, 300·√(.995·.005/200) = 1.496 → ⌊99.5 − 1.496⌋
is "beta/x 100%: zero_miss" "$(q "$tmp/j1" 'r.labels.find(l => l.label === "x").zero_miss')" true
is "beta/x 100%: nonstructural floor 98" "$(q "$tmp/j1" 'r.labels.find(l => l.label === "x").nonstructural_floor')" 98
is "beta/x 100%: cover keeps 100" "$(q "$tmp/j1" 'r.cover.beta.x')" 100
is "alpha/a under 100%: no zero_miss" "$(q "$tmp/j1" '"zero_miss" in r.labels.find(l => l.label === "a")')" false

code="$(run "$tmp/j2" "$target" --seeds 1..3 --runs 100 --json)"
is "--runs 100: exit 0" "$code" 0
is "--runs 100 reaches tear" "$(head -n 1 "$tmp/calls")" "test $target --fixed --runs 100 --seed 1 --json"
# p = .4: 300·√(.24/100) = 14.697 → ⌊25.303⌋
is "--runs 100: alpha/a floor 25" "$(q "$tmp/j2" 'r.cover.alpha.a')" 25
# p = 1 − 3/300 = .99: 300·√(.99·.01/100) = 2.985 → ⌊99 − 2.985⌋
is "--runs 100: beta/x nonstructural floor 96" "$(q "$tmp/j2" 'r.labels.find(l => l.label === "x").nonstructural_floor')" 96

# Too few trials to bound a miss rate: --runs 3 on one seed (p = 1 − 3/3 = 0) floors 0, never 99; on three
# seeds (p = 2/3, 300·√(.2222/3) = 81.6 over 66.7) 0 too.
code="$(run "$tmp/j3" "$target" --seeds 1 --runs 3 --json)"
is "--runs 3, one seed: exit 0" "$code" 0
is "--runs 3, one seed: zero_miss" "$(q "$tmp/j3" 'r.labels.find(l => l.label === "x").zero_miss')" true
is "--runs 3, one seed: nonstructural floor 0" "$(q "$tmp/j3" 'r.labels.find(l => l.label === "x").nonstructural_floor')" 0
code="$(run "$tmp/j4" "$target" --seeds 1..3 --runs 3 --json)"
is "--runs 3, three seeds: nonstructural floor 0" "$(q "$tmp/j4" 'r.labels.find(l => l.label === "x").nonstructural_floor')" 0

# nonstructuralFloor itself (imported: main() runs only as a script)
nf() { # <minPct> <runs> [seedCount]: prints nonstructuralFloor's value (the path in the environment: an argv[1]
  # naming the script would run main())
  NF_SCRIPT="$script" node --input-type=module -e 'const { nonstructuralFloor } = await import(process.env.NF_SCRIPT); const a = process.argv.slice(1).map(Number); process.stdout.write(JSON.stringify(nonstructuralFloor(...a)));' "$@"
}
is "floor fn: runs 0 → 0, not NaN" "$(nf 100 0)" 0
is "floor fn: runs 0, 12 seeds → 0" "$(nf 100 0 12)" 0
is "floor fn: negative runs → 0" "$(nf 100 -5)" 0
is "floor fn: seeds 0 → 0" "$(nf 100 200 0)" 0
is "floor fn: runs 3, one seed (p = 0) → 0, not 99" "$(nf 100 3)" 0
is "floor fn: runs 1, 3 seeds (runs·seeds = 3) → 0" "$(nf 100 1 3)" 0
is "floor fn: runs·seeds = 4 (p = .25) → 0" "$(nf 100 4)" 0
# p = .85: 300·√(.85·.15/20) = 23.95 → ⌊85 − 23.95⌋
is "floor fn: runs 20, one seed → 61" "$(nf 100 20)" 61
is "floor fn: seedCount defaults to 1" "$(nf 100 200)" "$(nf 100 200 1)"
# p = .985: 300·√(.985·.015/200) = 2.578 → ⌊98.5 − 2.578⌋
is "floor fn: runs 200, one seed → 95" "$(nf 100 200)" 95
is "floor fn: runs 10⁶, 12 seeds → 99" "$(nf 100 1000000 12)" 99
# 3/1e17 is under half an ulp of 1, so p = 1 and sd = 0: ⌊100⌋ = 100 before the clamp, 99 only through it.
is "floor fn: runs 1e17 (unclamped 100) → 99" "$(nf 100 1e17)" 99
is "floor fn: runs Infinity (unclamped 100) → 99" "$(nf 100 Infinity)" 99
is "floor fn: under 100% → null" "$(nf 99.5 200 12)" null
nfx() { # <js arguments>: nonstructuralFloor(<js arguments>) as JSON, for values argv cannot carry (undefined)
  NF_SCRIPT="$script" node --input-type=module -e 'const { nonstructuralFloor } = await import(process.env.NF_SCRIPT); process.stdout.write(JSON.stringify(eval(`nonstructuralFloor(${process.argv[1]})`)));' "$1"
}
is "floor fn: NaN share → null" "$(nfx 'NaN, 200, 12')" null
is "floor fn: undefined share → null" "$(nfx 'undefined, 200, 12')" null
is "floor fn: NaN share through argv → null" "$(nf NaN 200 12)" null

# Human output
code="$(run "$tmp/h1" "$target" --seeds 1..3)"
is "human: exit 0" "$code" 0
says "human: table head" "$tmp/h1" "test	label	min%	max%	3sd	floor	action"
says "human: alpha/a row" "$tmp/h1" "alpha	a	40	50	10.39	29	floor"
says "human: cover line" "$tmp/h1" 'alpha: {"a":29,"b":2}'
says "human: rare list" "$tmp/h1" "alpha/r (min 3%)"
says "human: zero-miss floor flagged" "$tmp/h1" "floor 100 at 0 misses, structural labels only (else the nonstructural floor): beta/x (else 98)"

# One test's report (`tear test --test ID` with one plan): labels at the top, `testId` names it.
solo="$tmp/solo"
mkdir -p "$solo"
for s in 1 2; do
  pct=$((60 + s))
  [ "$s" != 2 ] || pct=62.000000000000004 # tear's own float noise
  echo "{ \"testId\": \"solo\", \"status\": \"pass\", \"labels\": [ { \"tag\": \"k\", \"percent\": $pct }, { \"tag\": \"k2\", \"category\": \"x\", \"percent\": 99 } ] }" >"$solo/$s.json"
done
code="$(FAKE_DIR="$solo" run "$tmp/j3" "$target" --seeds 1,2 --test solo --schedule pct --json)"
is "one-test report: exit 0" "$code" 0
is "one-test report: --test and --schedule reach tear" "$(head -n 1 "$tmp/calls")" "test $target --fixed --runs 200 --seed 1 --json --test solo --schedule pct"
# p = .61: 300·√(.2379/200) = 10.347 → ⌊50.653⌋
is "one-test report: solo/k floor 50" "$(q "$tmp/j3" 'r.cover.solo.k')" 50
is "one-test report: float noise rounded off" "$(q "$tmp/j3" 'r.labels[0].max_pct')" 62
is "one-test report: categorized k2 left out" "$(q "$tmp/j3" 'r.labels.length')" 1

# --- Held-out seeds -----------------------------------------------------------------------------------------
code="$(run "$tmp/v1" "$target" --seeds 1..3 --verify-seeds 4,5 --json)"
is "held out 4,5: exit 0" "$code" 0
is "held out 4,5: calibrate then verify" "$(cut -d' ' -f7 "$tmp/calls" | tr '\n' ,)" "1,2,3,4,5,"
is "held out 4,5: ok" "$(q "$tmp/v1" 'r.verify.ok')" true
is "held out 4,5: rare labels not checked" "$(q "$tmp/v1" 'r.verify.failures.length')" 0
is "seed_runs: calibrate then verify" "$(q "$tmp/v1" 'r.seed_runs.map(x => x.phase + ":" + x.seed).join(",")')" "calibrate:1,calibrate:2,calibrate:3,verify:4,verify:5"

code="$(run "$tmp/v2" "$target" --seeds 1..3 --verify-seeds 4..6 --json)"
is "held out 6 dips: exit 1" "$code" 1
is "held out 6 dips: status fail" "$(q "$tmp/v2" 'r.status')" fail
is "held out 6 dips: the failure" "$(q "$tmp/v2" 'r.verify.failures')" '[{"seed":6,"test":"alpha","label":"a","pct":20,"floor":29}]'

code="$(run "$tmp/v3" "$target" --seeds 1..3 --verify-seeds 6,7)"
is "held out 7 loses a label: exit 1" "$code" 1
says "human: seed 6 failure" "$tmp/v3" "FAIL seed 6 alpha/a: 20% < floor 29"
says "human: seed 7 lost beta/x" "$tmp/v3" "FAIL seed 7 beta/x: 0% < floor 100"
says "human: verdict" "$tmp/v3" "held-out seeds 6,7: FAILED"

code="$(run "$tmp/v4" "$target" --seeds 1..3 --verify-seeds 4..5)"
says "human: held" "$tmp/v4" "held-out seeds 4,5: every floor held"
says "progress: held-out runs noted" "$tmp/v4.err" "verify seed 5 (2/2): tear test --runs 200"

# --- tear's exits -------------------------------------------------------------------------------------------
echo 1 >"$calib/2.exit"
code="$(run "$tmp/e1" "$target" --seeds 1..3 --json)"
is "tear exit 1 with a report: still exit 0" "$code" 0
says "tear exit 1: warned" "$tmp/e1.err" "seed 2: tear says pass (exit 1)"
is "tear exit 1: its labels count" "$(q "$tmp/e1" 'r.cover.alpha.a')" 29
is "tear exit 1: in seed_runs, not stderr alone" "$(q "$tmp/e1" 'JSON.stringify(r.seed_runs[1])')" '{"phase":"calibrate","seed":2,"exit":1,"status":"pass"}'
rm -f "$calib/2.exit"

empty="$tmp/empty"
mkdir -p "$empty"
echo 3 >"$empty/1.exit"
code="$(FAKE_DIR="$empty" run "$tmp/e2" "$target" --seeds 1 --json)"
is "no report: exit 1" "$code" 1
is "no report: error says the seed" "$(q "$tmp/e2" 'r.errors[0]')" "seed 1: tear exited 3 with no JSON report"
is "no report: no floors" "$(q "$tmp/e2" 'r.labels.length')" 0
is "no report: in seed_runs" "$(q "$tmp/e2" 'r.seed_runs')" '[{"phase":"calibrate","seed":1,"exit":3,"status":null}]'

# --- --dry-run ----------------------------------------------------------------------------------------------
code="$(run "$tmp/d1" "$target" --seeds 1..2 --verify-seeds 9 --test alpha --dry-run)"
is "dry-run: exit 0" "$code" 0
is "dry-run: nothing run" "$(calls)" 0
says "dry-run: calibrate command" "$tmp/d1" "calibrate seed 1: $fake test $target --fixed --runs 200 --seed 1 --json --test alpha"
says "dry-run: second seed" "$tmp/d1" "calibrate seed 2:"
says "dry-run: verify command" "$tmp/d1" "verify seed 9: $fake test $target --fixed --runs 200 --seed 9 --json --test alpha"
code="$( (: >"$tmp/calls"; node "$script" "$target" --seeds 1 --dry-run >"$tmp/d2" 2>&1); echo $?)"
is "dry-run without TEAR_RUN_BIN: exit 0" "$code" 0
says "dry-run: default is bash tear-run.sh beside the script" "$tmp/d2" "calibrate seed 1: bash $here/tear-run.sh test $target --fixed --runs 200 --seed 1 --json"

# --- Run through a symlink (as a bin link would): main() still runs -----------------------------------------
ln -s "$script" "$tmp/link-calibrate.mjs"
code="$( (: >"$tmp/calls"; node "$tmp/link-calibrate.mjs" "$target" --runs 0 >"$tmp/l1" 2>&1); echo $?)"
is "symlink: a usage fault still exits 2 (never a silent 0)" "$code" 2
says "symlink: says why" "$tmp/l1" '--runs "0"'
code="$(FAKE_LOG="$tmp/calls" FAKE_DIR="$calib" TEAR_RUN_BIN="$fake" node "$tmp/link-calibrate.mjs" "$target" --seeds 1..3 --json >"$tmp/l2" 2>/dev/null; echo $?)"
is "symlink: calibrates" "$code" 0
is "symlink: same floors" "$(q "$tmp/l2" 'r.cover.alpha.a')" 29

# --- TEAR_RUN_BIN=tear-browser.sh (the *.tear.tsx wrapper, which reads TEAR_RUN_BIN too) -------------------
# The real tear-browser.sh, copied beside a tear-run.sh that is the stand-in tear, with a stand-in playwright-core
# and headless shell: it must run tear-run.sh once per seed, never itself (which nested without end: no report).
wrap="$tmp/wrap"
mkdir -p "$wrap/pw" "$wrap/home" "$wrap/pwb"
cp "$here/tear-browser.sh" "$wrap/tear-browser.sh"
cp "$fake" "$wrap/tear-run.sh"
printf '{ "browsers": [ { "name": "chromium-headless-shell", "revision": "1234" } ] }\n' >"$wrap/pw/browsers.json"
printf '#!/bin/sh\n' >"$wrap/chrome-headless-shell"
chmod +x "$wrap/chrome-headless-shell"
: >"$tmp/calls"
rm -f "$tmp/calls.leak"
code="$(env -u TEAR_BROWSER_ACTIVE -u TEAR_BROWSER_INSTALL -u TEAR_BROWSER_REQUIRED -u TEAR_BROWSER_CHROME \
  HOME="$wrap/home" PLAYWRIGHT_BROWSERS_PATH="$wrap/pwb" TEAR_BROWSER_PW_DIR="$wrap/pw" TEAR_BROWSER_PLATFORM=linux64 \
  CHROME="$wrap/chrome-headless-shell" FAKE_LOG="$tmp/calls" FAKE_DIR="$calib" TEAR_RUN_BIN="$wrap/tear-browser.sh" \
  node "$script" "$target" --seeds 1..3 --json >"$tmp/b1" 2>"$tmp/b1.err"; echo $?)"
is "via tear-browser.sh: exit 0" "$code" 0
is "via tear-browser.sh: tear once per seed" "$(calls)" 3
is "via tear-browser.sh: tear's arguments" "$(head -n 1 "$tmp/calls")" "test $target --fixed --runs 200 --seed 1 --json"
is "via tear-browser.sh: one browser pick per seed (never nested)" "$(grep -c 'tear-browser: chromium:' "$tmp/b1.err")" 3
is "via tear-browser.sh: tear runs without TEAR_RUN_BIN" "$([ -e "$tmp/calls.leak" ] && cat "$tmp/calls.leak" || echo unset)" unset
is "via tear-browser.sh: same floors" "$(q "$tmp/b1" 'JSON.stringify(r.cover)')" '{"alpha":{"a":29,"b":2},"beta":{"x":100}}'

# --- Usage faults: exit 2, nothing run ----------------------------------------------------------------------
fault() { # <name> <text> <args...>
  local name="$1" text="$2"
  shift 2
  local c
  c="$(run "$tmp/u" "$@")"
  is "$name: exit 2" "$c" 2
  is "$name: nothing run" "$(calls)" 0
  says "$name: says why" "$tmp/u.err" "$text"
}
fault "no target" "want exactly one target"
fault "two targets" "want exactly one target" "$target" "$target"
fault "missing target" "no such target" "$tmp/nope.tear.ts"
fault "--runs 0" "--runs \"0\"" "$target" --runs 0
fault "--runs x" "--runs \"x\"" "$target" --runs x
fault "--runs without a value" "--runs needs a value" "$target" --runs
fault "--seeds backwards" "want a range of positive seeds" "$target" --seeds 5..3
fault "--seeds 0" "want a range of positive seeds" "$target" --seeds 0..2
fault "--seeds words" "want seeds like" "$target" --seeds abc
fault "--verify-seeds overlap" "must be held out: 3" "$target" --seeds 1..3 --verify-seeds 3..4
fault "--schedule foo" "want random or pct" "$target" --schedule foo
fault "--test without a value" "--test needs a value" "$target" --test --json
fault "unknown option" "unknown option" "$target" --wat

code="$(node "$script" --help >"$tmp/help" 2>&1; echo $?)"
is "--help: exit 0" "$code" 0
says "--help: usage" "$tmp/help" "usage: tear-cover-calibrate.mjs <target>"

echo "tear-cover-calibrate tests: $passed passed, $failed failed"
[ "$failed" = 0 ]
