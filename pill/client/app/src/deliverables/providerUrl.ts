// Cloud providers' links (DL-4), read on this device as strictly as the hub reads them
// (`crates/hub/src/deliverable_providers`): only a Google Docs, Sheets or Slides document is ever framed, and only at an
// address rebuilt here from its id (`/edit?rm=minimal` to edit in the person's own Google session, `/preview` to look),
// never one a stored link carried. Notion pages and Figma files are named (a badge) and opened at their provider, never
// framed. Anything else, any other scheme, host, port or user, is no provider's: fail closed.

import "../i18n/catalogs/en/deliverables";
import { t } from "../i18n/t";

export type ProviderKind = "document" | "spreadsheet" | "presentation" | "page" | "design";

export interface ProviderDoc {
  /** As the hub names it in a deliverable's source: `google_workspace`, `notion`, `figma`. */
  provider: "google_workspace" | "notion" | "figma";
  /** The product, in words: `Google Docs`, `Google Sheets`, `Google Slides`, `Notion`, `Figma`. */
  productName: string;
  externalId: string;
  kind: ProviderKind;
  /** The document's own address, rebuilt: where "Open in …" goes. */
  openUrl: string;
  /** The address framed to edit in the person's own session; null when it is never framed. */
  embedUrl: string | null;
  /** The address framed to look only; null when it is never framed. */
  previewUrl: string | null;
  /** Whether Pill pulls and pushes it (Google), or only links to it. */
  syncs: boolean;
}

/** The only origin a provider frame is ever drawn from. */
export const GOOGLE_DOCS_ORIGIN = "https://docs.google.com";

const GOOGLE_KINDS: Readonly<Record<string, { kind: ProviderKind; product: string }>> = {
  document: { kind: "document", product: "Google Docs" },
  spreadsheets: { kind: "spreadsheet", product: "Google Sheets" },
  presentation: { kind: "presentation", product: "Google Slides" },
};

const ID = /^[A-Za-z0-9_-]+$/;

/** An address as a link may be read at all: `https://`, a host, no user, no port, nothing hidden in it. */
function parts(raw: unknown): { host: string; segments: string[] } | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return null;
  if (/[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200f\u2028\u2029\u202f\u205f\u3000\ufeff\\]/.test(raw)) return null;
  if (!/^https:\/\//i.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || !url.hostname) return null;
  // `URL` decodes nothing in the path: a segment holding an escape is no id.
  const segments = url.pathname.split("/").filter((s) => s.length > 0);
  return { host: url.hostname.toLowerCase(), segments };
}

function google(host: string, segments: string[]): ProviderDoc | null {
  if (host !== "docs.google.com") return null;
  let at = 0;
  if (segments[0] === "u") {
    if (!/^\d{1,3}$/.test(segments[1] ?? "")) return null;
    at = 2;
  }
  const kind = GOOGLE_KINDS[segments[at] ?? ""];
  if (!kind || segments[at + 1] !== "d") return null;
  const id = segments[at + 2] ?? "";
  if (id.length < 20 || id.length > 128 || !ID.test(id)) return null;
  const word = segments[at];
  const base = `${GOOGLE_DOCS_ORIGIN}/${word}/d/${id}`;
  return { provider: "google_workspace", productName: kind.product, externalId: id, kind: kind.kind, openUrl: `${base}/edit`, embedUrl: `${base}/edit?rm=minimal`, previewUrl: `${base}/preview`, syncs: true };
}

function notion(host: string, segments: string[]): ProviderDoc | null {
  const site = host.endsWith(".notion.site") ? host.slice(0, -".notion.site".length) : null;
  if (!(host === "www.notion.so" || host === "notion.so" || (site && /^[A-Za-z0-9_-]{1,63}$/.test(site)))) return null;
  const last = segments[segments.length - 1] ?? "";
  const m = /(?:^|-)((?:[0-9a-f]-?){31}[0-9a-f])$/i.exec(last);
  if (!m) return null;
  const id = (m[1] ?? "").replace(/-/g, "").toLowerCase();
  if (id.length !== 32) return null;
  const openUrl = site ? `https://${site}.notion.site/${id}` : `https://www.notion.so/${id}`;
  return { provider: "notion", productName: "Notion", externalId: id, kind: "page", openUrl, embedUrl: null, previewUrl: null, syncs: false };
}

function figma(host: string, segments: string[]): ProviderDoc | null {
  if (host !== "www.figma.com" && host !== "figma.com") return null;
  const [kind, key] = segments;
  if (!["file", "design", "board", "slides", "proto"].includes(kind ?? "") || !key || key.length < 10 || key.length > 64 || !ID.test(key)) return null;
  return { provider: "figma", productName: "Figma", externalId: key, kind: "design", openUrl: `https://www.figma.com/${kind}/${key}`, embedUrl: null, previewUrl: null, syncs: false };
}

