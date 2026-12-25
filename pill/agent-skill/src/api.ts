// What an agent does every day, each made of the hub's own reads and commands: used by the command line and by the
// MCP server alike.

import { closeSync, existsSync, openSync, readSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";

import { rowId, ulid } from "../../client/sync/src/ids.js";
import type { Client } from "./client.js";
import type { Obj } from "./codec.js";
import { NotPaired, Refused, Usage, wordsOf } from "./errors.js";

const IN_APP = "dev.pill.inapp";
const MIME: Readonly<Record<string, string>> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".heic": "image/heic", ".svg": "image/svg+xml",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".wav": "audio/wav",
  ".pdf": "application/pdf", ".md": "text/markdown", ".txt": "text/plain", ".csv": "text/csv", ".json": "application/json", ".html": "text/html", ".zip": "application/zip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** The named fields of a row that are there and not empty. */
function pick(row: Obj, fields: readonly string[]): Obj {
  const out: Obj = {};
  for (const f of fields) if (row[f] !== undefined && row[f] !== null && row[f] !== "") out[f] = row[f];
  return out;
}

const time = (ms: unknown): string | undefined => (typeof ms === "number" ? new Date(ms).toISOString() : undefined);
/** An object without its undefined fields: what a read's arguments are given as. */
const given = (args: Obj): Obj => Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));

export class Api {
  /** One file goes up at a time: several at once would pass what a relay holds of a stream. */
  private uploads: Promise<unknown> = Promise.resolve();

  constructor(readonly client: Client) {}

  // ---------------------------------------------------------------- who and where

  /**
   * Who this agent is to the hub. While a link waits for approval, and once it came to nothing, that is what is said
   * (`pairing`), never an earlier pairing as if it were the new one's (`earlier_pairing`, which still works).
   */
  async whoami(): Promise<Obj> {
    const { store } = this.client;
    const paired = store.peek();
    const last = store.pairing();
    if (last) {
      const earlier = paired ? { earlier_pairing: pick(paired, ["name", "platform", "device", "paired_at"]) } : {};
      const next =
        last.state === "waiting"
          ? "Ask the user to approve it in Pill: Settings -> External Agents. Then run whoami again. Do not ask for another link while this one waits."
          : "Stop: this link will not work. Tell the user why, and pair again only if they give you a new link.";
      return {
        ...(paired ? {} : { paired: false }),
        pairing: last.state,
        name: last.name,
        ...(last.state === "waiting" ? { until: time(last.until) } : { reason: last.reason, ended_at: time(last.ended_at) }),
        ...earlier,
        next,
      };
    }
    if (!paired) {
      try {
        store.paired();
      } catch (e) {
        return { paired: false, pairing: "none", next: wordsOf(e) };
      }
    }
    return this.me();
  }

  private async me(): Promise<Obj> {
    const paired = this.client.store.paired();
    const line = await this.client.open();
    const { rows } = await this.client.rows("members", { id: paired.member });
    const { connection } = paired;
    return {
      paired: true,
      connected: true,
      name: paired.name,
      platform: paired.platform,
      device: paired.device,
      member: pick(rows?.[0] ?? { id: paired.member }, ["id", "name"]),
      hub: connection.mode === "relay" ? { through: connection.relayUrl, end_to_end_encrypted: true } : { at: connection.url },
      hub_version: line.welcome.app_version,
      agent_version: AGENT_VERSION,
      paired_at: paired.paired_at,
    };
  }

  async status(): Promise<Obj> {
    const [me, projects, inbox, running] = await Promise.all([this.me(), this.projects(), this.inbox(), this.threads({ state: "running" })]);
    return { ...me, projects, waiting_on_the_member: inbox.asks.map((a: Obj) => pick(a, ["id", "title", "project"])), running_threads: running };
  }

  async projects(): Promise<Obj[]> {
    const { rows } = await this.client.rows("projects", { limit: 1000 });
    return rows.map((r: Obj) => pick(r, ["id", "name", "description", "state"]));
  }

  /** A project's id, from its id, its name, or enough of its name to tell it: to look in, never to write to. */
  async project(said: string): Promise<string> {
    return PROJECT_ID.test(said) ? said : oneOf(await this.projects(), said, (name, want) => name.includes(want)).id;
  }

