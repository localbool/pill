// The open session format, checked in the browser before anything is sent:
// the same rules, in the same words, as the hub's strict reader
// (`crates/hub/src/memory_import.rs` `parse`, `session_head`, `entry_of`)
// and the bounds of `crates/proto/src/session_format.rs`. A file the hub
// would refuse is shown as refused here first, line by line.

import "../i18n/catalogs/en/memory";
import { t } from "../i18n/t";

export const SESSION_VERSION = 1;
export const SESSION_SUFFIX = ".session.jsonl";
export const FILES_MOST = 100;
export const FILE_BYTES_MOST = 8 << 20;
export const BATCH_BYTES_MOST = 12 << 20;
export const LINE_BYTES_MOST = 1 << 20;
export const PROBLEMS_MOST = 20;
export const ID_MOST = 200;

/** What `memory.detect` says of the format, all of it optional (an older hub says less). */
export type FormatInfo = {
  version?: number;
  suffix?: string;
  example?: string;
  schema?: unknown;
  files_most?: number;
  file_bytes_most?: number;
  batch_bytes_most?: number;
};

export type Checked = { name: string; ok: boolean; id?: string; entries: number; problems: string[] };

const encoder = new TextEncoder();
/** Bytes as the hub counts them: UTF-8. */
export function bytesOf(text: string): number {
  return encoder.encode(text).length;
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

class Problems {
  told: string[] = [];
  more = 0;
  add(line: number, what: string): void {
    if (this.told.length < PROBLEMS_MOST) this.told.push(line === 0 ? what : t("memory.sessionFormat.line", { line: `${line}`, what }));
    else this.more += 1;
  }
  get none(): boolean {
    return this.told.length === 0 && this.more === 0;
  }
  done(): string[] {
    return this.more > 0 ? [...this.told, t("memory.sessionFormat.more", { more: this.more })] : this.told;
  }
}

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|([+-])(\d{2}):(\d{2}))$/;

/** Whether `text` is a time in RFC 3339 with a zone, as chrono reads one. */
export function isRfc3339(text: string): boolean {
  const m = RFC3339.exec(text);
  if (!m) return false;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number) as [number, number, number, number, number, number];
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = mo === 2 && leap ? 29 : (DAYS[mo - 1] ?? 0);
  if (mo < 1 || mo > 12 || d < 1 || d > days || h > 23 || mi > 59 || s > 60) return false;
  if (m[9] && (Number(m[10]) > 23 || Number(m[11]) > 59)) return false;
  return true;
}

