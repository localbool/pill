// What a turn takes natively beside text, and which of a message's files go by their path instead: the hub's own rule
// (`crates/hub/src/attachments.rs` `turn_input` and `route_attachment_within`), read here from the same rows so the
// composer's chips can say it before a message goes. A model takes what its row, pill-router or the accounts serving it say
// (never guessed: deny by default); a harness delivers only what its driver sends; a file goes natively where both do.
//
// Said only where it is sure. What the page cannot know (a PDF's pages, an encrypted one, so which of a message's PDFs
// spend its budget together, what the conversation's session already holds, whether a model whose pictures no one spoke
// for sees) is left unsaid, never guessed.
//
// `HARNESS_INPUT` and the PDF sizes are held to the hub's by `test/multimodal-input.test.mjs`, which reads its source.
// Pure.

import type { Row } from "@pill/sync";
import { fileKind } from "../attach/fileIcon";
import { harnessId } from "../settings/harnessAuth";
import type { Auth } from "../settings/harnessAuth";
import type { ModelCaps } from "../settings/authModel";
import { VENDOR_FAMILIES, modelFamily } from "./modelFamily";
import { pillRouterServesFor, speaksWith } from "./modelHarnesses";
import type { Value } from "./composerModel";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/composer";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const MIB = 1024 * 1024;

export type Medium = "image" | "pdf" | "audio" | "video";
/** Every medium beside text, as they are always listed. */
export const MEDIA: readonly Medium[] = ["image", "pdf", "audio", "video"];

/** What each harness's driver sends its model natively (the hub's `harness_input`); one not here, text alone. */
export const HARNESS_INPUT: Readonly<Record<string, readonly Medium[]>> = {
  "claude-code": ["image", "pdf"],
  codex: ["image"],
  antigravity: ["image"],
  pi: ["image"],
  opencode: ["image"],
  muse: ["image"],
  cursor: ["image"],
};
/** The most bytes Claude Code sends of one PDF, and of a request's files together (`CLAUDE_REQUEST_RAW_MOST`). */
export const CLAUDE_CODE_MOST = 22 * MIB;
/** The largest PDF a model takes, by its maker's family (the hub's `pdf_input`); any other, `PDF_MOST_ELSE`. */
export const PDF_MOST: Readonly<Record<string, number>> = { claude: 22 * MIB, gemini: 15 * MIB, codex: 24 * MIB };
export const PDF_MOST_ELSE = 10 * MIB;

/** What a turn takes: each medium yes, no, or null (not known here); the most bytes of one PDF. */
export interface TurnInput {
  image: boolean | null;
  audio: boolean;
  video: boolean;
  pdf: boolean;
  pdfMost: number;
}

/** Where a turn runs, and the rows that say what it takes. */
export interface TurnAt {
  /** The model's own row; none (not read yet) says nothing. */
  model: Row | null | undefined;
  harness: string | null | undefined;
  accounts: readonly Row[];
  /** How the harness runs now. */
  auth: Auth;
  pillRouter: Row | null;
  routing: unknown;
  /** The account the thread is bound to, which speaks alone where it serves the model. */
  bound?: string | null;
}

/** A subscription's maker (the hub's `provider_family`). */
function providerFamily(provider: string): string | null {
  const p = provider.trim().toLowerCase();
  if (p === "claude" || p === "anthropic") return "claude";
  if (p === "codex" || p === "openai" || p === "chatgpt") return "codex";
  return p === "google-antigravity" || p === "antigravity" || p === "gemini" ? "gemini" : null;
}

/** Whether an account may serve a turn of `harness` (the hub's `account_serves_harness`). */
function servesHarness(account: Row, harness: string): boolean {
  const named = (((account.api as Row | null | undefined)?.harnesses as unknown[] | undefined) ?? []).map(str).filter(Boolean);
  if (named.length) return named.some((h) => harnessId(h) === harness);
  const maker = providerFamily(str(account.provider));
  const own = VENDOR_FAMILIES.find((v) => v.harnesses.includes(harness))?.family ?? null;
  return !maker || !own || maker === own;
}

/** An account's catalog entry for a model, by its name there or the id it serves it under. */
function entryOf(account: Row, model: string): Row | null {
  const all = (((account.catalog as Row | undefined)?.models as Record<string, Row> | undefined) ?? {}) as Record<string, Row>;
  if (Object.prototype.hasOwnProperty.call(all, model)) return all[model] ?? null;
  const id = str((account.models as Row | undefined)?.[model]).trim();
  return id ? (Object.values(all).find((m) => str(m.id) === id) ?? null) : null;
}

/** The catalog entries that speak for a model (the hub's `speaking`): the bound account's alone, else those serving it. */
function speaking(at: TurnAt, name: string, harness: string): Row[] {
  const accounts = [...at.accounts].sort((a, b) => (str(a.name) < str(b.name) ? -1 : 1));
  const serves = (a: Row) => ((at.model!.accounts as unknown[] | undefined) ?? []).includes(str(a.name)) || Object.prototype.hasOwnProperty.call(a.models ?? {}, name);
  const bound = at.bound ? accounts.find((a) => str(a.name) === at.bound && serves(a)) : undefined;
  const own = bound && entryOf(bound, name);
  if (own) return [own];
  return accounts.flatMap((a) => {
    const e = str(a.state) !== "off" && serves(a) && servesHarness(a, harness) ? entryOf(a, name) : null;
    return e && e.enabled !== false ? [e] : [];
  });
}

