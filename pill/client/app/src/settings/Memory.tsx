// Memory in the system window. What it holds and how far its index has come (live from the hub's health row), the
// model it answers with (the built-in `recall` role, auto until one is picked), a search and a question over it
// (`recall.search`, `recall.ask`: the same reads agents use), and past work brought in: the harness sessions each
// connected machine has, imported with a tap and read by the hub (`memory.detect`, `source.add`), and session files
// in the open format picked on this device, checked here line by line, then uploaded in batches
// (`memory.import_sessions`). Memory also grows on its own from threads and discussions. Imported sessions are
// for Memory only: searched and read, never carried on as threads.

import { For, Show, createEffect, createMemo, createRoot, runWithOwner, createSignal, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { read, send, useHealth, useRows, useRowsLoaded } from "../sync";
import { useModel } from "../model";
import { Ic, Pg, str } from "../ui";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/solid/segmented-control";
import { Picker } from "../thread/Picker";
import { pillRouterSwitches, runsBare } from "./harnessAuth";
import { lagWords } from "../shell/lag";
import { plainWords } from "../shell/refusals";
import { harnessName } from "../usage/price";
import { modelWords } from "../thread/modelWords";
import { WHENS, WHEN_LABEL, askedOf, day, hitsOf, whenArgs } from "./memoryWords";
import type { Asked, Hit, When } from "./memoryWords";
import { Why, useAct } from "./Form";
import { Confirm } from "./Overlay";
import { LActs, LDanger, LEmpty, LModel, LPage, LRow, LRows, LSection } from "./DetailParts";
import { toast } from "../kit/Toast";
import { BATCH_BYTES_MOST, FILES_MOST, FILE_BYTES_MOST, agentPrompt, batches, codeRuns, sessionChecker, sessionFilesOf, tooBig } from "./sessionFormat";
import type { Checked, FormatInfo } from "./sessionFormat";
import "../design/memory.css";
import "../design/r5b-ops.css";

type Folder = { folder?: string; exists?: boolean; count?: number; bytes?: number; newest?: number | null };
type Harness = { harness?: string; installed?: boolean; sessions?: Folder | null; usage_only?: boolean; error?: string | null };
type Machine = { node?: string; name?: string; connected?: boolean; harnesses?: Harness[]; error?: string | null };
type Detected = { machines?: Machine[]; uploaded?: number; format?: FormatInfo };

// Gemini CLI is retired; its names stay so memories it made still read as its.
const NAMES: Record<string, string> = { pi: "Pi", "pi-coding-agent": "Pi", gemini: "Gemini CLI", "gemini-cli": "Gemini CLI" };
/** A harness as a person names it. */
export function harnessLabel(h: string): string {
  const k = h.trim().toLowerCase();
  if (NAMES[k]) return NAMES[k];
  const n = harnessName(k);
  return n === k ? h.charAt(0).toUpperCase() + h.slice(1) : n;
}

const count = (n: number, one: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : `${one}s`}`;
const REACH = /no answer from the hub|not reached|unreachable|timed? ?out|network|offline|not connected|closed/i;
const SOURCE_STATE: Record<string, string> = { indexing: "Reading", offline: "Offline", failed: "Not read" };

function stateOf(s: Row) {
  const st = (s.state ?? {}) as Row;
  const k = typeof s.state === "string" ? s.state : str(st.kind);
  return { kind: k, word: SOURCE_STATE[k] ?? "", bad: k === "failed" };
}

/** How far a folder read in place has come, in a few words. */
function progress(s: Row): string {
  const st = stateOf(s);
  const n = Number(s.sessions ?? 0);
  const done = Number(s.indexed ?? 0);
  if (st.kind === "indexing") return n ? `Reading ${done.toLocaleString("en-GB")} of ${n.toLocaleString("en-GB")}` : "Reading";
  if (st.word) return st.word;
  return n ? count(n, "session") : "Imported";
}

/** A problem as the hub writes it, its fields and values in code. */
function Problem(props: { text: string }): JSX.Element {
  return (
    <li>
      <For each={codeRuns(props.text)}>{(r) => (r.code ? <code>{r.text}</code> : <>{r.text}</>)}</For>
    </li>
  );
}

/** Per file: its name and what is wrong with it. */
function Refused(props: { files: Array<{ name: string; problems: string[] }>; label: string }): JSX.Element {
  return (
    <ul class="mmbad" aria-label={props.label}>
      <For each={props.files} keyed={(f) => f.name}>
        {(f) => (
          <li>
            <b class="one">{f().name}</b>
            <ul class="mmpr">
              <For each={f().problems}>{(p) => <Problem text={p} />}</For>
            </ul>
          </li>
        )}
      </For>
    </ul>
  );
}

/** Harness folders on the connected machines, each imported with a tap. */
type Picked = Checked & { file: File; bytes: number };
/** What an upload came to; `left`: the files a failed batch and the ones after it never got to the hub. */
type Told = { accepted: number; refused: Array<{ name: string; problems: string[] }>; why: string; left: Picked[] };

const uploadRefusal = (e: unknown): string => {
  const m = e instanceof Error ? e.message : str(e);
  if (REACH.test(m)) return "Couldn't reach your hub. Try again.";
  if (/at most/i.test(m)) return "Too much for one upload. Pick fewer files.";
  return "Couldn't upload. Try again.";
};

/** Session files picked on this device: checked here, then the right ones uploaded. */
// An upload outlives its page (P2-7): what was checked, how far it went, what was refused and what is left to Retry
// are kept here, so Back and a return find it as it was, and Memory's row in the list of areas can say "{n} not sent".
const [checking, setChecking] = createSignal(false, { ownedWrite: true });
const [picked, setPicked] = createSignal<Picked[] | null>(null, { ownedWrite: true });
const [skipped, setSkipped] = createSignal(0, { ownedWrite: true });
const [sending, setSending] = createSignal<{ done: number; of: number } | null>(null, { ownedWrite: true });
const [told, setTold] = createSignal<Told | null>(null, { ownedWrite: true });
let pick = 0;

/** How many sessions an upload has left to send (its Retry): 0 when none waits. */
export const notSent = (): number => told()?.left.length ?? 0;

function Upload(props: { format: FormatInfo | undefined; uploaded: () => void }): JSX.Element {
  let folderIn!: HTMLInputElement;
  let filesIn!: HTMLInputElement;
  const good = () => (picked() ?? []).filter((p) => p.ok);
  const bad = () => (picked() ?? []).filter((p) => !p.ok);
  const take = async (list: FileList | null, fromFolder: boolean) => {
    const all = [...(list ?? [])];
    if (!all.length) return;
    const mine = ++pick;
    setTold(null);
    setChecking(true);
    const { sessions, skipped: passed } = fromFolder ? sessionFilesOf(all) : { sessions: all, skipped: 0 };
    const most = props.format?.file_bytes_most ?? FILE_BYTES_MOST;
    const check = sessionChecker(most);
    // One file at a time, its text dropped once checked: Upload reads it again, a batch at a time.
    const checked: Picked[] = [];
    for (const file of sessions) {
      if (file.size > most) {
        // Too big to be taken: said from its size, never read in.
        checked.push({ ...tooBig(file.name, most), file, bytes: file.size });
        continue;
      }
      const text = await file.text().catch(() => null);
      if (mine !== pick) return;
      const c = text === null ? { name: file.name, ok: false, entries: 0, problems: ["the file couldn't be read on this device"] } : check(file.name, text);
      checked.push({ name: c.name, ok: c.ok, id: c.id, entries: c.entries, problems: c.problems, file, bytes: file.size });
    }
    if (mine !== pick) return;
    setPicked(checked);
    setSkipped(passed);
    setChecking(false);
    folderIn.value = "";
    filesIn.value = "";
  };
  const clear = () => {
    pick++;
    setPicked(null);
    setSkipped(0);
    setTold(null);
    setChecking(false);
  };
  /** Uploads the files, a batch at a time, each file's text read only for its batch. A retry carries on the count. */
  const upload = async (retry = false) => {
    const before = retry ? told() : null;
    const files = before ? before.left : good();
    if (!files.length || sending()) return;
    const groups = batches(files, props.format?.files_most ?? FILES_MOST, props.format?.batch_bytes_most ?? BATCH_BYTES_MOST);
    const out: Told = { accepted: before?.accepted ?? 0, refused: [...(before?.refused ?? [])], why: "", left: [] };
    setSending({ done: 0, of: files.length });
    let done = 0;
    for (const group of groups) {
      try {
        const sent = await Promise.all(group.map(async (p) => ({ name: p.name, text: await p.file.text() })));
        const a = await read<{ accepted?: number; files?: Array<{ name?: string; accepted?: boolean; problems?: string[] }> }>("memory.import_sessions", { files: sent });
        for (const f of a.files ?? []) {
          if (f.accepted) out.accepted += 1;
          else out.refused.push({ name: str(f.name), problems: f.problems?.length ? f.problems : ["not taken"] });
        }
      } catch (e) {
        // Nothing dropped: this batch and every one after it are kept for Retry.
        out.why = uploadRefusal(e);
        out.left = files.slice(done);
        break;
      }
      done += group.length;
      setSending({ done, of: files.length });
    }
    setSending(null);
    setPicked(null);
    setSkipped(0);
    setTold(out);
    if (out.accepted) props.uploaded();
  };
  const summary = () => {
    const parts = [`${count(good().length, "session")} ready`];
    if (bad().length) parts.push(`${bad().length.toLocaleString("en-GB")} can't be read`);
    if (skipped()) parts.push(`${count(skipped(), "other file")} skipped`);
    return parts.join(", ");
  };
  return (
    <LSection name="Session files" id="mm-ul" class="mmul">
      <input
        ref={(el: HTMLInputElement) => {
          folderIn = el;
          el.setAttribute("webkitdirectory", "");
          el.webkitdirectory = true;
        }}
        class="mmfi"
        type="file"
        multiple
        hidden tabindex="-1" aria-hidden="true" data-pick="folder" onChange={(e) => void take(e.currentTarget.files, true)} />
      <input ref={(el: HTMLInputElement) => (filesIn = el)} class="mmfi" type="file" multiple accept=".jsonl,application/jsonl,application/x-ndjson" hidden tabindex="-1" aria-hidden="true" data-pick="files" onChange={(e) => void take(e.currentTarget.files, false)} />
      <Show when={!picked() && !sending()}>
        <LActs>
          <button type="button" class="u-btn" disabled={checking()} onClick={() => folderIn.click()}>
            <Ic i="i-folder" class="ic s" />
            Choose folder
          </button>
          <button type="button" class="u-btn" disabled={checking()} onClick={() => filesIn.click()}>
            <Ic i="i-doc" class="ic s" />
            Choose files
          </button>
          <Show when={checking()}>
            <span class="q" role="status">
              Checking
            </span>
          </Show>
        </LActs>
      </Show>
      <Show when={picked()}>
        <div class="mmck">
          <p class="mmsum" role="status">
            {summary()}
          </p>
          <Show when={bad().length}>
            <Refused files={bad()} label="Files that can't be read" />
          </Show>
          <LActs>
            <button type="button" class="u-btn pri" disabled={!good().length || !!sending()} onClick={() => void upload()}>
              <Show when={sending()} fallback={good().length ? `Upload ${count(good().length, "session")}` : "Upload"}>
                {(s) => `Uploading ${s().done.toLocaleString("en-GB")} of ${s().of.toLocaleString("en-GB")}`}
              </Show>
            </button>
            <button type="button" class="u-btn" disabled={!!sending()} onClick={clear}>
              Cancel
            </button>
          </LActs>
        </div>
      </Show>
      <Show when={told()}>
        {(t) => (
          <div class="mmdone">
            <p class="mmsum" role="status">
              {[t().accepted ? `${count(t().accepted, "session")} imported` : "", t().refused.length ? `${t().refused.length.toLocaleString("en-GB")} refused` : "", t().left.length ? `${t().left.length.toLocaleString("en-GB")} not sent` : ""].filter(Boolean).join(", ") || (t().why ? "" : "Nothing imported")}
            </p>
            <Show when={t().refused.length}>
              <Refused files={t().refused} label="Files the hub refused" />
            </Show>
            <Why why={t().why} />
            <Show when={t().left.length}>
              <LActs>
                <button type="button" class="u-btn pri" disabled={!!sending()} onClick={() => void upload(true)}>
                  <Show when={sending()} fallback={`Retry ${count(t().left.length, "session")}`}>
                    {(s) => `Uploading ${s().done.toLocaleString("en-GB")} of ${s().of.toLocaleString("en-GB")}`}
                  </Show>
                </button>
                <button type="button" class="u-btn" disabled={!!sending()} onClick={() => setTold(null)}>
                  Cancel
                </button>
              </LActs>
            </Show>
          </div>
        )}
      </Show>
      <CopyPrompt format={props.format} />
    </LSection>
  );
}

