// What a browser holds for its device where no script of a page can take it out, and how a page asks the hub for its
// session (`deviceAuth.ts` says what all of it is for): the keys, their store, and `/session/…`. Nothing here knows the
// line, so a leaf of the app may use it.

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

/** What the browser keeps for a device where no script can take it out. */
export interface KeyRecord {
  id: string;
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

/** A new signing key, its private half not to be taken out of the browser, and its public half as the hub is told it. */
export async function newDeviceKey(): Promise<{ sign: CryptoKey; publicKey: string }> {
  const pair = (await crypto.subtle.generateKey(ECDSA, false, ["sign", "verify"])) as CryptoKeyPair;
  return { sign: pair.privateKey, publicKey: base64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))) };
}

/** The device's token, sealed under a key of its own that cannot be taken out either, for the record `id` alone. */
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
export const writeKeys = (record: KeyRecord): Promise<void> => withStore("readwrite", (s) => s.put(record)).then(() => undefined);
export const dropKeys = (id: string): Promise<void> => withStore("readwrite", (s) => s.delete(id)).then(() => undefined);

// --------------------------------------------------------------------------------------------------- the session

/** What asking the hub for something of the session came to. */
export type SessionAnswer = { ok: true; token: string; device?: string } | { ok: false; gone: boolean };

/**
 * `POST <origin>/session/<what>`, from the page the hub serves at `origin`. `gone`: the hub says there is no such
 * session; otherwise it was not reached, could not say just now, or is one from before sessions (404, 405), which says
 * nothing of this one: a hub rolled back is soon the newer one again.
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
    if (!res.ok) return { ok: false, gone: res.status < 500 && res.status !== 404 && res.status !== 405 };
    const said = (await res.json()) as { token?: unknown; device?: unknown };
    if (what === "end") return { ok: true, token: "" };
    if (typeof said.token !== "string" || !said.token) return { ok: false, gone: true };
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