type Obj = Record<string, unknown>;
const has = (o: Obj, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const got = (o: Obj, k: string): unknown => (has(o, k) ? o[k] : undefined);
/** Absent and null are both none, as serde reads `Option`. */
const none = (v: unknown) => v === undefined || v === null;

function timeProblem(value: unknown): string | null {
  if (typeof value !== "string") return t("memory.sessionFormat.timeStringRfc3339Zone");
  return isRfc3339(value) ? null : t("memory.sessionFormat.notTimeRfc3339Zone", { value });
}

/** An optional string field: none, or a string. */
function textOf(o: Obj, field: string, wrong: string[]): string | undefined {
  const v = got(o, field);
  if (none(v)) return undefined;
  if (typeof v === "string") return v;
  wrong.push(t("memory.sessionFormat.string", { field }));
  return undefined;
}

/** How serde_json shows a value in a message. */
const shown = (v: unknown) => (v === undefined ? "null" : JSON.stringify(v));

function sessionHead(o: Obj, raw: string): string[] {
  const wrong: string[] = [];
  const version = got(o, "pill_session");
  if (version === undefined) wrong.push(`the first line is the session: \`{"pill_session": ${SESSION_VERSION}, "id": ...}\``);
  // serde reads `1.0` as a float, not the version: the line itself says which it was.
  else if (version !== SESSION_VERSION || !/"pill_session"\s*:\s*1(?![.eE\d])/.test(raw)) wrong.push(`\`pill_session\` is ${SESSION_VERSION}, the format's version, not ${shown(version)}`);
  const id = got(o, "id");
  if (id === undefined) wrong.push(t("memory.sessionFormat.sessionNeedsId"));
  else if (typeof id !== "string") wrong.push(t("memory.sessionFormat.idString"));
  else if (!id.trim()) wrong.push(t("memory.sessionFormat.idCannotEmpty"));
  else if ([...id].length > ID_MOST) wrong.push(t("memory.sessionFormat.idMostCharacters", { idMost: ID_MOST }));
  else if (CONTROL.test(id)) wrong.push(t("memory.sessionFormat.idHasNoControlCharacters"));
  for (const field of ["title", "tool", "model", "folder", "group", "parent"]) textOf(o, field, wrong);
  for (const field of ["started_at", "ended_at"]) {
    const at = got(o, field);
    if (none(at)) continue;
    const p = timeProblem(at);
    if (p) wrong.push(`\`${field}\`: ${p}`);
  }
  return wrong;
}

function entryProblems(o: Obj): string[] {
  const wrong: string[] = [];
  const note = textOf(o, "note", wrong);
  const words = textOf(o, "text", wrong);
  const thinking = textOf(o, "thinking", wrong);
  const action = textOf(o, "action", wrong);
  const name = textOf(o, "name", wrong);
  for (const field of ["tool", "input", "output"]) textOf(o, field, wrong);
  const rawFrom = got(o, "from");
  let from: string | undefined;
  if (!none(rawFrom)) {
    if (typeof rawFrom !== "string") wrong.push(t("memory.sessionFormat.stringPersonAgentOther"));
    else if (rawFrom === "person" || rawFrom === "agent" || rawFrom === "other") from = rawFrom;
    else wrong.push(t("memory.sessionFormat.personAgentOtherNot", { rawFrom }));
  }
  if (note === undefined) {
    if (from === undefined && !has(o, "from")) wrong.push(t("memory.sessionFormat.entryNeedsPersonAgentOther"));
    if (words === undefined && thinking === undefined && action === undefined) wrong.push(t("memory.sessionFormat.entrySaysSomethingTextThinking"));
    if (from === "other" && !name?.trim()) wrong.push(t("memory.sessionFormat.entryOtherSaysWhoName"));
  }
  const failed = got(o, "failed");
  if (!none(failed) && typeof failed !== "boolean") wrong.push(t("memory.sessionFormat.failedTrueFalse"));
  const at = got(o, "at");
  if (!none(at)) {
    const p = timeProblem(at);
    if (p) wrong.push(`\`at\`: ${p}`);
  }
  const files = got(o, "files");
  if (!none(files)) {
    if (!Array.isArray(files)) wrong.push(t("memory.sessionFormat.filesListPaths"));
    else
      for (const f of files) {
        if (typeof f !== "string") wrong.push(t("memory.sessionFormat.filesListPaths"));
        else if (f.startsWith("/") || f.split("/").includes("..")) wrong.push(t("memory.sessionFormat.filesPathsUnderSessionsFile", { f }));
      }
  }
  return wrong;
}

/** A file's size bound as the hub words it. */
const sizeWords = (most: number) => t("memory.sessionFormat.fileMost", { v: most >= 1 << 20 ? `${Math.floor(most / (1 << 20))} MiB` : t("memory.sessionFormat.bytes", { most }) });

/** The name's own problems, the same for any file. */
function nameProblems(name: string, problems: Problems): void {
  if (!name.endsWith(SESSION_SUFFIX) || name.length <= SESSION_SUFFIX.length) problems.add(0, t("memory.sessionFormat.sessionFilesNameEnds", { sessionSuffix: SESSION_SUFFIX }));
  if ([...name].length > 255 || CONTROL.test(name)) problems.add(0, t("memory.sessionFormat.filesNameMost255Characters"));
}

/** A file over the hub's size bound, refused from its size alone, without reading it in. */
export function tooBig(name: string, most = FILE_BYTES_MOST): Checked {
  const problems = new Problems();
  nameProblems(name, problems);
  problems.add(0, sizeWords(most));
  return { name, ok: false, entries: 0, problems: problems.done() };
}

/** One file, read as the hub reads it: right whole, or what is wrong on which line. */
export function checkSession(name: string, text: string, most = FILE_BYTES_MOST): Checked {
  const problems = new Problems();
  nameProblems(name, problems);
  if (text.length > most || bytesOf(text) > most) {
    problems.add(0, sizeWords(most));
    return { name, ok: false, entries: 0, problems: problems.done() };
  }
  let body = text.endsWith("\n") ? text.slice(0, -1) : text;
  if (body.endsWith("\r")) body = body.slice(0, -1);
  if (!body.trim()) {
    problems.add(0, t("memory.sessionFormat.fileEmptyFirstLineSession"));
    return { name, ok: false, entries: 0, problems: problems.done() };
  }
  let head: Obj | null = null;
  let entries = 0;
  const lines = body.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const number = i + 1;
    let line = lines[i]!;
    if (line.endsWith("\r")) line = line.slice(0, -1);
    // A UTF-16 unit is at most 3 bytes: only a long line needs counting.
    if (line.length * 3 > LINE_BYTES_MOST && bytesOf(line) > LINE_BYTES_MOST) {
      problems.add(number, t("memory.sessionFormat.lineMostMib", { lineBytesMost: LINE_BYTES_MOST >> 20 }));
      continue;
    }
    if (!line.trim()) {
      problems.add(number, t("memory.sessionFormat.blankLineEveryLineOne"));
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      problems.add(number, t("memory.sessionFormat.notJson"));
      continue;
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      problems.add(number, t("memory.sessionFormat.notJsonObject"));
      continue;
    }
    const o = value as Obj;
    if (i === 0) {
      const wrong = sessionHead(o, line);
      if (wrong.length) wrong.forEach((w) => problems.add(number, w));
      else head = o;
      continue;
    }
    const wrong = entryProblems(o);
    if (wrong.length) wrong.forEach((w) => problems.add(number, w));
    else entries += 1;
  }
  if (head && entries === 0 && problems.none) problems.add(0, t("memory.sessionFormat.sessionHasNoEntriesEvery"));
  const ok = !!head && problems.none;
  return { name, ok, ...(head ? { id: String(head.id) } : {}), entries: ok ? entries : 0, problems: problems.done() };
}

