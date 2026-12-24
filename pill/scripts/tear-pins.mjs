#!/usr/bin/env node
// Replays every pinned bug in a package's tear.pins.json against the fixed code (anomalyco/tear, wiki
// engineering/tear-testing): each pin's token, given to `tear test --fixed --replay`, must pass, and with --twice
// (on by default) pass twice with no divergence, so a bug a model once found stays fixed and its trial stays
// deterministic. Zero dependencies; runs where tear-run.sh does (a Mac, boat.dev, CI).
//
//   node pill/scripts/tear-pins.mjs                       # ./tear.pins.json
//   node pill/scripts/tear-pins.mjs --pins pill/client/app/tear.pins.json
//   npm --prefix pill/client/app run test:tear:pins
//
// Options:
//   --pins <path>      the pins file (default: ./tear.pins.json, from the working directory)
//   --tear-run <path>  the tear-run.sh to run (default: tear-run.sh beside this script)
//   --no-twice         replay each pin once (no divergence check)
//   --allow-empty      a file with no pins passes (default: no pins is an error)
//   --dry-run          check the file and print each command, run nothing
//   --help             this text
//
// The file, checked before anything runs (any fault: exit 2, nothing run):
//   { "version": 1, "pins": [ { "id": "...", "file": "test/x.tear.ts", "token": "tpbt1_...", "test": "..." } ] }
// `id` a non-empty string, unique; `file` a relative path inside the pins file's folder (no absolute path, no `..`)
// that exists and, symlinks resolved, stays inside it; `token` matching /^tpbt[12]_[A-Za-z0-9_-]+$/; `test` (optional) a non-empty string. Other keys
// (`kind`, `title`, `runner`, `outDir`) are tear's and are left alone.
//
// Each pin runs `bash <tear-run.sh> test <file> --fixed [--test <test>] --replay <token> [--twice]` in the pins
// file's folder. Exit: 0 every pin passed, 1 any pin failed, 2 a usage or pins-file fault.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HELP = `usage: tear-pins.mjs [--pins <path>] [--tear-run <path>] [--no-twice] [--allow-empty] [--dry-run] [--help]

Replays every pin in tear.pins.json with \`tear test --fixed --replay <token> [--twice]\`.
Exit 0: every pin passed. 1: a pin failed. 2: a usage or pins-file fault (nothing run).
`;

const TOKEN = /^tpbt[12]_[A-Za-z0-9_-]+$/;
const here = path.dirname(fileURLToPath(import.meta.url));

/** A usage or pins-file fault: said on stderr, exit 2, nothing run. */
function fault(msg) {
  process.stderr.write(`tear-pins: ${msg}\n`);
  process.exit(2);
}

function parseArgs(argv) {
  const o = { pins: "tear.pins.json", tearRun: path.join(here, "tear-run.sh"), twice: true, allowEmpty: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v === "") fault(`${a} needs a value\n${HELP}`);
      return v;
    };
    switch (a) {
      case "--pins":
        o.pins = value();
        break;
      case "--tear-run":
        o.tearRun = value();
        break;
      case "--no-twice":
        o.twice = false;
        break;
      case "--allow-empty":
        o.allowEmpty = true;
        break;
      case "--dry-run":
        o.dryRun = true;
        break;
      case "-h":
      case "--help":
        process.stdout.write(HELP);
        process.exit(0);
        break;
      default:
        fault(`unknown argument ${JSON.stringify(a)}\n${HELP}`);
    }
  }
  return o;
}

const isText = (v) => typeof v === "string" && v.trim() !== "";

