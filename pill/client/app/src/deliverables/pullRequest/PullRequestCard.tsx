// The Native PR Deliverable Card (NI-W2): one pull request on GitHub or Forgejo, or one merge request on GitLab, as its
// deliverable draws it in every placement (a thread's card, the Side Panel, Expanded, Full screen, Compare, a Notice,
// an ask in Inbox). A quiet line says which one it is and its state (the card's one badge), Refresh and Open on <forge>
// at its end; then its title; then one grid of names and values, every name on one edge and every value on another:
// Branch, Author, Merge (only what stands in its way), and three lines that open in place, Checks, Reviews and Changes,
// each its counts until it is opened, its rows on their own step once it is. Folded, a card is those few lines; Expanded,
// where there is room, opens its checks and its files. Values are words and figures, never chips: no colour but a
// fault's, on the word that says it. Where the member acts on it (the Side Panel, Expanded, Inbox) the action bar follows.

import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../../ui";
import type { DeliverablePlacement } from "../adapterContract";
import { ForgeMark } from "./forgeMark";
import {
  addedToken,
  checkRollup,
  checkStateLabel,
  commitsToken,
  figure,
  fileStatusBadge,
  fileStatusLabel,
  filesToken,
  mergeableFault,
  mergeableNotable,
  mergeableSaid,
  mergeableToken,
  mergeActionLabel,
  mergeArmKey,
  mergeConfirmLabel,
  mergeMethodLabel,
  mergeMethods,
  nextMergeMethod,
  openOnLabel,
  PR_DONE,
  prActionsOpen,
  prControls,
  prDeltas,
  prMergeable,
  prRef,
  prStateLabel,
  removedToken,
  reviewTokens,
  shortSha,
  verdictLabel,
  type MergeMethod,
  type PrAction,
  type PrCheckSnapshot,
  type PrCheckState,
  type PrControl,
  type PrDelta,
  type PrFileSnapshot,
  type PrIntent,
  type PullRequestSnapshotV1,
} from "./prTypes";

/** Where a card stands: a deliverable's placement, or an ask's page in Inbox. */
export type PrPlacement = DeliverablePlacement | "inbox";

/** The order checks are listed in: what needs looking at first. */
const CHECK_ORDER: readonly PrCheckState[] = ["failed", "running", "queued", "cancelled", "passed", "skipped"];

/** Checks as the card lists them: failures first, then what runs and waits, then the rest, each kind as the forge sent it. */
export function orderedChecks(checks: readonly PrCheckSnapshot[]): PrCheckSnapshot[] {
  return [...checks].sort((a, b) => CHECK_ORDER.indexOf(a.state) - CHECK_ORDER.indexOf(b.state));
}

export interface PullRequestCardProps {
  snapshot: PullRequestSnapshotV1;
  placement: PrPlacement;
  /** Reads it again from its forge: "" once done, else the hub's words. Left out: no Refresh. */
  onRefresh?: () => Promise<string>;
  /** The action bar, where the member acts on it here (`PrActionBar`). */
  children?: JSX.Element;
}

/** Read it again, and open it on its forge: two quiet icons at the end of the card's first line, never among what acts on it. */
function Utility(props: { s: PullRequestSnapshotV1; refreshing: boolean; onRefresh?: () => void }): JSX.Element {
  return (
    <div class="fpr-util">
      <Show when={props.onRefresh}>
        <button type="button" class="fpr-ic fpr-refresh" title="Refresh" aria-label="Refresh" aria-busy={props.refreshing ? "true" : undefined} disabled={props.refreshing} onClick={() => props.onRefresh?.()}>
          <Ic i="i-loop" class="u-ic" />
        </button>
      </Show>
      {/* In the system browser, telling it nothing of where it came from. */}
      <a class="fpr-ic fpr-out" href={props.s.url} target="_blank" rel="noopener noreferrer" draggable="false" title={openOnLabel(props.s)} aria-label={openOnLabel(props.s)}>
        <Ic i="i-open" class="u-ic" />
      </a>
    </div>
  );
}

