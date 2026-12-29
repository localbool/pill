// The channel setup wizard (UNIFIED_SPEC 7.7; Channels contract 8.2; slices W2 to W8). One page adds a channel to the
// assistant in three steps and an end: "Choose a channel", "Connect", "Say hello", then Done. A finished step folds
// to one line with its result and "Change"; every choice can be changed until Done.
//
// Desktop: the bar ("Add a channel" and one quiet tool, "Cancel" before the channel exists and "Finish later" once it
// does) over one 760px reading column with the three steps in it; no stepper rail, no crumb. Phone: a pushed screen
// with no dock, one step a screen, the step's name and "Step 2 of 3" in the bar, Back one step back (and the way out
// from the first step and Done), Close where Back does not leave, and the step's actions in a foot that stays above
// the keyboard and the safe area.
//
// The page drives the model (`setupModel.next`): each event gives the next state and the commands it needs, sent here
// with the hub's answers fed back. A pasted key is never held by the page: it is read from its input only as the
// command that carries it is built (`checkCommand`, `saveCommand`), and it is never stored, logged or put in an
// address. No webhook anywhere: pairing is `channel.pair_start`, then `channel.pair_finish` asked again and again.
//
// Step 1 also offers the custom plugins: "Attach a plugin" opens the shipped form (`settings/AttachPlugin.tsx`) in the
// page's place, with Back to the wizard; once attached, the catalog is read again and the new plugin opens at
// "Connect". "Create a plugin with an agent" opens a new discussion with the channel plugin brief, never sent until the
// owner sends it. An attach that answers after its form was left (Back, Cancel) says so and step 1 lists it, read again
// quietly: the page never moves for it. Step 2 of a plugin attached by hand that no channel uses offers "Remove
// plugin", back to step 1 without it. One attached that duplicates a built-in or newer plugin is folded into it by
// the catalog: step 1 lists it under Custom plugins (and so after an attach that folded it), each with Remove.

import { Match, Show, Switch, createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Btn, IconBtn } from "../../kit/Button";
import { Page } from "../../kit/Page";
import { Confirm } from "../../kit/Sheet";
import { Fail, Skeleton } from "../../kit/States";
import { announce } from "../../shell/Announcer";
import { ensureFieldVisible } from "../../shell/scrollWithin";
import { toast } from "../../kit/Toast";
import { phone } from "../../kit/frame";
import { discussBrief, go } from "../../route";
import { LINES_SEL } from "../../settings/channelPlugins";
import { holdReload } from "../../shell/unsaved";
import { lineDown, link, read, the, useHealth, useRowsLoaded } from "../../sync";
import { AttachPlugin } from "../../settings/AttachPlugin";
import { newChannelPlugin } from "../../settings/briefs";
import { act } from "../data";
import { IN_APP_PLUGIN, isInAppChannel } from "../../chat/inApp";
import type { UnknownMode } from "../logic";
import { ChooseStep } from "./ChooseStep";
import { ConnectStep } from "./ConnectStep";
import type { ConnectCtl } from "./ConnectStep";
import { DonePane } from "./DonePane";
import { HelloStep } from "./HelloStep";
import { BackAStep, Step, StepBack } from "./Step";
import { PhoneFoot } from "../../kit/PhoneFoot";
import { climb, type Crumb } from "../../shell/breadcrumbs";
import { ScreenTrail } from "../../shell/ScreenTrail";
import { shownPlace } from "../../shell/shownPlace";
import {
  PAIR_GAP_MS,
  checkCommand,
  checkedOf,
  defaultsOf,
  entriesOf,
  freshAttached,
  keptKeys,
  leaveWord,
  next,
  openAt,
  pairedOf,
  phoneBack,
  phoneClose,
  phoneStep,
  phoneTitle,
  pluginRemovable,
  resume,
  resumeCheck,
  ruleCommand,
  saveCommand,
  showOf,
  stepsOf,
  storedSettings,
} from "./setupModel";
import type { Effect, Folded, SetupEvent, SetupStart, SetupState } from "./setupModel";
import {
  CHECK_WAIT_MS,
  PAIR_START_WAIT_MS,
  WORDS,
  acceptedText,
  cancelSheet,
  checkTrouble,
  foldedNote,
  keysOf,
  leaveSheet,
  localTroubles,
  noAnswer,
  ruleAnnounce,
  switchSheet,
  who,
} from "./setupWords";
import type { Checked, Entry, FoldedPlugin, Trouble } from "./setupWords";
import "./setup.css";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/assistant";
import { labelled } from "../../i18n/join";

const str = (v: unknown) => (typeof v === "string" ? v : "");
const later = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Where the wizard leaves to: the Assistant's channels, with the channel's own row picked once it is made and done. */
function toLines(channel?: string | null): void {
  go({ project: null, screen: { kind: "assistant", tab: "lines", ...(channel ? { sel: `line:${channel}` } : {}) } });
}

/** A half-made channel's wizard again, where it stands (`setup/<channel>`, as its row opens it). */
function toSetup(channel: string): void {
  go({ project: null, screen: { kind: "assistant", tab: "lines", sel: LINES_SEL.resume(channel) } });
}

