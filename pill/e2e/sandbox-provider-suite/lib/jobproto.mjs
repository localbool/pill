// A heavy job the way pill-hub runs one in a sandbox (crates/hub/src/sandboxes.rs
// `JobRun`), driven straight against the plugin: the same shell lines,
// ported byte for byte, so a plugin that passes here passes under the hub.
//
//   1. create, then status until running;
//   2. the folder's gzipped tar sent as base64 in pieces of at most 4 MiB on
//      exec's stdin (`cat >> <file>`), its size and SHA-256 checked;
//   3. the command started on its own with setsid, output in files under
//      the state folder, unpacking the folder first;
//   4. short looks (exec) reading what it printed since the last, until it
//      wrote its exit code, or is gone without writing it;
//   5. end_line and destroy, however it ended.

import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { sleep } from "../../lib/proc.mjs";

export const PIECE_MOST = 4 * 1024 * 1024;
export const UNPACK_FAILED = 125;
export const STATE_DIR = "/tmp";

export const shQuote = (t) => `'${String(t).replace(/'/g, "'\\''")}'`;

export const uploadLine = () => 'mkdir -p "$(dirname "$1")" && cat >> "$1"';

function unpackFirst(dir, sent) {
  const s = shQuote(sent);
  const e = shQuote(`${dir}/unpack-said`);
  const m = shQuote(`${dir}/unpack-failed`);
  const quiet = shQuote("Ignoring unknown extended header keyword");
  return (
    `if [ -f ${s} ]; then _pill_tar_w=; tar --warning=no-unknown-keyword --version > /dev/null 2>&1 && _pill_tar_w=--warning=no-unknown-keyword; _pill_tar_ok=1; ` +
    `base64 -d < ${s} | tar $_pill_tar_w -xozf - 2> ${e} || _pill_tar_ok=; ` +
    `if [ -s ${e} ]; then if command -v grep > /dev/null 2>&1; then grep -v ${quiet} ${e} >&2; else cat ${e} >&2; fi; fi; rm -f ${e}; ` +
    `[ -n "$_pill_tar_ok" ] || { : > ${m}; echo 'sandbox: the folder could not be unpacked' >&2; exit ${UNPACK_FAILED}; }; unset _pill_tar_w _pill_tar_ok; rm -f ${s}; fi\n`
  );
}

export function startLine(dir, command, sent = null) {
  const script = `${sent ? unpackFirst(dir, sent) : ""}${command}\n`;
  const cmd = Buffer.from(script).toString("base64");
  return (
    `d=${shQuote(dir)}; rm -rf "$d" && mkdir -p "$d" || exit 1; ` +
    `printf %s ${shQuote(cmd)} | base64 -d > "$d/cmd" || exit 1; ` +
    `run='cd "$1" || exit 1; echo $$ > "$2/pid"; sh "$2/cmd" > "$2/out" 2> "$2/err" < /dev/null; echo $? > "$2/exit.tmp"; mv "$2/exit.tmp" "$2/exit"'; ` +
    `if command -v setsid > /dev/null 2>&1; then setsid sh -c "$run" pill-job "$(pwd)" "$d" > /dev/null 2>&1 < /dev/null & ` +
    `else nohup sh -c "$run" pill-job "$(pwd)" "$d" > /dev/null 2>&1 < /dev/null & fi; ` +
    `i=0; while [ ! -s "$d/pid" ] && [ $i -lt 100 ]; do if sleep 0.05 2>/dev/null; then i=$((i+1)); else sleep 1; i=$((i+20)); fi; done; ` +
    `[ -s "$d/pid" ] || { echo 'the command did not start' >&2; exit 1; }; ` +
    `echo '{"started":true}'`
  );
}

