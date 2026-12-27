// What the Inbox's one toast says about an answer, a dismissal or a failure, and which explicit buttons it offers
// (Option C, owner, 16 Dec 2026; #19748): never a tap on the card's body. Pure, with no page: `UndoToast.tsx` turns a
// plan's actions into the kit's buttons (`kit/Toast.tsx`), and test/asks-v2-focus.test.mjs drives it as data.
//
// One ask answered: what was done to it in the title (`Approved “Deploy”`, `Chose “Weekly”`, `Saved secret “KEY”`),
// never the verb twice (`Approve the brief` is `Approved “the brief”`, `did`), where it lives under it (`<Thread> in <Project>`), then Open thread (`Thread` on a crowded phone), a quiet View,
// and Undo at the right. Already in that thread: no Open thread, View takes the left. Part of a multi-part ask: the
// arc of how much is answered, `done/total` and the checklist of its parts, Continue and Undo. Several at once:
// `Approved N asks`, `<First> and N-1 more`, Undo all and Details with each ask's Thread and View. A failure is a
// fault (its icon, never a tick) with what can be done about it: View and Open thread when the ask closed elsewhere,
// Review changes when it was rewritten, Retry and Details when the hub was not reached.

import type { Row } from "@pill/sync";
import { isRemoteJobChange } from "./refusal";
import type { FaultKind } from "./refusal";
import { choicesOf } from "./quick";
import { routineOf } from "./sweepApprove";
import { andMore } from "../kit/andMore";
import { plainMarkdownLine, plainMarkdownTitle } from "../kit/plainMarkdown";

/** What kind of ask an answer was to, as far as its toast tells them apart. */
export type AskKind = "approval" | "choice" | "draft" | "signoff" | "notes" | "secret" | "files" | "partial" | "answer";

/** One ask a toast is about: its words and where it lives, as read when it was answered. */
export type About = {
  title: string;
  /** Every answer a yes (an approval, a sign-off, a draft sent). */
  approve: boolean;
  ask?: string;
  thread?: string | null;
  threadTitle?: string;
  project?: string | null;
  /** The project's name; "Home" for none. */
  projectName?: string;
  kind?: AskKind;
  /** A choice: the option picked, as its button read. */
  choiceLabel?: string;
  /** A draft: who it goes to, and on what. */
  recipient?: string;
  channelName?: string;
  /** A review: how many notes went back. */
  noteCount?: number;
  /** A secret: its name (never its value) and where it is kept. */
  secretName?: string;
  secretScope?: string;
  /** A file upload: how many files went. */
  fileCount?: number;
  /** A multi-part ask answered in part: every part, answered or not. */
  parts?: Array<{ label: string; done: boolean }>;
  /** False when what was done cannot be taken back (a message already out, a routine made and on): no Undo. */
  recallable?: boolean;
};

/** Where the member is: the thread on screen, the ask open in the Inbox. */
export type Here = { thread: string | null; ask: string | null };

/** What a toast's button does, which `UndoToast` maps to a run. */
export type ActKind = "thread" | "view" | "continue" | "review" | "undo" | "retry";
export type PlannedAct = {
  kind: ActKind;
  label: string;
  phoneLabel?: string;
  primary?: boolean;
  quiet?: boolean;
  undo?: boolean;
  /** Where it goes: the ask, and the thread with its project. */
  ask?: string;
  thread?: string;
  project?: string | null;
};
/** A row of a batch's Details: the ask's title, and its own Thread and View. */
export type PlannedRow = { label: string; actions: PlannedAct[] };

export type Plan = {
  text: string;
  subtitle?: string;
  tone: "neutral" | "fault";
  icon?: string;
  ring?: { done: number; total: number };
  parts?: Array<{ label: string; done: boolean }>;
  actions: PlannedAct[];
  rows?: PlannedRow[];
  /** A failure's Details: what happened, in a sentence. */
  summary?: string;
};

/** What the plan reads of the toast (`focusQueue.ts` `Toast`). */
export type ToastData = {
  text: string;
  about?: About[];
  /** How many answers Undo would take back. */
  taken: number;
  tone?: "neutral" | "fault";
  fault?: FaultKind;
  /** The ask was dismissed: said, with nothing to take back. */
  dismissed?: boolean;
  /** A failed Undo that may be tried again. */
  retry?: boolean;
};

