// A Deliverable's signature status (NI-W6, waves/active #50016 §3): the DocuSign envelope a pre-flight approval sent it
// in, as the hub tracks it by outbound polling (`deliverables.signature_status`, the member's app's own read). Here, the
// pure reading of the hub's answer (its state word, tone, signer count and signers in order), the token the thread's
// Deliverables and files list appends, and a small store that reads many files in one call (at most 50 at a time,
// each id once) so a thread's cards never read one by one. The hub decides what a state is; this only says it. Pure:
// the store is handed its read, its clock and its timer.

import "../i18n/catalogs/en/deliverables";
import { t } from "../i18n/t";

type Obj = Record<string, unknown>;
const s = (v: unknown): string => (typeof v === "string" ? v : "");
const o = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const clean = (v: unknown, most: number): string =>
  s(v)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, most);

/** The read the member's app makes (`pill_proto::reads::APP_ONLY_READS`). */
export const SIGNATURE_READ = "deliverables.signature_status";
/** The most files one read names. */
export const SIGNATURE_BATCH_MOST = 50;
/** How long a status read stands before a file shown again reads it again. */
export const SIGNATURE_STALE_MS = 30_000;
/** How often the files shown are read again together, while the page is seen. */
export const SIGNATURE_SWEEP_MS = 30_000;
/** The hub's own floor between two manual refreshes of one file. */
export const SIGNATURE_REFRESH_MS = 15_000;

export type SignatureState = "created" | "sent" | "delivered" | "signed" | "declined" | "voided";
const STATES: readonly SignatureState[] = ["created", "sent", "delivered", "signed", "declined", "voided"];
export type SignatureTone = "ok" | "fault" | "quiet";

export interface SignatureSigner {
  name: string;
  email: string;
  role: string;
  order: number;
  status: string;
}

export interface SignatureStatus {
  deliverable: string;
  provider: string;
  status: SignatureState;
  signers: SignatureSigner[];
  signedCount: number;
  signerCount: number;
  updatedAt: number;
  terminal: boolean;
  askId: string;
  refreshAfter: number;
}

/** A record's id (`dlv_…`, `ask_…`): letters, digits and `_` alone, or none. */
export const idOf = (v: unknown): string => (/^[A-Za-z0-9_]{1,64}$/.test(s(v).trim()) ? s(v).trim() : "");

const signerDone = (status: string): boolean => status === "signed" || status === "completed";

function readSigner(raw: unknown, at: number): SignatureSigner | null {
  const r = o(raw);
  const name = clean(r.name, 120);
  const email = clean(r.email, 254);
  if (!name && !email) return null;
  const order = num(r.order);
  return { name: name || email, email: name ? email : "", role: clean(r.role, 60), order: order !== null && order >= 0 ? Math.trunc(order) : at + 1, status: clean(r.status, 40).toLowerCase() };
}

/** One file's status as the hub said it, read defensively: none without a file and a state it knows. */
export function readSignatureStatus(raw: unknown): SignatureStatus | null {
  const r = o(raw);
  const deliverable = idOf(r.deliverable);
  const status = s(r.status).toLowerCase() as SignatureState;
  if (!deliverable || !STATES.includes(status)) return null;
  const signers = list(r.signers)
    .map((x, i) => readSigner(x, i))
    .filter((x): x is SignatureSigner => !!x)
    .slice(0, 16)
    .map((x, i) => ({ x, i }))
    .sort((a, b) => a.x.order - b.x.order || a.i - b.i)
    .map((e) => e.x);
  const signerCount = Math.max(0, Math.trunc(num(r.signer_count) ?? signers.length));
  const counted = signers.filter((x) => signerDone(x.status)).length;
  const signedCount = Math.min(signerCount, Math.max(0, Math.trunc(num(r.signed_count) ?? counted)));
  return {
    deliverable,
    provider: clean(r.provider, 40).toLowerCase() || "docusign",
    status,
    signers,
    signedCount,
    signerCount,
    updatedAt: num(r.updated_at) ?? 0,
    terminal: typeof r.terminal === "boolean" ? r.terminal : status === "signed" || status === "declined" || status === "voided",
    askId: idOf(r.ask_id),
    refreshAfter: num(r.refresh_after) ?? 0,
  };
}

/** Every status of an answer (`{ statuses: [...] }`), one per file: the first said for a file stands. */
export function readSignatureStatuses(raw: unknown): SignatureStatus[] {
  const seen = new Set<string>();
  const out: SignatureStatus[] = [];
  for (const x of list(o(raw).statuses)) {
    const st = readSignatureStatus(x);
    if (!st || seen.has(st.deliverable)) continue;
    seen.add(st.deliverable);
    out.push(st);
  }
  return out;
}

