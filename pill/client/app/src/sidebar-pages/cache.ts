// A Page's bundle (`index.html`) on this device, kept by its SHA-256: a bundle never changes, so a copy that hashes
// right is the bundle. Kept in IndexedDB, least recently used dropped first past a count or a size. A copy that does
// not hash to its key (a damaged store) is dropped and read again from the hub. Where the page has no Web Crypto (a
// plain-HTTP origin is not a secure context, so `crypto.subtle` is not there) nothing can be checked, so nothing is
// kept: every read is a miss and the bundle comes from the hub.

/** The most a bundle may be (the spec's v1 limit). */
export const BUNDLE_MOST = 2 * 1024 * 1024;

export interface BundleMeta {
  sha: string;
  size: number;
  used: number;
}

/** Where bundles are kept: IndexedDB in the app (`idbStore`), a map in the tests. */
export interface BundleStore {
  getBody(sha: string): Promise<string | undefined>;
  getMeta(sha: string): Promise<BundleMeta | undefined>;
  put(meta: BundleMeta, body: string): Promise<void>;
  touch(meta: BundleMeta): Promise<void>;
  delete(sha: string): Promise<void>;
  metas(): Promise<BundleMeta[]>;
}

const SHA = /^[0-9a-f]{64}$/;

export type Digest = Pick<SubtleCrypto, "digest">;

/** This page's Web Crypto, or null where it has none (not a secure context). */
export function platformSubtle(): Digest | null {
  const c = (globalThis as { crypto?: { subtle?: Digest } }).crypto;
  return c && c.subtle && typeof c.subtle.digest === "function" ? c.subtle : null;
}

