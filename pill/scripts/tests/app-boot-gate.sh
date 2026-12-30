#!/usr/bin/env bash
# Tests of pill/scripts/app-boot-gate.mjs, the web app's boot gate, in a real
# headless Chrome (CHROME; `sh pill/client/sync/bench/chrome.sh` prints one)
# driven by the app's own playwright-core (`npm --prefix pill/client/app ci`
# first). Stand-in dists, each an index.html with the boot loader and one
# module, as the built app is: one that boots (window.__pill under
# __PILL_TEST__, the boot loader gone, its stand-in hub's /pill.json read and
# its WebSocket held open) passes; one that throws as its module evaluates (a
# TDZ, `Ohe is not a function`), one that never puts up window.__pill, one
# whose boot loader stays, one that logs console.error, one whose chunk is
# missing (404), and one that throws late, after it drew, each fail (exit 1)
# and say why; so do one whose lazy chunk throws as it evaluates (met as the
# app meets it: Vite's preload wrapper, main.tsx's silent reload, App.tsx's
# swallowing preload), one whose chunk only an import() reaches throws (the
# boot never evaluates it: the gate imports it; a worker's script, and a chunk
# only a worker imports, never), one whose such chunk is missing (its 404,
# though the boot never asks for it), one whose such chunk never finishes
# importing (the chunk it was on, and the errors before it, said), one that
# reloads itself, one that assigns a name Object.prototype holds on a plain
# object as it boots or in a chunk only an import() reaches (the gate freezes
# the prototype, as the desktop app's web view does), and one stuck in a loop (its bounded reads, and the watchdog
# killing Chrome's process group, its pid said); no dist, no index.html, no
# Chrome, a bad flag: exit 2; run through a symlink it still checks. With
# APP_BOOT_GATE_DIST=<a built client/app/dist>, the real app is gated too, and
# its chunks reached through import() must be at least 90% of every import()
# target in its assets (else the walk has gone blind to part of the graph).
#
# With no CHROME, the checks that need no browser run and the rest are skipped
# (exit 0: CI's script suites have no Chrome); APP_BOOT_GATE_REQUIRED=1 (a
# release or Boat job) makes no CHROME, no jq or no working ps a failure.
#
#   CHROME=<headless chrome> bash pill/scripts/tests/app-boot-gate.sh
set -uo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
gate="$here/app-boot-gate.mjs"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/app-boot-gate-test.XXXXXX")" || exit 1
[ -n "$tmp" ] || exit 1
trap 'rm -rf "$tmp"' EXIT
failed=0 passed=0
ok() { passed=$((passed + 1)); echo "ok   $1"; }
bad() { failed=$((failed + 1)); echo "FAIL $1" >&2; }
required() { [ "${APP_BOOT_GATE_REQUIRED:-0}" = 1 ]; }
exits() { # <name> <code> <command...>: passes when the command exits with code
  local name="$1" want="$2"; shift 2
  "$@" >"$tmp/out" 2>"$tmp/err"
  local got=$?
  if [ "$got" = "$want" ]; then ok "$name"; else bad "$name: exit $got, not $want ($(cat "$tmp/out" "$tmp/err" | tail -n 8))"; fi
}
says() { # <name> <file> <text>
  if grep -qF -- "$3" "$2"; then ok "$1"; else bad "$1: '$3' not in $(basename "$2"): $(tail -n 8 "$2")"; fi
}
says_not() { # <name> <file> <text>
  if grep -qF -- "$3" "$2"; then bad "$1: '$3' is in $(basename "$2")"; else ok "$1"; fi
}

