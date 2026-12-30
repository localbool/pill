// A browser signed in to a hub that offers `web_token_hardening` keeps no token a script of its page could read
// (`@pill/sync` `deviceAuth.ts` says what it holds instead). Here it is moved off the one it kept: at once when it pairs
// (`sealFresh`), and a while after its line is up when it was signed in before (`watchHarden`).
//
// Nothing is taken out of `localStorage` before what stands in its place was tried: a key read back and kept by the hub,
// a session that gave an access token. Whatever fails leaves the browser signed in as it was, to be tried again later.
// The phone's shell and the desktop app keep their token in the system's own store, and are left as they are.

import { WEB_TOKEN_HARDENING, askSession, canKeepKeys, newDeviceKey, openToken, originOf, randomHex, readKeys, sealToken, writeKeys } from "@pill/sync/browserKeys";
import type { Status } from "@pill/sync";
import type { AuthWay, DeviceAuth, KeyRecord } from "@pill/sync/browserKeys";
import type { Config } from "../home/pair";
import type { HubConfig } from "../hubConfig";
import { authIn, isMark, markOf } from "./link";

/**
 * How long a line is up before a browser signed in before gives its plain token up. An update that fails is rolled back
 * within its first moments, and the app of the hub before it reads no config without a token.
 */
export const HARDEN_AFTER_MS = 60_000;

/** Whether this page is a browser's own: neither the phone's shell nor the desktop app, which keep their token elsewhere. */
export function keepsInBrowser(connectOnly: boolean, w: object = globalThis): boolean {
  return !connectOnly && !("__pillTakeDeviceToken" in w) && !("__TAURI_INTERNALS__" in w);
}

const freshAuth = (device: string): DeviceAuth => ({ v: 1, id: randomHex(16), bind: randomHex(32), device });

/** This page's origin where the hub of `c` serves it, or null: only there is its session a cookie of this page's. */
function ownOrigin(c: Pick<Config, "url" | "mode">, origin: string): string | null {
  return c.mode !== "relay" && originOf(c.url) === origin ? origin : null;
}

/** A session for the device of `token`, tried once: null where the hub or the browser (cookies blocked) gives none. */
async function newSession(origin: string, bind: string, token: string): Promise<{ origin: string } | null> {
  if (!(await askSession(origin, "start", bind, token)).ok) return null;
  return (await askSession(origin, "token", bind)).ok ? { origin } : null;
}

/** Keeps `record`, and reads it back: whether it opens to `token` again. */
async function keptWell(record: KeyRecord, token: string): Promise<boolean> {
  try {
    await writeKeys(record);
    return (await openToken(await readKeys(record.id))) === token;
  } catch {
    return false;
  }
}

/**
 * A pairing just made, as it is to be kept: without its token where the hub said it takes a browser without one
 * (`hardens`), so it is never written down plain. Its key is made once its line is up (`watchHarden`).
 */
export async function sealFresh(got: Config, inBrowser: boolean, origin: string = location.origin): Promise<Config> {
  const { hardens, ...plain } = got;
  if (!hardens || !inBrowser || !plain.device) return plain;
  const auth = freshAuth(plain.device);
  try {
    if (canKeepKeys() && (await keptWell({ id: auth.id, ...(await sealToken(auth.id, plain.token)) }, plain.token))) auth.sealed = true;
  } catch {
    /* no key to seal it with: a session may still do */
  }
  const own = ownOrigin(plain, origin);
  const session = own && (await newSession(own, auth.bind, plain.token));
  if (session) auth.session = session;
  return auth.sealed || auth.session ? { ...plain, auth, token: markOf(auth) } : plain;
}

/** What moving a browser off its token reaches: the config kept (while it is this screen's), and the engine. */
export interface HardenWith {
  read(): HubConfig | null;
  /** Writes the config back; false where it could not. */
  write(c: HubConfig): boolean;
  addDeviceKey(publicKey: string): Promise<{ name: string; hub: string } | null>;
  setAuth(auth: DeviceAuth): void;
  /** The device, as the hub's welcome named it. */
  device(): string | null;
  /** The ways in that no longer work, as the engine says. */
  lost(): readonly AuthWay[];
  /** What the engine was last given. */
  given(): DeviceAuth | null;
  origin?: string;
}

