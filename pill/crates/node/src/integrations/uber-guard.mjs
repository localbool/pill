// Uber's Keychain guard: loaded with `node --import` ahead of
// @crafter/uber-cli on macOS, never by the CLI's own choice.
//
// uber-cli keeps its session key in the login Keychain and reads it with
// `security find-generic-password -w`. A read that fails for any reason
// (a slow `securityd`, a locked Keychain, a killed helper) comes back to
// it as "no key": it then makes a new key, overwrites the Keychain item
// and can no longer decrypt the session it saved. This module stops that:
//
// - Every Keychain call the CLI makes through `security` is bounded: past
//   UBER_KEYCHAIN_TIMEOUT_MS (5000 by default) the helper is killed with
//   SIGKILL and the call throws "Keychain did not answer".
// - A read that times out, is ended by a signal, or fails other than with
//   "not found" (exit 44) throws "Keychain read failed" instead of
//   returning nothing.
// - "Not found" passes through only while no key was read in this
//   process: before the first sign-in it is how a new key is made. Once a
//   key was read, "not found" throws, unless the CLI itself deleted it.
// - A key read once is kept in memory for the rest of the process
//   (UBER_KEYCHAIN_GUARD_NO_CACHE=1 turns this off); a write (`security
//   -i`) or a delete forgets it.
// - `fetch` is bounded by UBER_HTTP_TIMEOUT_MS (15000 by default), so a
//   hung Uber request fails fast.
//
// It changes nothing else: other programs, other Keychain services and
// other `security` verbs run as they would.

import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const SERVICE = 'uber-cli';
const NOT_FOUND = 44;

function positiveInt(name, fallback) {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function enabled(name) {
  return ['1', 'true', 'yes', 'on'].includes(String(process.env[name] ?? '').trim().toLowerCase());
}

const KEYCHAIN_TIMEOUT_MS = positiveInt('UBER_KEYCHAIN_TIMEOUT_MS', 5000);
const HTTP_TIMEOUT_MS = positiveInt('UBER_HTTP_TIMEOUT_MS', 15000);
const NO_CACHE = enabled('UBER_KEYCHAIN_GUARD_NO_CACHE');

export class KeychainGuardError extends Error {
  constructor(message) {
    super(message);
    this.name = 'KeychainGuardError';
  }
}

const original = childProcess.spawnSync;
// Keys read in this process, by account.
const cache = new Map();
// Accounts whose key was read in this process and not deleted since.
const readOnce = new Set();

function isSecurity(command) {
  return command === 'security' || command === '/usr/bin/security';
}

function flagValue(args, name) {
  const at = args.indexOf(name);
  return at >= 0 && at + 1 < args.length ? String(args[at + 1]) : undefined;
}

function bounded(options) {
  return { ...(options ?? {}), timeout: KEYCHAIN_TIMEOUT_MS, killSignal: 'SIGKILL' };
}

function didNotAnswer(result) {
  return result.error?.code === 'ETIMEDOUT' || (result.signal != null && result.status == null);
}

function asOutput(text, options) {
  const encoding = typeof options === 'string' ? options : options?.encoding;
  return encoding && encoding !== 'buffer' ? text : Buffer.from(text);
}

function cachedResult(text, options) {
  const stdout = asOutput(text, options);
  const stderr = asOutput('', options);
  return { pid: 0, output: [null, stdout, stderr], stdout, stderr, status: 0, signal: null };
}

function readKey(self, command, args, options) {
  const account = flagValue(args, '-a') ?? '';
  if (!NO_CACHE && cache.has(account)) {
    return cachedResult(cache.get(account), options);
  }
  const result = original.call(self, command, args, bounded(options));
  if (didNotAnswer(result)) {
    throw new KeychainGuardError(`Keychain did not answer within ${KEYCHAIN_TIMEOUT_MS} ms: Uber's session key was not read, and nothing was changed`);
  }
  if (result.error) {
    throw new KeychainGuardError(`Keychain read failed: ${result.error.message}`);
  }
  if (result.status === 0) {
    const text = String(result.stdout ?? '');
    if (text.trim() === '') {
      throw new KeychainGuardError('Keychain read failed: the Keychain returned an empty key');
    }
    readOnce.add(account);
    if (!NO_CACHE) {
      cache.set(account, text);
    }
    return result;
  }
  if (result.status === NOT_FOUND) {
    if (readOnce.has(account)) {
      throw new KeychainGuardError("Keychain read failed: Uber's session key was read earlier in this run and is now missing");
    }
    return result;
  }
  throw new KeychainGuardError(`Keychain read failed (security exited ${result.status ?? 'without a status'})`);
}

function changeKeys(self, command, args, options, forget) {
  forget();
  const result = original.call(self, command, args, bounded(options));
  if (didNotAnswer(result)) {
    throw new KeychainGuardError(`Keychain did not answer within ${KEYCHAIN_TIMEOUT_MS} ms: Uber's session key may not have been changed`);
  }
  return result;
}

function guardedSpawnSync(command, args, options) {
  if (!isSecurity(command) || !Array.isArray(args)) {
    return original.apply(this, arguments);
  }
  const verb = String(args[0] ?? '');
  if (verb === 'find-generic-password' && args.includes('-w') && flagValue(args, '-s') === SERVICE) {
    return readKey(this, command, args, options);
  }
  if (verb === '-i') {
    // A batch on stdin (`add-generic-password -U ...`): any key may change.
    return changeKeys(this, command, args, options, () => cache.clear());
  }
  if (verb === 'delete-generic-password' && flagValue(args, '-s') === SERVICE) {
    const account = flagValue(args, '-a') ?? '';
    return changeKeys(this, command, args, options, () => {
      cache.delete(account);
      readOnce.delete(account);
    });
  }
  return original.apply(this, arguments);
}

childProcess.spawnSync = guardedSpawnSync;
// `import { spawnSync } from "node:child_process"` in the CLI reads the
// patched function only once the ESM bindings are synced.
syncBuiltinESMExports();

if (typeof globalThis.fetch === 'function') {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = function boundedFetch(input, init) {
    const timeout = AbortSignal.timeout(HTTP_TIMEOUT_MS);
    const own = init?.signal ?? (typeof Request === 'function' && input instanceof Request ? input.signal : undefined);
    const signal = own && typeof AbortSignal.any === 'function' ? AbortSignal.any([own, timeout]) : own ?? timeout;
    return originalFetch.call(this, input, { ...(init ?? {}), signal });
  };
}