# A stand-in dist: the boot loader as index.html has it, and assets/main.js.
mkdist() { # dir main-js [extra-head]
  mkdir -p "$1/assets"
  printf '<!doctype html><html><head><meta charset="utf-8"><title>Pill</title>%s<script type="module" src="/assets/main.js"></script></head><body><div id="root"><div class="boot" role="status"><i></i><b>Connecting…</b></div></div></body></html>\n' "${3:-}" >"$1/index.html"
  printf '%s\n' "$2" >"$1/assets/main.js"
  printf '{"app_version":"0.0.0-test"}\n' >"$1/pill-build.json"
}
# What the app does as it boots: ask its own address for a hub, open the line, draw, put up __pill (debug hooks only).
BOOT='const c = await (await fetch("/pill.json", { cache: "no-store" })).json();
if (typeof c.url !== "string" || typeof c.token !== "string") throw new Error("no stand-in hub");
const ws = new WebSocket(c.url.replace(/^http/, "ws") + "v1/line");
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error("the line did not open")); });
window.__line = ws;
const root = document.getElementById("root");
root.replaceChildren(Object.assign(document.createElement("main"), { textContent: "Home" }));'
DRAWN="$BOOT"
BOOT="$DRAWN
if (globalThis.__PILL_TEST__ === true) window.__pill = { go() {} };"

