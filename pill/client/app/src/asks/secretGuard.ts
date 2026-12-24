// What looks like a secret (Secret ask, "Answer in words and its guard"): one rule for the guard in a secret part's
// answer bar and for the thread's composer while a secret ask is open there. A guess by shape, never a block: the guard
// it raises always leaves "Send as words". It lets through what a member writes about a secret without writing one: a
// saved secret's name (`npm-publish-token`), an environment name, a branch's name, a file's path, an address, a short
// hash and one of Pill's own ids. Known and accepted: a full commit hash and a path in mixed case with a digit are held;
// a short password and a seed of 16 characters pass (Open point 12).

/** Shapes that are a secret wherever they stand in the words. */
const SHAPE: readonly RegExp[] = [
  /-----BEGIN [A-Z ]+-----/, // a key file's first line
  /\bA[KS]IA[A-Z0-9]{16}\b/, // an AWS access key
  /\bAIza[A-Za-z0-9_-]{30,}/, // a Google API key
  /\bya29\.[A-Za-z0-9_-]{12,}/, // a Google OAuth token
  /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{8,}/, // a JWT
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, // a UUID
];

/**
 * A service's own start, then what reads as random: 12 or more of `A-Za-z0-9_-` with a digit or a capital among them,
 * which a name made of words lacks (`npm-publish-token` passes).
 */
const START = /\b(?:gh[pousr]|github_pat|sk|pk|rk|xox[abps]|glpat|gldt|npm)[_-]([A-Za-z0-9_-]{12,})/g;

/** One of Pill's own ids (`thr_…`, `ask_…`: three small letters, `_`, 26 of a ULID): never a secret. */
const OWN_ID = /^[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}$/;

/** 24 or more with a capital, a small letter and a digit. */
const mixed = (w: string): boolean => w.length >= 24 && /[a-z]/.test(w) && /[A-Z]/.test(w) && /\d/.test(w);

/** 32 or more hex digits in a row, a letter and a digit among them. */
const hex = (w: string): boolean => (w.match(/[0-9a-fA-F]{32,}/g) ?? []).some((x) => /[a-f]/i.test(x) && /\d/.test(x));

/** Letters and digits in one case alone (a seed, a token in base 36), random when the two change places four times or more. */
const oneCase = (w: string): boolean => /^(?:[a-z0-9]{24,}|[A-Z0-9]{24,})$/.test(w) && (w.match(/\d(?=\D)|\D(?=\d)/g) ?? []).length >= 4;

/** Whether words look like they hold a secret. */
export function looksSecret(s: unknown): boolean {
  const t = typeof s === "string" ? s : s === null || s === undefined ? "" : String(s);
  if (!t) return false;
  if (SHAPE.some((re) => re.test(t))) return true;
  for (const m of t.matchAll(START)) if (/[A-Z0-9]/.test(m[1] ?? "")) return true;
  // A run is what stands between spaces; a piece of it is what a secret is written in. An address is passed over.
  return t
    .split(/\s+/)
    .some((run) => !/^https?:/i.test(run) && run.split(/[^A-Za-z0-9+/=_-]+/).some((w) => !OWN_ID.test(w) && (mixed(w) || hex(w) || oneCase(w))));
}