/**
 * Whether the card's first line has room for its repository's owner (a GitLab path's groups): said whole where it fits,
 * not at all where it does not, never cut to a letter nor its room left empty. Measured with the owner drawn, before
 * anything is painted: the line's own width never depends on what it holds, so measuring it settles in one go. In an ask
 * (`fpp-live`) the owner is always said, whatever the width: it is part of what is being approved, and the line wraps.
 */
function fitOwner(line: HTMLElement): void {
  delete line.dataset.short;
  if (line.closest(".fpp-live")) return;
  if (line.scrollWidth > line.clientWidth) line.dataset.short = "true";
}

/** Which one it is, quietly: the forge's mark, the repository and its number, its state; then its title. */
function Identity(props: { s: PullRequestSnapshotV1; refreshing: boolean; onRefresh?: () => void }): JSX.Element {
  const repo = () => splitPath(props.s.repo);
  const [line, setLine] = createSignal<HTMLElement | null>(null, { ownedWrite: true });
  // Again as its room changes, and as its number's or its state's words do (another state, the font arrived).
  const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
    const el = untrack(line);
    if (el) fitOwner(el);
  });
  onCleanup(() => sizes?.disconnect());
  createEffect(line, (el) => {
    sizes?.disconnect();
    if (!el) return;
    fitOwner(el);
    for (const x of [el, ...el.querySelectorAll(".fpr-ref, .fpr-state")]) sizes?.observe(x);
  });
  return (
    <header class="fpr-id">
      <div class="fpr-id-bar">
        <div class="fpr-id-top" ref={(el: HTMLElement) => void setLine(el)}>
          <ForgeMark forge={props.s.forge} />
          <span class="fpr-repo" dir="ltr" title={props.s.repo}>
            <span class="fpr-owner">{`${repo()[0]}/`}</span>
            <span class="fpr-keep">{repo()[1].slice(1)}</span>
          </span>
          <span class="fpr-ref num">{prRef(props.s)}</span>
          <span class="fpr-state" data-state={props.s.state}>
            {prStateLabel(props.s.state)}
          </span>
        </div>
        <Utility s={props.s} refreshing={props.refreshing} onRefresh={props.onRefresh} />
      </div>
      <p class="fpr-title">{props.s.title}</p>
    </header>
  );
}

/** What it is, line by line: where it goes, who wrote it and at which commit, and what stands in its way, if anything does. */
function Facts(props: { s: PullRequestSnapshotV1 }): JSX.Element {
  const s = () => props.s;
  return (
    <dl class="fpr-kv">
      <div class="fpr-r" data-key="branch">
        <dt class="fpr-k">Branch</dt>
        <dd class="fpr-v fpr-flow" aria-label={`${s().head_branch} into ${s().base_branch}${s().is_fork ? ", from a fork" : ""}`}>
          <span class="fpr-br" title={s().head_branch}>
            {s().head_branch}
          </span>
          <span class="fpr-arrow" aria-hidden="true">
            →
          </span>
          <span class="fpr-br fpr-base" title={s().base_branch}>
            {s().base_branch}
          </span>
          <Show when={s().is_fork}>
            <span class="fpr-2">Fork</span>
          </Show>
        </dd>
      </div>
      <Show when={s().author || s().head_sha}>
        <div class="fpr-r" data-key="author">
          <dt class="fpr-k">{s().author ? "Author" : "Commit"}</dt>
          <dd class="fpr-v">
            <Show when={s().author}>
              <span class="fpr-author">{s().author}</span>
            </Show>
            <Show when={shortSha(s().head_sha)}>
              <span class="fpr-sha fpr-2" title={s().head_sha ?? undefined}>
                {shortSha(s().head_sha)}
              </span>
            </Show>
          </dd>
        </div>
      </Show>
      <Show when={mergeableNotable(s())}>
        <div class="fpr-r" data-key="merge">
          <dt class="fpr-k">Merge</dt>
          <dd class="fpr-v">
            <span class="fpr-merge" data-fault={mergeableFault(s()) ? "true" : undefined}>
              {mergeableToken(s())}
            </span>
          </dd>
        </div>
      </Show>
    </dl>
  );
}

let ledgers = 0;

