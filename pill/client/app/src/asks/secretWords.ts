// The secret ask's words (SECRET_ASK_UNIFIED_SPEC.md, Copy), and what a `secret` part says of itself: its facts, who can
// use it, how it was kept. Pure: no page, no store. Never a value, a length or a piece of one: only names, and words
// about where a value goes.

import type { Row } from "@pill/sync";

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** How a `secret` part's answer was kept, as the hub writes it (`AnswerValue::Given.how_kept`). */
export type HowKept = "saved" | "replaced" | "used_saved";

/** Every string the secret ask shows that takes no name. */
export const SAY = {
  kind: "Secret",
  paste: "Paste the value",
  pasteNew: "Paste the new value",
  exists: "Saved already",
  asked: "Asked for",
  srHint: "Covered on screen. A screen reader still reads it aloud.",
  noText: "The clipboard has no text to paste.",
  whyEmpty: "Paste the value to save it.",
  whyNew: "Paste the new value to replace the saved one.",
  whyPick: "Pick a saved secret to use it.",
  tooBig: "That is more than a secret holds here (64 KB). Check what was pasted.",
  failedNew: "Your hub could not save the secret. Nothing was kept. Try again.",
  failed: "Your hub could not save the secret. The one saved before is untouched. Try again.",
  notSaved: "This value was not saved.",
  move: "Move it to the secret field",
  asWords: "Send as words",
  moved: "Moved to the secret field. Check it, then save.",
  howLabel: "How to answer",
  pasteOne: "New value",
  useSaved: "From vault",
  locked: "Vault locked",
  namesOnly: "Names only",
  replaceLead: "Everything that uses it gets the new value from now on. This cannot be undone.",
  keepSaved: "Keep the saved one",
  replace: "Replace",
  save: "Save secret",
  choose: "Choose",
  saving: "Saving",
  replacing: "Replacing",
  sending: "Sending",
  inWords: "Answer in words",
  withSecret: "Answer with a secret",
  sendAnswer: "Send answer",
  yourAnswer: "Your answer",
  writeAnswer: "Write your answer",
  answeredInWords: "You answered in words",
  rowAnsweredInWords: "Answered in words",
  manage: "Manage or remove saved secrets in Settings.",
  shown: "Secret shown",
  hidden: "Secret hidden",
  cleared: "Cleared",
} as const;

/** "Kept encrypted on your hub. WHO is told …", or while a saved one is picked, its second sentence alone. */
export const trustLine = (who: string, picking: boolean): string =>
  `${picking ? "" : "Kept encrypted on your hub. "}${who} is told its name, never the value, and only the name is written in the thread.`;

/** The asker's name in the middle of a sentence: a role's own name as it is, "The assistant" from a small letter. */
export const whoMid = (who: string): string => (/^The\s/.test(who) ? `t${who.slice(1)}` : who);

/** The help under "Used as": the asker's intent, never a promise (Open point 4). */
export const aliasHelp = (who: string): string => `The environment variable ${whoMid(who)} means to use it as. It is saved under the name above.`;

/** Who gains it when a saved one is used: the asking project alone, as whatever could use it still can. "" where that is no one. */
export const whoGains = (at: ReachAt): string => (at.own ? `${at.own} added` : at.ownPending ? "This project added" : "");

/** The guard's sentence in a secret part's answer bar, where words answer the ask. */
export const looksLine = (who: string): string => `This looks like a secret. Words are kept with the ask, and ${whoMid(who)} reads them.`;

/** The guard's sentence over the thread's composer, where words are a message to the thread (Hive, Step 3 ruling). */
export const LOOKS_IN_THREAD = "This looks like a secret. Words are kept with the thread.";

/** A name this ask's work cannot save or use (another project's, behind a wall, or refused for it already). */
export const blockedLine = (name: string, who: string): string => `Your hub keeps ${name} for other work, so this ask cannot save or use it. ${who} has to ask for another name.`;