mkdist "$tmp/good" "$BOOT"
mkdist "$tmp/tdz" 'const go = () => Ohe(); go(); const Ohe = () => 1;'
mkdist "$tmp/typeerror" 'const Ohe = undefined; Ohe();'
mkdist "$tmp/nopill" "$DRAWN"
mkdist "$tmp/stuck" 'if (globalThis.__PILL_TEST__ === true) window.__pill = {};'
mkdist "$tmp/console" "$BOOT
console.error(\"the copy would not open\");"
mkdist "$tmp/chunk" "$BOOT
await import(\"/assets/gone-Abc123.js\").catch(() => {});"
mkdist "$tmp/late" "$BOOT
setTimeout(() => { throw new TypeError(\"late is not a function\"); }, 300);"
mkdist "$tmp/routed" "$BOOT" '<link rel="manifest" href="/site.webmanifest">'
printf '{"name":"Pill"}\n' >"$tmp/routed/site.webmanifest"
# A lazy screen chunk, met as the built app meets one: Vite's preload wrapper
# (a failed import dispatched as a cancelable vite:preloadError, rethrown
# unless cancelled), main.tsx's handler (never cancelled; the page's own
# /healthz asked, and the page reloaded once, silently, if it answers; another
# within a minute left alone) and App.tsx's preload loop (every failure
# swallowed). Unlike main.tsx's, it reloads for a chunk that threw too, so the
# gate has a silent reload to catch.
LAZY='const preload = (load) => load().catch((err) => {
  const e = new Event("vite:preloadError", { cancelable: true }); e.payload = err; dispatchEvent(e);
  if (!e.defaultPrevented) throw err;
});
addEventListener("vite:preloadError", async () => {
  if (Date.now() - Number(sessionStorage.getItem("pill.chunk-reload") ?? 0) < 60000) return;
  if (!(await fetch("/healthz", { cache: "no-store" }).then((r) => r.ok, () => false))) return;
  sessionStorage.setItem("pill.chunk-reload", String(Date.now())); location.reload();
});
await preload(() => import("/assets/Board-Abc123.js")).catch(() => undefined);'
mkdist "$tmp/lazy" "$BOOT
$LAZY"
printf '%s\n' 'const go = () => Board(); go(); const Board = () => 1; export { Board };' >"$tmp/lazy/assets/Board-Abc123.js"
mkdist "$tmp/lazygood" "$BOOT
$LAZY"
printf '%s\n' 'export const Board = () => 1;' >"$tmp/lazygood/assets/Board-Abc123.js"
# A chunk only an import() reaches, never opened as the app boots (a viewer, a screen nobody opened): it throws as it
# evaluates in one, loads clean in the other; and a worker's script, which no import() names, and a chunk only that
# worker imports (each would throw as a module in a page: no importScripts there), never imported.
ONDEMAND='window.__later = () => import("./Late-Abc123.js");
window.__worker = () => new Worker(new URL("./worker-Abc123.js", import.meta.url));'
WORKER='importScripts("x.js");
self.onmessage = () => import("./WorkerOnly-Abc123.js");'
mkdist "$tmp/ondemand" "$BOOT
$ONDEMAND"
printf '%s\n' 'const go = () => Late(); go(); const Late = () => 1; export { Late };' >"$tmp/ondemand/assets/Late-Abc123.js"
printf '%s\n' "$WORKER" >"$tmp/ondemand/assets/worker-Abc123.js"
printf '%s\n' 'importScripts("y.js"); export {};' >"$tmp/ondemand/assets/WorkerOnly-Abc123.js"
# The clean one also reaches a chunk through a static import first (its import() two steps from the entry).
mkdist "$tmp/ondemandgood" "import { shared } from \"./shared-Abc123.js\";
$BOOT
$ONDEMAND"
printf '%s\n' 'export const Late = () => 1;' >"$tmp/ondemandgood/assets/Late-Abc123.js"
printf '%s\n' 'export const shared = 1; window.__deep = () => import("./Deep-Abc123.js");' >"$tmp/ondemandgood/assets/shared-Abc123.js"
printf '%s\n' 'export const Deep = () => 1;' >"$tmp/ondemandgood/assets/Deep-Abc123.js"
printf '%s\n' "$WORKER" >"$tmp/ondemandgood/assets/worker-Abc123.js"
printf '%s\n' 'importScripts("y.js"); export {};' >"$tmp/ondemandgood/assets/WorkerOnly-Abc123.js"
# Such a chunk missing from the dist: the boot never asks for it, so only the sweep finds its 404.
mkdist "$tmp/ondemandgone" "$BOOT
window.__gone = () => import(\"./Gone-Abc123.js\");"
# Two such chunks: the first throws, the second never finishes importing (a top-level await that never settles).
mkdist "$tmp/ondemandhang" "$BOOT
window.__a = () => import(\"./Aa-Abc123.js\");
window.__z = () => import(\"./Zz-Abc123.js\");"
printf '%s\n' 'const go = () => Aa(); go(); const Aa = () => 1; export { Aa };' >"$tmp/ondemandhang/assets/Aa-Abc123.js"
printf '%s\n' 'await new Promise(() => {}); export {};' >"$tmp/ondemandhang/assets/Zz-Abc123.js"
mkdist "$tmp/reload" "$BOOT
if (!sessionStorage.getItem(\"again\")) { sessionStorage.setItem(\"again\", \"1\"); location.reload(); }"
# A name Object.prototype holds, assigned on a plain object: it throws only where the prototype is frozen.
mkdist "$tmp/frozen" "const syntax = {}; syntax[\"constructor\"] = 1;
$BOOT"
mkdist "$tmp/frozenlazy" "$BOOT
window.__held = () => import(\"./Held-Abc123.js\");"
printf '%s\n' 'const names = {}; names.toString = () => "x"; export { names };' >"$tmp/frozenlazy/assets/Held-Abc123.js"
mkdist "$tmp/hang" 'for (;;) {}'
ln -s "$gate" "$tmp/gate-link.mjs"

# The processes of a group still running (a zombie, killed and not yet reaped, is not one), from ps alone. Exit 2 when
# ps cannot list them (not there, or with no -A/-o pgid, as BusyBox's): never taken as a group with nothing left.
left_in_group() { # <pgid>
  local all
  all="$(ps -A -o pid= -o pgid= -o stat= -o comm= 2>/dev/null)" || return 2
  printf '%s\n' "$all" | awk -v me="$$" '$1 == me && $2 ~ /^[0-9]+$/ { found = 1 } END { exit !found }' || return 2
  printf '%s\n' "$all" | awk -v g="$1" '$2 == g && $3 !~ /^Z/'
}

# ------------------------------------------------------------ no browser needed
if required && ! command -v jq >/dev/null 2>&1; then
  bad "jq is not installed and APP_BOOT_GATE_REQUIRED=1: the checks in Chrome read the gate's JSON with it"
  echo "$passed passed, $failed failed"
  exit 1
fi
exits "no --dist: usage (2)" 2 node "$gate"
says "  ... saying so" "$tmp/err" "--dist <dir> is required"
exits "an unknown flag: usage (2)" 2 node "$gate" --dist "$tmp/good" --nope
exits "a bad --timeout-ms: usage (2)" 2 node "$gate" --dist "$tmp/good" --timeout-ms soon
exits "a dist with no index.html: 2" 2 node "$gate" --dist "$tmp"
says "  ... saying so" "$tmp/err" "has no index.html"
exits "no Chrome: 2" 2 env -u CHROME node "$gate" --dist "$tmp/good"
says "  ... pointing to chrome.sh" "$tmp/err" "client/sync/bench/chrome.sh"
exits "a Chrome that is not there: 2" 2 env CHROME="$tmp/no-chrome" node "$gate" --dist "$tmp/good"
exits "no playwright-core: 2" 2 node "$gate" --dist "$tmp/good" --chrome "$gate" --playwright-from "$tmp"
says "  ... saying where it looked" "$tmp/err" "no playwright-core under"
exits "run through a symlink, it still checks (usage: 2, never a silent 0)" 2 node "$tmp/gate-link.mjs"
says "  ... saying so" "$tmp/err" "--dist <dir> is required"
exits "a bad --watchdog-ms: usage (2)" 2 node "$gate" --dist "$tmp/good" --watchdog-ms never
# The process-group check itself: a ps that fails, or one that lists no process groups, is said to be unusable (2).
mkdir -p "$tmp/ps-fails" "$tmp/ps-nogroups"
printf '#!/bin/sh\necho "ps: unrecognized option: A" >&2\nexit 1\n' >"$tmp/ps-fails/ps"
printf '#!/bin/sh\necho "  PID TTY TIME CMD"\n' >"$tmp/ps-nogroups/ps"
chmod +x "$tmp/ps-fails/ps" "$tmp/ps-nogroups/ps"
(PATH="$tmp/ps-fails:$PATH" left_in_group 1 >/dev/null); got=$?
if [ "$got" = 2 ]; then ok "a ps that fails: the group check says it cannot look (2)"; else bad "a ps that fails: the group check says it cannot look: exit $got"; fi
(PATH="$tmp/ps-nogroups:$PATH" left_in_group 1 >/dev/null); got=$?
if [ "$got" = 2 ]; then ok "a ps with no process groups: the group check says it cannot look (2)"; else bad "a ps with no process groups: the group check says it cannot look: exit $got"; fi

# ------------------------------------------------------------ in Chrome
if [ -z "${CHROME:-}" ]; then
  if required; then
    bad "CHROME is not set and APP_BOOT_GATE_REQUIRED=1: the gate is only proven in a real Chrome (sh pill/client/sync/bench/chrome.sh prints one)"
  else
    echo "SKIP the checks in Chrome: CHROME is not set (sh pill/client/sync/bench/chrome.sh prints one; APP_BOOT_GATE_REQUIRED=1 makes this a failure)"
  fi
  echo "$passed passed, $failed failed"
  [ "$failed" = 0 ]
  exit
fi
fast=(--timeout-ms 15000 --settle-ms 1000)
exits "a dist that boots passes (0)" 0 node "$gate" --dist "$tmp/good" "${fast[@]}" --json "$tmp/good.json"
says "  ... in the desktop frame" "$tmp/out" "app-boot-gate: desktop: PASS"
says "  ... and the phone's" "$tmp/out" "app-boot-gate: phone: PASS"
says "  ... __pill there, not connecting" "$tmp/out" "__pill=true · connecting=false · pageErrors=0 · consoleErrors=0 · failedRequests=0"
if jq -e '.ok == true and (.results | length) == 2 and all(.results[]; .pill and (.connecting | not))' "$tmp/good.json" >/dev/null 2>&1; then ok "  ... its JSON says so"; else bad "  ... its JSON says so: $(cat "$tmp/good.json" 2>/dev/null)"; fi
exits "a route and a manifest served as a hub serves them" 0 node "$gate" --dist "$tmp/routed" "${fast[@]}"

exits "a TDZ as the module evaluates fails (1)" 1 node "$gate" --dist "$tmp/tdz" "${fast[@]}" --json "$tmp/tdz.json"
says "  ... the uncaught error said" "$tmp/out" "pageerror: ReferenceError"
says "  ... no __pill" "$tmp/out" "no window.__pill: the app never drew"
says "  ... still connecting" "$tmp/out" "the boot loader (Connecting…) is still up"
says "  ... must not ship" "$tmp/out" "does not boot; it must not ship"
if jq -e '.ok == false and all(.results[]; (.pageErrors | length) > 0)' "$tmp/tdz.json" >/dev/null 2>&1; then ok "  ... its JSON says so"; else bad "  ... its JSON says so"; fi
exits "'Ohe is not a function' fails (1)" 1 node "$gate" --dist "$tmp/typeerror" "${fast[@]}"
says "  ... said" "$tmp/out" "TypeError: Ohe is not a function"
exits "no window.__pill fails (1), with no error at all" 1 node "$gate" --dist "$tmp/nopill" "${fast[@]}"
says "  ... said" "$tmp/out" "no window.__pill: the app never drew"
says_not "  ... not a boot loader still up (it drew)" "$tmp/out" "is still up"
exits "the boot loader left up fails (1)" 1 node "$gate" --dist "$tmp/stuck" "${fast[@]}"
says "  ... said" "$tmp/out" "connecting=true"
exits "a console.error fails (1)" 1 node "$gate" --dist "$tmp/console" "${fast[@]}"
says "  ... said" "$tmp/out" "console.error: the copy would not open"
exits "a missing chunk (404) fails (1)" 1 node "$gate" --dist "$tmp/chunk" "${fast[@]}"
says "  ... said" "$tmp/out" "request: GET /assets/gone-Abc123.js: 404"
exits "an error after it drew, within the settle, fails (1)" 1 node "$gate" --dist "$tmp/late" "${fast[@]}"
says "  ... said" "$tmp/out" "late is not a function"
exits "a lazy chunk that loads, preloaded as the app does, passes (0)" 0 node "$gate" --dist "$tmp/lazygood" "${fast[@]}"
says "  ... loaded once" "$tmp/out" "loads=1 · networkIdle=true"
exits "a lazy chunk that throws as it evaluates (a TDZ), swallowed and reloaded for, fails (1)" 1 node "$gate" --dist "$tmp/lazy" "${fast[@]}" --json "$tmp/lazy.json"
says "  ... the preload error said" "$tmp/out" "console.error: vite:preloadError: ReferenceError"
says "  ... the reload said" "$tmp/out" "(a reload)"
says_not "  ... though the app drew" "$tmp/out" "no window.__pill"
if jq -e '.ok == false and all(.results[]; (.loads | length) == 2)' "$tmp/lazy.json" >/dev/null 2>&1; then ok "  ... its JSON says so"; else bad "  ... its JSON says so: $(cat "$tmp/lazy.json" 2>/dev/null)"; fi
exits "a chunk only an import() reaches, never opened, that loads clean passes (0)" 0 node "$gate" --dist "$tmp/ondemandgood" "${fast[@]}" --json "$tmp/ondemandgood.json"
says "  ... imported, the worker's script and its own chunk not" "$tmp/out" "lazyChunks=2 · onDemand=2 · chunkErrors=0"
if jq -e '.lazyChunks == ["/assets/Deep-Abc123.js", "/assets/Late-Abc123.js"]' "$tmp/ondemandgood.json" >/dev/null 2>&1; then ok "  ... its JSON says so"; else bad "  ... its JSON says so: $(jq -c .lazyChunks "$tmp/ondemandgood.json" 2>/dev/null)"; fi
if jq -e '.importTargets == 3' "$tmp/ondemandgood.json" >/dev/null 2>&1; then ok "  ... every import() target in its assets counted, the worker's own one too (3)"; else bad "  ... every import() target in its assets counted (3): $(jq -c .importTargets "$tmp/ondemandgood.json" 2>/dev/null)"; fi
exits "a chunk only an import() reaches, missing from the dist, fails (1)" 1 node "$gate" --dist "$tmp/ondemandgone" "${fast[@]}" --json "$tmp/ondemandgone.json"
says "  ... its 404 said" "$tmp/out" "request: GET /assets/Gone-Abc123.js: 404"
says "  ... and the chunk that would not load" "$tmp/out" "chunk: /assets/Gone-Abc123.js: "
says_not "  ... though the app drew" "$tmp/out" "no window.__pill"
if jq -e '.ok == false and .lazyChunks == ["/assets/Gone-Abc123.js"] and all(.results[]; (.chunkErrors | length) == 1)' "$tmp/ondemandgone.json" >/dev/null 2>&1; then ok "  ... its JSON says so"; else bad "  ... its JSON says so: $(jq -c '{lazyChunks, e: [.results[].chunkErrors]}' "$tmp/ondemandgone.json" 2>/dev/null)"; fi
exits "a chunk only an import() reaches, never opened, that throws as it evaluates (a TDZ), fails (1)" 1 node "$gate" --dist "$tmp/ondemand" "${fast[@]}" --json "$tmp/ondemand.json"
says "  ... the chunk's error said" "$tmp/out" "chunk: /assets/Late-Abc123.js: ReferenceError"
says "  ... why" "$tmp/out" "1 chunk(s) reached through import() threw or would not load"
says_not "  ... though the app drew" "$tmp/out" "no window.__pill"
says_not "  ... and never reloaded" "$tmp/out" "(a reload)"
if jq -e '.ok == false and all(.results[]; (.chunkErrors | length) == 1 and (.onDemand == ["/assets/Late-Abc123.js"]))' "$tmp/ondemand.json" >/dev/null 2>&1; then ok "  ... its JSON says so"; else bad "  ... its JSON says so: $(jq -c '[.results[] | {onDemand, chunkErrors}]' "$tmp/ondemand.json" 2>/dev/null)"; fi
exits "a chunk only an import() reaches that never finishes importing fails (1)" 1 node "$gate" --dist "$tmp/ondemandhang" --timeout-ms 6000 --settle-ms 500 --json "$tmp/ondemandhang.json"
says "  ... the error before it kept" "$tmp/out" "chunk: /assets/Aa-Abc123.js: ReferenceError"
says "  ... the chunk it was on said" "$tmp/out" "/assets/Zz-Abc123.js was still importing"
says_not "  ... the page still answering" "$tmp/out" "the page stopped answering"
if jq -e '.ok == false and all(.results[]; (.chunkErrors | length) == 2 and (.unresponsive | not))' "$tmp/ondemandhang.json" >/dev/null 2>&1; then ok "  ... its JSON says so"; else bad "  ... its JSON says so: $(jq -c '[.results[] | {chunkErrors, unresponsive}]' "$tmp/ondemandhang.json" 2>/dev/null)"; fi
exits "a page that reloads itself, with no error at all, fails (1)" 1 node "$gate" --dist "$tmp/reload" "${fast[@]}"
says "  ... said" "$tmp/out" "the page loaded 1 more time(s) (a reload)"
exits "a plain assignment to a name Object.prototype holds, as the app boots, fails (1)" 1 node "$gate" --dist "$tmp/frozen" "${fast[@]}"
says "  ... said" "$tmp/out" "pageerror: TypeError: Cannot assign to read only property 'constructor'"
exits "one in a chunk only an import() reaches fails (1)" 1 node "$gate" --dist "$tmp/frozenlazy" "${fast[@]}"
says "  ... said" "$tmp/out" "chunk: /assets/Held-Abc123.js: TypeError: Cannot assign to read only property 'toString'"
says_not "  ... though the app drew" "$tmp/out" "no window.__pill"
SECONDS=0
exits "a page stuck in a loop fails (1), its reads bounded" 1 node "$gate" --dist "$tmp/hang" --timeout-ms 5000 --settle-ms 500
t=$SECONDS
says "  ... said" "$tmp/out" "the page stopped answering"
says "  ... and that it never loaded" "$tmp/out" "it did not load and draw within --timeout-ms"
if [ "$t" -le 90 ]; then ok "  ... within its bounds (${t}s)"; else bad "  ... within its bounds: ${t}s"; fi
SECONDS=0
exits "the watchdog: a run past its budget fails (1)" 1 node "$gate" --dist "$tmp/hang" --timeout-ms 60000 --watchdog-ms 8000 --json "$tmp/hang.json"
t=$SECONDS
says "  ... said" "$tmp/out" "did not finish booting within the watchdog's 8000 ms"
if [ "$t" -le 30 ]; then ok "  ... at its budget (${t}s)"; else bad "  ... at its budget: ${t}s"; fi
if jq -e '.ok == false and .watchdog == true and (.chromePid | type) == "number"' "$tmp/hang.json" >/dev/null 2>&1; then ok "  ... its JSON says so"; else bad "  ... its JSON says so: $(cat "$tmp/hang.json" 2>/dev/null)"; fi
# Chrome leads a process group of its own (the gate says its pid): nothing of that group is left running. Only that
# group is looked at, never every process with Chrome's path in its argv (a shell or another job on a shared box).
chrome_pid="$(sed -n 's/.*Chrome (pid \([0-9][0-9]*\), its process group) killed.*/\1/p' "$tmp/out" | head -n 1)"
if [ -n "$chrome_pid" ]; then ok "  ... naming Chrome's pid ($chrome_pid)"; else bad "  ... naming Chrome's pid: $(tail -n 3 "$tmp/out")"; fi
if [ -n "$chrome_pid" ]; then
  sleep 1
  left="$(left_in_group "$chrome_pid")"
  case $? in
    0) if [ -z "$left" ]; then ok "  ... Chrome's process group killed"; else bad "  ... Chrome's process group killed: $(printf '%s\n' "$left" | head -n 3)"; fi ;;
    *) if required; then bad "  ... Chrome's process group killed: ps cannot list process groups here (procps's ps is needed)"; else echo "SKIP Chrome's process group killed: ps cannot list process groups here (procps's ps is needed)"; fi ;;
  esac
fi

# The real app, built (client/app/dist), when one is given.
if [ -n "${APP_BOOT_GATE_DIST:-}" ]; then
  exits "the built app boots" 0 node "$gate" --dist "$APP_BOOT_GATE_DIST" --json "$tmp/app.json"
  cat "$tmp/out"
  [ ! -s "$tmp/err" ] || cat "$tmp/err" >&2
  if jq -e 'all(.results[]; (.loads | length) == 1)' "$tmp/app.json" >/dev/null 2>&1; then ok "  ... loaded once in each viewport"; else bad "  ... loaded once in each viewport: $(jq -c '[.results[].loads]' "$tmp/app.json" 2>/dev/null)"; fi
  # The same app with one lazy screen's chunk (Board, loaded only through its
  # import()) made to throw a TDZ as it evaluates, as an import cycle would:
  # the shell still draws, and the gate fails it.
  cp -R "$APP_BOOT_GATE_DIST" "$tmp/mutated"
  chunk="$(cd "$tmp/mutated" && ls assets/Board-*.js 2>/dev/null | head -n 1)"
  if [ -n "$chunk" ] && ! grep -qF "$chunk" "$tmp/mutated/index.html"; then
    ok "a lazy screen chunk in the built app: $chunk"
    printf '\nconst __gateTdz = () => __gateLate(); __gateTdz(); const __gateLate = () => 1;\n' >>"$tmp/mutated/$chunk"
    exits "the built app with a lazy chunk that throws a TDZ as it evaluates fails (1)" 1 node "$gate" --dist "$tmp/mutated" --json "$tmp/mutated.json"
    cat "$tmp/out"
    says "  ... the chunk's error said" "$tmp/out" "__gateLate"
    says_not "  ... though the app drew" "$tmp/out" "no window.__pill"
  else
    bad "a lazy screen chunk in the built app: no assets/Board-*.js outside index.html in $APP_BOOT_GATE_DIST"
  fi
  # And one chunk the boot never evaluates (only an import() a person's click makes reaches it), made to throw the
  # same way: the gate imports it after the settle and fails it. The app has many such chunks (Board's import() is
  # one): none found means the scan no longer reads the build's output, and the sweep would pass blind. Nor may it
  # find well under every import() target in the assets (a worker's own are the gap): a walk that no longer follows
  # the static imports still finds the import()s nearest the entry, and would sweep only those.
  n_lazy="$(jq -r '.lazyChunks | length' "$tmp/app.json" 2>/dev/null)"
  n_targets="$(jq -r '.importTargets' "$tmp/app.json" 2>/dev/null)"
  if [ "${n_lazy:-0}" -gt 0 ] 2>/dev/null; then ok "the built app's chunks reached through import(): $n_lazy"; else bad "the built app's chunks reached through import(): none found (${n_lazy:-no JSON}): the scan no longer reads the build's import()s, so the sweep checks nothing"; fi
  if [ "${n_targets:-0}" -gt 0 ] 2>/dev/null && [ $((${n_lazy:-0} * 10)) -ge $((n_targets * 9)) ] 2>/dev/null; then
    ok "  ... at least 90% of every import() target in its assets ($n_lazy of $n_targets)"
  else
    bad "  ... at least 90% of every import() target in its assets: $n_lazy of ${n_targets:-no count}: the walk has gone blind to part of the module graph (its static imports no longer read?), so the sweep skips chunks"
  fi
  later="$(jq -r '[.results[0].onDemand[] | select(test("/Board-") | not)][0] // empty' "$tmp/app.json" 2>/dev/null)"
  if [ -n "$later" ]; then
    ok "a chunk the built app's boot never evaluates: $later ($(jq -r '.lazyChunks | length' "$tmp/app.json") reached through import(), $(jq -r '.results[0].onDemand | length' "$tmp/app.json") on demand)"
    rm -rf "$tmp/mutated2"
    cp -R "$APP_BOOT_GATE_DIST" "$tmp/mutated2"
    printf '\nconst __gateTdz2 = () => __gateLate2(); __gateTdz2(); const __gateLate2 = () => 1;\n' >>"$tmp/mutated2$later"
    exits "the built app with an on-demand chunk that throws a TDZ as it evaluates fails (1)" 1 node "$gate" --dist "$tmp/mutated2" --json "$tmp/mutated2.json"
    cat "$tmp/out"
    says "  ... the chunk's error said" "$tmp/out" "chunk: $later: ReferenceError"
    says_not "  ... though the app drew" "$tmp/out" "no window.__pill"
  else
    echo "SKIP an on-demand chunk in the built app: every chunk import() reaches was evaluated as it booted"
  fi
fi

echo "$passed passed, $failed failed"
[ "$failed" = 0 ]
