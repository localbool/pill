// How a setup sheet ends (SetupSheet.tsx), kept apart from the sheet so it is driven in a test with no page: whether
// closing it (Cancel, ×) or taking it down with its screen hands on what it made (`onDone`) or calls it off and takes
// back what it made (`callOff`, then `rollBack`), and the owner's "Other machines and sandboxes" off, the first thing
// written once a sign-in answers (`saveOthers`).
//
// Finished means every write after the sign-in has answered (the off, the account's name, the project's access): closed
// before the last, it takes back what it made, never leaving a connection behind that nobody was told of (#61423).
//
// An off still on its way, or one that did not save, leaves the sheet not finished (P2-B, Review 2 #27571; Review 2b
// #28351): Cancel, or the screen going away, then takes back the connection and profile it made, never leaving them
// open to other machines by default. Try again finishes it once the write holds. A try stopped with the sheet left open
// ("Stop waiting", "Back") is the same: its late answer never finishes the sheet (#54904).

/** A write's answer, as the hub's: done, or refused with its reason. */

import "../../i18n/catalogs/en/settingsInline";
import { t } from "../../i18n/t";
export type Wrote = { ok: true } | { ok: false; reason: string };

/** Where a sheet stands at its end: closed (by any way), and finished (its sign-in answered and every write held). */
export interface SheetEnd<M> {
  readonly closed: boolean;
  readonly finished: boolean;
  /** The sign-in answered and its last write did too. Nothing once closed: what was called off stays so. */
  finishing(): void;
  /** The sheet went back to a stage before its last (a stop, a new try): what is made from here on is taken back again. */
  reopen(): void;
  /** Cancel or ×: finished, what it made is handed on; else it is called off. False where it was closed already. */
  close(made: M | null): boolean;
  /** The screen that drew it went away while it was open: as `close`. False where it was closed already. */
  cleanup(made: M | null): boolean;
  /** Done from inside (its last step, or a sign-in again): closed, with nothing more to hand on. */
  done(): void;
}

/** A sheet's end: `onDone` hands on what it made, `callOff` ends what it began and takes back what it made. */
export function sheetEnd<M>(deps: { onDone: (made: M) => void; callOff: () => void }): SheetEnd<M> {
  let closed = false;
  let finished = false;
  const end = (made: M | null): boolean => {
    if (closed) return false;
    if (finished && made) deps.onDone(made);
    if (!finished) deps.callOff();
    closed = true;
    return true;
  };
  return {
    get closed() {
      return closed;
    },
    get finished() {
      return finished;
    },
    finishing: () => {
      if (!closed) finished = true;
    },
    reopen: () => {
      if (!closed) finished = false;
    },
    close: end,
    cleanup: end,
    done: () => void (closed = true),
  };
}

/**
 * The owner's word on other machines, written where it was offered and flipped from what the connection holds: left
 * as it was, nothing is written (a new connection is open to other machines by default).
 */
export async function saveOthers(o: {
  connection: string | undefined;
  offered: boolean;
  pick: boolean | null;
  /** What the connection holds now: on unless it says false. */
  now: boolean;
  update: (a: { connection: string; proxy_allowed: boolean }) => Promise<{ ok: boolean; reason?: string }>;
}): Promise<Wrote> {
  if (!o.connection || !o.offered || o.pick === null || o.pick === o.now) return { ok: true };
  const w = await o.update({ connection: o.connection, proxy_allowed: o.pick });
  return w.ok ? { ok: true } : { ok: false, reason: w.reason ?? "" };
}

/** Takes back what a sheet made: its profile, then its connection where no other profile is on it. */
export async function rollBack(o: { profile: string; connection: string; others: () => boolean; removeProfile: (profile: string) => Promise<unknown>; disconnect: (connection: string) => Promise<unknown> }): Promise<void> {
  if (o.profile) await o.removeProfile(o.profile);
  if (o.connection && !o.others()) await o.disconnect(o.connection);
}

/**
 * What a failed first check says where its reason is not plain words (a 401's JSON, a docs link): after a login that
 * finished, never the login's own refusal ("GitHub turned the request down.") the vendor never gave (#45188); else the
 * flow's failure sentence, `fail`, as before.
 */
export function testFailWords(o: { step?: "login" | "probe"; name: string; fail: string }): string {
  return o.step === "login" ? checkFailedAfterSignIn(o.name) : o.fail;
}