/** The prompt that tells an agent the format, copied with a tap. */
function CopyPrompt(props: { format: FormatInfo | undefined }): JSX.Element {
  const [state, setState] = createSignal<"" | "copied" | "failed">("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const text = () => agentPrompt(props.format);
  const copy = async () => {
    const t = text();
    let ok = false;
    try {
      await navigator.clipboard.writeText(t);
      ok = true;
    } catch {
      // No clipboard permission (an insecure page, a strict browser): the old way, through a selection.
      const area = document.createElement("textarea");
      area.value = t;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      area.remove();
    }
    setState(ok ? "copied" : "failed");
    clearTimeout(timer);
    if (ok) timer = setTimeout(() => setState(""), 2000);
  };
  return (
    <div class="mmcp">
      <span class="q">Sessions in another format?</span>
      <button type="button" class="u-btn" data-copied={state() === "copied" ? "" : undefined} aria-label={state() === "copied" ? "Prompt copied" : "Copy prompt"} onClick={() => void copy()}>
        <Ic i={state() === "copied" ? "i-check" : "i-copy"} class="ic s" />
        {state() === "copied" ? "Copied" : "Copy prompt"}
      </button>
      <Show when={state() === "failed"}>
        <label class="mmpt">
          <span class="sr">Prompt</span>
          <textarea readonly rows={6} value={text()} onFocus={(e) => e.currentTarget.select()} />
        </label>
      </Show>
    </div>
  );
}

// ------------------------------------------------------------ the index, live

const num = (n: number) => n.toLocaleString("en-GB");

// ------------------------------------------------------------ the model

type Pick = { model?: string | null; harness?: string | null; effort?: string | null };
type JobModel = { set?: string; is_auto?: boolean; effort_set?: string | null; auto?: Pick | null; in_use?: Pick | null };

// ------------------------------------------------------------ search and ask

function HitRow(props: { hit: Hit }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const more = () => props.hit.full && props.hit.full !== props.hit.snippet;
  return (
    <li class="mmh">
      <Collapsible open={open()} onOpenChange={(o: boolean) => setOpen(o)}>
        <CollapsibleTrigger class="mmht" disabled={!more()}>
          <span class="mmhn">
            <b class="one">{props.hit.title}</b>
            <span class="q one">{[props.hit.source, day(props.hit.at)].filter(Boolean).join(", ")}</span>
          </span>
          <Show when={more()}>
            <Ic i="i-chev" class="ic s mmhv" />
          </Show>
        </CollapsibleTrigger>
        <Show when={!open()}>
          <p class="mmhs">{props.hit.snippet}</p>
        </Show>
        <CollapsiblePanel class="mmhp">
          <p class="mmhs mmhf">{props.hit.full}</p>
        </CollapsiblePanel>
      </Collapsible>
    </li>
  );
}

type Scope = { when: When; from: string; to: string };

/** Search Memory, or ask it a question: the same reads, ranks and reach an agent's `recall_search` and `recall_ask` have. */
function RecallSearch(): JSX.Element {
  const [mode, setMode] = createSignal<"search" | "ask">("search");
  const [q, setQ] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  const [hits, setHits] = createSignal<Hit[] | null>(null, { ownedWrite: true });
  const [asked, setAsked] = createSignal<Asked | null>(null, { ownedWrite: true });
  const [when, setWhen] = createSignal<When>("all");
  const [from, setFrom] = createSignal("");
  const [to, setTo] = createSignal("");
  // The range as last picked, kept beside the signals: a signal set in a handler reads its old value until the
  // next flush, so a search started by that same handler takes the range from here.
  const scope: Scope = { when: "all", from: "", to: "" };
  let n = 0;
  const run = async () => {
    const words = q().trim();
    if (!words) return;
    const mine = ++n;
    const range = whenArgs(scope.when, scope.from, scope.to, Date.now());
    setBusy(true);
    setWhy("");
    try {
      if (mode() === "search") {
        const a = await read<Row>("recall.search", { query: words, limit: 20, ...range });
        if (mine !== n) return;
        setHits(hitsOf(a));
      } else {
        const a = await read<Row>("recall.ask", { question: words, ...range });
        if (mine !== n) return;
        setAsked(askedOf(a));
      }
    } catch (e) {
      if (mine === n) setWhy(plainWords(e, mode() === "search" ? "Couldn't search. Try again." : "Couldn't ask. Try again."));
    } finally {
      if (mine === n) setBusy(false);
    }
  };
  const switchTo = (m: "search" | "ask") => (n++, setMode(m), setBusy(false), setWhy(""));
  // A new range searches again at once; an answer from another range is not left standing.
  const rescope = (next: Partial<Scope>) => {
    Object.assign(scope, next);
    if (next.when !== undefined) setWhen(next.when);
    if (next.from !== undefined) setFrom(next.from);
    if (next.to !== undefined) setTo(next.to);
    if (mode() === "search" && q().trim() && (hits() || busy())) return void run();
    n++;
    setBusy(false);
    setWhy("");
    if (mode() === "ask") setAsked(null);
  };
  return (
    <LSection name="Search or ask" id="mm-q" class="mmq">
      <div class="mmqm">
        <SegmentedControl class="u-seg" aria-label="Search or ask" value={mode()} onValueChange={(v: string | null) => v && switchTo(v as "search" | "ask")}>
          <SegmentedControlItem value="search">Search</SegmentedControlItem>
          <SegmentedControlItem value="ask">Ask</SegmentedControlItem>
        </SegmentedControl>
      </div>
      <form
        class="mmqf"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <label class="fld srch">
          <Ic i={mode() === "search" ? "i-search" : "i-memory"} class="ic s" />
          <span class="sr">{mode() === "search" ? "Search memory" : "Ask memory"}</span>
          <input type="search" value={q()} placeholder={mode() === "search" ? "Words, names, files" : "What did we decide about…"} autocorrect={mode() === "search" ? "off" : undefined} spellcheck="false" autocomplete="off" onInput={(e) => setQ(e.currentTarget.value)} />
        </label>
        <button type="submit" class="u-btn pri" disabled={busy() || !q().trim()}>
          {mode() === "search" ? "Search" : "Ask"}
        </button>
      </form>
      <div class="mmqw">
        <SegmentedControl class="u-seg" aria-label="When" value={when()} onValueChange={(v: string | null) => v && rescope({ when: v as When })}>
          <For each={WHENS}>{(w) => <SegmentedControlItem value={w}>{WHEN_LABEL[w]}</SegmentedControlItem>}</For>
        </SegmentedControl>
        <Show when={when() === "dates"}>
          <div class="mmqds">
            <label class="mmqd">
              <span class="kl">From</span>
              <span class="fld num">
                <input type="date" value={from()} max={to() || undefined} onChange={(e) => rescope({ from: e.currentTarget.value })} />
              </span>
            </label>
            <label class="mmqd">
              <span class="kl">To</span>
              <span class="fld num">
                <input type="date" value={to()} min={from() || undefined} onChange={(e) => rescope({ to: e.currentTarget.value })} />
              </span>
            </label>
          </div>
        </Show>
      </div>
      <Show when={busy()}>
        <p class="q mmqb" role="status">
          {mode() === "search" ? "Searching" : "Reading what Memory holds"}
        </p>
      </Show>
      <Why why={why()} />
      <Show when={!busy() && mode() === "search" && hits()}>
        {(list) => (
          <Show when={list().length} fallback={<p class="q nil">Nothing found</p>}>
            <ul class="mmhl" aria-label="Results">
              <For each={list()} keyed={(h) => h.key}>
                {(h) => <HitRow hit={h()} />}
              </For>
            </ul>
          </Show>
        )}
      </Show>
      <Show when={!busy() && mode() === "ask" && asked()}>
        {(a) => (
          <div class="mman">
            <Show when={a().answer} fallback={<p class="q nil">Memory has nothing on this</p>}>
              <Show when={!(a().snippets && a().evidence.length)} fallback={<p class="mmant mmnone">{a().why ? `No summary this time (${a().why}).` : "No summary this time."} Here’s what Memory found.</p>}>
                <p class="mmant">{a().answer}</p>
              </Show>
            </Show>
            <Show when={a().evidence.length}>
              <h3 class="mmanh">Sources</h3>
              <ol class="mmev">
                <For each={a().evidence}>
                  {(e) => (
                    <li>
                      <span class="q one">{[e.who, e.source, day(e.at)].filter(Boolean).join(", ")}</span>
                      <span class="mmevt">{e.text}</span>
                    </li>
                  )}
                </For>
              </ol>
            </Show>
          </div>
        )}
      </Show>
    </LSection>
  );
}

// ------------------------------------------------------------ Memory, the area (Settings 5)
//
// UNIFIED_SPEC 7.12, Memory: the hub's memory, its index, model and search, and the past sessions put into it; the
// shipped tab's folds made pages. Addresses: `memory`, `memory/source/<source>`, `memory/search` and `memory/upload`.
// It sends what the app sends: `role.update` (the built-in `recall` role), `recall.search`, `recall.ask`,
// `memory.detect`, `source.add`, `source.remove` and `memory.import_sessions`. "Remove" asks first.

/** Where a page of an area leads (Settings.tsx's shell gives it). */
type GoTo = (area: string, path?: string[]) => void;

/** A source's part of an address: its id, never its name. */
const sourceKey = (s: Row) => str(s.id) || `${str(s.node)}:${str(s.path)}`;
/** The sources' names by their key, for the bar's title of a source's page. */
const [sourceNames, setSourceNames] = createSignal<Record<string, string>>({}, { ownedWrite: true });
/**
 * The sources as the hub lists them, read from a root of their own the first time a title asks: a source's page
 * opened by its address (a reload, a pasted link) names itself before Memory's own page was ever drawn.
 */
let sourcesRead: { rows: () => Row[]; loaded: () => boolean } | undefined;
const sourcesNow = () => (sourcesRead ??= runWithOwner(null, () => createRoot(() => useRowsLoaded("source", () => ({ kind: "source", order: [{ field: "name" }] }))))!);
/** A source's name by its key: as a page last listed it, else from the hub's list; "Not found" once that list is read without it. */
export function sourceTitle(id: string): string {
  const known = sourceNames()[id];
  if (known) return known;
  const listed = sourcesNow();
  const row = listed.rows().find((x) => sourceKey(x) === id);
  if (row) return str(row.name) || str(row.path);
  return listed.loaded() ? "Not found" : "";
}

/** What `memory.detect` found on the machines, looked at once and again on "Look again". */
function useDetect() {
  const [detected, setDetected] = createSignal<Detected | null>(null);
  const [looking, setLooking] = createSignal(false);
  const [why, setWhy] = createSignal("");
  let n = 0;
  const load = async (fresh: boolean) => {
    await null;
    const mine = ++n;
    setLooking(true);
    try {
      const a = await read<Detected>("memory.detect", fresh ? { fresh: true } : {});
      if (mine !== n) return;
      setDetected(() => a);
      setWhy("");
    } catch (e) {
      if (mine !== n) return;
      setWhy(REACH.test(e instanceof Error ? e.message : str(e)) ? "Couldn't reach your hub" : "Couldn't look");
    } finally {
      if (mine === n) setLooking(false);
    }
  };
  onSettled(() => void load(false));
  return { detected, looking, why, load };
}

/** The index's state in a few words, from the health row's `recall`: Checking, Up to date, Indexing, behind, Not answering. */
export function indexWord(r: Row): string {
  const pending = Number(r.pending ?? 0);
  const state = str(r.state) || (pending ? "behind" : "ok");
  if (r.known !== true) return "Checking";
  if (state === "error") return r.answering === false ? "Not answering" : `${lagWords(Number(r.behind_s ?? 0))} behind`;
  if (pending > 0) return Number(r.behind_s ?? 0) > 0 ? `Indexing, ${lagWords(Number(r.behind_s ?? 0))} behind` : "Indexing";
  return "Up to date";
}

// The health row, read once for the list of areas (Memory's line there is read outside any page of Memory's).
let health: (() => Row | null | undefined) | null = null;
const recallNow = (): Row => (((health ??= runWithOwner(null, () => createRoot(() => useHealth()))!)()?.recall ?? {}) as Row) || {};

/** What Memory says of itself on the list of areas: "{n} not sent" while an upload waits, else the index's state. */
export const memorySays = (): string => (notSent() > 0 ? `${notSent()} not sent` : indexWord(recallNow()));
/** What waits for the member in Memory: an upload with sessions not sent counts 1. */
export const memoryWaits = (): number => (notSent() > 0 ? 1 : 0);

/** The section "Index": its state over the hub's reason while in trouble, what it holds, what waits, what it could not read. */
function IndexSection(): JSX.Element {
  const health = useHealth();
  const r = () => ((health()?.recall ?? {}) as Row) || {};
  const known = () => r().known === true;
  const pending = () => Number(r().pending ?? 0);
  const state = () => str(r().state) || (pending() ? "behind" : "ok");
  const word = () => indexWord(r());
  const error = () => (state() === "error" ? plainWords(r().error, r().answering === false ? "Memory's search isn't answering." : "") : "");
  return (
    <LSection name="Index" class="mmix">
      <LRows>
        <LRow name="Status" line={error() || undefined} value={word()} fault={known() && state() === "error"} />
        <Show when={known()}>
          <LRow name="Indexed" value={num(Number(r().indexed ?? 0))} />
          <Show when={pending() > 0}>
            <LRow name="Waiting" value={num(pending())} />
          </Show>
          <Show when={Number(r().failed ?? 0) > 0}>
            <LRow name="Not read" value={num(Number(r().failed ?? 0))} fault />
          </Show>
        </Show>
      </LRows>
    </LSection>
  );
}

/** "Memory model": the model row of the built-in `recall` role, "Auto" for none; a plain row where the hub has none. */
function MemoryModelRow(): JSX.Element {
  const roles = useRows("role", () => ({ kind: "role" }));
  const role = () => roles().find((r) => str(r.built_in) === "recall");
  const m = useModel();
  const [defaults, setDefaults] = createSignal<JobModel | null>(null, { ownedWrite: true });
  let n = 0;
  // The default model, each harness's auth, its own model toggles (`routing`) and pill-router's switches move Auto too,
  // as on Naming.
  createEffect(
    () => `${str(role()?.model)}\u0001${str(role()?.harness)}\u0001${str(role()?.effort)}\u0001${JSON.stringify(m.workspace()?.default_model ?? null)}\u0001${JSON.stringify(m.workspace()?.routing ?? null)}\u0001${pillRouterSwitches(m.workspace())}`,
    () => {
      const mine = ++n;
      void read<Row>("settings.defaults")
        .then((d) => mine === n && setDefaults(() => (d.memory_model ?? null) as JobModel | null))
        .catch(() => {});
    },
  );
  const auto = () => {
    const chosen = str(role()?.model);
    return !chosen || chosen.toLowerCase() === "auto";
  };
  const autoLine = () => {
    const p = defaults()?.in_use ?? defaults()?.auto ?? null;
    // The model as the workspace lists it, else its slug in words (`claude-haiku-5-5` is Claude Haiku 5.5), never the slug.
    return p?.model ? `Auto uses ${modelWords(p.model, m.models())}` : "Auto uses the default model";
  };
  const change = async (c: { model: string | null; harness: string | null; effort: string | null }) => {
    const r = role();
    if (!r) return;
    // Auto clears the model and its harness; the effort the member chose stays. Refused: the row is what is saved.
    try {
      const a = await send(
        "role.update",
        c.model
          ? { role: str(r.id), model: c.model, ...(c.harness ? { harness: c.harness } : {}), ...(c.effort ? { effort: c.effort } : {}) }
          : { role: str(r.id), clear: ["model", "harness"], ...(c.effort ? { effort: c.effort } : {}) },
      ).answer;
      if (!a.ok) toast({ text: "Not changed", tone: "fault" });
    } catch {
      toast({ text: "Couldn't reach your hub. Try again.", tone: "fault" });
    }
  };
  return (
    <Show when={role()} fallback={<LRow name="Memory model" value={autoLine()} />}>
      {(r) => (
        <LModel name="Memory model" line={auto() ? autoLine() : undefined}>
            {/* Standard only: memory's cleanup is a system job, never faster than Standard. */}
            <Picker
              placeless
              allowSpeed={false}
              none="Auto"
              clear="Auto"
              label={auto() ? "Memory model: auto" : `Memory model: ${str(r().model)}`}
              harnesses={runsBare}
              value={{ model: auto() ? null : str(r().model) || null, harness: auto() ? null : str(r().harness) || null, effort: str(r().effort) || null, place: null }}
              onChange={(c) => void change(c)}
            />
        </LModel>
      )}
    </Show>
  );
}

/** One folder found on a machine and not imported: the harness over the machine and its sessions, then Import. */
function FoundRow(props: { m: Machine; h: Harness; many: boolean; go: GoTo }): JSX.Element {
  const harnesses = useRows("harness", () => ({ kind: "harness" }));
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  // A machine names a harness its own way ("Claude Code"); the record by its id (`claude-code`): sent as the record's.
  const record = () => harnesses().find((r) => squash(str(r.name)) === squash(str(props.h.harness)));
  const name = () => harnessLabel(str(props.h.harness));
  const { why, busy, act } = useAct("Not imported", (r) => (REACH.test(r) ? "Couldn't reach your hub. Try again." : /not a harness the record knows/.test(r) ? "Add this harness in Harnesses first." : /exists|already/.test(r) ? "Already imported." : ""));
  const add = async () => {
    const ok = await act("source.add", {
      node: str(props.m.node),
      path: str(props.h.sessions?.folder),
      name: props.many ? `${name()} on ${str(props.m.name)}` : name(),
      format: { kind: "harness", harness: str(record()?.name) || str(props.h.harness) },
    });
    if (ok) toast(`${name()} imported`);
  };
  const line = () => `${str(props.m.name)}, ${props.h.usage_only ? "usage only" : count(Number(props.h.sessions?.count ?? 0), "session")}`;
  return (
    <>
      <Show
        when={record()}
        fallback={<LRow lead={<Pg harness={str(props.h.harness)} />} name={name()} line={line()} value="Not installed" onOpen={() => props.go("models")} label={`${name()}: not installed. Open Models`} />}
      >
        <LRow
          lead={<Pg harness={str(props.h.harness)} />}
          name={name()}
          line={line()}
          end={
            <button type="button" class="u-btn pri" disabled={busy()} aria-label={`Import ${name()} from ${str(props.m.name)}`} onClick={() => void add()}>
              Import
            </button>
          }
        />
      </Show>
      <Show when={why()}>
        <li class="us-why">
          <Why why={why()} />
        </li>
      </Show>
    </>
  );
}

/** The page "Memory": its first sentence, then Index, Search, On your machines and Imported. */
function MemoryPage(props: { go: GoTo }): JSX.Element {
  const d = useDetect();
  const sources = useRows("source", () => ({ kind: "source", order: [{ field: "name" }] }));
  const imported = (node: string, path: string) => sources().some((s) => s.node === node && s.path === path);
  const found = createMemo(() =>
    (d.detected()?.machines ?? []).flatMap((m) =>
      (m.harnesses ?? [])
        .filter((h) => h.sessions?.exists && Number(h.sessions.count ?? 0) > 0 && str(h.sessions.folder) && !imported(str(m.node), str(h.sessions!.folder)))
        .map((h) => ({ m, h, key: `${str(m.node)}:${str(h.sessions!.folder)}` })),
    ),
  );
  const unseen = createMemo(() => (d.detected()?.machines ?? []).filter((m) => m.error && !(m.harnesses ?? []).length));
  const many = createMemo(() => new Set((d.detected()?.machines ?? []).map((m) => str(m.node))).size > 1);
  const listed = () => found().length > 0 || unseen().length > 0;
  const anyFound = () => (d.detected()?.machines ?? []).some((m) => (m.harnesses ?? []).some((h) => h.sessions?.exists && Number(h.sessions.count ?? 0) > 0));
  const uploaded = () => Number(d.detected()?.uploaded ?? 0);
  createEffect(sources, (list) => {
    setSourceNames(Object.fromEntries(list.map((s) => [sourceKey(s), str(s.name) || str(s.path)])));
  });
  return (
    <LPage lead="Grows on its own from your threads and discussions.">
      <IndexSection />
      <LSection name="Search">
        <LRows>
          <LRow name="Search memory" onOpen={() => props.go("memory", ["search"])} detailKey="memory:search" />
          <MemoryModelRow />
        </LRows>
      </LSection>
      {/* "Looking" is said by the action that looks (K21): the button stays where it is, the focus with it, drawn as a
          quiet status while it waits (UX-25, memory.css), never a dimmed button. Its live region is always there, empty
          until it looks, so a screen reader hears it start. The empty line waits for what it finds. */}
      <LSection name="On your machines" class="mmdt" action={{ label: "Look again", busy: d.looking() ? "Looking" : undefined, onPress: () => void d.load(true) }}>
        <span class="sr" role="status">
          {d.looking() ? "Looking" : ""}
        </span>
        <Show
          when={listed()}
          fallback={<Show when={!d.looking()}><LEmpty text={d.why() || (anyFound() ? "Nothing new found" : "No past sessions found")} /></Show>}
        >
          <LRows label="Past sessions found">
            <For each={found()} keyed={(f) => f.key}>
              {(f) => <FoundRow m={f().m} h={f().h} many={many()} go={props.go} />}
            </For>
            <For each={unseen()}>{(m) => <LRow name={str(m.name)} value={m.connected === false ? "Offline" : "Not checked"} onOpen={() => props.go("places", [str(m.node)])} />}</For>
          </LRows>
        </Show>
      </LSection>
      <LSection name="Imported" action={{ label: "Upload sessions", onPress: () => props.go("memory", ["upload"]) }}>
        <Show when={sources().length || uploaded() || notSent()} fallback={<LEmpty text="Nothing imported yet" />}>
          <LRows>
            <For each={sources()} keyed={(s) => sourceKey(s)}>
              {(s) => <LRow name={str(s().name) || str(s().path)} value={progress(s())} fault={stateOf(s()).bad} onOpen={() => props.go("memory", ["source", sourceKey(s())])} detailKey={`memory:${sourceKey(s())}`} />}
            </For>
            <Show when={uploaded() || notSent()}>
              <LRow name="Uploaded" value={notSent() ? `${notSent()} not sent` : count(uploaded(), "session")} fault={notSent() > 0} onOpen={() => props.go("memory", ["upload"])} />
            </Show>
          </LRows>
        </Show>
      </LSection>
    </LPage>
  );
}

/** A source's page: its state, sessions, machine, folder, format and project; last "Remove {name}", which asks first. */
function SourcePage(props: { id: string; go: GoTo }): JSX.Element {
  const sources = useRows("source", () => ({ kind: "source", order: [{ field: "name" }] }));
  const nodes = useRows("node", () => ({ kind: "node", order: [{ field: "name" }] }));
  const projects = useRows("project", () => ({ kind: "project", order: [{ field: "name" }] }));
  const s = () => sources().find((x) => sourceKey(x) === props.id) ?? null;
  // Its name for the bar, when it is opened by its address before Memory's page was.
  createEffect(sources, (list) => {
    setSourceNames(Object.fromEntries(list.map((x) => [sourceKey(x), str(x.name) || str(x.path)])));
  });
  const [asking, setAsking] = createSignal(false);
  const { why, busy, act } = useAct("Not removed");
  return (
    <Show when={s()} fallback={<LEmpty text="Nothing at this address" action={{ label: "Open Memory", onPress: () => props.go("memory") }} />}>
      {(src) => {
        const name = () => str(src().name) || str(src().path);
        const machine = () => str(nodes().find((n) => n.id === src().node)?.name) || str(src().node);
        const st = () => stateOf(src());
        const reason = () => str(((src().state ?? {}) as Row).reason);
        const format = () => {
          const f = (src().format ?? {}) as Row;
          return f.kind === "harness" ? harnessLabel(str(f.harness)) : "Open format";
        };
        const sessions = () => Number(src().sessions ?? 0);
        const remove = async () => {
          // The confirm closes once answered (7.12, Writes). Removed: back to Memory, and said. Refused: nothing has
          // changed, and the page says so under the button and in a toast.
          const n = name();
          setAsking(false);
          if (await act("source.remove", { node: str(src().node), path: str(src().path) })) {
            props.go("memory");
            toast(`${n} removed`);
          } else toast({ text: "Not removed", tone: "fault" });
        };
        return (
          <LPage>
            <LRows>
              <Show when={st().word}>
                <LRow name="Status" line={st().bad ? reason() || undefined : undefined} value={progress(src())} fault={st().bad} />
              </Show>
              <Show when={sessions() > 0 && st().kind !== "indexing"}>
                <LRow name="Sessions" value={num(sessions())} />
              </Show>
              <LRow name="Machine" value={machine()} onOpen={() => props.go("places", [str(src().node)])} />
              <LRow name="Folder" value={<span class="mono">{str(src().path)}</span>} />
              <LRow name="Format" value={format()} />
              <Show when={str(src().project)}>
                <LRow name="Project" value={str(projects().find((p) => p.id === src().project)?.name)} />
              </Show>
            </LRows>
            <LDanger label={`Remove ${name()}`} onPress={() => setAsking(true)} why={why()} />
            <Confirm
              open={asking()}
              title={`Remove ${name()}?`}
              lead={`Memory forgets these sessions. The files stay on ${machine()}.`}
              ok="Remove"
              strong
              busy={busy()}
              onOk={() => void remove()}
              onCancel={() => setAsking(false)}
            />
          </LPage>
        );
      }}
    </Show>
  );
}

/** The page "Upload sessions": the open format's files checked here line by line, uploaded in batches; then "Copy prompt". */
function UploadPage(): JSX.Element {
  const d = useDetect();
  return (
    <LPage lead="A session is a file ending in .session.jsonl, in Pill's open format.">
      <Upload format={d.detected()?.format} uploaded={() => void d.load(false)} />
    </LPage>
  );
}

/** The title of a Memory page, for the bar. */
export function memoryTitle(path: string[]): string {
  // `source` alone is no page of its own: it is Memory's, where the sources are listed (P1-3).
  if (!path.length || (path[0] === "source" && path.length === 1)) return "Memory";
  if (path[0] === "search" && path.length === 1) return "Search memory";
  if (path[0] === "upload" && path.length === 1) return "Upload sessions";
  if (path[0] === "source" && path.length === 2) return sourceTitle(path[1] ?? "");
  return "Not found";
}

/** Where Back leads from a Memory page: a source's page and the others lead to Memory's own page. */
export function memoryUp(path: string[]): string[] {
  return path[0] === "source" ? [] : path.slice(0, -1);
}

/** Memory's pages by their path. */
export function MemoryArea(props: { path: string[]; go: GoTo }): JSX.Element {
  const page = () => props.path[0] ?? "";
  return (
    <div class="mmy">
      <Show when={page() === "" || (page() === "source" && props.path.length === 1)}>
        <MemoryPage go={props.go} />
      </Show>
      <Show when={page() === "search" && props.path.length === 1}>
        <LPage>
          <RecallSearch />
        </LPage>
      </Show>
      <Show when={page() === "upload" && props.path.length === 1}>
        <UploadPage />
      </Show>
      <Show when={page() === "source" && props.path.length === 2 ? props.path[1] : null} keyed>
        {(id) => <SourcePage id={id} go={props.go} />}
      </Show>
      <Show when={memoryTitle(props.path) === "Not found" && !(page() === "source" && props.path.length === 2)}>
        <LEmpty text="Nothing at this address" action={{ label: "Open Memory", onPress: () => props.go("memory") }} />
      </Show>
    </div>
  );
}

/** What Memory lists for the search of Settings. */
export function memoryIndex(): Array<{ words: string; name: string; path: string[] }> {
  return [
    { name: "Memory", words: "memory recall index", path: [] },
    { name: "Search memory", words: "search memory ask recall", path: ["search"] },
    { name: "Memory model", words: "memory model recall", path: [] },
    { name: "On your machines", words: "past sessions import harness folders look again", path: [] },
    { name: "Upload sessions", words: "upload sessions import files jsonl", path: ["upload"] },
    { name: "Copy prompt", words: "sessions in another format convert agent prompt", path: ["upload"] },
    ...Object.entries(sourceNames()).map(([k, name]) => ({ name, words: `imported ${name}`, path: ["source", k] })),
  ];
}
