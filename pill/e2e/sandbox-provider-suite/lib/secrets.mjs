// Secrets the run holds: the provider's credential (read from the one
// environment variable named by --credential-env, never from argv), every
// private endpoint URL key and header value a plugin answers with, and the
// account keys a mock sandbox carries. Values live in a closure: a stray
// JSON.stringify of the box shows none.
//
// `redact()` replaces each value, in any letter case, percent-encoded and
// base64 too, plus any `_token=` query value, with `[redacted]`. Every line
// the suite prints and every report it writes goes through it.
// `leaks()` says whether a text holds any of them.

export const REDACTED = "[redacted]";

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The shapes a secret may be printed in: as is, percent-encoded, JSON
 * `\\uXXXX`-escaped, and base64 (standard and url-safe) at each of the 3
 * byte alignments it can sit at inside a longer encoded value (as
 * `Basic base64("api:" + key)` holds it): the characters fully decided by
 * the secret's own bytes.
 */
export function variants(value) {
  const v = String(value);
  const out = new Set([v]);
  try {
    out.add(encodeURIComponent(v));
  } catch {}
  out.add([...v].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""));
  const bytes = Buffer.from(v);
  for (let k = 0; k < 3; k++) {
    const padded = Buffer.concat([Buffer.alloc(k), bytes]);
    const startChar = Math.ceil((8 * k) / 6);
    const endChar = Math.floor((8 * (k + bytes.length)) / 6);
    for (const enc of ["base64", "base64url"]) out.add(padded.toString(enc).slice(startChar, endChar));
  }
  // Derived forms shorter than this would match ordinary text.
  return [...out].filter((x) => x === v || x.length >= 6);
}

/** Secret values shorter than this are not taken (the hub hides values of 4 or more). */
export const MIN_SECRET_LEN = 4;

/** A plain literal (a number, a boolean, yes/no, on/off): never a key unless a secret name says so. */
const PLAIN_LITERAL = /^(\d+|true|false|null|yes|no|on|off)$/i;

/** A word literal (a boolean, null, yes/no, on/off): never a key, whatever names it. */
const WORD_LITERAL = /^(true|false|null|yes|no|on|off)$/i;

/** A name that says its value is a secret (`token`, `key`, `secret`, `auth`, …), as a word of it. */
const SECRET_NAME = /(^|_|-)(token|key|secret|auth|authorization|sig|signature|pass|password|pwd|jwt|session|credential|code)($|_|-)/i;

/**
 * Whether an endpoint header's value is a secret. A word literal (`true`, `off`, …) never is, whatever names
 * it (an `X-Auth-Required: true`): taken as a secret it would "leak" from every JSON boolean in the report.
 * Otherwise always, when its name says so (`X-Preview-Token`, digits and all); else unless it is a plain
 * literal (Daytona's `X-Daytona-Skip-Preview-Warning: true`, an `X-Retry: 3`).
 */
export function secretHeader(name, value) {
  const v = String(value ?? "");
  if (WORD_LITERAL.test(v)) return false;
  if (SECRET_NAME.test(String(name))) return true;
  return !PLAIN_LITERAL.test(v);
}

/** Whether a URL query parameter holds a secret: by its name, or by a long opaque value. */
export function secretParam(name, value) {
  const v = String(value ?? "");
  if (SECRET_NAME.test(String(name)) || /^_token$/i.test(String(name))) return v.length >= MIN_SECRET_LEN;
  return v.length >= 12 && !PLAIN_LITERAL.test(v);
}