/** What the entries say of one capability: a member's or provider's word first, a member's over a provider's; null, none. */
function said(entries: readonly Row[], known: string, cap: keyof ModelCaps): boolean | null {
  const spoke = entries.filter((e) => e[known] === true);
  const first = spoke.find((e) => e.caps_set === true) ?? spoke[0];
  return first ? (first.caps as Partial<ModelCaps> | undefined)?.[cap] === true : null;
}

/** What a turn of `at.model` in `at.harness` takes beside text; null while either is not known. */
export function turnInput(at: TurnAt): TurnInput | null {
  if (!at.model || !at.harness) return null;
  const name = str(at.model.name);
  const harness = harnessId(at.harness);
  const sends = HARNESS_INPUT[harness] ?? [];
  const names = ((at.model.names as Row | undefined)?.providers as Row[] | undefined) ?? [];
  const family = modelFamily(name) ?? names.map((p) => modelFamily(str(p.name))).find(Boolean) ?? null;
  const takes: Record<Medium, boolean | null> = { image: null, audio: false, video: false, pdf: false };
  let pdfMost = (family && PDF_MOST[family]) || PDF_MOST_ELSE;

  const explicit = at.model.input as Row | null | undefined;
  const routed = at.auth.mode === "pill_router" ? (((at.pillRouter?.models ?? {}) as Record<string, Row>)[name.trim()] ?? null) : null;
  if (explicit) {
    for (const k of MEDIA) takes[k] = !!explicit[k];
    // One file past what all may hold together is past it alone.
    pdfMost = Math.min(Number((explicit.pdf as Row | undefined)?.max_bytes) || pdfMost, Number(explicit.max_inline_total) || Infinity);
  } else if (routed && pillRouterServesFor(at.pillRouter, name, harness, at.routing) && speaksWith(harness, routed)) {
    // pill-router's word alone, whatever the model's accounts say; one from before it said so speaks of nothing.
    const input = routed.input as Row | null | undefined;
    if (input) {
      const list = (input.modalities as unknown[] | undefined) ?? [];
      for (const k of MEDIA) takes[k] = list.includes(k);
      pdfMost = Math.min(pdfMost, Number((input.limits as Row | undefined)?.inline_max_bytes) || Infinity);
    }
  } else {
    const entries = speaking(at, name, harness);
    // No one's word: yes where its catalog reads it as one that sees, else not known (the hub guesses again from its id).
    takes.image = said(entries, "vision_known", "supports_vision") ?? (entries.some((e) => (e.caps as Partial<ModelCaps> | undefined)?.supports_vision === true) ? true : null);
    // Antigravity shares its family with Gemini API keys, whose word on these is not its own.
    if (harness !== "antigravity") {
      takes.pdf = said(entries, "pdf_known", "supports_pdf") === true;
      takes.audio = said(entries, "audio_known", "supports_audio") === true;
      takes.video = said(entries, "video_known", "supports_video") === true;
    }
  }
  const both = (k: Medium) => sends.includes(k) && takes[k] === true;
  return {
    image: sends.includes("image") ? takes.image : false,
    audio: both("audio"),
    video: both("video"),
    pdf: both("pdf"),
    pdfMost: harness === "claude-code" ? Math.min(pdfMost, CLAUDE_CODE_MOST) : pdfMost,
  };
}

/**
 * How many accounts the last whole read held, while what is held now can still be trusted to say what a turn takes; null,
 * not known. A whole read counts them (none is a count too: a workspace on pill-router alone). While they are read
 * again they stay known as long as none went missing, so a reconnect changes nothing. Fewer held than that, or no
 * workspace row (whose pill-router and routing speak too), is a resync cut short: not known until all are read again.
 *
 * `loaded` is that the copy is whole now, as the engine says it (`lineReady`), never the page's status alone: that one is
 * held back after a resume, and stays caught up through a resync of changes alone, so a part would be counted as the whole.
 */
export function accountsKnownOf(was: number | null, loaded: boolean, held: number, hasWorkspace: boolean): number | null {
  if (!hasWorkspace) return null;
  if (loaded) return held;
  return was !== null && held >= was ? was : null;
}

/** A file a draft carries, as its chip knows it: its size where the page has it. */
export interface CarriedFile {
  id: string;
  name: string;
  mime: string;
  size: number | null;
}

/** The files a field's chips carry, each once, in the order they stand. */
export function carriedFiles(value: Value): CarriedFile[] {
  const out = new Map<string, CarriedFile>();
  for (const s of value) {
    if (typeof s === "string" || s.type !== "att" || out.has(s.value)) continue;
    const size = s.data?.size;
    out.set(s.value, { id: s.value, name: s.label, mime: str(s.data?.mime), size: typeof size === "number" ? size : null });
  }
  return [...out.values()];
}

const mb = (bytes: number) => `${Math.floor(bytes / MIB)} MB`;

/**
 * The files of a message the turn is sure to be handed by their path rather than shown, by id, each as its chip's title
 * ends: `sent by path`, after the limit it is past. Any other kind of file (a document, an archive) always goes so,
 * and is left out. Each file is judged alone: whether PDFs are too large together turns on which of them went natively,
 * which only the hub knows.
 */
export function byPath(files: readonly CarriedFile[], input: TurnInput | null): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  if (!input) return out;
  for (const f of files) {
    const k = fileKind(f.name, f.mime);
    if (k === "file") continue;
    const kind: Medium = k === "picture" ? "image" : k;
    if (input[kind] === false) out.set(f.id, t("composer.box.sentByPath"));
    else if (kind === "pdf" && f.size !== null && f.size > input.pdfMost) out.set(f.id, t("composer.box.overByPath", { size: mb(input.pdfMost) }));
  }
  return out;
}