/** The pins, checked: every fault found is said, then exit 2. */
function readPins(pinsPath, allowEmpty) {
  let raw;
  try {
    raw = readFileSync(pinsPath, "utf8");
  } catch (e) {
    fault(`cannot read ${pinsPath}: ${e.code ?? e.message}`);
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch (e) {
    fault(`${pinsPath} is not JSON: ${e.message}`);
  }
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) fault(`${pinsPath}: not an object`);
  if (doc.version !== 1) fault(`${pinsPath}: version ${JSON.stringify(doc.version)}, not 1`);
  if (!Array.isArray(doc.pins)) fault(`${pinsPath}: "pins" is not an array`);
  if (doc.pins.length === 0 && !allowEmpty) fault(`${pinsPath}: no pins (pass --allow-empty if that is expected)`);

  const dir = path.dirname(path.resolve(pinsPath));
  const errors = [];
  const ids = new Set();
  doc.pins.forEach((pin, i) => {
    const at = `pins[${i}]`;
    if (pin === null || typeof pin !== "object" || Array.isArray(pin)) return errors.push(`${at}: not an object`);
    const name = isText(pin.id) ? `${at} (${pin.id})` : at;
    if (!isText(pin.id)) errors.push(`${at}: "id" must be a non-empty string`);
    else if (ids.has(pin.id)) errors.push(`${name}: "id" used twice`);
    else ids.add(pin.id);
    if (!isText(pin.file)) errors.push(`${name}: "file" must be a non-empty string`);
    else if (path.isAbsolute(pin.file) || path.win32.isAbsolute(pin.file)) errors.push(`${name}: "file" ${JSON.stringify(pin.file)} is absolute; give it relative to ${dir}`);
    else if (pin.file.split(/[\\/]/).includes("..")) errors.push(`${name}: "file" ${JSON.stringify(pin.file)} climbs out with ..`);
    else {
      const rel = path.relative(dir, path.resolve(dir, pin.file));
      if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) errors.push(`${name}: "file" ${JSON.stringify(pin.file)} is not inside ${dir}`);
      else if (!existsSync(path.join(dir, rel))) errors.push(`${name}: "file" ${JSON.stringify(pin.file)} does not exist in ${dir}`);
      else {
        // Lexically inside is not enough: a symlink in the folder may point out of it. Both sides resolved.
        const real = path.relative(realpathSync(dir), realpathSync(path.join(dir, rel)));
        if (real === "" || real.startsWith("..") || path.isAbsolute(real)) errors.push(`${name}: "file" ${JSON.stringify(pin.file)} resolves (through a symlink) outside ${dir}`);
      }
    }
    if (typeof pin.token !== "string" || !TOKEN.test(pin.token)) errors.push(`${name}: "token" must match ${TOKEN}`);
    if ("test" in pin && !isText(pin.test)) errors.push(`${name}: "test", when given, must be a non-empty string`);
  });
  if (errors.length) fault(`${pinsPath}:\n  ${errors.join("\n  ")}`);
  return { dir, pins: doc.pins };
}

/** A word as a POSIX shell would need it quoted, for the printed command. */
const sh = (w) => (/^[A-Za-z0-9_./:=@%+-]+$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`);

function main() {
  const o = parseArgs(process.argv.slice(2));
  const { dir, pins } = readPins(o.pins, o.allowEmpty);
  const tearRun = path.resolve(o.tearRun);
  if (!o.dryRun && !existsSync(tearRun)) fault(`no tear-run script at ${tearRun}`);

  if (pins.length === 0) {
    process.stdout.write(`tear-pins: no pins in ${o.pins}; nothing to do\n`);
    return 0;
  }

  const results = [];
  for (const pin of pins) {
    const args = [tearRun, "test", pin.file, "--fixed", ...(pin.test ? ["--test", pin.test] : []), "--replay", pin.token, ...(o.twice ? ["--twice"] : [])];
    const line = `(cd ${sh(dir)} && bash ${args.map(sh).join(" ")})`;
    if (o.dryRun) {
      process.stdout.write(`${line}\n`);
      continue;
    }
    process.stdout.write(`\n=== tear-pins: ${pin.id} ===\n${line}\n`);
    const started = Date.now();
    const r = spawnSync("bash", args, { cwd: dir, stdio: "inherit" });
    const code = r.error ? `error: ${r.error.message}` : r.signal ? `signal ${r.signal}` : r.status;
    results.push({ pin, ok: code === 0, code, secs: ((Date.now() - started) / 1000).toFixed(1) });
  }
  if (o.dryRun) {
    process.stdout.write(`tear-pins: ${pins.length} pin(s) checked; dry run, nothing run\n`);
    return 0;
  }

  const width = Math.max(...pins.map((p) => p.id.length));
  process.stdout.write(`\n=== tear-pins summary (${o.twice ? "--twice" : "once"}) ===\n`);
  for (const r of results) {
    const how = r.ok ? "" : `  (exit ${r.code})`;
    process.stdout.write(`${r.ok ? "PASS" : "FAIL"}  ${r.pin.id.padEnd(width)}  ${r.pin.file}${r.pin.test ? `#${r.pin.test}` : ""}  ${r.pin.token}  ${r.secs}s${how}\n`);
  }
  const failed = results.filter((r) => !r.ok).length;
  process.stdout.write(`tear-pins: ${results.length - failed} passed, ${failed} failed\n`);
  return failed ? 1 : 0;
}

process.exitCode = main();