export function createSecretBox() {
  // value -> given: a secret the run hands a plugin (its credential, a device token) is
  // "given" and must never come back; an endpoint's key is the plugin's own answer, legit
  // on its stdout, and only redacted.
  const values = new Map();
  let all = [];
  let given = [];
  const compile = (list) =>
    list
      .flatMap(variants)
      .sort((a, b) => b.length - a.length)
      .map((v) => new RegExp(escapeRe(v), "gi"));
  const rebuild = () => {
    all = compile([...values.keys()]);
    given = compile([...values].filter(([, g]) => g).map(([v]) => v));
  };
  const test = (res, text) => {
    if (!text) return false;
    const t = String(text);
    return res.some((re) => {
      re.lastIndex = 0;
      return re.test(t);
    });
  };
  const box = {
    /** Holds a value; returns whether it was taken (too-short values are refused). */
    add(value, { given: isGiven = true } = {}) {
      if (value === undefined || value === null) return false;
      const v = String(value);
      if (v.length < MIN_SECRET_LEN) return false;
      if (!values.has(v) || (isGiven && !values.get(v))) {
        values.set(v, isGiven || !!values.get(v));
        rebuild();
      }
      return true;
    },
    /** Every secret in a private endpoint answer: the URL's query values and each header value (redacted, not "given"). */
    addEndpoint(answer) {
      if (!answer || typeof answer !== "object") return;
      try {
        const u = new URL(String(answer.url ?? ""));
        // A URL's query keys only what looks like a key: a secret-like name, or a long value that is no plain
        // number or boolean (never `port=8080` or `public=false`, which would redact ordinary words everywhere).
        for (const [k, v] of u.searchParams) if (secretParam(k, v)) box.add(v, { given: false });
        if (u.password) box.add(u.password, { given: false });
      } catch {}
      for (const [k, v] of Object.entries(answer.headers ?? {})) if (secretHeader(k, v)) box.add(v, { given: false });
    },
    get size() {
      return values.size;
    },
    redact(text) {
      if (text === undefined || text === null) return text;
      let t = String(text);
      for (const re of all) t = t.replace(re, REDACTED);
      return t.replace(/([?&]_token=)[^&#\s"']+/gi, `$1${REDACTED}`).replace(/(_token%3D)[^&#\s"'%]+/gi, `$1${REDACTED}`);
    },
    /** Whether a text holds a secret the run gave (the credential): a plugin printing one back leaks it. */
    leaks(text) {
      return test(given, text);
    },
    /** Whether a text holds any secret at all, endpoint keys included (stderr, reports, logs). */
    leaksAny(text) {
      return test(all, text);
    },
    /** A deep copy of `value` with every string redacted (for reports). */
    redactDeep(value) {
      if (typeof value === "string") return box.redact(value);
      if (Array.isArray(value)) return value.map((v) => box.redactDeep(v));
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, box.redactDeep(v)]));
      return value;
    },
    toJSON() {
      return { secrets: values.size };
    },
  };
  return box;
}

/**
 * Every write to process.stdout and process.stderr goes through `box.redact`
 * from now on. Returns a function that puts the writers back.
 */
export function redactProcessOutput(box) {
  const wrap = (stream) => {
    const orig = stream.write.bind(stream);
    stream.write = (chunk, enc, cb) => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      return orig(box.redact(text), typeof enc === "string" ? enc : undefined, typeof enc === "function" ? enc : cb);
    };
    return () => {
      stream.write = orig;
    };
  };
  const a = wrap(process.stdout);
  const b = wrap(process.stderr);
  return () => {
    a();
    b();
  };
}

/** Whether a name is one an environment variable can have (what --credential-env takes). */
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/**
 * Reads the credential from the variable named; never from argv. Returns
 * `{ name, present, value() }`: `value` is a closure, so the result can be
 * logged without the secret.
 */
export function readCredential(name, env = process.env) {
  if (!name) return { name: null, present: false, value: () => null };
  if (!ENV_NAME.test(name)) throw new Error("--credential-env takes the NAME of an environment variable (letters, digits, _), never the secret itself");
  const v = env[name];
  return { name, present: typeof v === "string" && v.length > 0, value: () => (typeof v === "string" && v.length ? v : null), toJSON: () => ({ name, present: !!v }) };
}
