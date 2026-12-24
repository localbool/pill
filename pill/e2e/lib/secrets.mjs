// E2E fixture slots: the test accounts Lane 2 signs into its isolated homes.
// A slot is read from the environment or the macOS Keychain and handed
// straight to the process that needs it (on standard input, never a command
// line). A value is never printed, logged or written into a report: the
// report says only which slots were found.
//
// Slots for a harness `<id>` (upper-cased, `.` and `-` as `_`), e.g. CLAUDE_CODE:
//   PILL_E2E_<ID>_CREDENTIAL      an API key or OAuth token for its account
//   PILL_E2E_<ID>_CREDENTIAL_2    a second account (Antigravity 429 failover)
//   PILL_E2E_<ID>_AUTH_FILE       a file to copy into its isolated home (e.g. an auth.json)
// or the Keychain: service `pill-e2e/<id>`, accounts `credential`, `credential-2`.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { platform } from "node:os";

export const slotPrefix = (harness) => `PILL_E2E_${harness.toUpperCase().replace(/[.-]/g, "_")}`;

function keychain(service, account) {
  if (platform() !== "darwin") return null;
  const r = spawnSync("security", ["find-generic-password", "-s", service, "-a", account, "-w"], { encoding: "utf8", timeout: 10_000 });
  if (r.status !== 0) return null;
  const v = String(r.stdout).replace(/\n$/, "");
  return v || null;
}

/**
 * The slots found for a harness. `values` is a closure, so a stray
 * JSON.stringify of the result shows no secret.
 */
export function fixtureSlots(harness, env = process.env, { useKeychain = env.PILL_E2E_KEYCHAIN !== "0" } = {}) {
  const p = slotPrefix(harness);
  const from = {};
  const get = {};
  const take = (name, envName, kcAccount) => {
    if (env[envName]) {
      from[name] = "env";
      const v = env[envName];
      get[name] = () => v;
    } else if (useKeychain && kcAccount) {
      const v = keychain(`pill-e2e/${harness}`, kcAccount);
      if (v) {
        from[name] = "keychain";
        get[name] = () => v;
      }
    }
  };
  take("credential", `${p}_CREDENTIAL`, "credential");
  take("credential2", `${p}_CREDENTIAL_2`, "credential-2");
  if (env[`${p}_AUTH_FILE`] && existsSync(env[`${p}_AUTH_FILE`])) {
    from.authFile = "env";
    const f = env[`${p}_AUTH_FILE`];
    get.authFile = () => f;
  }
  return {
    harness,
    found: Object.keys(from),
    from,
    accounts: (from.credential ? 1 : 0) + (from.credential2 ? 1 : 0),
    value: (name) => (get[name] ? get[name]() : null),
    toJSON() {
      return { harness, found: Object.keys(from), from };
    },
  };
}

/** Takes every known secret value out of a text before it goes anywhere. */
export function redact(text, slots = []) {
  let t = String(text ?? "");
  for (const s of slots) {
    for (const name of ["credential", "credential2"]) {
      const v = s.value(name);
      if (v && v.length >= 6) t = t.split(v).join("[redacted]");
    }
  }
  return t
    .replace(/(sk-[A-Za-z0-9_-]{8})[A-Za-z0-9_-]+/g, "$1…")
    .replace(/(ya29\.)[A-Za-z0-9._-]+/g, "$1…")
    .replace(/AIza[0-9A-Za-z_-]{35}/g, "AIza…")
    .replace(/\b(gh[pousr]_)[A-Za-z0-9_]{20,}/g, "$1…")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "eyJ…[jwt]")
    .replace(/\b1\/\/[A-Za-z0-9_-]{20,}/g, "1//…");
}
