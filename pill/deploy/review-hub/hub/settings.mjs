// What the review hub's container reads from its environment, checked in one place (serve.mjs, seed.mjs and the
// tests): the hub's own settings, handed to client/app/demo/run.mjs as PILL_DEMO_HUB_ENV, and the address screens
// reach it by. Pure functions of what they are given.

/** Where screens reach the hub inside the container: the port the Worker sends every request to. */
export const HUB_CLIENTS = "0.0.0.0:8080";
/** client/app/demo/run.mjs's own server: on 127.0.0.1 inside the container alone, never reached from outside. */
export const DEMO_PORT = "18790";
/** The review settings the hub reads beside PILL_HUB_REVIEW_MODE (crates/hub/src/config.rs `REVIEW_SETTINGS`). */
export const REVIEW_SETTINGS = ["PILL_HUB_REVIEW_TOKEN", "PILL_HUB_REVIEW_MEMBER", "PILL_HUB_REVIEW_DAYS", "PILL_HUB_REVIEW_MAX_USES"];

/** A reviewer link's token, as the hub takes one: `pd_` and 32 to 128 ASCII letters or digits. */
export const tokenOk = (token) => typeof token === "string" && /^pd_[A-Za-z0-9]{32,128}$/.test(token);

const given = (env, name) => (typeof env[name] === "string" && env[name].trim() !== "" ? env[name].trim() : null);

/** A whole number from 1 to `most`, or a reason. */
function bounded(env, name, most) {
  const text = given(env, name);
  if (text === null) return null;
  if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > most) throw new Error(`${name} is a whole number from 1 to ${most}, not ${text}`);
  return text;
}

/**
 * The hub's settings for a start: the app it serves, no Tailscale or local network to look for, no release
 * checks, its master key in its own folder (no system key store in a container), and, in review mode, its
 * reviewer link's member, days and uses as `env` names them (the token goes by file, never here).
 */
export function hubEnv(env, { review }) {
  const out = {
    PILL_HUB_APP: given(env, "PILL_REVIEW_APP") ?? "/opt/pill/app",
    PILL_HUB_TAILSCALE_URL: "off",
    PILL_HUB_LAN_URL: "off",
    PILL_HUB_RELEASE_CHECK_MS: "0",
    PILL_KEYCHAIN: "0",
  };
  if (!review) return out;
  out.PILL_HUB_REVIEW_MODE = "1";
  const member = given(env, "PILL_HUB_REVIEW_MEMBER");
  if (member !== null) {
    if ([...member].length > 80) throw new Error("PILL_HUB_REVIEW_MEMBER is a name of at most 80 characters");
    out.PILL_HUB_REVIEW_MEMBER = member;
  }
  const days = bounded(env, "PILL_HUB_REVIEW_DAYS", 90);
  if (days !== null) out.PILL_HUB_REVIEW_DAYS = days;
  const uses = bounded(env, "PILL_HUB_REVIEW_MAX_USES", 500);
  if (uses !== null) out.PILL_HUB_REVIEW_MAX_USES = uses;
  return out;
}

/** The hub's https address (`REVIEW_HUB_URL`) as `https://host[:port]`, or null when none is given. */
export function reviewUrl(env) {
  const text = given(env, "REVIEW_HUB_URL");
  if (text === null) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`REVIEW_HUB_URL is an https address, not ${text}`);
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
    throw new Error(`REVIEW_HUB_URL is an https address with nothing after its host, not ${text}`);
  }
  return url.origin;
}

/** `env` without anything named PILL_…: what the demo's own programs are started with. */
export function withoutPill(env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith("PILL_")));
}