/** A provider's link, read; null for anything that is not one. */
export function parseProviderUrl(raw: unknown): ProviderDoc | null {
  const p = parts(raw);
  if (!p) return null;
  return google(p.host, p.segments) ?? notion(p.host, p.segments) ?? figma(p.host, p.segments);
}

/**
 * A deliverable's provider source, read: its stored link must parse to the same provider and id the source names (a
 * link that says otherwise is not trusted for either). Null when it does not.
 */
export function providerDocOf(source: { kind: string; provider?: string; external_id?: string; url?: string | null }): ProviderDoc | null {
  if (source.kind !== "provider") return null;
  const doc = parseProviderUrl(source.url);
  if (!doc || doc.provider !== source.provider || doc.externalId !== source.external_id) return null;
  return doc;
}

/**
 * Whether `url` may be framed: exactly one of the addresses this file builds for a Google document (`/edit?rm=minimal`
 * or `/preview` on `docs.google.com`), and nothing else ever.
 */
export function isFramableProviderUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  const m = /^https:\/\/docs\.google\.com\/(document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]{20,128})\/(edit\?rm=minimal|preview)$/.exec(url);
  return !!m;
}

/** The product's name for a provider id alone (a badge before the link is read). */
export function providerProductName(provider: string, kind?: ProviderKind | null): string {
  if (provider === "google_workspace") return kind === "spreadsheet" ? "Google Sheets" : kind === "presentation" ? "Google Slides" : "Google Docs";
  if (provider === "notion") return "Notion";
  if (provider === "figma") return "Figma";
  return t("deliverables.provider.cloud");
}

/**
 * The product a provider's file is in, for a card's head (`Google Sheets`): its link's, else its provider's by the
 * file's media type; null for any other file.
 */
export function providerNameOf(record: { source: { kind: string; provider?: string; external_id?: string; url?: string | null }; media_type?: string }): string | null {
  const s = record.source;
  if (s.kind !== "provider" || !s.provider) return null;
  const doc = providerDocOf(s);
  if (doc) return doc.productName;
  const mt = record.media_type ?? "";
  const kind: ProviderKind | null = /spreadsheet/.test(mt) ? "spreadsheet" : /presentation/.test(mt) ? "presentation" : /wordprocessing|document/.test(mt) ? "document" : null;
  return providerProductName(s.provider, kind);
}

/** Where a provider deliverable is shown: the live frame, or its synced copy in Pill. */
export type ProviderMode = "live" | "synced";

/** What a provider's status read says (`deliverables.provider_status`). */
export interface ProviderStatus {
  deliverable: string;
  provider: string;
  provider_name: string;
  doc_kind?: ProviderKind | null;
  open_url?: string | null;
  embed_url?: string | null;
  preview_url?: string | null;
  syncs: boolean;
  connection: "connected" | "not_connected" | "read_only" | "unavailable" | "link_only";
  connected: boolean;
  /** A copy may be pulled: connected, or connected Read-only. */
  can_pull?: boolean;
  /** Edits made in Pill may be pushed now (DL-4B): connected, a copy kept, and every pending edit pushable. */
  can_push?: boolean;
  /** Why edits made in Pill can't be pushed, in a few words (`Read-only grant`, `Whole-file save`); none when they can. */
  push_blocked_reason?: string | null;
  connection_message?: string | null;
  external_version?: string | null;
  head_revision?: string | null;
  head_seq?: number | null;
  synced_revision?: string | null;
  synced_seq?: number | null;
  local_changes: boolean;
  snapshot: "none" | "kept" | "purged";
  last_sync?: { direction: string; outcome: string; at: number; code?: string; message?: string } | null;
  hint: string;
}

/** The mode a provider deliverable opens in: its synced copy when there is one, else the live frame. */
export function initialProviderMode(status: Pick<ProviderStatus, "snapshot"> | null, hasHead: boolean): ProviderMode {
  if (status) return status.snapshot === "kept" ? "synced" : "live";
  return hasHead ? "synced" : "live";
}

/** Whether a copy may be pulled now: Google connected, Read-only or not. */
export function canPull(status: Pick<ProviderStatus, "connection" | "can_pull"> | null): boolean {
  if (!status) return false;
  return status.can_pull ?? (status.connection === "connected" || status.connection === "read_only");
}

/** A sync under way: a pull, or a push of the edits made in Pill. */
export type ProviderBusy = "pull" | "push" | null;

/** Whether the document moved at its provider since the last pull, as the last sync found (kept across restarts). */
export function isConflict(status: Pick<ProviderStatus, "snapshot" | "last_sync"> | null): boolean {
  return !!status && status.snapshot === "kept" && status.last_sync?.code === "conflict";
}

/** The one word the sync state says (never a dot). */
export function syncWord(status: ProviderStatus | null, busy: ProviderBusy): string {
  if (busy === "pull") return t("deliverables.provider.pulling");
  if (busy === "push") return t("deliverables.provider.pushing");
  if (!status) return "";
  if (status.snapshot === "purged") return t("deliverables.provider.removed");
  if (status.snapshot === "none") return t("deliverables.provider.notPulled");
  if (isConflict(status)) return t("deliverables.state.conflict");
  if (status.local_changes) return t("deliverables.provider.editedInPill");
  return t("deliverables.provider.synced");
}