export function ChannelSetup(props: { start: SetupStart }): JSX.Element {
  const { rows: channels, loaded: channelsLoaded } = useRowsLoaded("channel", () => ({ kind: "channel" }));
  const health = useHealth();

  // The model's state, kept here as the one truth (a signal's read lags its write until the flush) and mirrored into
  // the signal the page draws from.
  let ents: Entry[] = [];
  let cur: SetupState = openAt({ kind: "add" }, []);
  let alive = true;
  let begun = false;
  let pairGen = 0;
  let lastFinish = 0;
  let resumeMissing: string[] = [];
  /** The no-answer timer of the check out, cleared when the page goes (an answer after it is dropped by `alive`). */
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  let root: HTMLElement | undefined;
  // Each field's input, by name: a key is read from it only when a command carrying it is sent.
  const els = new Map<string, HTMLInputElement | HTMLSelectElement>();

  const [entries, setEntries] = createSignal<Entry[] | null>(null, { ownedWrite: true });
  const [failed, setFailed] = createSignal(false, { ownedWrite: true });
  const [st, setSt] = createSignal<SetupState>(cur, { ownedWrite: true });
  const [ready, setReady] = createSignal(false, { ownedWrite: true });
  const [vals, setVals] = createSignal<Record<string, string>>({}, { ownedWrite: true });
  const [fields, setFields] = createSignal<Record<string, string>>({}, { ownedWrite: true });
  const [trouble, setTrouble] = createSignal<Trouble | null>(null, { ownedWrite: true });
  const [retryAt, setRetryAt] = createSignal(0, { ownedWrite: true });
  const [rateFirst, setRateFirst] = createSignal("", { ownedWrite: true });
  const [saveWhy, setSaveWhy] = createSignal("", { ownedWrite: true });
  const [more, setMore] = createSignal(false, { ownedWrite: true });
  const [checked, setChecked] = createSignal<Checked | null>(null, { ownedWrite: true });
  const [kept, setKept] = createSignal<ReadonlySet<string>>(new Set<string>(), { ownedWrite: true });
  const [now, setNow] = createSignal(Date.now(), { ownedWrite: true });
  const [rule, setRule] = createSignal<UnknownMode>("notify_owner_line", { ownedWrite: true });
  const [chatUrl, setChatUrl] = createSignal<string | null>(null, { ownedWrite: true });
  const [pairedOwn, setPairedOwn] = createSignal<string | null>(null, { ownedWrite: true });
  /** "Attach a plugin" is open in the page's place (from step 1). */
  const [attaching, setAttaching] = createSignal(false, { ownedWrite: true });
  /** The catalog is read again after an attach: the form gives way to a skeleton, so Attach is never pressed twice. */
  const [reloadingAttach, setReloadingAttach] = createSignal(false, { ownedWrite: true });
  /** Which opening of the form is current: each opening and each leaving counts one. */
  let attachGen = 0;
  /** Each catalog read is numbered as it is asked; a list is taken only if it was asked after the one last taken. */
  let asked = 0;
  let applied = 0;
  /** The catalog read for a plugin attached after its form was left: a later attach waits for it, so it is not new. */
  let lateRead: Promise<void> | null = null;
  /** Such a read (by its number) answered away from step 1: read again the next time step 1 opens, unless a list asked after it is taken first. */
  let lateStale = 0;

  const entryOf = (s: SetupState) => (s.entry ? ents.find((e) => e.id === s.entry) : undefined);
  const entry = createMemo(() => {
    const id = st().entry;
    return id ? (entries() ?? []).find((e) => e.id === id) : undefined;
  });
  const views = createMemo(() => stepsOf(st(), entries() ?? []));
  const savedName = () => entryOf({ ...cur, entry: cur.saved })?.name ?? entry()?.name ?? "";

  /** Says a line once, politely, through the app's one live region (`shell/Announcer`). */
  const say = (text: string) => announce(text);

  // ---------------------------------------------------------------- focus

  const afterPaint = (fn: () => void) => requestAnimationFrame(() => requestAnimationFrame(fn));
  /** After the step, the panel or the phase changes: the focus goes to what is shown, never into a field (a phone's keyboard). */
  const focusShown = () =>
    afterPaint(() => {
      if (!root) return;
      const s = cur;
      const target = phone()
        ? root.querySelector<HTMLElement>(s.open === "choose" && s.service ? "[data-uw-focus='providers']" : s.phase === "line" ? "[data-uw-focus='line']" : ".u-bar-t")
        : root.querySelector<HTMLElement>(
            s.open === "done" ? "[data-uw-focus='done']" : s.open === "choose" && s.service ? "[data-uw-focus='providers']" : s.phase === "line" ? "[data-uw-focus='line']" : ".uw-step[data-state='open'] [data-uw-focus='step']",
          );
      (target ?? root.querySelector<HTMLElement>(".u-bar-t"))?.focus({ preventScroll: false });
    });
  const focusField = (name: string, inMore: boolean) => {
    if (inMore) setMore(true);
    afterPaint(() => {
      const el = els.get(name);
      if (!el) return;
      // With its label and its sentence, clear of the phone's pinned foot, as the keyboard then keeps them (`shell/viewport`).
      el.focus({ preventScroll: true });
      ensureFieldVisible(el);
      if (el instanceof HTMLInputElement) el.select();
    });
  };
  const focusConnect = () => afterPaint(() => root?.querySelector<HTMLElement>(".uw-go")?.focus());

  // ---------------------------------------------------------------- the model

  /** What a move of the model changes around it: a new entry's fields, a step opened afresh, the keys kept, the focus. */
  function moved(was: SetupState, s: SetupState) {
    const e = entryOf(s);
    if (s.entry !== was.entry) {
      // Back to the provider the channel runs on ("Keep {provider}"): its stored settings, never the defaults, so a later
      // Connect does not replace what is kept.
      const row = s.channel && s.entry === s.saved ? channels().find((c) => str(c.name) === s.channel) : undefined;
      setVals(row ? storedSettings(e, row.settings) : defaultsOf(e));
      setChecked(null);
      setRetryAt(0);
    }
    if (s.entry !== was.entry || (s.open === "connect" && was.open !== "connect")) {
      setFields({});
      setTrouble(null);
      setSaveWhy("");
      setMore(false);
    }
    setKept(keptKeys(s, e, resumeMissing));
    if (lateStale && s.open === "choose" && was.open !== "choose") readLate();
    if (s.open !== was.open || s.service !== was.service || (s.phase === "line") !== (was.phase === "line")) focusShown();
  }

  function dispatch(ev: SetupEvent) {
    if (!alive) return;
    // In-app needs no keys, no pairing and no hello: picked, it is on, and its page opens (one press).
    if (ev.t === "open_service" && !cur.channel) {
      const of = ents.filter((e) => e.name.toLowerCase() === ev.name.toLowerCase());
      if (of.length === 1 && of[0]!.id === IN_APP_PLUGIN) return void enableInApp();
    }
    const was = cur;
    const step = next(cur, ev, ents);
    if (step.state === was && !step.effects.length) return;
    cur = step.state;
    setSt(cur);
    moved(was, cur);
    void run(step.effects);
  }

  /** In-app on: the member's one In-app channel, added once (an existing one is opened instead). */
  async function enableInApp() {
    const had = channels().find(isInAppChannel);
    if (had) return toLines(str(had.name));
    const out = await act("channel.add", { name: "In-app", plugin: IN_APP_PLUGIN, assistant: true, settings: {}, secrets: [] });
    if (!alive) return;
    if (!out.ok) return void toast(out.reason);
    const row = (out.output.row ?? {}) as Row;
    say(t("assistant.set.inAppOn"));
    toLines(str(row.name) || "In-app");
  }

  async function run(effects: Effect[]) {
    for (const fx of effects) {
      if (!alive) return;
      if ("go" in fx) leave();
      else if ("save" in fx) await save();
      else await command(fx.send, fx.args);
    }
  }

  /** The channel made, by name, as a toast says it. */
  const madeName = (s: SetupState) => entryOf({ ...s, entry: s.saved })?.name ?? t("assistant.set.theChannel");

  /** A channel made and left before Done: it stays, to finish from its row or the toast's Resume setup. */
  function leftUnfinished(s: SetupState) {
    const channel = s.channel;
    if (!channel) return;
    toast({ text: t("assistant.set.incomplete"), subtitle: t("assistant.set.isSaved", { channel: madeName(s) }), action: { label: t("assistant.set.resume"), run: () => toSetup(channel) } });
  }

  /**
   * The screen a crumb asked for other than the Assistant's channels (a pop-out's first), while the wizard asks whether it
   * may be left; let go where the member stays.
   */
  let bound: Crumb | null = null;
  function out(channel?: string | null): void {
    const c = bound;
    bound = null;
    if (c) climb(c);
    else toLines(channel);
  }

  /** Out of the wizard. A channel that was made and not finished stays, to finish from its row. */
  function leave() {
    const s = cur;
    if (s.open === "done") {
      if (s.channel) toast(t("assistant.set.savedName", { channel: madeName(s) }));
      return out(s.channel);
    }
    leftUnfinished(s);
    out();
  }

  /** A command with no key in it: pairing, finishing setup, removing the channel. */
  async function command(name: string, args: Record<string, unknown>) {
    if (name === "channel.pair_start") {
      const gen = ++pairGen;
      const timer = setTimeout(() => gen === pairGen && alive && dispatch({ t: "pair_lost" }), PAIR_START_WAIT_MS);
      const out = await act(name, args);
      clearTimeout(timer);
      if (!alive || gen !== pairGen) return;
      const show = out.ok ? showOf(out.output) : null;
      if (show) dispatch({ t: "pairing", show, now: Date.now() });
      else dispatch({ t: "pair_refused" });
      return;
    }
    if (name === "channel.pair_finish") {
      const gen = pairGen;
      // Each finish is held about 20 seconds; a hub that answers at once is still never asked in a tight loop.
      const since = Date.now() - lastFinish;
      if (since < PAIR_GAP_MS) await later(PAIR_GAP_MS - since);
      if (!alive || gen !== pairGen) return;
      lastFinish = Date.now();
      const out = await act(name, args);
      if (!alive || gen !== pairGen) return;
      const p = out.ok ? pairedOf(out.output) : null;
      if (!p) return dispatch({ t: "pair_refused" });
      if (p.chat_url) setChatUrl(p.chat_url);
      if (p.own_address?.address) setPairedOwn(p.own_address.address);
      dispatch({ t: "paired", answer: p });
      if (cur.open === "done" && entryOf(cur)) say(t("assistant.set.isConnectedEnd", { channel: entryOf(cur)!.name }));
      return;
    }
    if (name === "channel.pair_cancel") pairGen++;
    const out = await act(name, args);
    if (!out.ok && name !== "channel.pair_cancel") toast({ text: out.reason, tone: "fault" });
  }

  // ---------------------------------------------------------------- step 1's custom plugins

  /** "Attach a plugin": the form takes the page's place, its title the focus. */
  function openAttach() {
    attachGen++;
    setReloadingAttach(false);
    setAttaching(true);
    afterPaint(() => root?.querySelector<HTMLElement>(".u-bar-t")?.focus({ preventScroll: false }));
  }

  /** Back from the form, nothing attached: step 1 as it was, the focus on the row that opened it. */
  function closeAttach() {
    attachGen++;
    setReloadingAttach(false);
    setAttaching(false);
    afterPaint(() => {
      const row = root?.querySelector<HTMLElement>("[data-uw-focus='attach-row']");
      if (row) row.focus({ preventScroll: false });
      else focusShown();
    });
  }

  /**
   * A plugin attached after its form was left (Back, Cancel): step 1 lists it, read again quietly. Nothing moves: no
   * dispatch, no focus, and a form open meanwhile is left as it is. Away from step 1 it waits for step 1 to open; a
   * list taken since (a removal, another attach) wins over this one.
   */
  function readLate() {
    lateStale = 0;
    const seq = ++asked;
    const p = (async () => {
      try {
        const answer = await read<Row>("channels.catalog");
        if (alive) takeLate(answer, seq);
      } catch {
        // The list is read again when the wizard opens next.
      }
    })();
    lateRead = p;
    void p.finally(() => {
      if (lateRead === p) lateRead = null;
    });
  }

  /** A list taken as the catalog, asked as read `seq`: the newest taken wins, and a deferred re-read older than it is done with. */
  function takeList(answer: Row, seq: number) {
    applied = seq;
    if (seq > lateStale) lateStale = 0;
    ents = entriesOf(answer);
    setEntries(ents);
  }

  /** A late attach's list: taken quietly while step 1 is open (and newer than the list shown), else step 1 reads again when it opens. */
  function takeLate(answer: Row, seq: number) {
    if (seq <= applied) return;
    if (cur.open !== "choose") {
      lateStale = seq;
      return;
    }
    takeList(answer, seq);
  }

  /**
   * The form's end, for the opening `gen` it was drawn for: Cancel goes back; attached, the catalog is read again and
   * the one new plugin opens at Connect. A form already left (`gen` is not the current opening) toasts, and step 1
   * lists the plugin (`readLate`, or the list this read already has) without the page moving for it, even when the form
   * is left while that list is read.
   */
  async function finishAttach(attached: string | undefined, gen: number) {
    if (attached === undefined) {
      if (gen === attachGen) closeAttach();
      return;
    }
    const name = attached || t("assistant.lines.thePlugin");
    // The toast host is a polite live region already: said once, with what replaces it when it was folded away.
    let told = false;
    const tell = (folded?: Folded | null) => {
      if (told) return;
      told = true;
      if (folded) toast({ text: t("assistant.lines.attached", { plugin: attached || folded.plugin.name }), subtitle: foldedNote(folded.host) });
      else toast(t("assistant.lines.attached", { plugin: name }));
    };
    if (!alive || gen !== attachGen) {
      tell();
      if (alive) readLate();
      return;
    }
    let fresh: { entry: Entry | null; folded: Folded | null } = { entry: null, folded: null };
    // The skeleton from here: the form's own Attach is live again as soon as `done` returns.
    setReloadingAttach(true);
    try {
      // A late attach's list first: what it attached is not this one's new plugin.
      if (lateRead) await lateRead;
      if (!alive) return tell();
      if (gen !== attachGen) {
        tell();
        return readLate();
      }
      const before = ents;
      const seq = ++asked;
      const answer = await read<Row>("channels.catalog");
      if (!alive) return tell();
      if (gen !== attachGen) {
        // Left meanwhile: step 1 lists it, folded or not, without moving.
        tell(freshAttached(before, entriesOf(answer)).folded);
        return takeLate(answer, seq);
      }
      // A list asked after this one, taken meanwhile, holds this plugin too.
      if (seq > applied) takeList(answer, seq);
      fresh = freshAttached(before, ents);
    } catch {
      tell();
      // The list is read again when the wizard opens next; the one shown stays.
      if (!alive || gen !== attachGen) return;
    } finally {
      if (alive && gen === attachGen) setReloadingAttach(false);
    }
    tell(fresh.folded);
    setAttaching(false);
    // Only one new entry is surely the one attached: another attached meanwhile leaves step 1 to pick from. One folded
    // into a built-in or newer entry stays on step 1, where it is listed under Custom plugins, its Remove the focus.
    const here = !cur.channel && cur.open === "choose";
    if (fresh.entry && here) dispatch({ t: "pick", entry: fresh.entry.id });
    else if (fresh.folded && here) focusFolded(fresh.folded.plugin.id);
    else focusShown();
  }

  /** The form, drawn for the opening it belongs to. */
  const attachForm = () => {
    const gen = attachGen;
    return <AttachPlugin kind="channel" done={(attached) => void finishAttach(attached, gen)} />;
  };

  /** The focus on a folded plugin's Remove once step 1 lists it, else where step 1's focus goes. */
  function focusFolded(id: string) {
    afterPaint(() => {
      const btn = root?.querySelector<HTMLElement>(`[data-uw-focus="folded-${CSS.escape(id)}"]`);
      if (btn) btn.focus({ preventScroll: false });
      else focusShown();
    });
  }

  /**
   * "Remove" on step 1's folded plugin attached by hand that no channel uses: `plugin.remove`, the catalog read again
   * (or, unread, the list shown less it), step 1 kept. The hub's refusal comes back in its own words for the confirm,
   * and the catalog is read again behind it: a row run by a channel since is not left listed; refused but gone from
   * that list (removed elsewhere meanwhile), it reads as removed, as step 2's does. The toast names it as the question
   * did (`name`: a same-name copy with its version).
   */
  async function removeFolded(plugin: FoldedPlugin, name: string = plugin.name): Promise<string | null> {
    const out = await act("plugin.remove", { plugin: plugin.id });
    // Said as soon as the hub has removed it: a wizard left meanwhile (Back while busy) still tells it, as step 2's does.
    if (out.ok) toast(t("assistant.set.removed", { name }));
    if (!alive) return null;
    if (!out.ok) {
      // The refusal and the list read behind it land together: the question never says "Remove" and then flips.
      await readBehind();
      if (!alive) return null;
      // Gone from the list read behind it, bare or folded: removed elsewhere, never "Can't remove" (unread, still listed).
      if (!ents.some((e) => e.id === plugin.id || e.folded_plugins.some((f) => f.id === plugin.id))) {
        toast(t("assistant.set.alreadyRemoved", { name }));
        return null;
      }
      return out.reason;
    }
    // Asked after the removal: no list asked before it is taken over this one.
    const seq = ++asked;
    try {
      const answer = await read<Row>("channels.catalog");
      if (!alive) return null;
      if (seq > applied) takeList(answer, seq);
    } catch {
      if (!alive) return null;
      applied = Math.max(applied, seq);
      // A bare entry removed goes with its row; a folded one leaves its host's list.
      ents = ents.filter((e) => e.id !== plugin.id).map((e) => (e.folded_plugins.some((f) => f.id === plugin.id) ? { ...e, folded_plugins: e.folded_plugins.filter((f) => f.id !== plugin.id) } : e));
      setEntries(ents);
    }
    return null;
  }

  /** The catalog read again quietly, the question left as it is: taken only if no list asked after it is taken first. */
  function readBehind(): Promise<void> {
    const seq = ++asked;
    return read<Row>("channels.catalog").then(
      (answer) => {
        if (alive && seq > applied) takeList(answer, seq);
      },
      () => {
        // The list shown stays; it is read again when the wizard opens next.
      },
    );
  }

  /** "Create a plugin with an agent": a new discussion with the brief, unsent. A half-made channel stays, as on leaving. */
  function createPlugin() {
    leftUnfinished(cur);
    discussBrief(newChannelPlugin());
  }

  // ---------------------------------------------------------------- step 2

  /** A plugin step 2 removed (or found removed elsewhere), with the list read after it: step 1 takes it once the question has closed. */
  let gone: { id: string; answer: Row | null; seq: number } | null = null;

  /**
   * "Remove plugin" on step 2 of a plugin attached by hand that no channel uses: `plugin.remove`, the catalog read
   * again after it. Refused, the hub's own words come back for the confirm to show, the list read behind it taken (a
   * plugin run by a channel since is shown with it, its Remove gone); refused but gone from that list (removed
   * elsewhere meanwhile), it reads as removed. Removed, nothing moves yet: `removed` opens step 1 once the confirm
   * has closed, so step 2 is never unmade under its open question.
   */
  async function removePlugin(): Promise<string | null> {
    gone = null;
    const e = entryOf(cur);
    if (!e || !pluginRemovable(cur, e)) return null;
    const out = await act("plugin.remove", { plugin: e.id });
    // Said as soon as the hub has removed it: a wizard left while the list is read again still tells it.
    if (out.ok) toast(t("assistant.set.removed", { name: who(e) }));
    if (!alive) return null;
    // Asked after the removal: no list asked before it is taken over this one.
    const seq = ++asked;
    let answer: Row | null = null;
    try {
      answer = await read<Row>("channels.catalog");
    } catch {
      // Unread: the list shown stays (refused), or the list shown less the plugin (removed).
    }
    if (!alive) return null;
    if (!out.ok && (!answer || entriesOf(answer).some((x) => x.id === e.id))) {
      if (answer && seq > applied) takeList(answer, seq);
      return out.reason;
    }
    // Refused, but gone from the list: removed elsewhere meanwhile, said so as step 1 opens without it.
    if (!out.ok) toast(t("assistant.set.alreadyRemoved", { name: who(e) }));
    gone = { id: e.id, answer, seq };
    return null;
  }

  /** Step 2's plugin gone and its question closed: the list read after it (or the list shown less it), and step 1 afresh. */
  function removed() {
    const g = gone;
    gone = null;
    if (!g || !alive || cur.entry !== g.id) return;
    if (g.answer) {
      if (g.seq > applied) takeList(g.answer, g.seq);
    } else {
      applied = Math.max(applied, g.seq);
      ents = ents.filter((x) => x.id !== g.id);
      setEntries(ents);
    }
    const was = cur;
    cur = openAt({ kind: "add" }, ents);
    setSt(cur);
    moved(was, cur);
  }

  /** The form's values at this moment: the settings as typed, and each key read from its input. Never kept. */
  const valuesNow = (e: Entry): Record<string, string> => {
    const out: Record<string, string> = { ...vals() };
    for (const k of keysOf(e)) out[k.name] = els.get(k.name)?.value ?? "";
    return out;
  };
  const clearKeys = (e: Entry) => {
    for (const k of keysOf(e)) {
      const el = els.get(k.name);
      if (el instanceof HTMLInputElement) el.value = "";
    }
  };

  function showTrouble(e: Entry, x: Trouble, a: Checked) {
    setFields(x.fields);
    setTrouble(x);
    if (x.waitMs > 0) {
      setRetryAt(Date.now() + x.waitMs);
      setRateFirst((a.reason ?? "").trim() || t("assistant.set.slow", { provider: who(e) }));
    } else setRetryAt(0);
    if (x.focus.to === "field") focusField(x.focus.name, x.focus.more);
    else focusConnect();
  }

  async function connect() {
    const s = cur;
    const e = entryOf(s);
    if (!e || s.open !== "connect" || s.phase !== "keys" || retryAt() > Date.now()) return;
    const values = valuesNow(e);
    // What the client finds itself never asks the hub.
    const local = localTroubles(e, values, kept());
    const first = Object.keys(local)[0];
    setSaveWhy("");
    if (first) {
      setFields(local);
      setTrouble(null);
      const f = e.settings.find((x) => x.name === first);
      return focusField(first, !!f && !f.required);
    }
    setFields({});
    setTrouble(null);
    const cmd = checkCommand(s, e, values);
    dispatch({ t: "check_sent" });
    const n = cur.check;
    say(labelled(who(e), WORDS.asking));
    // The client waits longer than the hub does, and still takes an answer that comes after it gave up.
    clearTimeout(checkTimer);
    const timer = (checkTimer = setTimeout(() => {
      if (!alive || cur.phase !== "asking" || cur.check !== n) return;
      dispatch({ t: "check_lost", n });
      showTrouble(e, noAnswer(e), { ok: false, error_kind: "unreachable" });
    }, CHECK_WAIT_MS));
    const out = await act(cmd.name, cmd.args);
    clearTimeout(timer);
    if (!alive) return;
    const answer: Checked = (out.ok ? checkedOf(out.output) : null) ?? { ok: false, reason: out.ok ? null : out.reason };
    if (answer.chat_url) setChatUrl(answer.chat_url);
    const before = cur;
    dispatch({ t: "checked", n, answer, typed: e.line_setting ? (values[e.line_setting] ?? null) : null });
    if (cur === before) return;
    if (answer.ok && !answer.error_kind) {
      setChecked(answer);
      setFields({});
      setTrouble(null);
      setRetryAt(0);
      say(acceptedText(e, answer));
    } else showTrouble(e, checkTrouble(e, answer), answer);
  }

  /** The save a passed check (or "Save without checking") asked for: `channel.add`, or `channel.update`. */
  async function save() {
    const s = cur;
    const e = entryOf(s);
    if (!e) return;
    const cmd = saveCommand(s, e, valuesNow(e), channels());
    setSaveWhy("");
    const out = await act(cmd.name, cmd.args);
    if (!alive) return;
    if (!out.ok) {
      setSaveWhy(out.reason);
      dispatch({ t: "save_refused" });
      return;
    }
    clearKeys(e);
    resumeMissing = [];
    dispatch({ t: "saved", channel: cmd.name === "channel.add" ? str(cmd.args.name) : str(s.channel) });
  }

  // ---------------------------------------------------------------- opening

  const healthOf = (name: string) => ((health()?.checks as Row[] | undefined) ?? []).find((h) => (h.of as Row | undefined)?.kind === "channel" && (h.of as Row).channel === name);

  /** The wizard as the Assistant opened it, once the catalog is read (and, for a half-made channel, its row). */
  async function begin(row: Row | undefined) {
    begun = true;
    const start = props.start;
    if (start.kind !== "resume" || !row) {
      cur = openAt(start.kind === "resume" ? { kind: "add" } : start, ents);
      setSt(cur);
      setVals(defaultsOf(entryOf(cur)));
      setReady(true);
      // Opening the wizard moves the focus to what it shows (ruling 11).
      focusShown();
      return;
    }
    const channel = { name: str(row.name), plugin: str(row.plugin ?? row.kind) };
    const h = healthOf(channel.name);
    const step = resume(ents, channel, h ? { state: str(h.state) } : null);
    cur = step.state;
    setSt(cur);
    const e = entryOf(cur);
    setVals(storedSettings(e, row.settings));
    setRule((str((row.line as Row | undefined)?.unknown) as UnknownMode) || "notify_owner_line");
    setKept(keptKeys(cur, e));
    setReady(true);
    focusShown();
    void run(step.effects);
    // A troubled half-made channel: the same check the wizard sends, with no keys, names what is still missing.
    if (cur.open === "connect" && e) {
      const cmd = resumeCheck(channel, (row.settings ?? {}) as Row);
      const out = await act(cmd.name, cmd.args);
      if (!alive) return;
      const a = out.ok ? checkedOf(out.output) : null;
      if (a && !(a.ok && !a.error_kind)) {
        resumeMissing = a.missing ?? [];
        setKept(keptKeys(cur, e, resumeMissing));
        showTrouble(e, checkTrouble(e, a), a);
      }
    }
  }

  /** Whether the hub's line is open now, as the engine says it (never the page's status, held back for a resume). */
  const lineUp = () => the().status.line === "open";
  /** The catalog's read is out on the line: a line opening meanwhile asks nothing more. */
  let loading = false;

  /**
   * Reads the catalog for the wizard to open on. The page may be drawn from the device's copy before the line opens:
   * with no line, or one that went under the read (the engine's `offline`, `the line dropped`), it waits on a skeleton
   * for the next line to open (`link`, below) while the shell says the connection. Only the hub's own refusal fails.
   */
  async function load() {
    setFailed(false);
    setEntries(null);
    if (loading || !lineUp()) return;
    loading = true;
    const on = untrack(link);
    try {
      const answer = await read<Row>("channels.catalog");
      loading = false;
      if (!alive) return;
      ents = entriesOf(answer);
      setEntries(ents);
    } catch (e) {
      loading = false;
      if (!alive) return;
      if (!lineDown(e)) return void setFailed(true);
      // A line that opened again while the read was out: read on it now, as its opening found the read still out.
      if (untrack(link) !== on && lineUp()) void load();
    }
  }

  // Each line that opens reads the catalog not yet in (the first, the page's own opening, included); a refusal shown
  // waits for "Try again".
  createEffect(link, () => {
    if (!untrack(entries) && !untrack(failed)) void load();
  });

  // Starts once the catalog is in; a half-made channel waits for its row, or opens a fresh add when there is none.
  createEffect(
    () => {
      const es = entries();
      const start = props.start;
      const row = start.kind === "resume" ? channels().find((c) => str(c.name) === start.channel) : undefined;
      return { es, row, loaded: channelsLoaded() };
    },
    ({ es, row, loaded }) => {
      if (!es || begun) return;
      if (untrack(() => props.start.kind) === "resume" && !row && !loaded) return;
      void begin(row);
    },
  );

  // The wizard is a focused flow (ruling 9): the shell hides the dock on every one of its addresses (`dockShown`,
  // shell/dock.ts), so no step shows it and the page writes nothing of the dock's itself.

  // While keys are typed and not saved, a reload waits for the owner (the app's update banner), and leaving asks.
  const typing = createMemo(() => st().typed && st().open === "connect");
  createEffect(typing, (typed) => (typed ? holdReload() : undefined));

  onSettled(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    // The phone's foot stays above the keyboard by the shell's own measure (`--app-h`, shell/viewport.ts): a screen
    // never measures the keyboard itself (section 3.5), so the foot keeps `bottom: 0`.
    return () => {
      alive = false;
      pairGen++;
      clearInterval(tick);
      clearTimeout(checkTimer);
      // A pairing still out ends with the page.
      if (cur.channel && (cur.hello.kind === "starting" || cur.hello.kind === "waiting") && entryOf(cur)?.pairing.mode !== "first_message") void act("channel.pair_cancel", { channel: cur.channel });
    };
  });

  // ---------------------------------------------------------------- the countdowns

  // A pairing's show runs out: the step says so, with a new one a press away.
  createEffect(
    () => {
      const h = st().hello;
      return h.kind === "waiting" && h.show ? (h.show.expires_at ?? (h.show.ttl_ms != null ? h.at + h.show.ttl_ms : null)) : null;
    },
    (until) => {
      if (until == null) return;
      const t = setTimeout(() => dispatch({ t: "expired" }), Math.max(0, until - Date.now()));
      return () => clearTimeout(t);
    },
  );

  // ---------------------------------------------------------------- what the steps are given

  const ctl: ConnectCtl = {
    get values() {
      return vals();
    },
    setValue: (name, v) => {
      // From the value it holds, not one read a moment ago: two fields written in one tick (autofill) both stay.
      setVals((was) => ({ ...was, [name]: v }));
      dispatch({ t: "typed" });
    },
    register: (name, el) => (el ? els.set(name, el) : els.delete(name)),
    get fields() {
      return fields();
    },
    get trouble() {
      return trouble();
    },
    get retryAt() {
      return retryAt();
    },
    get now() {
      return now();
    },
    get saveWhy() {
      return saveWhy();
    },
    get kept() {
      return kept();
    },
    get more() {
      return more();
    },
    setMore: (o) => setMore(o),
    get checked() {
      return checked();
    },
    get rateFirst() {
      return rateFirst();
    },
    get removable() {
      return pluginRemovable(st(), entry());
    },
    removePlugin,
    removed,
    get movingFrom() {
      const from = st().moving ? (entries() ?? []).find((e) => e.id === st().moving) : undefined;
      return from ? who(from) : "";
    },
    connect: () => void connect(),
    saveWithoutChecking: () => dispatch({ t: "save_without_checking" }),
    // "Keep Sendblue": back to the provider the channel has, as it was.
    keepProvider: () => {
      const saved = cur.saved;
      if (!saved) return;
      dispatch({ t: "change", step: "choose" });
      dispatch({ t: "pick", entry: saved });
      const e = entryOf(cur);
      if (e) say(t("assistant.set.kept", { channel: e.via ? t("assistant.set.with", { service: e.name, provider: e.via }) : e.name }));
    },
    dispatch,
  };

  const pickRule = async (mode: UnknownMode) => {
    const channel = cur.channel;
    const was = rule();
    setRule(mode);
    say(ruleAnnounce(mode));
    if (!channel) return;
    const cmd = ruleCommand(channel, mode);
    const out = await act(cmd.name, cmd.args);
    if (!out.ok) {
      setRule(was);
      toast({ text: out.reason, tone: "fault" });
    }
  };

  const confirmWords = createMemo(() => {
    const c = st().confirm;
    if (!c) return null;
    if (c.kind === "cancel") return cancelSheet(savedName());
    if (c.kind === "switch") return switchSheet(savedName(), (entries() ?? []).find((e) => e.id === c.to)?.name ?? "");
    return leaveSheet();
  });

  // A crumb leaves as Cancel, Finish later and Done do, so what was typed or half made is asked about and said the same way.
  const up = () => (!ready() ? out() : cur.open === "done" ? dispatch({ t: "done" }) : dispatch({ t: "leave" }));
  const leaveBy = (c: Crumb) => {
    if (c.run) return c.run();
    bound = c.to?.screen.kind === "assistant" ? null : c;
    up();
  };
  // The phone's step before the one shown: none on the first, whose way out is the trail, nor once it is done.
  const [feet, setFeet] = createSignal(0, { ownedWrite: true });
  const stepBack = createMemo(() => {
    const s = st();
    if (!phone() || !ready() || attaching() || s.open === "done" || (s.open === "choose" && !s.service)) return null;
    return () => dispatch(phoneBack(cur));
  });

  const own = () => st().line ?? pairedOwn() ?? checked()?.own_address?.address ?? null;

  const chooseBody = () => <ChooseStep state={st()} entries={entries() ?? []} dispatch={dispatch} onAttach={openAttach} onCreate={createPlugin} onRemoveFolded={removeFolded} />;
  const connectBody = () => <Show when={entry()}>{(e) => <ConnectStep entry={e()} state={st()} ctl={ctl} />}</Show>;
  const helloBody = () => (
    <Show when={entry()}>
      {(e) => <HelloStep entry={e()} hello={st().hello} now={now()} chatUrl={chatUrl() ?? checked()?.chat_url ?? null} dispatch={dispatch} onCancel={() => dispatch({ t: "cancel_setup" })} say={say} />}
    </Show>
  );
  const doneBody = () => (
    <Show when={entry()}>
      {(e) => (
        <DonePane
          entry={e()}
          channel={st().channel ?? e().name}
          own={own()}
          account={checked()?.account_label ?? null}
          checked={checked()}
          rule={rule()}
          onRule={(m) => void pickRule(m)}
          onDone={() => dispatch({ t: "done" })}
          onAnother={() => {
            dispatch({ t: "add_another" });
            setVals({});
            setChecked(null);
            setPairedOwn(null);
            setChatUrl(null);
            setRule("notify_owner_line");
          }}
        />
      )}
    </Show>
  );

  return (
    <div class="uw" ref={(el) => (root = el)}>
      <Page
        class="uw-page"
        layout="reading"
        title={attaching() ? WORDS.attachPlugin : phone() && ready() ? phoneTitle(st(), entries() ?? [], st().channel ?? "") : WORDS.title}
        sub={attaching() ? undefined : phone() && ready() ? phoneStep(st()) || undefined : undefined}
        trail={<ScreenTrail here={() => (attaching() ? [{ to: shownPlace(), key: "setup", run: closeAttach, label: WORDS.title }] : [])} onGo={leaveBy} />}
        tools={
          <Show when={!attaching()}>
            <Show
              when={phone()}
              fallback={
                <Show when={!ready() || leaveWord(st())}>
                  <Btn class="uw-leave" onClick={() => (ready() ? dispatch({ t: "leave" }) : toLines())}>
                    {ready() ? leaveWord(st()) : WORDS.cancel}
                  </Btn>
                </Show>
              }
            >
              <Show when={ready() && phoneClose(st())}>
                <IconBtn icon="i-x" label={t("assistant.w.close")} onClick={() => dispatch({ t: "leave" })} />
              </Show>
            </Show>
          </Show>
        }
      >
        <Switch>
          <Match when={failed()}>
            <Fail text={WORDS.loadFailed} label={WORDS.tryAgain} onRetry={() => void load()} />
          </Match>
          <Match when={attaching()}>
            <div class="uw-attach">
              <Show when={!reloadingAttach()} fallback={<Skeleton lines={3} />}>
                {attachForm()}
              </Show>
            </div>
          </Match>
          <Match when={!ready()}>
            <Skeleton lines={4} />
          </Match>
          <Match when={phone()}>
            <StepBack value={{ to: stepBack, foots: (by) => setFeet((n) => n + by) }}>
            <div class="uw-screen" data-open={st().open}>
              <Switch>
                <Match when={st().open === "choose"}>{chooseBody()}</Match>
                <Match when={st().open === "connect"}>{connectBody()}</Match>
                <Match when={st().open === "hello"}>{helloBody()}</Match>
                <Match when={st().open === "done"}>{doneBody()}</Match>
              </Switch>
              {/* A step with no action of its own (a service's providers, listed) still has its way back. */}
              <Show when={stepBack() && !feet()}>
                <PhoneFoot label={t("assistant.set.steps")} class="uw-foot">
                  <BackAStep />
                </PhoneFoot>
              </Show>
            </div>
            </StepBack>
          </Match>
          <Match when={true}>
            <div class="uw-steps">
              <Step view={views()[0]!} onChange={() => dispatch({ t: "change", step: "choose" })}>
                {chooseBody()}
              </Step>
              <Step view={views()[1]!} onChange={() => dispatch({ t: "change", step: "connect" })}>
                {connectBody()}
              </Step>
              <Step view={views()[2]!} onChange={() => dispatch({ t: "change", step: "hello" })}>
                {helloBody()}
              </Step>
            </div>
            <Show when={st().open === "done"}>{doneBody()}</Show>
          </Match>
        </Switch>
      </Page>
      <Show when={confirmWords()}>
        {(w) => (
          <Confirm
            open
            title={w().title}
            lead={w().text}
            ok={w().go}
            safe={w().keep}
            danger={st().confirm?.kind === "cancel"}
            onOk={() => dispatch({ t: "confirm" })}
            onCancel={() => ((bound = null), dispatch({ t: "keep" }))}
          />
        )}
      </Show>
    </div>
  );
}