const q = (s: string): string => `“${s}”`;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The answers Undo takes back: all but those to an ask whose answer cannot be recalled (a message already out, a routine made). */
export function recallableTaken<T extends { ask: string }>(taken: readonly T[], about: readonly About[] | undefined): T[] {
  const out = new Set((about ?? []).filter((a) => a.recallable === false && a.ask).map((a) => a.ask!));
  return taken.filter((x) => !out.has(x.ask));
}

// The verb a title may open with that its toast has just said, whole words alone (never `Approver`, nor `Confirm-only`).
const APPROVE = /^(?:approve|confirm)(?![\p{L}\p{N}_])/iu;
const DECLINE = /^decline(?![\p{L}\p{N}_])/iu;
// `Sign off on` whole, but not the `on` of `on-call`; `Sign-off` only as a label (`Sign-off: Notes`), never the noun
// in `Sign-off checklist`.
const SIGN_OFF = /^(?:sign off(?: on(?!-?[\p{L}\p{N}_]))?(?![\p{L}\p{N}_])|sign-off(?=\s*(?:[:—–]|-+\s|[\p{P}\s]*$)))/iu;
/** What sets a title's verb apart as a label: a colon, a dash, or a hyphen with a space after it. */
const LABEL = /^\s*(?:[:—–]|-+(?=\s))\s*/u;
/** Words that go on from the verb (`Approve and merge`, `Confirm whether …`): without it, what is left is a fragment. */
const GOES_ON = /^(?:[&/,]|(?:and|or|then|if|whether|that|to|before|after|when|with|without)(?![\w-]))/i;

/** `Approved “<title>”`, less a leading `verb` that says the same again; `Approved` alone when the title says no more. */
function did(done: string, verb: RegExp, title: string): string {
  const said = verb.exec(title.trim())?.[0];
  if (!said) return `${done} ${q(title)}`;
  const rest = title.trim().slice(said.length);
  if (!/[^\p{P}\s]/u.test(rest)) return done;
  const label = LABEL.exec(rest)?.[0];
  if (label) return `${done} ${q(rest.slice(label.length))}`;
  const object = rest.trimStart();
  return `${done} ${q(object === rest || GOES_ON.test(object) ? title : object)}`;
}

/** What an answer says in its toast: what was done to the one ask, or how many and whether all were approvals. */
export function toastText(about: About[]): string {
  if (about.length === 1) {
    const a = about[0]!;
    switch (a.kind) {
      case "approval":
        return a.approve ? did("Approved", APPROVE, a.title) : did("Declined", DECLINE, a.title);
      case "choice":
        if (a.choiceLabel) return `Chose ${q(a.choiceLabel)}`;
        break;
      case "draft":
        if (a.approve) return a.recipient ? `Sending draft to ${a.recipient}` : `Sending ${q(a.title)}`;
        return did("Declined", DECLINE, a.title);
      case "signoff":
        if (a.approve) return did("Signed off", SIGN_OFF, a.title);
        break;
      case "notes":
        if (a.noteCount) return `Sent ${plural(a.noteCount, "note")} on ${q(a.title)}`;
        break;
      case "secret":
        if (a.secretName) return `Saved secret ${q(a.secretName)}`;
        break;
      case "files":
        if (a.fileCount) return `Sent ${plural(a.fileCount, "file")} for ${q(a.title)}`;
        break;
      case "partial":
        return a.title;
    }
    return a.approve ? did("Approved", APPROVE, a.title) : `Answered ${q(a.title)}`;
  }
  return `${about.every((a) => a.approve) ? "Approved" : "Answered"} ${plural(about.length, "ask")}`;
}

/** Where an ask lives, in words: `<Thread> in <Project>`, or what of it is known. */
export function whereOf(a: About): string | undefined {
  if (a.threadTitle && a.projectName) return `${a.threadTitle} in ${a.projectName}`;
  return a.threadTitle || a.projectName || undefined;
}

/** The line under the title: where it lives; for several, the first and how many more. */
export function subtitleOf(about: About[]): string | undefined {
  if (about.length > 1) return andMore(about[0]!.title, about.length - 1);
  const a = about[0];
  if (!a) return undefined;
  if (a.kind === "secret" && a.secretScope) return `Scoped to ${a.secretScope}`;
  if (a.kind === "draft" && a.approve && a.channelName) return `${a.channelName} via ${a.projectName || "Home"}`;
  if (a.kind === "partial") return undefined;
  return whereOf(a);
}

/** Open thread, unless the member is in it already. */
function threadAct(a: About | undefined, here: Here, phone = true): PlannedAct | null {
  if (!a?.thread || here.thread === a.thread) return null;
  return { kind: "thread", label: "Open thread", ...(phone ? { phoneLabel: "Thread" } : {}), thread: a.thread, project: a.project ?? null };
}

