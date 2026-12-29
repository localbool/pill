// What Start thread opens about a file: never a thread made and a message sent at once, but a new thread's composer
// carrying a brief (`discussBrief`, the `BriefHeader` above the composer, "Not sent") so the member reads what goes,
// adds their own words, picks the model and where it runs, and presses Start. Used by Notice Focus, a deliverable's
// own Start thread (`DeliverableView`) and Files.
//
// What the member reads (the facts and the instruction) names the file as they know it: its name, its revision's
// number, the notice's title, the part picked. Ids and the file's place on a machine go in the brief's `context`,
// sent with Start for the agent and never drawn. All that goes with Start (the kind, the subject, the facts, the
// instruction) is in English whatever the app speaks (`inEnglish.ts`); the thread's name and the composer's question are
// the app's own. Pure but for `seedNewDraft`, which writes the new thread's draft.

import type { Brief, DeliverableCarry } from "../route";
import { describeSelector, type DeliverableSelector } from "./types";
import { draftOf, keepDictated, keepDraft, newDraftKey } from "../drafts";
import { readDictationSignature } from "../dictation/signature";
import "../i18n/catalogs/en/deliverables";
import { t } from "../i18n/t";
import { inEnglish } from "./inEnglish";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The part picked, as the agent reads it, unless it is the whole file (which says nothing a name does not). */
const selectionWords = (s: DeliverableSelector | null | undefined): string => (s && s.kind !== "whole" ? describeSelector(s, inEnglish) : "");

/** What a brief about a deliverable is made from: the ids go only into what is never drawn. */
export interface DeliverableBriefInput {
  project: string | null;
  /** The deliverable's id (or, for what is not a deliverable yet, the page's or the attachment's). */
  deliverable: string;
  /** What `deliverable` names, in the unseen references: a page or an attachment opened as a deliverable says so. */
  refLabel?: "Deliverable" | "Page" | "Attachment";
  name: string;
  /** The revision in view: its id (never drawn) and its number. */
  revision?: { id: string; seq?: number | null } | null;
  /** The notice it was delivered with: its id (never drawn) and its title. */
  notice?: { id: string; title?: string | null } | null;
  /** Where its bytes live, when it is a file on a machine: never drawn. */
  source?: { node?: string | null; path?: string | null } | null;
  selection?: DeliverableSelector | null;
  /** The member's own draft notes on it, carried to the new thread on Start. */
  draftIds?: readonly string[];
  /** How many replies wait on its notes, written on Start. */
  queuedReplies?: number;
  /** Unreturned member edits on it (UN-1), carried to the new thread on Start. */
  edits?: { fromRevision: string; headline?: string; headlineSent?: string } | null;
}

/** A new thread about a deliverable: the brief the composer carries until Start. */
export function deliverableBrief(i: DeliverableBriefInput): Brief {
  const name = i.name.trim() || "Untitled";
  const seq = i.revision?.seq ?? null;
  const picked = selectionWords(i.selection);
  const drafts = i.draftIds?.length ?? 0;
  const replies = Math.max(0, i.queuedReplies ?? 0);
  const edits = i.edits ?? null;
  const notes = [drafts ? plural(drafts, "draft", "drafts") : "", replies ? plural(replies, "reply", "replies") : "", edits ? edits.headlineSent || edits.headline || "edits" : ""].filter(Boolean).join(" · ");
  const facts: Array<[string, string]> = [["Deliverable", name]];
  if (seq) facts.push(["Revision", `Rev ${seq}`]);
  const title = i.notice?.title?.trim();
  if (title) facts.push(["Notice", title]);
  if (picked) facts.push(["Selection", picked]);
  if (notes) facts.push(["Notes", notes]);
  const lines = [`Read the deliverable "${name}"${seq ? ` at rev ${seq}` : ""}${picked ? `, starting at ${picked}` : ""}, then do what I ask.`];
  if (drafts && edits) lines.push("My notes and edits on it come to this thread as it starts: read them and answer each one.");
  else if (drafts) lines.push("My notes on it come to this thread as it starts: read them and answer each one.");
  else if (edits) lines.push("My edits on it come to this thread as it starts.");
  const refs = [`- ${i.refLabel ?? "Deliverable"}: ${i.deliverable}`];
  if (i.revision?.id) refs.push(`- Revision: ${i.revision.id}`);
  if (i.notice?.id) refs.push(`- Notice: ${i.notice.id}`);
  if (i.source?.path) refs.push(`- Path: ${i.source.path}${i.source.node ? ` (machine ${i.source.node})` : ""}`);
  if (i.selection && i.selection.kind !== "whole") refs.push(`- Selection: ${JSON.stringify(i.selection)}`);
  const carry: DeliverableCarry | undefined =
    drafts || replies || edits
      ? {
          deliverable: i.deliverable,
          ...(drafts ? { draftIds: [...i.draftIds!] } : {}),
          ...(replies ? { hasQueuedReplies: true } : {}),
          ...(edits ? { editsFrom: edits.fromRevision } : {}),
        }
      : undefined;
  return {
    project: i.project,
    // Read back from the sent message (`thread/brief.ts` `briefDeliverable`): the same in every language.
    kind: "Deliverable",
    subject: name,
    title: i.name.trim() || t("deliverables.brief.untitled"),
    facts,
    instruction: lines.join(" "),
    prompt: t("deliverables.brief.askIt"),
    context: `${!i.refLabel || i.refLabel === "Deliverable" ? "References for the deliverable tools" : "References"}:\n${refs.join("\n")}`,
    contextNote: null,
    ...(carry ? { deliverableCarry: carry } : {}),
  };
}