/** The state as its pill says it. */
export function signatureWord(status: SignatureState): string {
  switch (status) {
    case "created":
      return t("deliverables.sign.draft");
    case "sent":
      return t("deliverables.sign.sent");
    case "delivered":
      return t("deliverables.sign.delivered");
    case "signed":
      return t("deliverables.sign.signed");
    case "declined":
      return t("deliverables.sign.declined");
    case "voided":
      return t("deliverables.sign.voided");
  }
}

/** How its pill is toned: signed is done, declined and voided are faults, the rest wait. */
export function signatureTone(status: SignatureState): SignatureTone {
  return status === "signed" ? "ok" : status === "declined" || status === "voided" ? "fault" : "quiet";
}

/** Its mark: a check only once signed, a clock while signers are waited on, the pen's line for a draft. */
export function signatureIcon(status: SignatureState): "i-check" | "i-fault" | "i-sign" | "i-clock" {
  const tone = signatureTone(status);
  return tone === "ok" ? "i-check" : tone === "fault" ? "i-fault" : status === "created" ? "i-sign" : "i-clock";
}

/** The provider as its header names it. */
export function providerWord(provider: string): string {
  return provider === "docusign" || !provider ? "DocuSign" : provider.charAt(0).toUpperCase() + provider.slice(1);
}

/** Signed of all, in tabular figures (`1/2`), as its popover's row says it; "" with no signer. */
export function signedOfAll(st: Pick<SignatureStatus, "signedCount" | "signerCount">): string {
  return st.signerCount > 0 ? `${Math.min(st.signedCount, st.signerCount)}/${st.signerCount}` : "";
}

/** The count its pill carries: only while signers are waited on. Signed, Declined and Voided say all there is to say. */
export function signerCountWord(st: Pick<SignatureStatus, "signedCount" | "signerCount" | "status">): string {
  return signatureTone(st.status) === "quiet" ? signedOfAll(st) : "";
}

/** A signer's state, as its pill says it. */
export function signerStateWord(status: string): { word: string; tone: SignatureTone } {
  if (!status) return { word: "", tone: "quiet" };
  if (signerDone(status)) return { word: t("deliverables.sign.signed"), tone: "ok" };
  if (status === "declined") return { word: t("deliverables.sign.declined"), tone: "fault" };
  if (status === "autoresponded") return { word: t("deliverables.sign.bounced"), tone: "fault" };
  if (status === "sent") return { word: t("deliverables.sign.sent"), tone: "quiet" };
  if (status === "delivered") return { word: t("deliverables.sign.opened"), tone: "quiet" };
  if (status === "created") return { word: t("deliverables.sign.waiting"), tone: "quiet" };
  return { word: status.charAt(0).toUpperCase() + status.slice(1).replace(/_/g, " "), tone: "quiet" };
}

/** What the trigger is called for a reader: its state and its count, never an id. */
export function signatureLabel(st: SignatureStatus): string {
  const n = signerCountWord(st);
  return t("deliverables.sign.label", { state: signatureWord(st.status), count: n ? t("deliverables.sign.signedOf", { n: String(st.signedCount), of: String(st.signerCount) }) : "" });
}

/** The token the thread's Deliverables and files list appends for a file: its state word alone. */
export function signatureToken(st: Pick<SignatureStatus, "status"> | null | undefined): string {
  return st ? signatureWord(st.status) : "";
}

/** Whether Refresh is offered now: an envelope still out, past the hub's floor since the last one. */
export function canRefresh(st: Pick<SignatureStatus, "terminal" | "refreshAfter">, now: number): boolean {
  return !st.terminal && now >= st.refreshAfter;
}