/** Counts in one line (`1 failed, 1 running, 4 passed`), a fault's in its colour. */
function Counts(props: { of: readonly string[]; fault: RegExp }): JSX.Element {
  return (
    <span class="fpr-counts num">
      <For each={props.of}>
        {(t, i) => (
          <>
            <span class="fpr-count" data-fault={props.fault.test(t) ? "true" : undefined}>
              {t}
            </span>
            {i() < props.of.length - 1 ? ", " : ""}
          </>
        )}
      </For>
    </span>
  );
}

/**
 * A line of the grid that opens in place: its name, its counts, and a chevron on the card's far edge; opened, its rows
 * stand under it on their own step. With nothing to open it is a line like the others.
 */
function Fold(props: { name: string; list: string; open: boolean; empty: boolean; value: JSX.Element; children: JSX.Element }): JSX.Element {
  const id = `fpr-fold-${++ledgers}`;
  const [open, setOpen] = createSignal(untrack(() => props.open), { ownedWrite: true });
  return (
    <section class="fpr-sec" data-key={props.name.toLowerCase()} aria-label={props.name}>
      <Show
        when={!props.empty}
        fallback={
          <div class="fpr-r">
            <span class="fpr-k">{props.name}</span>
            <span class="fpr-v">{props.value}</span>
          </div>
        }
      >
        <button type="button" class="fpr-r fpr-fold" aria-expanded={open() ? "true" : "false"} aria-controls={id} onClick={() => setOpen((v) => !v)}>
          <span class="fpr-k">{props.name}</span>
          <span class="fpr-v">{props.value}</span>
          <Ic i="i-chev" class="u-ic fpr-chev" />
        </button>
        <Show when={open()}>
          <ul class="fpr-list" id={id} aria-label={props.list}>
            {props.children}
          </ul>
        </Show>
      </Show>
    </section>
  );
}

/** A path in two: its folders, and its name with the slash before it. Cut short, the folders go first, never the name. */
export function splitPath(path: string): [folders: string, name: string] {
  const at = path.replace(/\/+$/, "").lastIndexOf("/");
  return at > 0 ? [path.slice(0, at), path.slice(at)] : ["", path];
}

/** One file: its change, its path, and the lines it adds and removes, each under its own column; a dash for none. */
function FileRow(props: { f: PrFileSnapshot; adds: boolean; dels: boolean }): JSX.Element {
  const path = () => splitPath(props.f.path);
  return (
    <li class="fpr-li fpr-file">
      <span class="fpr-fs" data-status={props.f.status} title={fileStatusLabel(props.f.status)} aria-label={fileStatusLabel(props.f.status)}>
        {fileStatusBadge(props.f.status)}
      </span>
      <span class="fpr-fp" dir="ltr" title={props.f.path}>
        <span class="fpr-cut">{path()[0]}</span>
        <span class="fpr-keep">{path()[1]}</span>
      </span>
      <span class="fpr-fd num">
        <Show when={props.f.additions || props.f.deletions} fallback={<span class="fpr-same">{"\u2014"}</span>}>
          <Show when={props.adds}>
            <span class="fpr-add">{addedToken(props.f.additions)}</span>
          </Show>
          <Show when={props.dels}>
            <span class="fpr-del">{removedToken(props.f.deletions)}</span>
          </Show>
        </Show>
      </span>
    </li>
  );
}