/** What a brief about every file a notice delivered is made from: the ids go only into what is never drawn. */
export interface NoticeFilesBriefInput {
  project: string | null;
  /** The notice: its id (never drawn) and its title. */
  notice: { id: string; title?: string | null };
  /** Its files, in the order pinned: each one's id (never drawn), name and revision delivered. */
  files: ReadonlyArray<{ deliverable: string; name: string; revision?: { id: string; seq?: number | null } | null }>;
}

/**
 * A new thread about every file a notice delivered (Notice Focus with several, in the column): the brief the composer
 * carries until Start. It names each file and its revision; what waits on a file (drafts, replies, edits) stays with that
 * file, sent by its own tray or carried by its own Start thread once it is Expanded, never dropped here.
 */
export function noticeFilesBrief(i: NoticeFilesBriefInput): Brief {
  const title = i.notice.title?.trim() || "";
  const names = i.files.map((f) => f.name.trim() || "Untitled");
  const facts: Array<[string, string]> = [];
  if (title) facts.push(["Notice", title]);
  i.files.forEach((f, n) => facts.push(["Deliverable", f.revision?.seq ? `${names[n]} \u00b7 Rev ${f.revision.seq}` : names[n]!]));
  const many = plural(i.files.length, "deliverable", "deliverables");
  const refs = [`- Notice: ${i.notice.id}`];
  i.files.forEach((f, n) => refs.push(`- Deliverable: ${f.deliverable} (${names[n]}${f.revision?.id ? `, revision ${f.revision.id}` : ""})`));
  return {
    project: i.project,
    kind: "Deliverables",
    subject: title || many,
    title: title || t(i.files.length === 1 ? "deliverables.brief.fileOne" : "deliverables.brief.fileMany", { n: String(i.files.length) }),
    facts,
    instruction: `Read the ${many} delivered${title ? ` with "${title}"` : ""}, then do what I ask.`,
    prompt: t("deliverables.brief.askThem"),
    context: `References for the deliverable tools:\n${refs.join("\n")}`,
    contextNote: null,
  };
}

/** What a brief about a file on a machine is made from. */
export interface FileBriefInput {
  project?: string | null;
  name: string;
  path: string;
  /** The machine's id: never drawn. */
  node?: string | null;
  /** The machine's name, said when the member has more than one. */
  machine?: string | null;
  selection?: DeliverableSelector | null;
}

/** A new thread about a file in Files: the brief the composer carries until Start. */
export function fileBrief(i: FileBriefInput): Brief {
  const name = i.name.trim() || i.path;
  const machine = i.machine?.trim() || "";
  const picked = selectionWords(i.selection);
  const facts: Array<[string, string]> = [["File", name]];
  if (machine) facts.push(["Machine", machine]);
  if (picked) facts.push(["Selection", picked]);
  const refs = [`- Path: ${i.path}`];
  if (i.node) refs.push(`- Machine: ${i.node}`);
  if (i.selection && i.selection.kind !== "whole") refs.push(`- Selection: ${JSON.stringify(i.selection)}`);
  return {
    project: i.project ?? null,
    kind: "File",
    subject: name,
    title: name,
    facts,
    instruction: `Read "${name}"${machine ? ` on ${machine}` : ""}${picked ? `, starting at ${picked}` : ""}, then do what I ask.`,
    prompt: t("deliverables.brief.askIt"),
    context: `References for the file tools:\n${refs.join("\n")}`,
    contextNote: null,
  };
}

/**
 * The words typed or spoken before Start thread, put in the new thread's draft (never sent): as a paragraph after what
 * the draft already holds, and only once, so a second press, or words written there before, are never lost or doubled.
 * Spoken words come signed (`steerText`): the draft keeps them unsigned and carries the dictated mark instead, so the
 * composer signs them when the thread is started, as it signs words spoken into it.
 */
export function seedNewDraft(project: string | null, text: string): void {
  const said = readDictationSignature(text);
  const words = said.text.trim();
  if (!words) return;
  const key = newDraftKey(project);
  const was = draftOf(key);
  // Already there as a paragraph of its own (a second press): never twice. A word that is only part of one is not.
  if (!was.split(/\n{2,}/).some((p) => p.trim() === words)) keepDraft(key, was.trim() ? `${was.trimEnd()}\n\n${words}` : words);
  // Typed words never take a mark off: what the draft held may have been spoken.
  if (said.dictated) keepDictated(key, true);
}