/** Each file checked, and a session id given twice refused the second time, as the hub refuses it in one upload. */
export function checkAll(files: Array<{ name: string; text: string }>): Checked[] {
  const check = sessionChecker();
  return files.map((f) => check(f.name, f.text));
}

/**
 * Files checked one at a time, as they are read: each as `checkSession` reads it, and a session id seen in an
 * earlier file refused. So a folder is checked without holding every file's text at once.
 */
export function sessionChecker(most = FILE_BYTES_MOST): (name: string, text: string) => Checked {
  const ids = new Map<string, string>();
  return (name, text) => {
    const c = checkSession(name, text, most);
    if (!c.ok || c.id === undefined) return c;
    const before = ids.get(c.id);
    if (before !== undefined) return { name, ok: false, id: c.id, entries: 0, problems: [t("memory.sessionFormat.sessionTooIdOneSession", { id: c.id, before })] };
    ids.set(c.id, name);
    return c;
  };
}

/** Files split into uploads the hub takes: each at most `filesMost` files and `bytesMost` bytes together. */
export function batches<T extends { bytes: number }>(files: T[], filesMost = FILES_MOST, bytesMost = BATCH_BYTES_MOST): T[][] {
  const out: T[][] = [];
  let now: T[] = [];
  let size = 0;
  for (const f of files) {
    if (now.length && (now.length >= filesMost || size + f.bytes > bytesMost)) {
      out.push(now);
      now = [];
      size = 0;
    }
    now.push(f);
    size += f.bytes;
  }
  if (now.length) out.push(now);
  return out;
}

/** Of what a folder holds, the session files, and how many others were passed over. */
export function sessionFilesOf<T extends { name: string }>(files: T[]): { sessions: T[]; skipped: number } {
  const sessions = files.filter((f) => f.name.endsWith(SESSION_SUFFIX) && !f.name.startsWith("."));
  return { sessions, skipped: files.length - sessions.length };
}

/** Problem words as runs of text and code: the hub writes a field or a value in backticks. */
export function codeRuns(text: string): Array<{ code: boolean; text: string }> {
  return text.split("`").map((t, i) => ({ code: i % 2 === 1, text: t })).filter((r) => r.text !== "");
}