/** The SHA-256 of a bundle's UTF-8 bytes, as hex. Throws where there is no Web Crypto. */
export async function sha256Hex(text: string, subtle: Digest | null = platformSubtle()): Promise<string> {
  if (!subtle) throw new Error("no Web Crypto here (not a secure context): a bundle cannot be checked");
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface CacheOpts {
  maxEntries?: number;
  maxBytes?: number;
  now?: () => number;
  /** The hashing to check bundles with; left out, the page's own Web Crypto. Null: nothing is kept. */
  subtle?: Digest | null;
}

export class BundleCache {
  readonly maxEntries: number;
  readonly maxBytes: number;
  private readonly now: () => number;
  private readonly subtle: Digest | null;

  constructor(
    private readonly store: BundleStore,
    o: CacheOpts = {},
  ) {
    this.maxEntries = o.maxEntries ?? 48;
    this.maxBytes = o.maxBytes ?? 24 * 1024 * 1024;
    this.now = o.now ?? (() => Date.now());
    this.subtle = o.subtle === undefined ? platformSubtle() : o.subtle;
  }

  /** Whether bundles can be checked here, and so kept at all. */
  get enabled(): boolean {
    return this.subtle !== null;
  }

  /** The bundle kept for `sha`, or null (not kept, or kept damaged and now dropped). */
  async get(sha: string): Promise<string | null> {
    if (!SHA.test(sha) || !this.subtle) return null;
    const body = await this.store.getBody(sha);
    if (body === undefined) return null;
    if ((await sha256Hex(body, this.subtle)) !== sha) {
      await this.store.delete(sha);
      return null;
    }
    await this.store.touch({ sha, size: byteLength(body), used: this.now() });
    return body;
  }

  /**
   * Keeps a bundle under its hash; refuses one that does not hash to it, or is over 2 MiB. Where nothing can be
   * checked it keeps nothing (and says nothing: the next read is a miss).
   */
  async put(sha: string, body: string): Promise<void> {
    if (!SHA.test(sha)) throw new Error("a bundle is kept under its SHA-256 as 64 lowercase hex");
    const size = byteLength(body);
    if (size > BUNDLE_MOST) throw new Error(`a bundle is at most ${BUNDLE_MOST} bytes (this one is ${size})`);
    if (!this.subtle) return;
    const got = await sha256Hex(body, this.subtle);
    if (got !== sha) throw new Error(`the bundle hashes to ${got}, not ${sha}`);
    await this.store.put({ sha, size, used: this.now() }, body);
    await this.evict(sha);
  }

  /** The bundle for `sha` from here, or from `fetch` (the hub) and then kept. */
  async load(sha: string, fetch: (sha: string) => Promise<string>): Promise<string> {
    const kept = await this.get(sha);
    if (kept !== null) return kept;
    const body = await fetch(sha);
    await this.put(sha, body);
    return body;
  }

  /** Drops the least recently used past the caps; `keep` (the one just put) stays. */
  async evict(keep?: string): Promise<string[]> {
    const metas = (await this.store.metas()).sort((a, b) => a.used - b.used || (a.sha < b.sha ? -1 : 1));
    let count = metas.length;
    let bytes = metas.reduce((n, m) => n + m.size, 0);
    const dropped: string[] = [];
    for (const m of metas) {
      if (count <= this.maxEntries && bytes <= this.maxBytes) break;
      if (m.sha === keep) continue;
      await this.store.delete(m.sha);
      dropped.push(m.sha);
      count -= 1;
      bytes -= m.size;
    }
    return dropped;
  }
}

function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

const BODIES = "bodies";
const METAS = "metas";

/**
 * Bundles in this device's IndexedDB: bodies and their use apart, so evicting reads no body. When another tab opens a
 * newer version of the database (or the browser closes it), this one lets go and opens it again on its next use.
 */
export function idbStore(factory: IDBFactory = indexedDB, name = "pill-sidebar-pages"): BundleStore {
  let opened: Promise<IDBDatabase> | null = null;
  const db = (): Promise<IDBDatabase> => {
    if (opened) return opened;
    const p: Promise<IDBDatabase> = new Promise<IDBDatabase>((ok, no) => {
      const req = factory.open(name, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(BODIES)) d.createObjectStore(BODIES);
        if (!d.objectStoreNames.contains(METAS)) d.createObjectStore(METAS, { keyPath: "sha" });
      };
      req.onsuccess = () => {
        const d = req.result;
        const forget = () => {
          if (opened === p) opened = null;
        };
        d.onversionchange = () => {
          try {
            d.close();
          } catch {
            /* already closed */
          }
          forget();
        };
        d.onclose = forget;
        ok(d);
      };
      req.onerror = () => {
        if (opened === p) opened = null;
        no(req.error ?? new Error("IndexedDB would not open"));
      };
    });
    opened = p;
    return p;
  };
  const run = async <T>(stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> => {
    const d = await db();
    return new Promise<T | undefined>((ok, no) => {
      const tx = d.transaction(stores, mode);
      const req = work(tx);
      tx.oncomplete = () => ok(req ? req.result : undefined);
      tx.onerror = () => no(tx.error ?? new Error("IndexedDB failed"));
      tx.onabort = () => no(tx.error ?? new Error("IndexedDB aborted"));
    });
  };
  return {
    getBody: (sha) => run<string>([BODIES], "readonly", (tx) => tx.objectStore(BODIES).get(sha) as IDBRequest<string>),
    getMeta: (sha) => run<BundleMeta>([METAS], "readonly", (tx) => tx.objectStore(METAS).get(sha) as IDBRequest<BundleMeta>),
    put: async (meta, body) => {
      await run([BODIES, METAS], "readwrite", (tx) => {
        tx.objectStore(BODIES).put(body, meta.sha);
        tx.objectStore(METAS).put(meta);
      });
    },
    // Read and written in one transaction, and only if it is still kept: a touch never brings back a bundle that was
    // just dropped (its body is gone).
    touch: async (meta) => {
      await run([METAS], "readwrite", (tx) => {
        const metas = tx.objectStore(METAS);
        const got = metas.get(meta.sha) as IDBRequest<BundleMeta | undefined>;
        got.onsuccess = () => {
          const was = got.result;
          if (was && typeof was === "object") metas.put({ ...was, used: meta.used });
        };
      });
    },
    delete: async (sha) => {
      await run([BODIES, METAS], "readwrite", (tx) => {
        tx.objectStore(BODIES).delete(sha);
        tx.objectStore(METAS).delete(sha);
      });
    },
    metas: async () => (await run<BundleMeta[]>([METAS], "readonly", (tx) => tx.objectStore(METAS).getAll() as IDBRequest<BundleMeta[]>)) ?? [],
  };
}

/** Bundles in memory: for the tests, and where IndexedDB is not there (a private window that refuses it). */
export function memoryStore(): BundleStore & { bodies: Map<string, string> } {
  const bodies = new Map<string, string>();
  const metas = new Map<string, BundleMeta>();
  return {
    bodies,
    getBody: async (sha) => bodies.get(sha),
    getMeta: async (sha) => metas.get(sha),
    put: async (m, b) => {
      bodies.set(m.sha, b);
      metas.set(m.sha, { ...m });
    },
    touch: async (m) => {
      const was = metas.get(m.sha);
      if (was && bodies.has(m.sha)) metas.set(m.sha, { ...was, used: m.used });
    },
    delete: async (sha) => {
      bodies.delete(sha);
      metas.delete(sha);
    },
    metas: async () => Array.from(metas.values(), (m) => ({ ...m })),
  };
}