/** One tab at a time where the browser can say so: two would each make a key, and the hub keeps one a device. */
function alone<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: { request(name: string, fn: () => Promise<T>): Promise<T> } } }).navigator?.locks;
  return locks ? locks.request("pill-auth", fn) : fn();
}

/** What is still to do for `c`: nothing of it plain, a key where one may be kept, a session on the hub's own page. */
function owed(c: HubConfig, lost: readonly AuthWay[], origin: string) {
  const auth = authIn(c);
  return {
    plain: !isMark(c.token),
    key: canKeepKeys() && (!auth?.key || lost.includes("key")),
    session: !!ownOrigin(c, origin) && (!auth?.session || lost.includes("session")),
  };
}

/** Moves this browser off its plain token, and mends what it lost of what stands in for it. Whether anything changed. */
export function harden(w: HardenWith): Promise<boolean> {
  return alone(() => hardenNow(w));
}

async function hardenNow(w: HardenWith): Promise<boolean> {
  const origin = w.origin ?? location.origin;
  const device = w.device();
  let c = w.read();
  if (!c || !device) return false;
  const held = authIn(c);
  // Another tab mended it meanwhile: the engine is told, and is to try that first.
  const given = w.given();
  if (held && given && JSON.stringify(held) !== JSON.stringify(given) && isMark(c.token)) {
    w.setAuth(held);
    return true;
  }
  const todo = owed(c, w.lost(), origin);
  if (!todo.plain && !todo.key && !todo.session) return false;
  // What two tabs must agree on is written first, the token still beside it: whichever wrote last, both read the same.
  if (!held) {
    if (!w.write({ ...c, auth: freshAuth(device) })) return false;
    c = w.read();
  }
  const auth = authIn(c);
  if (!c || !auth || auth.device !== device) return false;
  const next: DeviceAuth = { ...auth };
  const token = isMark(c.token) ? await readKeys(auth.id).then(openToken).catch(() => null) : c.token;
  if (todo.key) {
    delete next.key;
    try {
      const made = await newDeviceKey();
      const sealed = token ? await sealToken(auth.id, token) : null;
      if (token && sealed && (await keptWell({ id: auth.id, sign: made.sign, ...sealed }, token))) {
        next.sealed = true;
        const kept = await w.addDeviceKey(made.publicKey);
        if (kept) next.key = kept;
      }
    } catch {
      /* this browser keeps no such key */
    }
  }
  const own = ownOrigin(c, origin);
  if (own && todo.session) {
    delete next.session;
    const session = token ? await newSession(own, next.bind, token) : null;
    if (session) next.session = session;
  }
  // One of the two is to be there before the plain token goes: sealed alone, it is only the way back.
  if (!next.key && !next.session) return false;
  // Read afresh: the ways may have been changed meanwhile, or the browser signed out.
  const now = w.read();
  if (!now || authIn(now)?.id !== next.id) return false;
  // As it reads back, field for field: what the engine was given is told from what is kept by comparing the two.
  const settled = authIn({ auth: next })!;
  if (!w.write({ ...now, device, auth: settled, token: markOf(settled) })) return false;
  w.setAuth(settled);
  return true;
}

/**
 * Has `harden` run when there is something to do, as the engine's status comes: a browser signed in with a plain token
 * once its line was up for `after`, any other at once, and never more often than `after`.
 */
export function watchHarden(w: HardenWith, after = HARDEN_AFTER_MS): (s: Status) => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = -Infinity;
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return (s) => {
    if (s.line !== "open" || s.signedOut || !s.device || !s.features?.includes(WEB_TOKEN_HARDENING)) return stop();
    if (timer) return;
    const c = w.read();
    if (!c) return;
    const todo = owed(c, w.lost(), w.origin ?? location.origin);
    if (!todo.plain && !todo.key && !todo.session) return;
    timer = setTimeout(() => {
      timer = null;
      last = Date.now();
      void harden(w).catch(() => false);
    }, Math.max(todo.plain ? after : 0, last + after - Date.now()));
  };
}