  /** The project something is written to: by its id, its name, or whole words of it, so `Shop` is never `Workshop`. */
  async projectFor(said: string): Promise<{ id: string; name?: string }> {
    const all = await this.projects();
    // An id the list lacks is the hub's to refuse.
    if (PROJECT_ID.test(said)) return { id: said, name: all.find((p) => p.id === said)?.name };
    const { id, name } = oneOf(all, said, (has, want) => /[\p{L}\p{N}]/u.test(want) && `\n${wordsIn(has)}\n`.includes(`\n${wordsIn(want)}\n`));
    return { id, name };
  }

  private async at(project: string | undefined): Promise<Obj> {
    return project ? { project: await this.project(project) } : {};
  }

  async outcomes(project?: string): Promise<Obj[]> {
    const { rows } = await this.client.rows("outcomes", { ...(await this.at(project)), limit: 1000 });
    return rows.map((r: Obj) => ({ ...pick(r, ["id", "title", "project", "parent", "state"]), ...(r.statement?.text ? { statement: r.statement.text } : {}) }));
  }

  // ---------------------------------------------------------------- threads

  /** Threads, the last spoken in first. */
  async threads(opts: { project?: string; state?: string; limit?: number } = {}): Promise<Obj[]> {
    const at = await this.at(opts.project);
    const limit = opts.limit ?? 20;
    let rows: Obj[];
    if (opts.state) {
      // To a member the record lists rows by id, not by when: all in that state are read, then put in order.
      rows = (await this.client.rows("threads", { ...at, state: opts.state, limit: 1000 })).rows;
      rows.sort((a, b) => (b.last_at ?? 0) - (a.last_at ?? 0));
    } else {
      const page = await this.client.get("threads_page", { ...at, bucket: "all", limit: Math.min(Math.max(limit, 1), 200) });
      rows = page.rows.filter((r: Obj) => r.kind === "thread").map((r: Obj) => r.row);
    }
    return rows.slice(0, limit).map((r) => ({ ...pick(r, ["id", "title", "project", "state", "last_line"]), last_at: time(r.last_at) }));
  }

  /** What was said in a thread, oldest first: messages, replies, and (named only) what its agent did. */
  async readThread(thread: string, opts: { limit?: number; before?: number } = {}): Promise<Obj> {
    const [page, { rows }] = await Promise.all([
      this.client.open().then((line) => line.request(given({ t: "page", thread, limit: opts.limit ?? 200, before: opts.before }))),
      this.client.rows("threads", { id: thread }),
    ]);
    const row: Obj = rows?.[0] ?? {};
    const first = page.pieces?.[0];
    return {
      thread,
      ...pick(row, ["title", "project", "state"]),
      entries: entriesOf(page.pieces ?? []),
      ...(page.has_older && first ? { older: { before: first.first || first.seq } } : {}),
    };
  }

  /**
   * Sends words and files to a thread, or to a project: that starts a new discussion with its Hive, whose agent takes
   * it from there.
   */
  async send(to: string, text: string, files: string[] = [], title = ""): Promise<Obj> {
    if (!text.trim() && !files.length) throw new Usage("Say something to send, or give a --file.");
    let thread = to;
    // Before a discussion is made for it: one whose file is not there makes none.
    const project = /^thr_/.test(to) ? null : await this.projectFor(to);
    const attachments = await this.uploadAll(files);
    if (project) {
      thread = rowId("thr_");
      await this.client.command("thread.create", { id: thread, project: project.id, title });
    }
    if (attachments.length) await this.client.command("thread.send_attached", { thread, text, attachments });
    else await this.client.command("thread.send", { thread, text });
    return { sent: true, thread, started: !!project, ...(project ? { project } : {}), ...(attachments.length ? { attachments } : {}), next: `read-thread ${thread}` };
  }

  /** The member's own assistant, on their In-app channel. */
  private async inAppChannel(): Promise<string> {
    const { rows } = await this.client.rows("channels", { limit: 1000 });
    const channel = rows.find((r: Obj) => r.plugin === IN_APP);
    if (!channel) throw new Refused("The In-app channel is off, so the assistant can't be messaged here. It is turned on in Pill, under Channels. Or send to a project or thread instead.");
    return channel.name;
  }

