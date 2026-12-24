// Tests for uber-guard.mjs: `node --test crates/node/src/integrations/uber-guard.test.mjs`.
//
// Each case runs a small ES module under `node --import uber-guard.mjs`
// that calls `spawnSync("security", ...)` exactly as @crafter/uber-cli
// does (a named ESM import), against a fake `security` on PATH that
// follows a plan, one line per call.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const GUARD = fileURLToPath(new URL('./uber-guard.mjs', import.meta.url));
const KEY = 'a'.repeat(64);

const FAKE_SECURITY = `#!/bin/sh
echo "$$ $*" >> "$FAKE_SECURITY_LOG"
mode=$(head -n 1 "$FAKE_SECURITY_PLAN" 2>/dev/null)
tail -n +2 "$FAKE_SECURITY_PLAN" > "$FAKE_SECURITY_PLAN.next" 2>/dev/null
mv "$FAKE_SECURITY_PLAN.next" "$FAKE_SECURITY_PLAN"
case "$mode" in
  hang) echo $$ > "$FAKE_SECURITY_PIDFILE"; exec sleep 30 ;;
  key) printf '%s\\n' "$FAKE_SECURITY_KEY"; exit 0 ;;
  empty) exit 0 ;;
  notfound) echo "security: The specified item could not be found in the keychain." >&2; exit 44 ;;
  fail) echo "security: boom" >&2; exit 51 ;;
  write) cat > /dev/null; exit 0 ;;
  *) exit 0 ;;
esac
`;

// What uber-cli's Keychain store does (dist/main.js, 0.1.0), and a script
// of steps over it; each step's outcome is printed as one JSON line.
const CLIENT = `
import { spawn, spawnSync } from 'node:child_process';
const service = process.env.SERVICE ?? 'uber-cli';
const keychain = {
  read(account) {
    const r = spawnSync('security', ['find-generic-password', '-s', service, '-a', account, '-w'], { encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() || null : { status: r.status };
  },
  write(account, key) {
    const r = spawnSync('security', ['-i'], { input: 'add-generic-password -U -s ' + service + ' -a ' + account + ' -w ' + key + '\\n', encoding: 'utf8' });
    return r.status === 0;
  },
  remove(account) {
    return spawnSync('security', ['delete-generic-password', '-s', service, '-a', account]).status === 0;
  },
};
const out = [];
for (const step of JSON.parse(process.env.STEPS)) {
  const started = Date.now();
  try {
    out.push({ step, ok: keychain[step](process.env.ACCOUNT ?? 'default/key', 'b'.repeat(64)), ms: Date.now() - started });
  } catch (err) {
    out.push({ step, error: String(err.message), name: err.name, ms: Date.now() - started });
  }
}
process.stdout.write(JSON.stringify(out));
`;

function scene(plan, steps, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'uber-guard-'));
  const bin = join(dir, 'bin');
  spawnSync('mkdir', ['-p', bin]);
  writeFileSync(join(bin, 'security'), FAKE_SECURITY);
  chmodSync(join(bin, 'security'), 0o755);
  writeFileSync(join(dir, 'plan'), plan.map((line) => `${line}\n`).join(''));
  writeFileSync(join(dir, 'client.mjs'), CLIENT);
  const run = spawnSync(process.execPath, ['--import', pathToFileURL(GUARD).href, join(dir, 'client.mjs')], {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      FAKE_SECURITY_LOG: join(dir, 'log'),
      FAKE_SECURITY_PLAN: join(dir, 'plan'),
      FAKE_SECURITY_PIDFILE: join(dir, 'pid'),
      FAKE_SECURITY_KEY: KEY,
      STEPS: JSON.stringify(steps),
      ...env,
    },
  });
  assert.equal(run.status, 0, `the client failed: ${run.stderr}`);
  const calls = existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').filter(Boolean) : [];
  return { results: JSON.parse(run.stdout), calls, dir };
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('a read the Keychain does not answer is killed with SIGKILL and fails closed', () => {
  const { results, dir } = scene(['hang'], ['read'], { UBER_KEYCHAIN_TIMEOUT_MS: '300' });
  assert.equal(results[0].name, 'KeychainGuardError');
  assert.match(results[0].error, /Keychain did not answer within 300 ms/);
  assert.ok(results[0].ms < 5000, `it waited ${results[0].ms} ms`);
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8').trim());
  assert.equal(alive(pid), false, 'the hung security helper was left running');
});

test('a key read once is kept for the process, and asked for again with the cache off', () => {
  const cached = scene(['key', 'key'], ['read', 'read']);
  assert.deepEqual(cached.results.map((r) => r.ok), [KEY, KEY]);
  assert.equal(cached.calls.length, 1);

  const uncached = scene(['key', 'key'], ['read', 'read'], { UBER_KEYCHAIN_GUARD_NO_CACHE: '1' });
  assert.deepEqual(uncached.results.map((r) => r.ok), [KEY, KEY]);
  assert.equal(uncached.calls.length, 2);
});