/** Why the Paste button could not read the clipboard, and how to paste instead. */
export function deniedLine(phone: boolean, mac: boolean): string {
  return phone ? "Pasting needs your permission. Press and hold the field, then Paste." : `Pasting needs your permission. Press ${mac ? "⌘V" : "Ctrl+V"} in the field instead.`;
}

/** Whether this device is a Mac (or an iPhone or iPad) by what the browser says of it: ⌘ in place of Ctrl. */
export function onMac(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return /mac|iphone|ipad/i.test(nav.userAgentData?.platform ?? nav.platform ?? "");
}

/** An address the link may go to and its words: `https:`, parsing, with no user name or password. Else none. */
export function hostPath(url: unknown): { host: string; path: string; href: string } | null {
  const raw = str(url);
  if (!raw || /\s/.test(raw)) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || !u.hostname || u.username || u.password) return null;
    return { host: u.host, path: (u.pathname === "/" ? "" : u.pathname) + u.search, href: u.href };
  } catch {
    return null;
  }
}

/** A `secret` part's spec, as its card draws it. */
export interface SecretSpec {
  /** The name it is kept under. */
  name: string;
  /** What it is and what it is for: the part's question. */
  what: string;
  service: string;
  /** Where to make one, when it is a plain `https:` address. */
  setup: { host: string; path: string; href: string } | null;
  /** The environment variable the asker means to use it as: a hint. */
  env: string;
  /** Who reaches a new one: `project`, `workspace`, or the hub's default (`""`). */
  scope: "project" | "workspace" | "";
  /** What kind of secret it asks for (VC-3): `generic` for a plain value, as every secret part was before. */
  kind: "generic" | "api_key" | "password" | "totp" | "card" | "custom";
  /** The label the asker gave it (`Travel card`), or "". */
  label: string;
  /** A custom secret's fields, as the hub sent them (read by `fieldSpecsOf`). */
  fields: unknown[];
}

const KINDS = ["generic", "api_key", "password", "totp", "card", "custom"] as const;

/** Whether a part asks for a typed secret drawn as several fields (a card, a password, a one-time code, a custom one). */
export const isTypedSecret = (s: Pick<SecretSpec, "kind">): boolean => s.kind === "card" || s.kind === "password" || s.kind === "totp" || s.kind === "custom";

export function secretSpec(spec: Row | null | undefined): SecretSpec {
  const s = spec ?? {};
  const scope = str(s.scope);
  const kind = (KINDS as readonly string[]).includes(str(s.secret_kind)) ? (str(s.secret_kind) as SecretSpec["kind"]) : "generic";
  return {
    name: str(s.name),
    what: str(s.what),
    service: str(s.service),
    setup: hostPath(s.setup_url),
    env: str(s.env),
    scope: scope === "project" || scope === "workspace" ? scope : "",
    kind,
    label: str(s.label),
    fields: Array.isArray(s.fields) ? (s.fields as unknown[]) : [],
  };
}

/** What each typed kind is asked as when the asker gave no words. */
const ADD: Record<SecretSpec["kind"], string> = { generic: "", api_key: "Add the API key", password: "Add a password", totp: "Add a one-time code key", card: "Add a card", custom: "Add a secret" };

/** The part's question: the asker's `what`, or "Add the secret NAME" (or the kind's own words) when it gave none. */
export const secretQuestion = (s: Pick<SecretSpec, "what" | "name"> & Partial<Pick<SecretSpec, "kind" | "label">>): string =>
  s.what ||
  (s.kind === "api_key" ? `Add the API key ${s.name}` : s.kind && s.kind !== "generic" ? (s.label ? `${ADD[s.kind]}: ${s.label}` : ADD[s.kind]) : `Add the secret ${s.name}`);

/**
 * Where it stands, for the sentences about who can use it, by project name (`secretNames.ts` `askReach` works them out
 * as the hub does): who a new secret is kept for (null: the workspace, unless `ownerPending`), and the work's own
 * project (null: none, or not named yet).
 */