export function lookLine(dir, out, err, most) {
  return (
    `d=${shQuote(dir)}; [ -d "$d" ] || { echo '{"lost":true}'; exit 0; }; ` +
    `done=false; dead=false; x=; if [ -f "$d/exit" ]; then done=true; x=$(cat "$d/exit"); else ` +
    `p=$(cat "$d/pid" 2>/dev/null); if [ -n "$p" ] && { ! kill -0 "$p" 2>/dev/null || ` +
    `[ "$(sed 's/.*) //' /proc/"$p"/stat 2>/dev/null | cut -c1)" = Z ] || [ "$(ps -o stat= -p "$p" 2>/dev/null | cut -c1)" = Z ]; }; then ` +
    `if [ -f "$d/exit" ]; then done=true; x=$(cat "$d/exit"); else dead=true; fi; fi; fi; ` +
    `u=false; [ -f "$d/unpack-failed" ] && u=true; ` +
    `o=$(tail -c +${out + 1} "$d/out" 2>/dev/null | head -c ${most} | base64 | tr -d '\\n\\r'); ` +
    `e=$(tail -c +${err + 1} "$d/err" 2>/dev/null | head -c ${most} | base64 | tr -d '\\n\\r'); ` +
    `printf '{"done":%s,"dead":%s,"unpack_failed":%s,"exit":"%s","out":"%s","err":"%s"}\\n' "$done" "$dead" "$u" "$x" "$o" "$e"`
  );
}

export function endLine(dir) {
  return (
    `d=${shQuote(dir)}; p=$(cat "$d/pid" 2>/dev/null); ` +
    `if [ -n "$p" ]; then kill -TERM -"$p" 2>/dev/null || kill -TERM "$p" 2>/dev/null; sleep 1; kill -KILL -"$p" 2>/dev/null || kill -KILL "$p" 2>/dev/null; fi; ` +
    `rm -rf "$d" "$d.b64"; echo '{}'`
  );
}

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Bytes no compressor shrinks, deterministic by seed (SHA-256 in counter mode). */
export function noise(len, seed = 1) {
  const out = Buffer.alloc(len);
  for (let at = 0, i = 0; at < len; at += 32, i++) createHash("sha256").update(`pill-e2e-noise:${seed}:${i}`).digest().copy(out, at);
  return out;
}

