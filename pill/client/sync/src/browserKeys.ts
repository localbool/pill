// What a browser holds for its device beside what a page keeps in `localStorage`, and how a page asks the hub for its
// session (`deviceAuth.ts` says what all of it is for): the keys, their store, and `/session/…`. Nothing here knows the
// line, so a leaf of the app may use it.
//
// What `extractable: false` is worth: no script reads a key's bytes, so none is found in a copy of what the browser
// stores, nor sent anywhere as text. It does not hold a script that runs in the page back from using a key while it
// runs, nor from handing the key itself (a `CryptoKey` may be cloned) to another page open in this browser. Nor is the
// sealed token out of such a script's reach: it can have the browser open it (`openToken`), until that copy is retired.

/** The hub's word that it takes all this (`pill_proto::features::WEB_TOKEN_HARDENING_FEATURE`), as its welcome says it. */
export const WEB_TOKEN_HARDENING = "feat:web_token_hardening";

/** The database the browser's keys are kept in, one record a device (`KeyRecord`), and its store. */
export const AUTH_DATABASE = "pill-auth";
const STORE = "devices";

export type AuthWay = "session" | "key" | "token";

/** What the page keeps of its device's ways in, beside its hub (`pill.hub`'s `auth`): names, and never what opens anything. */
export interface DeviceAuth {
  v: 1;
  /** Names the record of keys (`KeyRecord`), and the device to the page's other tabs. */
  id: string;
  /** The page's half of a session: 64 hex digits, of no use without the cookie. */
  bind: string;
  /** The device, as the hub names it. */
  device: string;
  /** A session was given to the page at this origin. */
  session?: { origin: string };
  /** The hub kept this device's key: what it calls it, and the hub's key every proof is made for. */
  key?: { name: string; hub: string };
  /** The device's own token is kept, sealed. */
  sealed?: boolean;
}

/** What the browser keeps for a device: keys whose bytes no script reads, and what one of them sealed. */
export interface KeyRecord {
  id: string;
  /** When it was written (ms since 1970): one no config names is let go of once it is old enough (`dropKeysBut`). */
  at?: number;
  sign?: CryptoKey;
  seal?: CryptoKey;
  iv?: Uint8Array<ArrayBuffer>;
  sealed?: ArrayBuffer;
}

const utf8 = (text: string) => new TextEncoder().encode(text);

export function base64url(bytes: Uint8Array): string {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** `bytes` random bytes, in hex. */
export function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The words a proof signs, as the hub reads them (`pill_proto::client::device_proof_message`). */
export const proofMessage = (hub: string, device: string, nonce: string) => utf8(`pill-device-proof-v1\n${hub}\n${device}\n${nonce}`);

const ECDSA = { name: "ECDSA", namedCurve: "P-256" } as const;
export const SIGNING = { name: "ECDSA", hash: "SHA-256" } as const;

/** Whether this page may keep a key: WebCrypto is only given to a secure context, IndexedDB not to every private window. */
export const canKeepKeys = (): boolean => typeof crypto !== "undefined" && !!crypto.subtle && typeof indexedDB !== "undefined";

/** A new signing key, the bytes of its private half read by no script, and its public half as the hub is told it. */
export async function newDeviceKey(): Promise<{ sign: CryptoKey; publicKey: string }> {
  const pair = (await crypto.subtle.generateKey(ECDSA, false, ["sign", "verify"])) as CryptoKeyPair;
  return { sign: pair.privateKey, publicKey: base64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))) };
}

/** The device's token, sealed under a key of its own whose bytes no script reads either, for the record `id` alone. */
export async function sealToken(id: string, token: string): Promise<Required<Pick<KeyRecord, "seal" | "iv" | "sealed">>> {
  const seal = (await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])) as CryptoKey;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { seal, iv, sealed: await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(id) }, seal, utf8(token)) };
}

export async function openToken(record: KeyRecord | null | undefined): Promise<string | null> {
  if (!record?.seal || !record.iv || !record.sealed) return null;
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: record.iv, additionalData: utf8(record.id) }, record.seal, record.sealed));
}

// ----------------------------------------------------------------------------------------------------- the store

/** How long the browser's store may take to answer. */
const STORE_MOST = 5_000;