/** The ids to read, each once and well formed, in reads of at most `most`. */
export function chunkIds(ids: readonly unknown[], most = SIGNATURE_BATCH_MOST): string[][] {
  const seen = new Set<string>();
  const flat: string[] = [];
  for (const raw of ids) {
    const id = idOf(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    flat.push(id);
  }
  const out: string[][] = [];
  const size = Math.max(1, Math.trunc(most));
  for (let i = 0; i < flat.length; i += size) out.push(flat.slice(i, i + size));
  return out;
}

// ------------------------------------------------------------------------------------------------------------ store

export interface SignatureStoreDeps {
  read: (args: Record<string, unknown>) => Promise<unknown>;
  now?: () => number;
  /** Runs a flush after the ids asked in this tick are in (a microtask by default). */
  defer?: (fn: () => Promise<void>) => void;
}

export interface SignatureStore {
  /** The status as last read: null for a file with no envelope, undefined for one not read yet. */
  get(id: string): SignatureStatus | null | undefined;
  /** Reads these files (those not read lately, or all with `force`), together with every other asked this tick. */
  want(ids: readonly string[], force?: boolean): void;
  /** One file read again at the provider (`refresh: true`), by the member's press. */
  refresh(id: string): Promise<SignatureStatus | null>;
  /** Files shown now: read again together on every sweep. Gives back the hold's release. */
  hold(ids: readonly string[]): () => void;
  /** The files held, each once. */
  held(): string[];
  /** Everything read or being read let go: what one hub said is never shown on, or taken for, another's. */
  forget(): void;
  /** Told after every read that changed what is kept. */
  subscribe(fn: () => void): () => void;
  /** How many reads went out: for tests. */
  reads(): number;
}

/** The most files whose status one session keeps (the oldest not shown go first). */
export const SIGNATURE_KEPT_MOST = 500;

export function createSignatureStore(deps: SignatureStoreDeps): SignatureStore {
  const now = deps.now ?? (() => Date.now());
  const defer = deps.defer ?? ((fn) => void Promise.resolve().then(fn));
  const kept = new Map<string, { status: SignatureStatus | null; at: number }>();
  /**
   * Per file, the newest read started: an older read answering late never overwrites a newer one (a sweep's, a refresh).
   * One counter for every file, so a file evicted and read again never reuses a number a read still in flight holds.
   */
  const gen = new Map<string, number>();
  let seq = 0;
  const start = (ids: readonly string[]): Map<string, number> => {
    const mine = new Map<string, number>();
    for (const id of ids) {
      seq += 1;
      gen.set(id, seq);
      mine.set(id, seq);
    }
    return mine;
  };
  let flying = new Set<string>();
  const refs = new Map<string, number>();
  const listeners = new Set<() => void>();
  let pending = new Set<string>();
  let queued = false;
  let sent = 0;
  const tell = () => {
    for (const fn of [...listeners]) fn();
  };
  const put = (ids: readonly string[], found: SignatureStatus[], started: Map<string, number>) => {
    const by = new Map(found.map((x) => [x.deliverable, x] as const));
    const at = now();
    for (const id of ids) {
      if (gen.get(id) !== started.get(id)) continue;
      // Newest last, so the oldest go first when the session keeps too many.
      kept.delete(id);
      kept.set(id, { status: by.get(id) ?? null, at });
    }
    for (const id of kept.keys()) {
      if (kept.size <= SIGNATURE_KEPT_MOST) break;
      if (refs.has(id)) continue;
      kept.delete(id);
      gen.delete(id);
    }
  };
  const flush = async () => {
    queued = false;
    const ids = [...pending];
    pending = new Set();
    const chunks = chunkIds(ids);
    await Promise.all(
      chunks.map(async (chunk) => {
        const mine = flying;
        for (const id of chunk) mine.add(id);
        const started = start(chunk);
        sent++;
        try {
          put(chunk, readSignatureStatuses(await deps.read({ deliverables: chunk })), started);
        } catch {
          // A hub that cannot say (offline, an older hub): what was kept stands, and nothing is asked again at once.
          const at = now();
          for (const id of chunk) if (gen.get(id) === started.get(id)) kept.set(id, { status: kept.get(id)?.status ?? null, at });
        } finally {
          for (const id of chunk) mine.delete(id);
        }
      }),
    );
    if (chunks.length) tell();
  };
  const store: SignatureStore = {
    get: (id) => kept.get(id)?.status,
    want(ids, force = false) {
      const t = now();
      for (const raw of ids) {
        const id = idOf(raw);
        if (!id || flying.has(id)) continue;
        const had = kept.get(id);
        if (!force && had && t - had.at < SIGNATURE_STALE_MS) continue;
        pending.add(id);
      }
      if (pending.size && !queued) {
        queued = true;
        defer(() => flush());
      }
    },
    async refresh(id) {
      const one = idOf(id);
      if (!one) return null;
      const started = start([one]);
      sent++;
      const got = readSignatureStatuses(await deps.read({ deliverable: one, refresh: true }));
      put([one], got, started);
      tell();
      return kept.get(one)?.status ?? null;
    },
    hold(ids) {
      const mine = chunkIds(ids).flat();
      for (const id of mine) refs.set(id, (refs.get(id) ?? 0) + 1);
      store.want(mine);
      let gone = false;
      return () => {
        if (gone) return;
        gone = true;
        for (const id of mine) {
          const n = (refs.get(id) ?? 1) - 1;
          if (n > 0) refs.set(id, n);
          else refs.delete(id);
        }
      };
    },
    held: () => [...refs.keys()],
    forget() {
      kept.clear();
      // With no number of its own, a read still in flight writes nothing when it answers.
      gen.clear();
      pending.clear();
      flying = new Set();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    reads: () => sent,
  };
  return store;
}