/** View: the ask itself, unless it is the one open. */
function viewAct(a: About | undefined, here: Here): PlannedAct | null {
  if (!a?.ask || here.ask === a.ask) return null;
  return { kind: "view", label: "View", ask: a.ask };
}

/**
 * Open thread and View for one ask, Option C: Open thread the main one with View quiet beside it; in the thread
 * already, View takes the left slot as `View ask`, the main one.
 */
function goActs(a: About | undefined, here: Here): PlannedAct[] {
  const thread = threadAct(a, here);
  const view = viewAct(a, here);
  if (thread) return [{ ...thread, primary: true }, ...(view ? [{ ...view, quiet: true }] : [])];
  return view ? [{ ...view, label: "View ask", primary: true }] : [];
}

const undoAct = (label = "Undo"): PlannedAct => ({ kind: "undo", label, undo: true });

/** The whole toast for an answer, a dismissal or a failure, as the member is placed now. */
export function planAskToast(t: ToastData, here: Here): Plan {
  const about = t.about ?? [];
  const one = about.length === 1 ? about[0] : undefined;

  if (t.tone === "fault") {
    const plan: Plan = { text: t.text, tone: "fault", icon: "i-fault", actions: [] };
    const fault = t.fault ?? "refused";
    if (fault === "conflict") {
      const view = viewAct(one, here);
      const thread = threadAct(one, here);
      plan.actions = [...(view ? [{ ...view, primary: true }] : []), ...(thread ? [thread] : [])];
    } else if (fault === "rewritten") {
      if (one?.ask) plan.actions = [{ kind: "review", label: "Review changes", primary: true, ask: one.ask }];
    } else if (fault === "offline") {
      if (t.retry) plan.actions = [{ kind: "retry", label: "Retry", primary: true }];
      plan.summary = "The hub did not answer in time. Nothing changed: check the connection, then try again.";
    }
    if (one) plan.subtitle = whereOf(one);
    return plan;
  }

  if (t.dismissed) {
    return {
      text: one ? `Dismissed ${q(one.title)}` : t.text,
      subtitle: one ? whereOf(one) : undefined,
      tone: "neutral",
      icon: "i-check",
      actions: one ? goActs(one, here) : [],
    };
  }

  // No ask named (an older caller): the words it gave, with Undo when there is something to take back.
  if (!about.length) return { text: t.text, tone: "neutral", icon: "i-check", actions: t.taken ? [undoAct()] : [] };

  if (about.length > 1) {
    return {
      text: toastText(about),
      subtitle: subtitleOf(about),
      tone: "neutral",
      icon: "i-check",
      // Undo all when any answer in it can be taken back; it takes back those alone (`recallableTaken`), never a message
      // already out.
      actions: t.taken && about.some((a) => a.recallable !== false) ? [undoAct("Undo all")] : [],
      rows: about.map((a) => {
        const thread = a.thread ? { kind: "thread" as const, label: "Thread", primary: true, thread: a.thread, project: a.project ?? null } : null;
        const view = a.ask ? { kind: "view" as const, label: "View", ask: a.ask } : null;
        return { label: a.title, actions: [...(thread ? [thread] : []), ...(view ? [view] : [])] };
      }),
    };
  }

  const a = one!;
  const undo = t.taken > 0 && a.recallable !== false ? [undoAct()] : [];
  if (a.kind === "partial" && a.parts?.length) {
    const done = a.parts.filter((p) => p.done).length;
    // Continue opens the ask on its next open part: none when it is open already.
    const go: PlannedAct[] = a.ask && here.ask !== a.ask ? [{ kind: "continue", label: "Continue", primary: true, ask: a.ask }] : [];
    return { text: a.title, tone: "neutral", ring: { done, total: a.parts.length }, parts: a.parts, actions: [...go, ...undo] };
  }
  return { text: toastText(about), subtitle: subtitleOf(about), tone: "neutral", icon: iconOf(a), actions: [...goActs(a, here), ...undo] };
}

/** The sprite icon an answer's toast shows (each drawn in lines). */
function iconOf(a: About): string {
  if (a.kind === "files") return "i-up";
  if (a.kind === "secret") return "i-key";
  return "i-check";
}

// ---- Reading an ask as its toast tells it ---------------------------------------------------------------------------

const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const specOf = (p: Row) => (p.spec ?? {}) as Row;
const kindOf = (p: Row) => str(specOf(p).kind);