/**
 * Whether the edits made in Pill may be pushed now: the hub's word (`can_push`), never guessed here, and never while the
 * last sync found the document changed at its provider (the hub may still say `can_push` then: a push would be refused
 * as a conflict, so Pull latest leads alone).
 */
export function canPush(status: (Pick<ProviderStatus, "can_push"> & Partial<Pick<ProviderStatus, "snapshot" | "last_sync">>) | null): boolean {
  return !!status?.can_push && !isConflict(status as Pick<ProviderStatus, "snapshot" | "last_sync">);
}

/** Why Push is off, in a few words for its tooltip; null when it is on. The hub's reason first, else the state's. */
export function pushBlockedReason(status: Pick<ProviderStatus, "can_push" | "push_blocked_reason" | "connection" | "snapshot" | "local_changes" | "last_sync"> | null): string | null {
  if (!status) return t("deliverables.provider.notConnected");
  // A conflict (a kept copy behind a version changed at the provider) blocks Push whatever the hub's can_push says.
  if (isConflict(status)) return t("deliverables.provider.changedInGoogle");
  if (status.can_push) return null;
  if (status.snapshot !== "kept") return status.snapshot === "purged" ? t("deliverables.provider.copyRemoved") : t("deliverables.provider.noCopyYet");
  if (!status.local_changes) return t("deliverables.provider.noEditsInPill");
  const said = status.push_blocked_reason?.trim();
  if (said) return said;
  if (status.connection === "read_only") return t("deliverables.provider.readOnlyGrant");
  if (status.connection !== "connected") return t("deliverables.provider.notConnected");
  return t("deliverables.provider.cantPushTheseEdits");
}

/** A refused push in a few words; null for a conflict, which the row says as its sync word (`Conflict`). */
export function pushRefusalWords(refused: { code: string; message: string }): string | null {
  switch (refused.code) {
    case "conflict":
      return null;
    case "read_only_scope":
      return t("deliverables.provider.readOnlyGrant");
    case "not_connected":
      return t("deliverables.provider.notConnected");
    case "unsupported":
      return t("deliverables.provider.cantPushTheseEdits");
    case "push_unverified":
      return t("deliverables.provider.pushUnconfirmedPullLatest");
    case "rate_limited":
      return t("deliverables.provider.googleAskedToWait");
    case "provider_unavailable":
      return t("deliverables.provider.googleUnavailable");
    case "not_found":
      return t("deliverables.provider.notFoundInGoogle");
    case "archived":
      return t("deliverables.bar.archived");
    case "local_changes":
    case "nothing_to_push":
      return t("deliverables.provider.noEditsInPill");
    default:
      return refused.message;
  }
}

/** What the honest fallback says when the frame cannot show. */
export type ProviderPanelReason = "blocked" | "not_connected" | "link_only" | "card";

export function fallbackWords(doc: Pick<ProviderDoc, "productName" | "syncs"> | null, status: ProviderStatus | null, reason: ProviderPanelReason): { title: string; body: string } {
  const product = doc?.productName ?? status?.provider_name ?? t("deliverables.provider.itsProvider");
  // A thread's card: what it is in two short labels, never a sentence (its card's head carries Open).
  if (reason === "card") return { title: product, body: doc?.syncs ? t("deliverables.provider.syncedCopyNotPulled") : t("deliverables.provider.externalLink") };
  if (reason === "link_only") return { title: t("deliverables.provider.opensIn", { product }), body: t(product === "Figma" ? "deliverables.provider.linksFile" : "deliverables.provider.linksPage", { product }) };
  if (reason === "not_connected") return { title: t("deliverables.provider.notConnectedTitle", { product }), body: status?.connection_message ?? t("deliverables.provider.connectFirst", { product }) };
  return { title: t("deliverables.provider.cantShow", { product }), body: t("deliverables.provider.cantShowText", { product }) };
}

/** A refusal the hub sent (`{"code": …, "message": …}` as text), read back to its code and words. */
export function providerRefusal(e: unknown): { code: string; message: string } {
  const text = e instanceof Error ? e.message : String(e ?? "");
  const at = text.indexOf("{");
  if (at >= 0) {
    try {
      const v = JSON.parse(text.slice(at));
      if (v && typeof v.code === "string") return { code: v.code, message: typeof v.message === "string" ? v.message : text };
    } catch {
      // not the hub's JSON: its words as they are
    }
  }
  return { code: "error", message: text || t("deliverables.provider.thatDidntWork") };
}

/** What a sync answered (`deliverables.provider_sync`). */
export interface ProviderSyncAnswer {
  outcome: "pulled" | "unchanged" | "pushed" | "nothing_to_push";
  head_revision?: string | null;
  /** How many edits a push sent. */
  applied?: number;
  revision_id?: string | null;
  external_version?: string | null;
  replaced_local_edits?: boolean;
}