/** A sign-in that finished, then its first check failed: said as such, by any way it signed in (a device code, the hub's). */
export const checkFailedAfterSignIn = (name: string): string => t("settingsInline.setupEnd.signedButSCheckDid", { name });

// ------------------------------------------------------------------ a check that never reached its server

/** The hub's or a machine's own refusal: the check never ran, so it says nothing of the server. */
const PILL_AWAY = /\bno answer from the hub\b|\bdid not reach the hub\b|\breach (?:the|your) hub\b|\bthe machine\b.{0,80}\bis away\b|\bits machine\b/i;
/** Google's answer where an API is off in the project: said as what to do (`apiOff`, failureCopy.ts). */
const API_IS_OFF = /has not been used in project/i;
/** Microsoft's word that the sign-in was taken and only what is behind it failed: "unauthenticated but …" is not it. */
const TAKEN_NOT_CONNECTED = /(?<![\w-])authenticated but not connected/i;
/** What a number beside "error" may be of, so it is no status: `batch 401 error`, `line 401: error`. */
const NUMBERED = "batch|block|chunk|column|entry|index|item|line|offset|page|part|port|record|row|shard|step";
/** The server answered, and refused who asked: never said as unreachable, whatever else stands beside it. */
const AUTH_REFUSED = new RegExp(
  [
    // `HTTP 401`, `HTTP/1.1 403`, `status_code=401`, `"code": 401`, `error 403`; `401 error`, `(401) error`, `403 status`,
    // never a port's or a count's (`host:401 error`, `batch 401 error`): as the hub reads them (`answered`, health.rs).
    String.raw`(?:http(?:\/\d(?:\.\d)?)?|status(?:[ _]?code)?|code|error)["']?\s*[:=(]?\s*["']?40[13]\b`,
    String.raw`(?<![\w:#-]|\b(?:${NUMBERED})[ #"'(]*)40[13]["']?[\s:)-]{1,3}(?:http(?!:\/\/)|status|(?:client )?error)(?![\w-])`,
    "unauthorized|unauthenticated|invalid_grant|invalid_token|invalid api key|bad credentials",
    "authentication failed|authentication required|rejected authentication|forbidden|access_denied",
    "refused the (?:token|key|sign-in)",
  ].join("|"),
  "i",
);
/** A certificate or a TLS handshake that failed, as OpenSSL, Python, Go, Node, curl and browsers say it. */
const TLS_CERT_ERROR = new RegExp(
  [
    "certificate[_ ]verify[_ ]failed|sslcertverificationerror|ssl certificate problem|tls: failed to verify certificate",
    "self[- ]signed certificate|self_signed_cert_in_chain|depth_zero_self_signed_cert",
    "err_tls_cert_altname_invalid|cert_has_expired|cert_untrusted|cert_authority_invalid|unable_to_verify_leaf_signature",
    "unable to verify the first certificate|unable to get local issuer certificate",
    "certificate signed by unknown authority|unknown ca\\b|unknown certificate authority|untrusted certificate|x509: certificate",
    "invalid peer certificate|does not match certificate's altnames",
    "certificate has expired|certificate is not valid|hostname mismatch|wrong version number",
    "(?:tls|ssl) handshake",
    String.raw`\btls to \S+ (?:failed|did not finish)`,
  ].join("|"),
  "i",
);
/** Advice on a certificate the server may have ("If it uses a self-signed certificate, set …"), to its sentence's end. */
const IF_ADVICE = /(?<![\w/.-])if\s.*?(?=[.!?;:](?:\s|$)|$)/gi;
/** No connection to the server at all. Never a bare `timed out` (the check's own limit) or `is away` (a machine's). */
const CONNECT_ERROR = new RegExp(
  [
    "could not reach|could not be reached|could not connect|cannot connect to host|unable to connect|failed to connect|error connecting",
    "connect ?error|connect ?timeout|connection (?:refused|reset|closed|timed out)|econnrefused|econnreset|etimedout",
    "network (?:is )?unreachable|no route to host|failed to establish a new connection|fetch failed|sslerror",
    "could not resolve|no such host|name or service not known|getaddrinfo|enotfound|eai_again",
    String.raw`\bdns\b(?! records?\b)[^.\n]{0,60}\b(?:failed|error|timeout|lookup)\b`,
  ].join("|"),
  "i",
);
/**
 * Words of a secure connection beside a failure to connect: then its certificate is worth a look too. Never aiohttp's
 * `ssl:default`, which it says of an `http://` address alike.
 */