/** The example and schema the hub ships (`OPEN_SESSION_EXAMPLE`, `OPEN_SESSION_SCHEMA`), for a hub that does not say them. */
export const FALLBACK_EXAMPLE = `{"pill_session": 1, "id": "2026-03-04-gateway-fix", "title": "Client address in the proxy", "started_at": "2026-03-04T09:12:00Z", "ended_at": "2026-03-04T10:40:00Z", "tool": "the program it was done in", "model": "the model it ran on", "folder": "/where/it/worked"}
{"from": "person", "text": "Why does the gateway log the proxy's address?", "at": "2026-03-04T09:12:00Z"}
{"from": "agent", "thinking": "The header is read after the proxy rewrites it."}
{"from": "agent", "action": "Ran the tests", "tool": "shell", "input": "go test ./gateway", "output": "FAIL ...", "failed": true}
{"from": "agent", "text": "It reads the wrong header. The fix is two lines."}
{"from": "other", "name": "Reviewer", "text": "Checked."}
{"note": "Compacted", "text": "What it went on from."}
`;

export const FALLBACK_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "pill.dev open session format, version 1",
  $defs: {
    time: { type: "string", description: "RFC 3339, with a zone" },
    session: {
      type: "object",
      required: ["pill_session", "id"],
      properties: {
        pill_session: { const: 1 },
        id: { type: "string", minLength: 1, maxLength: 200 },
        title: { type: "string" },
        started_at: { $ref: "#/$defs/time" },
        ended_at: { $ref: "#/$defs/time" },
        tool: { type: "string" },
        model: { type: "string" },
        folder: { type: "string" },
        group: { type: "string" },
        parent: { type: "string" },
      },
    },
    entry: {
      type: "object",
      oneOf: [
        { required: ["note"], properties: { note: { type: "string" }, text: { type: "string" } } },
        {
          required: ["from"],
          anyOf: [{ required: ["text"] }, { required: ["thinking"] }, { required: ["action"] }],
          properties: {
            from: { enum: ["person", "agent", "other"] },
            name: { type: "string", description: "who it was, needed for `other`" },
            text: { type: "string" },
            thinking: { type: "string" },
            action: { type: "string" },
            tool: { type: "string" },
            input: { type: "string" },
            output: { type: "string" },
            failed: { type: "boolean" },
            files: { type: "array", items: { type: "string" } },
          },
        },
      ],
      properties: { at: { $ref: "#/$defs/time" } },
    },
  },
};

/** What to hand an agent so it writes past sessions in the format: the rules, the schema and an example. */
export function agentPrompt(format?: FormatInfo | null): string {
  const suffix = format?.suffix || SESSION_SUFFIX;
  const version = format?.version ?? SESSION_VERSION;
  const fileMiB = (format?.file_bytes_most ?? FILE_BYTES_MOST) / (1 << 20);
  const schema = format?.schema && typeof format.schema === "object" ? format.schema : FALLBACK_SCHEMA;
  const example = (typeof format?.example === "string" && format.example.trim() ? format.example : FALLBACK_EXAMPLE).trimEnd();
  return [
    `Convert my past agent sessions into pill.dev's open session format, version ${version}, so I can upload them to pill.dev's Memory.`,
    "",
    "Rules:",
    `- One file per session, named \`<id>${suffix}\`, UTF-8, one JSON object per line. No blank lines.`,
    `- Line 1 is the session: {"pill_session": ${version}, "id": "..."}. \`id\` is unique, 1 to ${ID_MOST} characters. Optional: title, started_at, ended_at, tool, model, folder, group, parent (all strings).`,
    '- Every later line is one entry, in order. An entry has `from`: "person", "agent" or "other" (an "other" entry also needs `name`), and at least one of `text`, `thinking` or `action`. Optional: tool, input, output (strings), failed (true or false), files (paths relative to the session, never starting with / and never with ..), at.',
    '- A note line instead: {"note": "Compacted", "text": "..."}.',
    "- Every time is RFC 3339 with a zone, like 2026-03-04T09:12:00Z.",
    "- A session has at least one entry. Other fields on a line are kept as they are.",
    `- At most ${fileMiB} MiB per file and ${LINE_BYTES_MOST >> 20} MiB per line: split a longer session into parts that share a \`group\`.`,
    "- Keep what was said word for word. Leave out nothing that was said, and add nothing that was not.",
    "",
    "JSON Schema of one line (line 1 is `session`, every later line is `entry`):",
    "```json",
    JSON.stringify(schema, null, 2),
    "```",
    "",
    `Example file, \`2026-03-04-gateway-fix${suffix}\`:`,
    "```jsonl",
    example,
    "```",
  ].join("\n");
}