/** What it changes: +N and −M, how many files and commits; opened, the files. */
function Changes(props: { s: PullRequestSnapshotV1; open: boolean }): JSX.Element {
  /** Files the forge has that the snapshot does not list. */
  const more = () => (props.s.files_truncated ? Math.max(0, props.s.changed_files - props.s.files.length) : 0);
  /** The two columns of figures, each as wide as its widest; none for a side no file has. */
  const wide = (token: (n: number) => string, of: (f: PrFileSnapshot) => number) => Math.max(0, ...props.s.files.map((f) => token(of(f)).length));
  const adds = createMemo(() => wide(addedToken, (f) => f.additions));
  const dels = createMemo(() => wide(removedToken, (f) => f.deletions));
  const columns = () => [adds(), dels()].filter(Boolean).map((n) => `${n}ch`).join(" ") || "auto";
  const size = () => [filesToken(props.s), commitsToken(props.s.commits)].filter(Boolean).join(", ");
  return (
    <Fold
      name="Changes"
      list="Changed files"
      open={props.open}
      empty={!props.s.files.length}
      value={
        <>
          {/* A side with no line says nothing: a diff that could not be read, or a rename alone, never `+0 −0`. */}
          <Show when={addedToken(props.s.additions)}>
            <span class="fpr-add num">{addedToken(props.s.additions)}</span>
          </Show>
          <Show when={removedToken(props.s.deletions)}>
            <span class="fpr-del num">{removedToken(props.s.deletions)}</span>
          </Show>
          <span class="fpr-size fpr-2 num">{size()}</span>
        </>
      }
    >
      <li class="fpr-files" style={{ "--fpr-cols": columns() }}>
        <ul>
          <For each={props.s.files}>{(f) => <FileRow f={f} adds={adds() > 0} dels={dels() > 0} />}</For>
          <Show when={props.s.files_truncated}>
            <li class="fpr-li fpr-more fpr-2 num">{more() > 0 ? `${figure(more())} more files` : "More files"}</li>
          </Show>
        </ul>
      </li>
    </Fold>
  );
}

/** One check: its name, and its state on the far edge; the whole line a link where the forge gives one. */
function CheckRow(props: { c: PrCheckSnapshot }): JSX.Element {
  const says = () => props.c.summary ?? undefined;
  const words = () => (
    <>
      <span class="fpr-li-n">{props.c.name}</span>
      <span class="fpr-li-v" data-fault={props.c.state === "failed" ? "true" : undefined}>
        {checkStateLabel(props.c.state)}
      </span>
    </>
  );
  return (
    <li class="fpr-ck" data-state={props.c.state}>
      <Show
        when={props.c.url}
        fallback={
          <span class="fpr-li" title={says()}>
            {words()}
          </span>
        }
      >
        {(href) => (
          <a class="fpr-li" href={href()} target="_blank" rel="noopener noreferrer" draggable="false" title={says()}>
            {words()}
          </a>
        )}
      </Show>
    </li>
  );
}

/** What the checks say: their counts, failures first; opened, a line a check. */
function Checks(props: { s: PullRequestSnapshotV1; open: boolean }): JSX.Element {
  const tokens = createMemo(() => checkRollup(props.s.checks).tokens);
  const all = createMemo(() => orderedChecks(props.s.checks));
  return (
    <Fold name="Checks" list="Check runs" open={props.open} empty={!all().length} value={<Counts of={tokens().length ? tokens() : ["None"]} fault={/ failed$/} />}>
      <For each={all()}>{(c) => <CheckRow c={c} />}</For>
    </Fold>
  );
}

/** What its reviewers said: their counts; opened, a line a reviewer, their latest verdict. */
function Reviews(props: { s: PullRequestSnapshotV1; open: boolean }): JSX.Element {
  const tokens = createMemo(() => reviewTokens(props.s.reviews));
  return (
    <Fold name="Reviews" list="Reviewers" open={props.open} empty={!props.s.reviews.length} value={<Counts of={tokens().length ? tokens() : ["None"]} fault={/ changes requested$/} />}>
      <For each={props.s.reviews}>
        {(r) => (
          <li class="fpr-li fpr-rv" data-verdict={r.verdict}>
            <span class="fpr-li-n">{r.author}</span>
            <span class="fpr-li-v" data-fault={r.verdict === "changes_requested" ? "true" : undefined}>
              {verdictLabel(r.verdict)}
            </span>
          </li>
        )}
      </For>
    </Fold>
  );
}

/** A refusal or a fault, as one compact row: its mark and the hub's own words. */
export function PrFault(props: { text: string }): JSX.Element {
  return (
    <p class="fpr-err" role="alert">
      <Ic i="i-fault" class="u-ic" />
      <span>{props.text}</span>
    </p>
  );
}

/** What the forge took, as one compact row. */
export function PrDone(props: { text: string }): JSX.Element {
  return (
    <p class="fpr-done" role="status">
      <Ic i="i-check" class="u-ic" />
      <span>{props.text}</span>
    </p>
  );
}