const SECURE = /\b(?:tls|ssl(?!:default)|certificates?)\b|https:\/\//i;

/**
 * Whether a way in asks for its server's address: a field typed as one, or one whose default or example is one
 * (ComfyUI's "Server address", which takes `http://` and so is not typed `url`).
 */
export const asksForServer = (fields: readonly { type?: string; default?: string; placeholder?: string }[] | undefined): boolean =>
  !!fields?.some((d) => d.type === "url" || d.type === "host" || [d.default, d.placeholder].some((v) => typeof v === "string" && /^https?:\/\//i.test(v)));

/** What kept a check from its server: its certificate, or no connection. "" where it answered, or the check never ran. */
function unreached(reason: unknown): { why: "tls" | "connect" | ""; said: string } {
  const said = (typeof reason === "string" ? reason : reason instanceof Error ? reason.message : "").replace(/\s+/g, " ").trim();
  if (!said || PILL_AWAY.test(said) || API_IS_OFF.test(said)) return { why: "", said };
  if (AUTH_REFUSED.test(said) && !TAKEN_NOT_CONNECTED.test(said)) return { why: "", said };
  return { why: TLS_CERT_ERROR.test(said.replace(IF_ADVICE, "")) ? "tls" : CONNECT_ERROR.test(said) ? "connect" : "", said };
}

/**
 * What a failed first check says where it never reached its server, so no key was refused: its certificate was not
 * verified, or nothing answered there. `hasServer`: the way asks for the server's address, so that is what to look at.
 * "" for any other failure (a key refused, a check that ran out of time, a machine away): said as before. Never "try
 * again" on the sheet: its button says so, and the key it was given is pasted anew first.
 */
export function testReachFailure(o: { reason: unknown; name: string; step?: string; hasServer?: boolean }): string {
  const { why, said } = unreached(o.reason);
  if (why === "tls") {
    if (o.step === "login") return t("settingsInline.setupEnd.signedButPillCouldNot", { name: o.name });
    return t(o.hasServer ? "settingsInline.setupEnd.couldNotVerifySTls.yes" : "settingsInline.setupEnd.couldNotVerifySTls.no", { name: o.name });
  }
  if (why === "connect") {
    if (o.step === "login") return t("settingsInline.setupEnd.signedButPillCouldNot2", { name: o.name });
    if (!o.hasServer) return t("settingsInline.setupEnd.couldNotReachCheckNetwork", { name: o.name });
    return SECURE.test(said) ? t("settingsInline.setupEnd.couldNotReachCheckAddress", { name: o.name }) : t("settingsInline.setupEnd.couldNotReachCheckAddress2", { name: o.name });
  }
  return "";
}

/** "Last error" for a check that never reached its server and said so only in a traceback or code; else "". */
export function healthReachFallback(reason: unknown): string {
  const { why } = unreached(reason);
  return why === "tls" ? t("settingsInline.setupEnd.couldNotVerifyServersTls") : why === "connect" ? t("settingsInline.setupEnd.couldNotReachServer") : "";
}

/** An exception's class in brackets (`(ConnectError)`): the tool's word, never the member's. */
const ERROR_CLASS = /\s*\((?:\w+\.)*[A-Z]\w*(?:Error|Exception|Timeout)\)/g;
/** An environment variable or an error's constant (`DEFECTDOJO_URL`): nothing Pill shows goes by that name. */
const ENV_NAME = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/;

/**
 * `said` as "Last error" says a server not reached: what and where. The tool's own fix is Details'. Where the words left
 * out were the ones that said why (a certificate's, beside "Could not reach Acme."), or only its JSON did, the fallback
 * says so instead.
 */
export function reachLine(raw: unknown, said: string): string {
  const fallback = healthReachFallback(raw);
  if (!fallback) return said;
  const bare = said.replace(ERROR_CLASS, "");
  const sentences = bare.split(/(?<=[.!?])\s+(?=[A-Z])/);
  const kept = sentences.filter((x) => !ENV_NAME.test(x));
  const left = kept.join(" ");
  const cut = bare !== said || kept.length < sentences.length;
  const line = cut && healthReachFallback(left) !== fallback ? fallback : left;
  return kept.length > 1 && line === left ? line : line.replace(/\.$/, "");
}