/** One request of the store, in a connection of its own: closed after, so nothing holds the database's delete up. */
function withStore<T>(mode: IDBTransactionMode, ask: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the browser's store did not answer")), STORE_MOST);
    const end = (fn: () => void) => (clearTimeout(timer), fn());
    let open: IDBOpenDBRequest;
    try {
      open = indexedDB.open(AUTH_DATABASE, 1);
    } catch (e) {
      return end(() => reject(e as Error));
    }
    open.onupgradeneeded = () => void open.result.createObjectStore(STORE, { keyPath: "id" });
    open.onerror = () => end(() => reject(open.error ?? new Error("the browser's store did not open")));
    open.onsuccess = () => {
      const db = open.result;
      db.onversionchange = () => db.close();
      try {
        const tx = db.transaction(STORE, mode);
        const asked = ask(tx.objectStore(STORE));
        // Written once the transaction is, never merely asked for.
        tx.oncomplete = () => (db.close(), end(() => resolve(asked.result)));
        tx.onabort = tx.onerror = () => (db.close(), end(() => reject(tx.error ?? new Error("the browser's store refused"))));
      } catch (e) {
        db.close();
        end(() => reject(e as Error));
      }
    };
  });
}

export const readKeys = (id: string): Promise<KeyRecord | null> => withStore<KeyRecord | undefined>("readonly", (s) => s.get(id) as IDBRequest<KeyRecord | undefined>).then((r) => r ?? null);
export const writeKeys = (record: KeyRecord): Promise<void> => withStore("readwrite", (s) => s.put({ ...record, at: record.at ?? Date.now() })).then(() => undefined);
export const dropKeys = (id: string): Promise<void> => withStore("readwrite", (s) => s.delete(id)).then(() => undefined);

/**
 * Lets go of every record but `keep`'s written before `before`: what a sign-out cut short, or a pairing never kept,
 * left behind. One written since may be a pairing another tab is only now making. A browser that never kept any is
 * given no database for the asking.
 */
export async function dropKeysBut(keep: string | null, before: number): Promise<void> {
  const all = await indexedDB.databases?.();
  if (all ? !all.some((db) => db.name === AUTH_DATABASE) : !keep) return;
  const held = await withStore<KeyRecord[]>("readonly", (s) => s.getAll() as IDBRequest<KeyRecord[]>);
  for (const record of held) if (record.id !== keep && (record.at ?? 0) < before) await dropKeys(record.id);
}

// --------------------------------------------------------------------------------------------------- the session

/** What asking the hub for something of the session came to; `status` where anything answered at all. */
export type SessionAnswer = { ok: true; token: string; device?: string } | { ok: false; gone: boolean; status?: number };

/** Whether an answer is the hub's own word that the page has no session: a 401 that says so (`device_auth.rs` `Answer::gone`). */
async function saysGone(res: Response): Promise<boolean> {
  if (res.status !== 401) return false;
  const said = (await res.json().catch(() => null)) as { session?: unknown } | null;
  return said?.session === "gone";
}

/**
 * `POST <origin>/session/<what>`, from the page the hub serves at `origin`. `gone`: the hub itself says there is no such
 * session. Nothing else says it: a hub not reached, one that could not say just now or is from before sessions (404,
 * 405), and whatever a proxy between answers for a reason of its own (403, 408, 429, a 401 that is not the hub's), all
 * of which pass.
 */
export async function askSession(origin: string, what: "start" | "token" | "end", bind: string, token?: string, ms = 5_000): Promise<SessionAnswer> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  try {
    const res = await fetch(`${origin}/session/${what}`, {
      method: "POST",
      headers: { "x-pill-bind": bind, ...(token ? { "x-pill-token": token } : {}) },
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: stop.signal,
      // Signing out loads the page again at once.
      ...(what === "end" ? { keepalive: true } : {}),
    });
    if (!res.ok) return { ok: false, gone: await saysGone(res), status: res.status };
    const said = (await res.json()) as { token?: unknown; device?: unknown };
    if (what === "end") return { ok: true, token: "" };
    if (typeof said.token !== "string" || !said.token) return { ok: false, gone: false, status: res.status };
    return { ok: true, token: said.token, ...(typeof said.device === "string" ? { device: said.device } : {}) };
  } catch {
    return { ok: false, gone: false };
  } finally {
    clearTimeout(timer);
  }
}

/** The page a feed's address is served beside: `wss://hub/` is `https://hub`. */
export function originOf(feed: string): string | null {
  try {
    const u = new URL(feed);
    return `${/^(wss|https):$/.test(u.protocol) ? "https:" : "http:"}//${u.host}`;
  } catch {
    return null;
  }
}