export interface ReachAt {
  /** The project a new secret is kept for, or null when it is kept for the workspace (every project not sealed). */
  owner: string | null;
  /** A new secret is kept for a project the copy has no row for yet: its name is not known here, so it is said as
   *  "this project", never as the workspace's every project, and never by its id. */
  ownerPending: boolean;
  /** The asking work's own project, or null for work of no project (or one not named yet: `ownPending`). */
  own: string | null;
  /** The work's own project is one the copy has no row for yet: said as "this project", never as no project at all. */
  ownPending: boolean;
}

/**
 * Who can use the secret once it is saved, said before it is (the fact "Who can use it"), as the hub keeps it: a new
 * one for its owner; one kept already only gains the asking project, whatever reached it still does.
 */
export function whoCanUse(at: ReachAt, exists: boolean): string {
  if (exists) return at.own ? `${at.own} is added. Whatever can use it now still can.` : at.ownPending ? "This project is added. Whatever can use it now still can." : "Whatever can use it now still can.";
  if (at.owner) return `${at.owner} only`;
  return at.ownerPending ? "This project only" : "Every project that is not sealed";
}

/** The same, after the answer: one short sentence under the done line. */
export function reachDone(how: HowKept, at: ReachAt): string {
  if (how === "replaced" || how === "used_saved") return at.own ? `${at.own} can use it now.` : at.ownPending ? "This project can use it now." : "Whatever could use it still can.";
  if (at.owner) return `${at.owner} can use it.`;
  return at.ownerPending ? "This project can use it." : "Every project that is not sealed can use it.";
}

/** The done line's lead before the name: "Saved as ", "Replaced ", "Using saved ". */
export const DONE: Readonly<Record<HowKept, string>> = { saved: "Saved as ", replaced: "Replaced ", used_saved: "Using saved " };

/**
 * How an answered `secret` part was kept: the hub's `how_kept`, else (a row written before it was kept) "saved" where
 * `fresh`, else "used_saved", which is true of a replaced one too (Open point 16). None when it was answered in words.
 */
export function howKeptOf(value: Row | null | undefined): HowKept | null {
  const v = value ?? {};
  if (str(v.kind) !== "given") return null;
  const how = str(v.how_kept);
  if (how === "saved" || how === "replaced" || how === "used_saved") return how;
  return v.fresh === true ? "saved" : "used_saved";
}

/** What an answered `secret` part says of its answer, in a row or a card: the name and how, or that words were sent. */
export function secretDoneWords(part: Row): string {
  const value = ((part.answer as Row | undefined)?.value ?? {}) as Row;
  if (str(value.kind) === "text") return SAY.rowAnsweredInWords;
  // Anything but words or a secret kept (an answer the record took some other way) says only that it was answered.
  if (str(value.kind) !== "given") return "Answered";
  const name = str(value.kept) || str(((part.spec ?? {}) as Row).name);
  const how = howKeptOf(value) ?? "used_saved";
  return name ? `${DONE[how]}${name}` : "Saved";
}

/** The primary's words, by how the member is answering and what is picked. */
export function primaryWords(mode: "paste" | "saved", exists: boolean, name: string, picked: string): string {
  if (mode === "saved") return picked ? `Use ${picked}` : SAY.choose;
  return exists ? `Replace ${name}` : SAY.save;
}

/** While the answer is on its way: "Saving" (a new name), "Replacing" (over a saved one), "Sending" (a saved one used). */
export function sendingWords(mode: "paste" | "saved", exists: boolean): string {
  if (mode === "saved") return SAY.sending;
  return exists ? SAY.replacing : SAY.saving;
}

/** Why the primary cannot be pressed, said when it is. */
export function whyNot(mode: "paste" | "saved", exists: boolean): string {
  if (mode === "saved") return SAY.whyPick;
  return exists ? SAY.whyNew : SAY.whyEmpty;
}