  async assistant(text: string, files: string[] = []): Promise<Obj> {
    if (!text.trim() && !files.length) throw new Usage("Say something to send, or give a --file.");
    const channel = await this.inAppChannel();
    const attachments = await this.uploadAll(files);
    await this.client.command("channel.in_app_send", { channel, text, client_msg_id: ulid(), ...(attachments.length ? { attachments } : {}) });
    return { sent: true, to: "assistant", next: "assistant" };
  }

  async assistantFeed(limit?: number): Promise<any> {
    return this.client.read("channel.in_app_feed", given({ limit }));
  }

  // ---------------------------------------------------------------- the Inbox

  async inbox(project?: string): Promise<Obj> {
    const at = await this.at(project);
    // Said to be open ones: a member is otherwise given every one there ever was.
    const open = { ...at, state: "open", limit: 1000 };
    const [asks, notices] = await Promise.all([this.client.rows("asks", { ...open, view: "full" }), this.client.rows("notices", open)]);
    const newest = [...notices.rows].sort((a: Obj, b: Obj) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 50);
    return { asks: asks.rows.map(askOf), notices: newest.map((n: Obj) => ({ ...pick(n, ["id", "text", "project", "thread"]), at: time(n.at) })) };
  }

  /**
   * Answers one part of an ask in the member's name. `answer` is `yes` or `no`, an option's id or label (several apart
   * by commas where several may be chosen), or words. A secret's value is never sent this way: it would be kept unsealed.
   */
  async answerAsk(ask: string, answer: string, opts: { part?: string; note?: string } = {}): Promise<Obj> {
    const { rows } = await this.client.rows("asks", { id: ask, view: "full", state: "all" });
    const row = rows?.[0] as Obj | undefined;
    if (!row) throw new Refused(`There is no ask ${ask} you may see.`);
    if (row.state !== "open") throw new Refused(`That ask is not open any more: it is ${row.state}.`);
    const open = (row.parts as Obj[]).filter((p) => !p.answer);
    const part = opts.part ? (row.parts as Obj[]).find((p) => p.id === opts.part) : open.length === 1 ? open[0] : undefined;
    if (!part) throw new Usage(`Say which --part this answers: ${(opts.part ? row.parts : open).map((p: Obj) => `${p.id} (${questionOf(p.spec)})`).join("; ")}`);
    const value = valueOf(part.spec, answer);
    if (opts.note && !takesWords(part.spec)) throw new Refused(`A note is kept as it is written, so none goes with this: ${IN_PILL}`);
    await this.client.command("ask.answer", { ask, part: part.id, value, through: "external_agent", ...(opts.note ? { note: opts.note } : {}), ...(row.rev ? { expect_rev: row.rev } : {}) });
    return { answered: true, ask, part: part.id, value };
  }

  // ---------------------------------------------------------------- knowledge

  wikiList = async (project: string): Promise<any> => this.client.read("wiki.index", await this.at(project));
  wikiSearch = async (project: string, query: string): Promise<any> => this.client.read("wiki.search", { ...(await this.at(project)), query });
  wikiRead = async (project: string, slug: string): Promise<any> => this.client.read("wiki.read", { ...(await this.at(project)), slug });

  async wikiWrite(project: string, slug: string, page: { body: string; title?: string; summary?: string; change_summary?: string; expected_version?: number }): Promise<any> {
    return this.client.command("wiki.write", { project: (await this.projectFor(project)).id, slug, ...given(page) });
  }

  /** The board a project's agents work on. Only they post there: a member's words go to a thread. */
  async board(project: string, channel?: string, limit?: number): Promise<any> {
    const at = await this.at(project);
    return channel ? this.client.read("board.read", given({ ...at, channel, limit })) : this.client.read("board.list_channels", at);
  }

  // ---------------------------------------------------------------- files

  async deliverables(opts: { project?: string; thread?: string; limit?: number } = {}): Promise<Obj[]> {
    const { deliverables } = await this.client.read("deliverables.list", given({ ...(await this.at(opts.project)), thread: opts.thread, limit: opts.limit }));
    return deliverables.map((d: Obj) => ({ ...pick(d, ["id", "name", "media_type", "project", "thread", "outcome"]), updated_at: time(d.updated_at) }));
  }