test('a write forgets the kept key, so the next read asks the Keychain', () => {
  const { results, calls } = scene(['key', 'write', 'key'], ['read', 'write', 'read']);
  assert.deepEqual(results.map((r) => r.ok), [KEY, true, KEY]);
  assert.equal(calls.length, 3);
  assert.match(calls[1], / -i$/);
});

test('before the first sign-in, "not found" passes through so a new key can be made', () => {
  const { results } = scene(['notfound', 'write', 'key'], ['read', 'write', 'read']);
  assert.deepEqual(results[0].ok, { status: 44 });
  assert.equal(results[1].ok, true);
  assert.equal(results[2].ok, KEY);
});

test('once a key was read, "not found" fails closed instead of reading as no key', () => {
  const { results } = scene(['key', 'notfound'], ['read', 'read'], { UBER_KEYCHAIN_GUARD_NO_CACHE: '1' });
  assert.equal(results[0].ok, KEY);
  assert.equal(results[1].name, 'KeychainGuardError');
  assert.match(results[1].error, /read earlier in this run and is now missing/);
});

test('after the CLI deletes its key (logout), "not found" passes through again', () => {
  const { results, calls } = scene(['key', 'write', 'notfound'], ['read', 'remove', 'read']);
  assert.equal(results[0].ok, KEY);
  assert.equal(results[1].ok, true);
  assert.deepEqual(results[2].ok, { status: 44 });
  assert.equal(calls.length, 3, 'the read after a delete came from the cache');
  assert.match(calls[1], /delete-generic-password/);
});

test('any other failure, or an empty key, fails closed', () => {
  const failed = scene(['fail'], ['read']);
  assert.match(failed.results[0].error, /Keychain read failed \(security exited 51\)/);
  const empty = scene(['empty'], ['read']);
  assert.match(empty.results[0].error, /returned an empty key/);
});

test('another Keychain service is left alone', () => {
  const { results, calls } = scene(['fail', 'key', 'key'], ['read', 'read', 'read'], { SERVICE: 'someone-else' });
  assert.deepEqual(results[0].ok, { status: 51 });
  assert.equal(results[1].ok, KEY);
  assert.equal(calls.length, 3, 'another service was cached');
});

test('a write the Keychain does not answer fails closed', () => {
  const { results } = scene(['hang'], ['write'], { UBER_KEYCHAIN_TIMEOUT_MS: '300' });
  assert.match(results[0].error, /Keychain did not answer within 300 ms/);
});

test('fetch is bounded by UBER_HTTP_TIMEOUT_MS', async () => {
  const server = createServer(() => {});
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  const dir = mkdtempSync(join(tmpdir(), 'uber-guard-fetch-'));
  writeFileSync(
    join(dir, 'fetch.mjs'),
    `const started = Date.now();
     try { await fetch('http://127.0.0.1:${port}/'); console.log(JSON.stringify({ ok: true })); }
     catch (err) { console.log(JSON.stringify({ name: err.name, ms: Date.now() - started })); }`,
  );
  const run = await spawnAsync(process.execPath, ['--import', pathToFileURL(GUARD).href, join(dir, 'fetch.mjs')], { UBER_HTTP_TIMEOUT_MS: '300' });
  server.closeAllConnections?.();
  server.close();
  const said = JSON.parse(run.trim());
  assert.equal(said.name, 'TimeoutError');
  assert.ok(said.ms < 5000, `fetch waited ${said.ms} ms`);
});

function spawnAsync(program, args, env) {
  return new Promise((done, fail) => {
    const child = spawn(program, args, { env: { ...process.env, ...env } });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.on('error', fail);
    child.on('close', () => done(out));
  });
}

test('fetch with the caller\'s own signal is still bounded, and the caller\'s earlier abort still wins', async () => {
  const server = createServer(() => {});
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  const dir = mkdtempSync(join(tmpdir(), 'uber-guard-signal-'));
  // uber-cli passes AbortSignal.timeout of its own on every request.
  writeFileSync(
    join(dir, 'signal.mjs'),
    `const url = 'http://127.0.0.1:${port}/';
     const tryFetch = async (signal) => {
       const started = Date.now();
       try { await fetch(url, { signal }); return { ok: true }; }
       catch (err) { return { name: err.name, ms: Date.now() - started }; }
     };
     const long = await tryFetch(AbortSignal.timeout(60000));
     const early = new AbortController();
     setTimeout(() => early.abort(), 50);
     const short = await tryFetch(early.signal);
     console.log(JSON.stringify({ long, short }));`,
  );
  const out = await spawnAsync(process.execPath, ['--import', pathToFileURL(GUARD).href, join(dir, 'signal.mjs')], { UBER_HTTP_TIMEOUT_MS: '300' });
  server.closeAllConnections?.();
  server.close();
  const said = JSON.parse(out.trim());
  assert.equal(said.long.name, 'TimeoutError', 'the guard bounded a request whose own signal was a minute');
  assert.ok(said.long.ms < 5000, `it waited ${said.long.ms} ms`);
  assert.equal(said.short.name, 'AbortError', "the caller's own abort came first and is what it sees");
  assert.ok(said.short.ms < 300, `the caller's abort took ${said.short.ms} ms`);
});