/** A folder's gzipped tar, made with the system tar on the suite's machine. */
export function tarGz(folder) {
  const r = spawnSync("tar", ["-czf", "-", "-C", folder, "."], { maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`tar: ${String(r.stderr).slice(0, 300)}`);
  return r.stdout;
}

/** create, then status until running (as the hub: at most `withinMs`). Returns the id. */
export async function createRunning(plugin, args, { withinMs = 300_000 } = {}) {
  const made = await plugin.ok(["create", ...args]);
  if (typeof made.id !== "string" || !made.id || made.id.startsWith("-") || /[\n\r\0]/.test(made.id)) throw new Error(`create gave no usable id: ${JSON.stringify(made).slice(0, 200)}`);
  const end = Date.now() + withinMs;
  let state = made.state;
  while (state !== "running") {
    if (Date.now() > end) throw new Error(`sandbox ${made.id} never reached running (last: ${state})`);
    await sleep(state === "starting" ? 1000 : 2000);
    const s = await plugin.ok(["status", "--", made.id]);
    state = s.state;
    if (!["starting", "running"].includes(state)) throw new Error(`sandbox ${made.id} is ${state}, not starting or running`);
  }
  return { id: made.id, answer: made };
}

/** `exec -- <id> sh -c <script> pill [args]`: the hub's own argv for every job step ($0 is `pill`). */
export const shExec = (id, script, ...args) => ["exec", "--", id, "sh", "-c", script, "pill", ...args];

/** Sends an archive in base64 pieces of at most 4 MiB (3 MiB raw, as the hub); checks size and SHA-256 in the sandbox. */
export async function sendArchive(plugin, id, archive, sent) {
  const b64 = Buffer.from(archive.toString("base64"));
  let pieces = 0;
  for (let at = 0; at < b64.length; at += PIECE_MOST) {
    const piece = b64.subarray(at, at + PIECE_MOST);
    const r = await plugin.call(shExec(id, uploadLine(), sent), { stdin: piece, timeoutMs: 180_000 });
    if (r.code !== 0) throw new Error(`piece ${pieces + 1}: exit ${r.code}: ${(r.stderr || r.stdout).slice(-300)}`);
    pieces++;
  }
  const want = sha256(b64);
  const r = await plugin.call(shExec(id, `wc -c < ${shQuote(sent)} | tr -d ' '; (sha256sum ${shQuote(sent)} 2>/dev/null || shasum -a 256 ${shQuote(sent)}) | cut -d' ' -f1`), { timeoutMs: 120_000 });
  const [size, sum] = r.stdout.trim().split("\n").map((x) => x.trim());
  if (Number(size) !== b64.length) throw new Error(`the sandbox holds ${size} bytes of ${b64.length}`);
  if (sum !== want) throw new Error(`SHA-256 in the sandbox ${sum} is not ${want}`);
  return { pieces, bytes: b64.length, archiveBytes: archive.length, sha256: want };
}

/** The hub's look tolerance (sandboxes.rs): looks failing in a row before a job is given up, and for how long at the least. */
export const LOOKS_FAIL_MOST = 5;
export const LOOKS_FAIL_FOR_MS = 60_000;
export const READ_MOST = 1024 * 1024;
export const READ_LEAST = 16 * 1024;

/**
 * Runs a job: start (setsid), looks every `lookMs` until it exits, is lost,
 * or `timeoutMs` passes (then ended with end_line). A look that fails is
 * tolerated as the hub tolerates it (5 in a row and 60 s before the job is
 * given up, its read halved meanwhile); a look whose answer came back cut
 * halves the read for good, down to 16 KiB. Returns what it printed.
 */
export async function runJob(plugin, id, command, { job = randomBytes(5).toString("hex"), sent = null, stateDir = STATE_DIR, timeoutMs = 300_000, lookMs = 1000, most = READ_MOST, onLook = null } = {}) {
  const dir = `${stateDir}/pill-job-${job}`;
  const started = await plugin.call(shExec(id, startLine(dir, command, sent)), { timeoutMs: 60_000 });
  if (started.code !== 0 || !started.json?.started) throw new Error(`the job did not start: exit ${started.code}: ${(started.stderr || started.stdout).slice(-300)}`);
  let out = Buffer.alloc(0);
  let err = Buffer.alloc(0);
  let looks = 0;
  let failed = 0;
  let failingSince = null;
  let read = most;
  let tolerated = 0;
  const t0 = Date.now();
  const end = t0 + timeoutMs;
  const look = () => plugin.call(shExec(id, lookLine(dir, out.length, err.length, failed ? Math.max(READ_LEAST, read >> failed) : read)), { timeoutMs: 60_000 });
  for (;;) {
    if (Date.now() > end) {
      await plugin.call(shExec(id, endLine(dir)), { timeoutMs: 60_000 });
      return { timedOut: true, exit: null, out: out.toString("utf8"), err: err.toString("utf8"), looks, tolerated, ms: Date.now() - t0, dir };
    }
    await sleep(lookMs);
    const r = await look();
    looks++;
    if (r.code !== 0 || !r.json) {
      if (r.cut || (r.code === 0 && !r.json)) read = Math.max(READ_LEAST, read >> 1);
      failed++;
      tolerated++;
      failingSince ??= Date.now();
      if (failed >= LOOKS_FAIL_MOST && Date.now() - failingSince >= LOOKS_FAIL_FOR_MS) throw new Error(`looks failed ${failed} times in a row over ${Math.round((Date.now() - failingSince) / 1000)} s: exit ${r.code}: ${(r.stderr || r.stdout).slice(-300)}`);
      continue;
    }
    failed = 0;
    failingSince = null;
    const l = r.json;
    if (l.lost) throw new Error("the job's files are gone (lost)");
    out = Buffer.concat([out, Buffer.from(l.out ?? "", "base64")]);
    err = Buffer.concat([err, Buffer.from(l.err ?? "", "base64")]);
    onLook?.({ looks, out: out.toString("utf8"), err: err.toString("utf8"), done: l.done });
    if (l.done) {
      // What came after the exit was written: read once more, whole.
      const tail = await look();
      if (tail.json) {
        out = Buffer.concat([out, Buffer.from(tail.json.out ?? "", "base64")]);
        err = Buffer.concat([err, Buffer.from(tail.json.err ?? "", "base64")]);
      }
      await plugin.call(shExec(id, endLine(dir)), { timeoutMs: 60_000 });
      return { timedOut: false, exit: Number(l.exit), unpackFailed: !!l.unpack_failed, out: out.toString("utf8"), err: err.toString("utf8"), looks, tolerated, ms: Date.now() - t0, dir };
    }
    if (l.dead) {
      await plugin.call(shExec(id, endLine(dir)), { timeoutMs: 60_000 });
      return { timedOut: false, exit: null, dead: true, out: out.toString("utf8"), err: err.toString("utf8"), looks, tolerated, ms: Date.now() - t0, dir };
    }
  }
}