  private uploadAll(files: string[]): Promise<string[]> {
    return files.reduce<Promise<string[]>>(async (all, file) => [...(await all), (await this.upload(file)).attachment], Promise.resolve([]));
  }

  /** Gives the hub a file of any size: its `att_…` id is what a message carries it by. */
  upload(path: string, name = basename(path)): Promise<Obj> {
    const turn = this.uploads.then(() => this.uploadNow(path, name));
    this.uploads = turn.catch(() => {});
    return turn;
  }

  private async uploadNow(path: string, name: string): Promise<Obj> {
    let fd: number;
    try {
      if (!statSync(path).isFile()) throw new Error("not a file");
      fd = openSync(path, "r");
    } catch (e) {
      throw new Usage(`Can't read ${path}: ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      const { size } = statSync(path);
      const about = { name, mime: MIME[extname(name).toLowerCase()] ?? "application/octet-stream" };
      const upload_id = ulid();
      for (let offset = 0; ; ) {
        const piece = Buffer.alloc(Math.min((await this.client.open()).piece, size - offset));
        let got = 0;
        while (got < piece.length) {
          const n = readSync(fd, piece, got, piece.length - got, offset + got);
          if (!n) throw new Refused(`${path} changed while it was read.`);
          got += n;
        }
        const done = offset + got >= size;
        const whole = done && offset === 0;
        const output = await this.client.command("attachment.upload", { ...(whole ? {} : { upload_id, offset, done }), ...(done ? about : {}) }, piece);
        offset += got;
        if (done) return { attachment: attachmentIn(output), name, size };
      }
    } finally {
      closeSync(fd);
    }
  }

  /**
   * Saves a file here: a deliverable (`del_…`) as it is now, a kept file (`att_…`), or one on a machine by its path
   * (as `node` or `thread` has it). `to`: a folder or a file name; one that is there is never written over.
   */
  async download(id: string, to = ".", from: { node?: string; thread?: string } = {}): Promise<Obj> {
    let source: Obj;
    let name = "";
    if (id.startsWith("del_")) {
      const { deliverable, head } = await this.client.read("deliverables.get", { deliverable: id });
      name = deliverable.name;
      source = sourceOf(deliverable, head);
    } else if (id.startsWith("att_")) {
      source = { attachment: id };
    } else {
      source = given({ path: id, ...from });
      name = basename(id);
    }
    const read = async (offset: number): Promise<{ bytes: Uint8Array; end: boolean; name?: string }> => {
      const length = (await this.client.open()).piece;
      if (source.attachment) {
        const a = await this.client.read("attachment.file", { attachment: source.attachment, offset, length });
        const bytes = a.bytes ?? Buffer.from(a.bytes_b64 ?? "", "base64");
        const at = offset + bytes.length;
        return { bytes, name: a.name, end: a.eof ?? (typeof a.size === "number" ? at >= a.size : true) };
      }
      const { piece } = await this.client.get("file", { ...source, offset, length });
      if (!piece || piece.error) throw new Refused(piece?.error || "The file could not be read.");
      const bytes = piece.bytes ?? (piece.base64 !== undefined ? Buffer.from(piece.base64, "base64") : Buffer.from(piece.text ?? "", "utf8"));
      return { bytes, end: offset + bytes.length >= (piece.size ?? 0) };
    };

    let got = await read(0);
    const path = freePath(to, name || got.name || id);
    const part = `${path}.part`;
    const fd = openSync(part, "wx", 0o600);
    let size = 0;
    try {
      for (;;) {
        for (let at = 0; at < got.bytes.length; ) at += writeSync(fd, got.bytes, at);
        size += got.bytes.length;
        if (got.end) break;
        if (!got.bytes.length) throw new Refused("The file ended before all of it came.");
        got = await read(size);
      }
      closeSync(fd);
      renameSync(part, path);
    } catch (e) {
      try {
        closeSync(fd);
      } catch {
        // Closed already.
      }
      rmSync(part, { force: true });
      throw e;
    }
    return { saved: path, size };
  }

  // ---------------------------------------------------------------- leaving

  /** Takes this agent's access away in Pill, and its token from here. */
  async disconnect(): Promise<Obj> {
    const { device } = this.client.store.paired();
    try {
      await this.client.command("device.revoke", { device });
    } catch (e) {
      // Its own line is cut as it is revoked, which may come before the answer.
      if (!(e instanceof NotPaired)) throw e;
    }
    this.client.store.clear();
    return { disconnected: true };
  }
}

const PROJECT_ID = /^prj_[0-9A-Z]{26}$/;

/** A name's words, one a line, as they are compared: with the symbols in them, so `C++` is neither `C#` nor `C`. */
const wordsIn = (name: string): string => name.toLowerCase().split(/[\s\p{Pd}_/,:;|()[\]"“”]+/u).filter((word) => word).join("\n");

/** The one project called `said`, else the one it `fits`. */
function oneOf(all: Obj[], said: string, fits: (name: string, want: string) => boolean): Obj {
  const want = said.trim().toLowerCase();
  const exact = all.filter((p) => String(p.name).toLowerCase() === want);
  const found = exact.length || !want ? exact : all.filter((p) => fits(String(p.name).toLowerCase(), want));
  if (found.length === 1) return found[0]!;
  const names = (found.length ? found : all).map((p) => p.name).join(", ");
  throw new Usage(found.length ? `"${said}" could be any of: ${names}. Say its whole name or its id.` : `No project is called "${said}". There are: ${names || "none"}.`);
}

/** Where a deliverable's bytes are, as it stands now. */
function sourceOf(deliverable: Obj, head: Obj | null): Obj {
  const ref = head?.content_ref;
  if (ref?.kind === "attachment") return { attachment: ref.attachment };
  const { source } = deliverable;
  if (!head && source.kind === "artifact") return { attachment: source.attachment };
  // The file on its machine is the head's only while nothing says it is a copy from before.
  if (source.kind === "node" && (!head || (ref?.kind === "node_snapshot" && !ref.snapshot_id && ref.node === source.node && ref.path === source.path))) return { node: source.node, path: source.path };
  if (source.kind === "provider") throw new Refused(`It is kept by ${source.provider}${source.url ? `: ${source.url}` : ""}`);
  throw new Refused("Pill keeps no copy of this version that can be downloaded here.");
}

/** The id the hub kept a file under, wherever its answer has it. */
function attachmentIn(output: any): string {
  const found = /"(att_[0-9A-Z]{26})"/.exec(JSON.stringify(output ?? null));
  if (!found) throw new Refused("The hub did not say it kept the file.");
  return found[1]!;
}

/** Where a file called `name` goes: in `to` when it is a folder, else at `to`; a number put to one that is taken. */
export function freePath(to: string, name: string): string {
  // The name is the hub's to say, and only ever a name: never a way out of the folder.
  const safe = basename(name.replace(/\\/g, "/")).replace(/[\u0000-\u001f\u007f]/g, "").replace(/^\.+/, "") || "download";
  const folder = existsSync(to) && statSync(to).isDirectory();
  const path = resolve(folder ? join(to, safe) : to);
  if (!existsSync(dirname(path))) throw new Usage(`There is no folder ${dirname(path)}.`);
  const ext = extname(path);
  for (let n = 0; ; n++) {
    const at = n ? `${path.slice(0, path.length - ext.length)} (${n})${ext}` : path;
    if (!existsSync(at) && !existsSync(`${at}.part`)) return at;
  }
}

/** A thread's pieces as entries: a reply's streamed pieces joined, an action as it last stood, words taken back left out. */
export function entriesOf(pieces: Obj[]): Obj[] {
  const blocks = new Map<string, Obj>();
  for (const p of pieces) {
    const key = p.block ? `b${p.block}` : `s${p.seq}`;
    if (p.retract) {
      blocks.delete(key);
      continue;
    }
    const e = p.entry as Obj | undefined;
    if (!e || e.kind === "thinking") continue;
    const before = blocks.get(key);
    if (e.kind === "text" && before?.agent !== undefined) {
      before.agent += e.text;
      continue;
    }
    const at = { seq: p.seq, at: time(p.at) };
    if (e.kind === "message") blocks.set(key, { ...at, [`from_${e.from?.kind ?? "someone"}`]: e.text, ...(e.files?.length ? { files: e.files } : {}) });
    else if (e.kind === "text") blocks.set(key, { ...at, agent: e.text });
    else if (e.kind === "action") blocks.set(key, { ...at, did: e.label, state: e.state });
    else {
      const { kind, ...rest } = e;
      blocks.set(key, { ...at, [kind]: rest });
    }
  }
  return [...blocks.values()];
}

/** What a part of an ask asks, in its own words, whatever kind it is. */
function questionOf(spec: Obj): string {
  return String(spec.question || spec.action || spec.what || spec.text || spec.item || spec.name || spec.kind);
}

function askOf(ask: Obj): Obj {
  return {
    ...pick(ask, ["id", "title", "project", "thread", "blocking"]),
    raised_at: time(ask.raised?.at),
    parts: (ask.parts as Obj[]).map((p) => {
      const { kind, options, ...rest } = p.spec as Obj;
      return {
        id: p.id,
        kind,
        asks: pick(rest, Object.keys(rest).filter((k) => k !== "blocks")),
        ...(options ? { options: options.map((o: Obj) => pick(o, ["id", "label", "consequence"])) } : {}),
        ...pick(p, ["recommended"]),
        ...(p.answer ? { answered: true } : {}),
      };
    }),
  };
}

const YES = new Set(["yes", "y", "approve", "approved"]);
const NO = new Set(["no", "n", "deny", "denied", "decline"]);
/**
 * The kinds of part that may be answered in words, which the record keeps as they are written. Any other, one this
 * version does not know included, may be about a password or a key, so it takes yes or no alone.
 */
const WORDS = new Set(["choice", "pick", "text", "draft", "approve", "sign_off", "spend", "change", "page", "file", "model", "computer_use", "outward_draft", "preflight_approval"]);
/**
 * Whether a part may be answered in words, or with a note. Never a spend that names a card, whatever its kind takes: with
 * a Vault password on, its yes wants that password as an unlock's does (`crates/record/src/reduce/ask.rs`).
 */
const takesWords = (spec: Obj): boolean => WORDS.has(spec.kind) && !(spec.kind === "spend" && spec.card != null);
/** Those that want the value itself: the record takes neither yes nor no for them. */
const VALUE_ALONE = new Set(["secret", "private"]);
const IN_PILL = "ask the user to do the rest in Pill, in their Inbox. Never take a password, key or code from them for it.";

/** An answer as its part takes it. */
export function valueOf(spec: Obj, answer: string): Obj {
  const said = answer.trim();
  const low = said.toLowerCase();
  if (!said) throw new Usage("Give an answer: yes, no, an option, or words.");
  // What was given is never said back in a refusal: it may be the very secret.
  if (VALUE_ALONE.has(spec.kind)) throw new Refused(`This wants a private value, which can't be given or declined here: ${IN_PILL}`);
  if (!takesWords(spec)) {
    // A yes means nothing to a sign-in.
    const noAlone = spec.kind === "connect";
    if (NO.has(low)) return { kind: "no" };
    if (YES.has(low) && !noAlone) return { kind: "yes" };
    throw new Refused(`This takes only ${noAlone ? "no" : "yes or no"} here, since words are kept unsealed: ${IN_PILL}`);
  }
  if (spec.kind === "choice" || spec.kind === "pick") {
    const options: Obj[] = spec.kind === "choice" ? spec.options : (spec.from as string[]).map((id) => ({ id, label: id }));
    const find = (one: string) => options.find((o) => o.id === one) ?? options.find((o) => String(o.label).trim().toLowerCase() === one.toLowerCase());
    const whole = find(said);
    if (whole) return { kind: "chosen", options: [whole.id] };
    const several = said.split(",").map((one) => find(one.trim()));
    if (several.length > 1 && several.every((o) => o) && (spec.kind === "pick" || spec.several)) return { kind: "chosen", options: several.map((o) => o!.id) };
    // Words answer any part; but one that reads as a slip of an option is not sent as words.
    if (/\s/.test(said)) return { kind: "text", text: said };
    throw new Usage(`Choose one of: ${options.map((o) => `${o.id} (${o.label})`).join("; ")}. Or answer in a sentence.`);
  }
  if (spec.kind === "text") return { kind: "text", text: said };
  if (YES.has(low)) return { kind: "yes" };
  if (NO.has(low)) return { kind: "no" };
  return { kind: "text", text: said };
}
