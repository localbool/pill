// The Worker's pure parts, kept apart from `cloudflare:workers` so the tests run them under plain Node
// (test/review-hub.test.mjs): what the container is started with, where a request goes in it, how long it stays
// up after its last screen, and how often one screen may knock.

/** The hub's port in the container (deploy/review-hub/hub/settings.mjs `HUB_CLIENTS`). */
export const HUB_PORT = 8080;
/** How long a cold start may take before a screen is told to try again: the hub, its node and its seed read. */
export const READY_TIMEOUT_MS = 120_000;
/** The container sleeps after this long with no request and no screen connected, unless SLEEP_AFTER_MINUTES says. */
export const DEFAULT_SLEEP_MINUTES = 30;
/** Cloudflare's own bound on a container's inactivity timeout: six hours. */
export const MOST_SLEEP_MINUTES = 360;
/** How many feed lines (each pairing try is one) one address may open a minute. */
export const LINES_PER_MINUTE = 20;
/**
 * How many times a feed upgrade is dialled again after the hub answers 426: Cloudflare Containers'
 * `getTcpPort().fetch` may send the upgrade on a pooled HTTP/1.1 keep-alive connection (one `/pill.json` used),
 * which the hub refuses with `426 Upgrade Required` and `Connection: close`; the next dial gets a fresh one.
 */
export const UPGRADE_RETRIES = 10;

/** What the Worker is given (wrangler.toml `[vars]`, and secrets). */
export interface ReviewVars {
  REVIEW_HUB_URL?: string;
  SLEEP_AFTER_MINUTES?: string;
  PILL_HUB_REVIEW_TOKEN?: string;
  PILL_HUB_REVIEW_MEMBER?: string;
  PILL_HUB_REVIEW_DAYS?: string;
  PILL_HUB_REVIEW_MAX_USES?: string;
}

const PASSED = ["PILL_HUB_REVIEW_TOKEN", "PILL_HUB_REVIEW_MEMBER", "PILL_HUB_REVIEW_DAYS", "PILL_HUB_REVIEW_MAX_USES"] as const;

/** REVIEW_HUB_URL as `https://host[:port]`, or null when it is not one: the Worker then starts nothing. */
export function hubUrl(vars: ReviewVars): string | null {
  const text = vars.REVIEW_HUB_URL?.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    const bare = (url.pathname === "/" || url.pathname === "") && !url.search && !url.hash && !url.username && !url.password;
    return url.protocol === "https:" && bare ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * The container's environment at start: the reviewer link's settings that are set, and the hub's address, which
 * must be named (REVIEW_HUB_URL): never taken from whatever address a request came to. Null when it is not.
 */
export function containerEnv(vars: ReviewVars): Record<string, string> | null {
  const url = hubUrl(vars);
  if (!url) return null;
  const env: Record<string, string> = { REVIEW_HUB_URL: url };
  for (const name of PASSED) {
    const value = vars[name]?.trim();
    if (value) env[name] = value;
  }
  return env;
}

/** The request's path and query, at the hub's port in the container. */
export function upstreamUrl(requestUrl: string): string {
  const url = new URL(requestUrl);
  return `http://review-hub${url.pathname}${url.search}`;
}

/** A WebSocket upgrade: the hub's feed. */
export function isWebSocketUpgrade(headers: Headers): boolean {
  return (headers.get("upgrade") ?? "").toLowerCase() === "websocket";
}

/**
 * The hub's feed, dialled until it is no 426 refusal of a reused connection: at most `maxRetries` dials after the
 * first, each refusal's body cancelled so its connection is let go. Anything else (101 with its WebSocket, or any
 * other status) is passed back at once; the last 426, if every dial was refused, is passed back as it is.
 */
export async function openFeed(dial: () => Promise<Response>, maxRetries: number = UPGRADE_RETRIES): Promise<Response> {
  let response = await dial();
  for (let retry = 0; retry < maxRetries && response.status === 426 && !response.webSocket; retry++) {
    await response.body?.cancel().catch(() => {});
    response = await dial();
  }
  return response;
}

/** Who a request is from, as Cloudflare says (`CF-Connecting-IP`, which a client cannot set through it). */
export function clientOf(headers: Headers): string {
  return headers.get("cf-connecting-ip")?.trim() || "unknown";
}

/** SLEEP_AFTER_MINUTES as milliseconds: a whole number of minutes from 5 to 360 (Cloudflare's most); else 30. */
export function sleepAfterMs(minutes: string | undefined): number {
  const n = Number(minutes?.trim());
  return Number.isInteger(n) && n >= 5 && n <= MOST_SLEEP_MINUTES ? n * 60_000 : DEFAULT_SLEEP_MINUTES * 60_000;
}

/** A close code one end may be told: 1000, or one of the 3000-4999 an application uses; else 1000. */
export function closeCode(code: number | undefined): number {
  return code === 1000 || (code !== undefined && code >= 3000 && code <= 4999) ? code : 1000;
}

/**
 * How often each address may knock, in a fixed window: the hub sees every screen from the Worker's one address,
 * so each screen's own bound is held here. The addresses held at once are bounded too: past `most`, the oldest
 * windows go first.
 */
export class Knocks {
  private seen = new Map<string, { since: number; n: number }>();
  private readonly perWindow: number;
  private readonly windowMs: number;
  private readonly most: number;
  constructor(perWindow: number = LINES_PER_MINUTE, windowMs: number = 60_000, most: number = 10_000) {
    this.perWindow = perWindow;
    this.windowMs = windowMs;
    this.most = most;
  }

  /** Counts one knock from `who` at `now`: false once it is past its bound in this window. */
  allow(who: string, now: number): boolean {
    const had = this.seen.get(who);
    if (had && now - had.since < this.windowMs) {
      if (had.n >= this.perWindow) return false;
      had.n += 1;
      return true;
    }
    if (this.seen.size >= this.most) {
      for (const [key, value] of this.seen) if (now - value.since >= this.windowMs) this.seen.delete(key);
      while (this.seen.size >= this.most) this.seen.delete(this.seen.keys().next().value as string);
    }
    this.seen.set(who, { since: now, n: 1 });
    return true;
  }
}