export function PullRequestCard(props: PullRequestCardProps): JSX.Element {
  const s = () => props.snapshot;
  /** Expanded, where there is room to read it whole: its checks and its files open. Everywhere else its lines stay folded. */
  const whole = () => props.placement === "fullpage";
  const [refreshing, setRefreshing] = createSignal(false, { ownedWrite: true });
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  const refresh = async () => {
    if (!props.onRefresh || refreshing()) return;
    setRefreshing(true);
    setWhy("");
    const said = await props.onRefresh();
    setWhy(said);
    setRefreshing(false);
  };
  return (
    <div class="fpr" data-kind="pull-request" data-forge={s().forge} data-state={s().state} data-placement={props.placement}>
      <Identity s={s()} refreshing={refreshing()} onRefresh={props.onRefresh ? () => void refresh() : undefined} />
      <Show when={why()}>
        <PrFault text={why()} />
      </Show>
      <div class="fpr-grid">
        <Facts s={s()} />
        <Checks s={s()} open={whole()} />
        <Reviews s={s()} open={false} />
        <Changes s={s()} open={whole()} />
      </div>
      {props.children}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------- the action bar

export interface PrActionBarProps {
  snapshot: PullRequestSnapshotV1;
  /** Takes the action: "" once the hub took it, else its own words; `{ done }` once taken, its own words for it. */
  act: (a: { action: PrAction; comment?: string; merge_method?: MergeMethod }) => Promise<PrActResult>;
  /** Inbox's quiet Decline: the ask's own No. */
  decline?: { label: string; run: (e: Event) => Promise<string> };
  /** A press the host may hold back (an ask's hold): false keeps it from sending. */
  beforeSend?: (e: Event) => boolean;
  /** Merge is sent at its first press: an ask to merge is itself the question. Left out, Merge is confirmed in place first. */
  direct?: boolean;
  /** What the ask recommends (`prIntent`): it leads, and the other is not offered beside it. Left out on the card's own bar. */
  intent?: PrIntent | null;
}

/** What an action's press answers: "" taken, `{ done }` taken with its own words (an ask still open), else why not. */
export type PrActResult = string | { done: string };

/** How long after Merge's first press Confirm and Cancel take none: longer than a double tap, shorter than reading them. */
const ARM_MS = 500;

/**
 * What the member decides, one step at a time, each in the bar's own place:
 * - the actions (`prControls`): one solid button, what is recommended here, then the quieter ones, an ask's Decline
 *   last. Merge is one split pill (its method, Squash, Merge commit or Rebase, picked from a row its chevron opens;
 *   GitLab never rebases). Too narrow for one line, the solid one takes a line of its own over the rest, two to a line;
 * - Request changes: its composer, one borderless surface with its words, its Cancel and its Request changes inside it;
 * - Merge, but on an ask to merge (`direct`): a second press, `Confirm squash & merge`, beside Cancel, or on a line of
 *   its own where the actions had wrapped. Cancel takes the place Merge was pressed in, Confirm never does. The first press is taken back by Cancel, Escape, or
 *   any change to the card (a commit, a refresh, a method).
 * None once it is merged or closed; Merge never for a draft.
 */
export function PrActionBar(props: PrActionBarProps): JSX.Element {
  const s = () => props.snapshot;
  const segId = `fpr-seg-${++ledgers}`;
  let bar: HTMLElement | undefined;
  const methods = () => mergeMethods(s().forge);
  const [busy, setBusy] = createSignal<"" | PrAction | "decline">("", { ownedWrite: true });
  const [composing, setComposing] = createSignal(false, { ownedWrite: true });
  const [comment, setComment] = createSignal("", { ownedWrite: true });
  const [picked, setPicked] = createSignal<MergeMethod>("squash", { ownedWrite: true });
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  const [done, setDone] = createSignal("", { ownedWrite: true });
  /** The method's row is open. */
  const [picking, setPicking] = createSignal(false, { ownedWrite: true });
  /** What Merge's first press was made on; "" for none. */
  const [armed, setArmed] = createSignal("", { ownedWrite: true });
  /** The method sent: the one picked, where this forge offers it. */
  const method = () => (methods().includes(picked()) ? picked() : methods()[0]!);
  const armKey = () => mergeArmKey(s(), method());
  /** Merge waits for its second press: only while the card is still the one the first press was made on. */
  const confirming = () => armed() !== "" && armed() === armKey() && prMergeable(s());
  const controls = createMemo(() => prControls(s(), props.intent ?? null, !!props.decline));
  const leads = (c: PrControl) => controls()[0] === c;
  /** The bar as Merge was first pressed: its height, kept while Confirm stands in it, whether it had wrapped, whether Cancel goes first to stand where Merge did, and Merge's own width. */
  const [held, setHeld] = createSignal({ height: 0, stacked: false, first: false, width: 0 }, { ownedWrite: true });
  let armedAt = 0;
  /** A press that began with the first one (a double tap, a held Return): neither Confirm nor Cancel takes it. */
  const tooSoon = (e: Event) => e.timeStamp - armedAt < ARM_MS;
  /** The control a step leaves the keyboard on, once it is drawn. */
  const focusOn = (sel: string) => requestAnimationFrame(() => bar?.querySelector<HTMLElement>(sel)?.focus());

  const run = async (e: Event, action: PrAction) => {
    if (busy()) return;
    if (props.beforeSend && !props.beforeSend(e)) return;
    const text = comment().trim();
    if (action === "request_changes" && !text) return;
    setBusy(action);
    setWhy("");
    setDone("");
    const said = await props.act({ action, ...(action === "request_changes" ? { comment: text } : {}), ...(action === "merge" ? { merge_method: method() } : {}) });
    setBusy("");
    // The step this was pressed in leaves the page: the keyboard goes back to the action that opened it.
    const stepped = action === "request_changes" ? !(typeof said === "string" && said) : action === "merge" && armed() !== "";
    setArmed("");
    if (stepped) focusOn(action === "merge" ? ".fpr-merge-b" : ".fpr-changes");
    if (typeof said === "string" && said) return void setWhy(said);
    setDone(typeof said === "string" ? PR_DONE[action] : said.done);
    if (action === "request_changes") {
      setComment("");
      setComposing(false);
    }
  };
  const decline = async (e: Event) => {
    if (!props.decline || busy()) return;
    setBusy("decline");
    setWhy("");
    const said = await props.decline.run(e);
    setBusy("");
    if (said) setWhy(said);
  };
  const compose = () => {
    setComposing(true);
    setPicking(false);
    setWhy("");
    setDone("");
  };
  const leaveCompose = () => {
    setComposing(false);
    setComment("");
    focusOn(".fpr-changes");
  };
  /** Merge pressed: sent, where the ask is the question; else its second press is asked for, the keyboard left on Cancel. */
  const merge = (e: Event) => {
    if (props.direct) return void run(e, "merge");
    if (busy()) return;
    // Cancel stands under the thumb (or the pointer) that pressed Merge, Confirm on the other line or beside it, and
    // nothing on the page moves.
    const pressed = bar?.querySelector<HTMLElement>(".fpr-split");
    const row = [...(pressed?.parentElement?.children ?? [])] as HTMLElement[];
    const under = (x?: HTMLElement) => !!x && x.offsetTop >= row[0]!.offsetTop + row[0]!.offsetHeight;
    const stacked = row.some(under);
    // On two lines, Cancel takes the line Merge was on; on one, the end of it.
    setHeld({ height: bar?.offsetHeight ?? 0, stacked, first: stacked ? !under(pressed ?? undefined) : row[0] === pressed, width: pressed?.offsetWidth ?? 0 });
    armedAt = performance.now();
    setPicking(false);
    setWhy("");
    setDone("");
    setArmed(armKey());
    focusOn(".fpr-confirm-x");
  };
  const disarm = () => {
    setArmed("");
    focusOn(".fpr-merge-b");
  };
  const pick = (m: MergeMethod) => {
    setPicked(m);
    setPicking(false);
    focusOn(".fpr-merge-m");
  };
  /** Escape takes back the step it is pressed in, and nothing behind it. */
  const onEscape = (back: () => void) => (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.isComposing || busy()) return;
    e.preventDefault();
    e.stopPropagation();
    back();
  };
  /** The merge method's radiogroup: one stop on Tab (the checked one), the arrows, Home and End move the choice and the focus. */
  const roam = (e: KeyboardEvent) => {
    const group = (e.target as HTMLElement | null)?.closest<HTMLElement>(".fpr-seg");
    if (!group) return;
    if (e.key === "Escape") return onEscape(() => pick(method()))(e);
    const next = nextMergeMethod(methods(), method(), e.key, getComputedStyle(group).direction === "rtl");
    if (!next) return;
    e.preventDefault();
    setPicked(next);
    group.querySelector<HTMLButtonElement>(`.fpr-seg-b[data-method="${next}"]`)?.focus();
  };

  const confirmButton = () => (
    <button type="button" class="u-btn pri fpr-confirm-b" aria-busy={busy() === "merge" ? "true" : undefined} disabled={!!busy()} onClick={(e) => void (tooSoon(e) || run(e, "merge"))}>
      <span>{mergeConfirmLabel(method())}</span>
    </button>
  );
  const cancelButton = () => (
    <button type="button" class="u-btn fpr-confirm-x" style={held().first && !held().stacked ? `min-width:${held().width}px` : undefined} disabled={!!busy()} onClick={(e) => void (tooSoon(e) || disarm())}>
      <span>Cancel</span>
    </button>
  );

  return (
    <Show when={prActionsOpen(s())}>
      <section class="fpr-bar" aria-label="Review" style={confirming() ? `min-height:${held().height}px` : undefined} ref={(el: HTMLElement) => void (bar = el)}>
        <Show when={!composing() && !confirming()}>
          <div class="fpr-bar-row">
            <For each={controls()}>
              {(c) => (
                <Switch>
                  <Match when={c === "approve"}>
                    <button type="button" class={["u-btn", "fpr-approve", { pri: leads("approve") }]} aria-busy={busy() === "approve" ? "true" : undefined} disabled={!!busy()} onClick={(e) => void run(e, "approve")}>
                      <span>Approve</span>
                    </button>
                  </Match>
                  <Match when={c === "changes"}>
                    <button type="button" class="u-btn fpr-changes" disabled={!!busy()} onClick={compose}>
                      <span>Request changes</span>
                    </button>
                  </Match>
                  <Match when={c === "merge"}>
                    <div class={["fpr-split", { pri: leads("merge") }]} role="group" aria-label="Merge">
                      <button
                        type="button"
                        class="u-btn fpr-merge-b"
                        aria-busy={busy() === "merge" ? "true" : undefined}
                        disabled={!!busy() || !prMergeable(s())}
                        title={s().state === "draft" ? "A draft is not ready to merge" : undefined}
                        onClick={merge}
                      >
                        <span>{mergeActionLabel(method())}</span>
                      </button>
                      <button
                        type="button"
                        class="fpr-ic fpr-merge-m"
                        title="Merge method"
                        aria-label={`Merge method: ${mergeMethodLabel(method())}`}
                        aria-expanded={picking() ? "true" : "false"}
                        aria-controls={segId}
                        disabled={!!busy() || !prMergeable(s())}
                        onClick={() => {
                          if (!picking()) focusOn('.fpr-seg-b[aria-checked="true"]');
                          setPicking((v) => !v);
                        }}
                      >
                        <Ic i="i-chev" class="u-ic" />
                      </button>
                    </div>
                  </Match>
                  <Match when={c === "decline"}>
                    <button type="button" class="u-btn quiet fpr-decline" aria-busy={busy() === "decline" ? "true" : undefined} disabled={!!busy()} onClick={(e) => void decline(e)}>
                      <span>{props.decline?.label}</span>
                    </button>
                  </Match>
                </Switch>
              )}
            </For>
          </div>
          <Show when={picking() && prMergeable(s())}>
            <div class="fpr-seg" id={segId} role="radiogroup" aria-label="Merge method" onKeyDown={roam}>
              <For each={methods()}>
                {(m) => (
                  <button
                    type="button"
                    role="radio"
                    class="fpr-seg-b"
                    data-method={m}
                    aria-checked={method() === m ? "true" : "false"}
                    tabindex={method() === m ? 0 : -1}
                    disabled={!!busy()}
                    onClick={() => pick(m)}
                  >
                    {mergeMethodLabel(m)}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </Show>
        <Show when={confirming()}>
          <div class="fpr-confirm" data-stacked={held().stacked ? "true" : undefined} role="group" aria-label={mergeConfirmLabel(method())} onKeyDown={onEscape(disarm)}>
            <Show
              when={untrack(() => held().first)}
              fallback={
                <>
                  {confirmButton()}
                  {cancelButton()}
                </>
              }
            >
              {cancelButton()}
              {confirmButton()}
            </Show>
          </div>
        </Show>
        <Show when={composing()}>
          <div class="fpr-compose" role="group" aria-label="Request changes" onKeyDown={onEscape(leaveCompose)}>
            <textarea
              ref={(el: HTMLTextAreaElement) => {
                // Opened, its words take the focus (once it is on the page).
                requestAnimationFrame(() => el.isConnected && el.focus());
              }}
              class="fpr-ta"
              rows={3}
              maxlength={4000}
              spellcheck="true"
              placeholder="What should change"
              aria-label="What should change"
              value={comment()}
              onInput={(e) => setComment((e.currentTarget as HTMLTextAreaElement).value)}
            />
            <div class="fpr-compose-acts">
              <button type="button" class="u-btn quiet fpr-cancel" disabled={busy() === "request_changes"} onClick={leaveCompose}>
                <span>Cancel</span>
              </button>
              <button type="button" class="u-btn pri fpr-send" aria-busy={busy() === "request_changes" ? "true" : undefined} disabled={!!busy() || !comment().trim()} onClick={(e) => void run(e, "request_changes")}>
                <span>Request changes</span>
              </button>
            </div>
          </div>
        </Show>
        <Show when={why()}>
          <PrFault text={why()} />
        </Show>
        <Show when={done()}>
          <PrDone text={done()} />
        </Show>
      </section>
    </Show>
  );
}

// ------------------------------------------------------------------------------------------------------ Compare

/**
 * Compare's ledger, on the card's own grid: only the lines that moved, the earlier snapshot beside this one, and in each
 * the words that moved in the text's own colour (`1 failed` where there was none; `1 commented` on both sides stays
 * quiet). What did not move is on the card under it. Never raw JSON.
 */
export function PullRequestDeltaLedger(props: { before: PullRequestSnapshotV1; after: PullRequestSnapshotV1 }): JSX.Element {
  const rows = () => prDeltas(props.before, props.after).filter((d) => d.changed);
  const moved = (d: PrDelta, token: string) => d.changed && !d.before.includes(token);
  /** A word that says the pull request got stuck: a failed check, a merge the forge blocks. */
  const fault = (d: PrDelta, token: string) => (d.key === "checks" && / failed$/.test(token)) || (d.key === "mergeable" && mergeableSaid(props.after) && mergeableFault(props.after));
  /** The figures of a diff stand apart; every other line's counts read on in one. */
  const after = (d: PrDelta, i: number, n: number) => (i < n - 1 ? (d.key === "diff" ? " " : ", ") : "");
  return (
    <section class="fpr-delta" data-kind="pull-request" aria-label="What changed">
      <div class="fpr-delta-in" role="table" aria-label="What changed">
        <div class="fpr-dr fpr-dh" role="row">
          <span role="columnheader">
            <span class="u-sr">Field</span>
          </span>
          <span role="columnheader" class="num">{`Rev ${props.before.revision}`}</span>
          <span role="columnheader" class="num">{`Rev ${props.after.revision}`}</span>
        </div>
        <For each={rows()}>
          {(d) => (
            <div class="fpr-dr" role="row" data-key={d.key}>
              <span class="fpr-dk" role="rowheader">
                {d.label}
              </span>
              <span class="fpr-db num" role="cell">
                <For each={d.before}>
                  {(t, i) => (
                    <>
                      <span class="fpr-dt">{t}</span>
                      {after(d, i(), d.before.length)}
                    </>
                  )}
                </For>
              </span>
              <span class="fpr-da num" role="cell">
                <For each={d.after}>
                  {(t, i) => (
                    <>
                      <span class="fpr-dt" data-moved={moved(d, t) ? "true" : undefined} data-fault={moved(d, t) && fault(d, t) ? "true" : undefined}>
                        {t}
                      </span>
                      {after(d, i(), d.after.length)}
                    </>
                  )}
                </For>
              </span>
            </div>
          )}
        </For>
      </div>
    </section>
  );
}