const CHANNEL_NAMES: Record<string, string> = { imessage: "iMessage", sendblue: "iMessage", linq: "iMessage", photon: "iMessage", whatsapp: "WhatsApp", telegram: "Telegram", slack: "Slack", discord: "Discord", email: "Email", sms: "SMS" };
/** A channel's name as people say it. */
export const channelName = (c: string): string => CHANNEL_NAMES[c.trim().toLowerCase()] ?? c.trim();

/**
 * What one ask answered was, for its toast: its kind (by the parts answered now and the values sent), and the words
 * each kind says. `taken`: the parts answered now, with the value each was sent with when known. `parts`: every part
 * shown, with whether it is answered after this answer (a multi-part ask answered in part lists them all). `where`:
 * its thread's title and its project's name, read by the caller.
 */
export function aboutAsk(
  ask: Row,
  taken: Array<{ part: Row; value?: Row | null }>,
  ctx: {
    approve: boolean;
    threadTitle?: string;
    /** The ask's project as the app files it (its own, else its thread's); left out, the ask's own. */
    project?: string | null;
    projectName?: string;
    /** Every part shown, in order, and its heading; `done` once answered (now or before). */
    parts?: Array<{ label: string; done: boolean; required: boolean }>;
    /** Notes sent back with a review's no. */
    noteCount?: number;
    /** Where a secret is kept, in words (`Pill`, `Workspace`). */
    secretScope?: string;
  },
): About {
  // Its words as the toast says them: plain, never an agent's markdown (`**`, a code tick, a link's target).
  const base: About = {
    title: plainMarkdownTitle(str(ask.title)) || "Ask",
    approve: ctx.approve,
    ask: str(ask.id) || undefined,
    thread: str(ask.thread) || null,
    threadTitle: plainMarkdownTitle(ctx.threadTitle ?? "") || undefined,
    project: ctx.project !== undefined ? ctx.project : str(ask.project) || null,
    projectName: ctx.projectName || undefined,
  };
  // Answered in part: a required part is still open after this answer.
  const parts = ctx.parts ?? [];
  if (parts.length > 1 && parts.some((p) => p.required && !p.done)) return { ...base, kind: "partial", parts: parts.map((p) => ({ label: plainMarkdownLine(p.label) || p.label, done: p.done })) };
  if (taken.length !== 1) return { ...base, kind: "answer" };
  const { part, value } = taken[0]!;
  const s = specOf(part);
  const v = value ?? {};
  const said = str(v.kind);
  switch (kindOf(part)) {
    case "change":
      // A routine proposal approved is made and turned on, and its answer used, in the same step (`routine.rs`); so is
      // a remote command approved (once or Always), which starts at once: the hub refuses to take either back, so
      // neither offers Undo (an Always is taken back by revoking its approval in Places). Declined, it is taken back
      // as any answer.
      if ((routineOf(part) || isRemoteJobChange(part)) && said !== "no" && ctx.approve) return { ...base, kind: "approval", recallable: false };
      return { ...base, kind: "approval" };
    case "approve":
    case "spend":
    case "script":
    case "rule":
      return { ...base, kind: "approval" };
    case "choice":
    case "pick": {
      const ids = (Array.isArray(v.options) ? (v.options as unknown[]) : []).map(str);
      const picked = choicesOf(part).filter((c) => ids.includes(c.id));
      return picked.length === 1 ? { ...base, kind: "choice", choiceLabel: plainMarkdownLine(picked[0]!.label) || picked[0]!.label } : { ...base, kind: "answer" };
    }
    case "draft":
      return {
        ...base,
        kind: "draft",
        recipient: str(s.recipient) || undefined,
        channelName: str(s.channel) ? channelName(str(s.channel)) : undefined,
        // A message gone out is out: Undo only where the ask says it can be recalled.
        recallable: said === "no" ? true : s.recallable === true,
      };
    case "page":
    case "sign_off":
      if (said === "no" && ctx.noteCount) return { ...base, kind: "notes", noteCount: ctx.noteCount, approve: false };
      return { ...base, kind: said === "no" ? "approval" : "signoff" };
    case "secret":
      return { ...base, kind: "secret", secretName: str(v.saved) || str(s.name) || undefined, secretScope: ctx.secretScope };
    case "file": {
      const files = Array.isArray(v.files) ? (v.files as unknown[]).length : 0;
      return files ? { ...base, kind: "files", fileCount: files } : { ...base, kind: "answer" };
    }
    default:
      return { ...base, kind: said === "yes" || said === "no" ? "approval" : "answer" };
  }
}
