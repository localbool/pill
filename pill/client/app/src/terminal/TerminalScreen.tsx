// The Terminal (`#/terminal`): real shells on the member's machines, Agent-Managed cloud nodes and sandboxes, on one
// screen of their own (Wave 2 of `architecture/standalone-terminal`). Home's, under no project, as Files are.
//
// - Addresses: `#/terminal` (the last terminal shown, or the first); `#/terminal/<node>` opens a new shell there (in
//   `?cwd=` when given) and the address becomes its own, or, where remote commands are off and none can start, shows a
//   terminal already open there, else where they are turned on; `#/terminal/<node>/<session>` shows that one. From a
//   project's menu the first ends at a terminal already open there, if one is (`projectTarget.ts`).
// - Tabs: every terminal open on any machine, as tokens (machine, program, folder). Closing one that runs a program
//   asks first, naming the program (`terminalStatus`); an idle or ended one closes at once. `+` opens a new one on any
//   machine, cloud node or cloud sandbox online. A thread's sandbox is no machine of the workspace: it is read off the
//   hub's `sandboxes.list` and opened by its link's own id (`sandboxes.ts`), its thread's title its name.
// - The last few terminals shown stay mounted (`panes.ts`): a tab gone back to is there at once, nothing drawn again.
// - Tools, all pills: Find (⌘F on an Apple device, Ctrl+Shift+F elsewhere, so the shell keeps Ctrl+F), Split
//   (two side by side, 960px wide or more), Get clipboard (the machine's, onto this device's: `getClipboard.ts`), Clear
//   and type size (− / 100% / +, kept on this device).
// - A finger (phone and tablet): the session is a pill that opens a sheet of them, and nothing else; what is done in one
//   is at the screen's foot (`Foot.tsx`): a bar of keys that never scrolls, and the Controls deck, in the keyboard's own
//   place, with every other key and tool. The dock steps aside (`dock.ts`).
// - States as tokens, never sentences: none online (Places, Sandboxes), none open (each place a pill to start one),
//   and each pane's own (`TerminalView.tsx`).

import { For, Match, Show, Switch, createEffect, createMemo, createSignal, flush, onSettled, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isMachine } from "@pill/sync";
import type { Row, TerminalSessionInfo } from "@pill/sync";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/terminal";
import type { Key } from "../i18n/types";
import { isImeComposing } from "../kit/ime";
import { Confirm, Sheet } from "../kit/Sheet";
import { Empty } from "../kit/States";
import { Menu } from "../kit/Menu";
import type { MenuChoice } from "../kit/Menu";
import { dismissToast, toast } from "../kit/Toast";
import type { ToastAction, ToastOptions } from "../kit/Toast";
import { ScreenTrail } from "../shell/ScreenTrail";
import { go, phone, place, replacePlace, settingsAt } from "../route";
import { useModel } from "../model";
import { read, the, useHealth, useRowsLoaded } from "../sync";
import { mode } from "../theme";
import { Ic, str } from "../ui";
import { nodeOnline } from "../files/explorer";
import { isApplePlatform } from "../shell/newShortcut";
import { SyncChromeStatus, SyncOfflineBar, syncOfflineShown } from "../shell/InitialSync";
import { useSync } from "../shell/hub";
import { setSearching } from "../search/state";
import { copyText } from "../clipboard";
import { TerminalFoot } from "./Foot";
import type { FootControl, Panel } from "./Foot";
import { CLIPBOARD_TOAST, createGetClipboard } from "./getClipboard";
import { MODS_OFF, ModKeys } from "./mods";
import { keepPanes } from "./panes";
import { openAt, reuseAsked, reuseDone } from "./projectTarget";
import type { Pane } from "./pane";
import { TerminalView } from "./TerminalView";
import type { ViewApi } from "./TerminalView";
import { NODE_TOO_OLD, NOT_FOUND, REMOTE_OFF, both, isAway, reasonOf, sandboxNamed, wordOf } from "./reasons";
import { LostSandboxes, nodesAway, readSandboxes } from "./sandboxes";
import type { TerminalSandbox } from "./sandboxes";
import { exitOf } from "./pane";
import { createCloser, createSlots, doneWithin, oneAtATime } from "./screen";
import type { CloseAsk } from "./screen";
import { dropLater, dropSession, isNamed, isSandboxNode, listAsked, listed, nameSandboxes, nodeName, nodesHeld, programOf, putSession, sessionLabel, sessionWords, sessionsNow, sessionsSure, setNodeNames, terminalNotes, terminalSessions } from "./sessions";
import { fontStep, keepFontPct, keptFontPct } from "./theme";
import { terminals } from "./live";
import "../design/terminal.css";
import { scalesOf } from "../appearance/device";
import { deviceInForce } from "../appearance/store";

/** Where a new terminal can start: a machine, an Agent-Managed cloud node, or a sandbox, online now. */
export interface Target {
  node: string;
  name: string;
  kind: "machine" | "cloud" | "sandbox";
  /** A machine with remote commands off: watched, never typed into, so no new shell starts there. */
  watchOnly: boolean;
  /** Its Pill Node is too old for a terminal: updated in Settings. */
  tooOld?: boolean;
  /** What stands in the way of one there, as a token; none, and it is ready. */
  note?: string;
  /** What tells it from another of its name, as tokens (a sandbox's project, its provider). */
  facts?: string[];
}

const KIND_WORD = { machine: "terminal.screen.machine", cloud: "terminal.screen.cloudNode", sandbox: "terminal.screen.cloudSandbox" } as const satisfies Record<Target["kind"], Key>;
/** Over the places of each kind, where more than one kind is listed. */
const KIND_HEAD = { machine: "terminal.screen.machines", cloud: "terminal.screen.cloudNodes", sandbox: "terminal.screen.cloudSandboxes" } as const satisfies Record<Target["kind"], Key>;
const KIND_ICON: Record<Target["kind"], string> = { machine: "i-laptop", cloud: "i-server", sandbox: "i-cloud" };
/** A new terminal at a place, and one closed, as their buttons are said aloud. */
const newAt = (at: Target): string => t(at.kind === "sandbox" ? "terminal.screen.newInSandbox" : "terminal.screen.newOn", { name: at.name });
const closeWord = (): string => t("terminal.screen.close");
const closeSays = (name: string): string => t("terminal.screen.closeOne", { name });

/**
 * Every place a terminal can start, in the picker's order: the node rows Health says are online, and the threads'
 * sandboxes a terminal can be opened in now, each by its link's own id (one with a node row too is listed once).
 */
export function targetsOf(nodes: readonly Row[], online: (n: Row) => boolean, sandboxes: readonly TerminalSandbox[] = []): Target[] {
  const out: Target[] = sandboxes.filter((s) => s.open).map((s) => ({ node: s.node, name: sandboxNamed(s.name), kind: "sandbox", watchOnly: false, facts: s.facts }));
  const listed = new Set(sandboxes.map((s) => s.node));
  for (const n of nodes) {
    if (n.revoked || !online(n) || listed.has(str(n.id))) continue;
    const kind: Target["kind"] = isMachine(n) ? "machine" : n.agent_managed ? "cloud" : str(n.sandbox) ? "sandbox" : "machine";
    out.push({ node: str(n.id), name: str(n.name) || t(KIND_WORD[kind]), kind, watchOnly: kind === "machine" && !n.remote_commands });
  }
  const rank = { machine: 0, cloud: 1, sandbox: 2 } as const;
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || a.name.localeCompare(b.name));
}

/** Each place with what the last list said of its machine (`terminalList`'s notes); one that is ready comes first. */
export function targetsNoted(targets: readonly Target[], notes: readonly { node: string; reason: string }[]): Target[] {
  const said = new Map(notes.map((n) => [n.node, n.reason]));
  const silent = t("terminal.reason.noAnswer");
  const out = targets.map((t): Target => {
    const reason = said.get(t.node);
    if (reason !== undefined) return { ...t, tooOld: reason.includes(NODE_TOO_OLD), note: wordOf(reason, silent) };
    return t.watchOnly ? { ...t, note: wordOf(REMOTE_OFF, "") } : t;
  });
  return [...out.filter((t) => !t.note), ...out.filter((t) => t.note)];
}

/** The places of each kind, under its name (`head`: none over machines alone). */
export function targetGroups(targets: readonly Target[]): { kind: Target["kind"]; head: string; targets: Target[] }[] {
  const kinds = (["machine", "cloud", "sandbox"] as const).filter((k) => targets.some((t) => t.kind === k));
  return kinds.map((kind) => ({ kind, head: kinds.length > 1 || kind !== "machine" ? t(KIND_HEAD[kind]) : "", targets: targets.filter((t) => t.kind === kind) }));
}

/** The first `most` places, half of them at least left to the sandboxes where there are both: many machines never hide every sandbox. */
export function startsShown(targets: readonly Target[], most: number): Target[] {
  if (targets.length <= most) return [...targets];
  const boxes = targets.filter((t) => t.kind === "sandbox");
  const rest = targets.filter((t) => t.kind !== "sandbox");
  const room = Math.max(most - rest.length, Math.min(boxes.length, Math.floor(most / 2)));
  return [...rest.slice(0, most - room), ...boxes.slice(0, room)];
}

/** How long a list of terminals is kept before it is asked for again while the screen shows. */
const LIST_EVERY_MS = 15_000;
/** The same of the cloud sandboxes, whose list asks each provider: read again sooner as a picker is reached for (`SANDBOXES_FRESH_MS`). */
const SANDBOXES_EVERY_MS = 60_000;
const SANDBOXES_FRESH_MS = 10_000;
/** The most a refusal waits for the name of the sandbox it is about. */
const NAME_WAIT_MS = 1_500;
/** The last terminal shown, on this device, for `#/terminal`. */
const KEPT_ACTIVE = "pill.terminal.active";
/** The most places to start one that the page with none open shows. */
const STARTS_MOST = 8;
/** Two panes need this much room. */
export const SPLIT_MIN_PX = 960;

const keyOf = (t: { node: string; id: string }) => `${t.node}/${t.id}`;
const kept = (): string => {
  try {
    return sessionStorage.getItem(KEPT_ACTIVE) ?? "";
  } catch {
    return "";
  }
};
const keep = (k: string) => {
  try {
    sessionStorage.setItem(KEPT_ACTIVE, k);
  } catch {
    // Kept for this visit only.
  }
};

export function TerminalScreen(): JSX.Element {
  const apple = isApplePlatform();
  const { rows: nodeRows, loaded: nodesLoaded } = useRowsLoaded("node", () => ({ kind: "node", order: [{ field: "name" }] }));
  const health = useHealth();
  const online = (n: Row) => nodeOnline(n, health()?.places as Row[] | undefined);
  const m = useModel();
  // The threads' cloud sandboxes, as the hub last listed them; `null` until it first has (or could not).
  const [sandboxes, setSandboxes] = createSignal<TerminalSandbox[] | null>(null, { ownedWrite: true });
  const hasProviders = () => ((m.workspace()?.sandbox_providers as Row[] | undefined) ?? []).length > 0;
  const targets = createMemo(() => targetsNoted(targetsOf(nodeRows(), online, sandboxes() ?? []), terminalNotes()));
  const nodeOf = (id: string) => nodeRows().find((n) => str(n.id) === id);
  createEffect(
    () => [nodesLoaded(), ...nodeRows().map((n) => `${str(n.id)}=${str(n.name)}`)].join("\u0000"),
    () => setNodeNames(Object.fromEntries(untrack(nodeRows).map((n) => [str(n.id), str(n.name)])), untrack(nodesLoaded)),
  );
  /** A machine lets a terminal be typed into: remote commands on, or a sandbox or cloud node (always). */
  const canType = (node: string) => {
    const n = nodeOf(node);
    if (!n) return true;
    return !isMachine(n) || !!n.remote_commands;
  };

  // ------------------------------------------------------------------ the terminals listed
  const [listedOnce, setListedOnce] = createSignal(false, { ownedWrite: true });
  const [listFailed, setListFailed] = createSignal(false, { ownedWrite: true });
  let alive = true;
  const list = async () => {
    const asked = listAsked();
    try {
      const got = await the().terminalList();
      if (!alive) return;
      // A machine offline now is no part of the hub's list: its terminals run on, and come back with it.
      const away = untrack(() => nodeRows().filter((n) => !n.revoked && !online(n)).map((n) => str(n.id)));
      // Nor is a sandbox whose link is down, which no row here says as it happens: each one with a tab is asked about.
      const named = new Set([...got.sessions, ...got.notes].map((x) => x.node));
      const unsaid = nodesHeld().filter((n) => !named.has(n) && untrack(() => isSandboxNode(n)));
      const unreached = unsaid.length ? await nodesAway(unsaid, the()) : [];
      if (!alive) return;
      // One destroyed is refused as one away is: told apart by the sandboxes' own list, and let go of.
      const { away: still, ask } = lost.sort(unreached, Date.now());
      if (ask) void listSandboxes(SANDBOXES_FRESH_MS);
      listed(got, asked, [...away, ...still]);
      setListFailed(false);
    } catch {
      if (alive) setListFailed(true);
    }
    if (alive) setListedOnce(true);
  };
  const lost = new LostSandboxes();
  let sandboxesAt = 0;
  // One at a time: a provider that hangs takes longer to time out than the terminals' list takes to ask for this again.
  const sandboxesRead = oneAtATime(async () => {
    const at = (sandboxesAt = Date.now());
    try {
      const got = await readSandboxes((args) => read<Row>("sandboxes.list", args), (id) => str(untrack(m.projects).find((p) => p.id === id)?.name), lost.any);
      if (!alive) return;
      if (got.whole) lost.read(at, got.nodes);
      nameSandboxes(Object.fromEntries(got.sandboxes.map((s) => [s.node, s.name])));
      setSandboxes(got.sandboxes);
    } catch {
      if (alive) setSandboxes((was) => was ?? []);
    }
  });
  /** The cloud sandboxes read again, unless they were `fresh` ms ago or less. A read that fails keeps what was read before. */
  const listSandboxes = async (fresh = 0): Promise<void> => {
    if (!alive || Date.now() - sandboxesAt < fresh) return;
    // No provider left: no sandbox either.
    if (!untrack(hasProviders)) return void (untrack(m.workspace) && lost.read(Date.now(), new Set()));
    return sandboxesRead.run();
  };
  /** A picker is reached for: what it lists is as it is now. */
  const reach = () => void listSandboxes(SANDBOXES_FRESH_MS);
  onSettled(() => {
    void list();
    const t = setInterval(() => document.visibilityState === "visible" && void list(), LIST_EVERY_MS);
    const s = setInterval(() => document.visibilityState === "visible" && void listSandboxes(), SANDBOXES_EVERY_MS);
    return () => {
      alive = false;
      dropPaste();
      clearInterval(t);
      clearInterval(s);
    };
  });
  // Read once the workspace says it has a provider of any.
  createEffect(hasProviders, (has) => void (has && listSandboxes()));
  const sessions = createMemo(() => terminalSessions());

  // ------------------------------------------------------------------ the address
  const screen = () => {
    const s = place().screen;
    return s.kind === "terminal" ? s : ({ kind: "terminal" } as { kind: "terminal"; node?: string; session?: string; cwd?: string });
  };
  const addressKey = (t: { node: string; id: string }) => ({ project: null, screen: { kind: "terminal" as const, node: t.node, session: t.id } });
  /** The terminal the address names, or the last shown, or the first. */
  const activeKey = createMemo(() => {
    const s = screen();
    if (s.node && s.session) return `${s.node}/${s.session}`;
    if (s.node) return "";
    const all = sessions();
    const was = kept();
    return all.some((t) => keyOf(t) === was) ? was : all[0] ? keyOf(all[0]) : "";
  });
  const active = createMemo(() => sessions().find((t) => keyOf(t) === activeKey()) ?? null);
  createEffect(activeKey, (k) => {
    if (k) keep(k);
  });

  // A machine named with no session: a new shell there, once per address; the address becomes the shell's own.
  const [opening, setOpening] = createSignal("", { ownedWrite: true });
  let opened = "";
  /** What a machine or sandbox refused: its name over the word for why, as its row in the picker reads. Never the word alone, which the terminal on screen would seem to say. */
  const refused = (node: string, reason: string, action?: ToastAction, id?: string): void => {
    const [name, word] = [nodeName(node), wordOf(reason, reason)];
    toast({ ...(id ? { id } : {}), text: name, subtitle: word, heard: both(name, word), tone: "fault", ...(action ? { action } : {}) });
  };
  /**
   * A new shell on `node`, then shown: its address in place of the one it was asked at (`replace`), or after it
   * (`push`); `beside`, the address is left (Split's second pane). A machine may take a while to answer: whoever has
   * gone somewhere else by then, another tab or out of the Terminal, stays there, and the new one is a tab.
   */
  const openOn = async (node: string, cwd?: string, how: "replace" | "push" | "beside" = "replace"): Promise<{ info: TerminalSessionInfo; stayed: boolean } | null> => {
    setOpening(node);
    const at = JSON.stringify(untrack(place));
    const stayed = () => alive && JSON.stringify(untrack(place)) === at;
    try {
      const size = sizeNow();
      const info = await the().terminalOpen({ node, cols: size.cols, rows: size.rows, ...(cwd ? { cwd } : {}) });
      putSession(info);
      const here = stayed();
      if (how !== "beside" && here) (how === "replace" ? replacePlace : go)(addressKey(info));
      return { info, stayed: here };
    } catch (err) {
      const reason = reasonOf(err);
      // A sandbox that fell asleep, or lost its link, since it was listed. One opened by its address may have no name here
      // yet: its refusal waits for the list that has it, but never long on a provider slow to answer.
      if (isAway(reason) && isSandboxNode(node)) {
        const out = sandboxesRead.out;
        const listing = listSandboxes();
        // One already out was asked for before this: the next says how it stands now.
        if (out) void out.then(() => listSandboxes());
        if (!untrack(() => isNamed(node))) await doneWithin(listing, NAME_WAIT_MS);
      }
      // An address that names no terminal has nothing to show once none could start there: it is left behind.
      const bare = stayed() && !untrack(screen).session && !!untrack(screen).node;
      if (!reason.includes(REMOTE_OFF)) {
        refused(node, reason, reason.includes(NODE_TOO_OLD) ? { label: t("terminal.screen.updates"), run: updates } : undefined);
        if (bare) replacePlace({ project: null, screen: { kind: "terminal" } });
      } else if (stayed() && how !== "beside") remoteSettings(node, bare);
      else refused(node, reason, { label: t("terminal.screen.turnOn"), run: () => remoteSettings(node) });
      return null;
    } finally {
      setOpening("");
    }
  };
  const watchOnlyAt = (node: string) => targets().some((t) => t.node === node && t.watchOnly);
  createEffect(
    () => {
      const s = screen();
      if (!s.node || s.session) return "";
      // Known first: whether a shell may start there, and if not, or one open there will do, what is open there.
      if (!nodesLoaded() || ((watchOnlyAt(s.node) || reuseAsked(s.node, s.cwd)) && !listedOnce())) return "wait";
      return `${s.node}\u0000${s.cwd ?? ""}\u0000${place().screen.kind}`;
    },
    (k) => {
      // Shown under a session (or none named): the next machine named opens a new shell again.
      if (!k) return void (opened = "");
      if (k === "wait" || k === opened) return;
      opened = k;
      const s = untrack(screen);
      if (!s.node) return;
      // From a project's menu: the terminal already open in its folder, where there is one.
      const again = reuseAsked(s.node, s.cwd) ? openAt(sessionsSure(), s.node, s.cwd) : null;
      reuseDone();
      if (again) return void replacePlace(addressKey(again));
      // Remote commands off, as far as this device knows: what is open there. Nothing open, it is asked all the same (they
      // may have been turned on a moment ago), and a refusal leads to where they are.
      const there = untrack(() => watchOnlyAt(s.node!)) ? sessionsNow().filter((t) => t.node === s.node) : [];
      const shown = there.find((t) => keyOf(t) === kept()) ?? there.at(-1);
      if (shown) replacePlace(addressKey(shown));
      else void openOn(s.node, s.cwd);
    },
  );

  // ------------------------------------------------------------------ panes and their tools
  let root: HTMLElement | undefined;
  let body: HTMLElement | undefined;
  const [width, setWidth] = createSignal(0, { ownedWrite: true });
  const [coarse, setCoarse] = createSignal(typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches, { ownedWrite: true });
  onSettled(() => {
    const mq = typeof matchMedia === "function" ? matchMedia("(pointer: coarse)") : null;
    const on = () => setCoarse(!!mq?.matches);
    mq?.addEventListener("change", on);
    const ro = new ResizeObserver(() => setWidth(root?.clientWidth ?? 0));
    if (root) ro.observe(root);
    setWidth(root?.clientWidth ?? 0);
    return () => (mq?.removeEventListener("change", on), ro.disconnect());
  });
  /** The size a new shell starts at: the pane's, as near as can be told before it is drawn. */
  const sizeNow = () => {
    const w = root?.querySelector<HTMLElement>(".tm-panes")?.clientWidth || root?.clientWidth || 960;
    const h = root?.querySelector<HTMLElement>(".tm-panes")?.clientHeight || 520;
    const cell = (13 * fontPct()) / 100;
    return { cols: Math.max(20, Math.min(500, Math.floor((w - 24) / (cell * 0.6)))), rows: Math.max(5, Math.min(200, Math.floor((h - 16) / (cell * 1.2)))) };
  };
  /** By a finger, or as narrow as a phone: the bar keeps to which terminal and Find, and the foot holds the rest. */
  const byFinger = () => coarse() || phone();
  const toolsInBar = () => !byFinger();
  const splitFits = () => width() >= SPLIT_MIN_PX && !phone();
  const [splitOn, setSplitOn] = createSignal(false, { ownedWrite: true });
  const [secondKey, setSecondKey] = createSignal("", { ownedWrite: true });
  const [focusPane, setFocusPane] = createSignal<0 | 1>(0, { ownedWrite: true });
  const split = () => splitOn() && splitFits() && sessions().length > 0;
  const second = createMemo(() => {
    if (!split()) return null;
    const all = sessions();
    const want = all.find((t) => keyOf(t) === secondKey() && keyOf(t) !== activeKey());
    return want ?? all.find((t) => keyOf(t) !== activeKey()) ?? null;
  });
  const toggleSplit = () => {
    const on = !splitOn();
    setSplitOn(on);
    if (!on) return void setFocusPane(0);
    // Read from the list itself: `second()` still says split was off until the write settles.
    const other = sessions().find((t) => keyOf(t) !== activeKey());
    if (other) setSecondKey(keyOf(other));
    else {
      // Nothing else open: a second shell beside the first, on the same machine.
      const a = active();
      if (a) void openOn(a.node, undefined, "beside").then((got) => got && setSecondKey(keyOf(got.info)));
    }
  };
  // The tab the keyboard is in is always whole in its strip, its × with it, however many there are.
  createEffect(
    createMemo(() => `${activeKey()}\u0000${split() ? focusPane() : 0}\u0000${secondKey()}\u0000${sessions().length}\u0000${width()}`),
    () => void requestAnimationFrame(() => root?.querySelector(".tm-tab[data-on]")?.scrollIntoView({ block: "nearest", inline: "nearest" })),
  );
  /** A tab pressed: shown in the pane that has the keyboard. */
  const show = (t: TerminalSessionInfo) => {
    if (split() && focusPane() === 1) return void setSecondKey(keyOf(t));
    go(addressKey(t));
  };

  // Its own zoom, or the code size it follows until it has one.
  const [ownPct, setOwnPct] = createSignal(keptFontPct(), { ownedWrite: true });
  const codePct = () => Math.round(scalesOf(deviceInForce()).mono * 100);
  const fontPct = () => ownPct() ?? codePct();
  const font = (dir: 1 | -1 | 0) => {
    const v = dir === 0 ? null : fontStep(fontPct(), dir);
    setOwnPct(v);
    keepFontPct(v, codePct());
  };

  const apis = createSlots<ViewApi>();
  /** The terminal the keyboard is in. */
  const inUse = createMemo(() => (split() && focusPane() === 1 && second() ? keyOf(second()!) : active() ? activeKey() : ""));
  const api = () => apis.at(inUse());
  const inUseInfo = createMemo(() => sessions().find((t) => keyOf(t) === inUse()) ?? null);

  // The last few shown stay mounted, each its own; the one or two on screen among them.
  const shownKeys = createMemo(() => [active() ? activeKey() : "", second() ? keyOf(second()!) : ""], { equals: (a, b) => a[0] === b[0] && a[1] === b[1] });
  const slotOf = (k: string): 0 | 1 | null => (k === shownKeys()[0] ? 0 : k === shownKeys()[1] ? 1 : null);
  const lastShown = createMemo<readonly string[]>((was = []) => {
    const open = new Set(sessions().map(keyOf));
    return keepPanes(was, shownKeys(), (k) => open.has(k));
  });
  /** Those, in the order they were first shown: one moved in the page would lose the focus and its drawing. */
  const mounted = createMemo<readonly string[]>((was = []) => {
    const now = lastShown();
    const next = [...was.filter((k) => now.includes(k)), ...now.filter((k) => !was.includes(k))];
    return next.length === was.length && next.every((k, i) => k === was[i]) ? was : next;
  });

  // Where the panes start in the window, on the page's root while a terminal is shown (never on a phone): a toast stands in
  // their corner, under the bar and the tabs (`terminal.css`). Measured, as a deliverable's second row is: the page has
  // no other way to say it without asking the whole of it again at every key xterm.js draws.
  createEffect(
    createMemo(() => !!active() && mounted().length > 0 && !phone() && nodesLoaded() && (listedOnce() || listFailed())),
    (on) => {
      if (!on || !body || typeof ResizeObserver === "undefined") return;
      const page = document.documentElement;
      let mine = "";
      const say = () => {
        const panes = body?.querySelector<HTMLElement>(":scope > .tm-panes");
        const next = panes?.getClientRects().length ? `${Math.round(panes.getBoundingClientRect().top)}px` : "";
        if (next === mine) return;
        mine = next;
        if (!next) return unsay();
        page.style.setProperty("--u-tm-pane", next);
        page.dataset.uTmPane = "";
      };
      const unsay = () => {
        page.style.removeProperty("--u-tm-pane");
        delete page.dataset.uTmPane;
      };
      say();
      const ro = new ResizeObserver(say);
      ro.observe(body);
      return () => (ro.disconnect(), unsay());
    },
  );

  // How each pane stands, and what is selected in the one in use.
  const [stands, setStands] = createSignal<Readonly<Record<string, Pane>>>({}, { ownedWrite: true });
  const standing = () => stands()[inUse()];
  const [selection, setSelection] = createSignal<{ key: string; text: string }>({ key: "", text: "" }, { ownedWrite: true });
  const selected = () => (coarse() && selection().key === inUse() ? selection().text : "");
  /** Nothing can be typed there: watched only, ended, or gone. */
  const dim = () => {
    const t = inUseInfo();
    const p = standing();
    return !t || !canType(t.node) || t.exited || !!p?.exited || !!p?.refusedOff || !!p?.gone;
  };

  // Find, in the pane with the keyboard. It stands over no terminal: in the page's bar, opened out of its own button; under
  // a finger, whose bar has no room for it, in the touch keys' place at the foot, on the keyboard.
  const findAtFoot = byFinger;
  const [finding, setFinding] = createSignal(false, { ownedWrite: true });
  const [findQ, setFindQ] = createSignal("", { ownedWrite: true });
  const [findCase, setFindCase] = createSignal(false, { ownedWrite: true });
  const [findRegex, setFindRegex] = createSignal(false, { ownedWrite: true });
  const [findCount, setFindCount] = createSignal<{ index: number; count: number } | null>(null, { ownedWrite: true });
  let findInput: HTMLInputElement | undefined;
  const openFind = () => {
    foot?.close();
    setNoLetters(false);
    setFinding(true);
    // Drawn now, and its field given the focus inside the press: iOS brings no keyboard for one given later.
    flush();
    findInput?.focus({ preventScroll: true });
    findInput?.select();
  };
  const closeFind = () => {
    setFinding(false);
    setFindCount(null);
    api()?.clearFind();
    // The match it was on is a selection: by a finger, that would leave its bar behind.
    if (byFinger()) api()?.clearSelection();
    api()?.focus();
  };
  // Another terminal in use: how many matches there were is no word on this one.
  createEffect(inUse, () => void setFindCount(null), { defer: true });
  // Searched with what was just set, passed in: under Solid 2 a signal written now is read back only once it settles.
  const findGo = (back = false, now: { q?: string; caseSensitive?: boolean; regex?: boolean } = {}) =>
    api()?.find(now.q ?? findQ(), { caseSensitive: now.caseSensitive ?? findCase(), regex: now.regex ?? findRegex() }, back);

  /** On a phone, two rows: the words with Close, then the rest. */
  const findBar = () => (
    <div class="tm-find" role="search" data-foot={findAtFoot() ? "" : undefined}>
      <span class="tm-find-f">
        <Ic i="i-search" class="u-ic" />
        <input
          ref={(el) => (findInput = el)}
          class="tm-find-i"
          aria-label={t("terminal.screen.findIn")}
          placeholder={t("terminal.screen.find")}
          autocomplete="off"
          autocapitalize="off"
          enterkeyhint="search"
          autocorrect="off"
          spellcheck="false"
          value={findQ()}
          onInput={(e) => {
            const q = e.currentTarget.value;
            setFindQ(q);
            if (!q) setFindCount(null);
            findGo(false, { q });
          }}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === "Escape") (e.preventDefault(), closeFind());
            else if (e.key === "Enter") (e.preventDefault(), findGo(e.shiftKey));
          }}
        />
        <span class="tm-find-n num" aria-live="polite">
          {findQ() && findCount() ? (findCount()!.count > 0 ? (findCount()!.index >= 0 ? `${findCount()!.index + 1}/${findCount()!.count}` : `${findCount()!.count}`) : "0/0") : ""}
        </span>
      </span>
      <Show when={phone()}>{closeFindB()}</Show>
      <span class="tm-find-g">
        <button type="button" class="tm-find-t" aria-label={t("terminal.screen.matchCase")} title={t("terminal.screen.matchCase")} aria-pressed={findCase() ? "true" : "false"} onClick={() => {
            const on = !findCase();
            setFindCase(on);
            findGo(false, { caseSensitive: on });
          }}>
          Aa
        </button>
        <button type="button" class="tm-find-t" aria-label={t("terminal.screen.regex")} title={t("terminal.screen.regex")} aria-pressed={findRegex() ? "true" : "false"} onClick={() => {
            const on = !findRegex();
            setFindRegex(on);
            findGo(false, { regex: on });
          }}>
          .*
        </button>
        <button type="button" class="tm-find-b" aria-label={t("terminal.screen.previousMatch")} title={t("terminal.screen.previousMatch")} onClick={() => findGo(true)}>
          <Ic i="i-upc" class="u-ic" />
        </button>
        <button type="button" class="tm-find-b" aria-label={t("terminal.screen.nextMatch")} title={t("terminal.screen.nextMatch")} onClick={() => findGo(false)}>
          <Ic i="i-down" class="u-ic" />
        </button>
      </span>
      <Show when={!phone()}>{closeFindB()}</Show>
    </div>
  );
  const closeFindB = () => (
    <button type="button" class="tm-find-b" aria-label={t("terminal.screen.closeFind")} title={t("terminal.screen.closeFind")} onClick={closeFind}>
      <Ic i="i-x" class="u-ic" />
    </button>
  );
  /** The type size, in the bar or in the deck. */
  const sizeSeg = () => (
    <span class="tm-seg" role="group" aria-label={t("terminal.screen.typeSize")}>
      <button type="button" class="tm-seg-b" aria-label={t("terminal.screen.smallerType")} title={t("terminal.screen.smallerType")} onClick={() => font(-1)}>
        <Ic i="i-minus" class="u-ic" />
      </button>
      <button type="button" class="tm-seg-b tm-seg-v num" aria-label={t("terminal.screen.typeSizeReset", { n: String(fontPct()) })} title={t("terminal.screen.resetTypeSize")} onClick={() => font(0)}>
        {fontPct()}%
      </button>
      <button type="button" class="tm-seg-b" aria-label={t("terminal.screen.largerType")} title={t("terminal.screen.largerType")} onClick={() => font(1)}>
        <Ic i="i-plus" class="u-ic" />
      </button>
    </span>
  );
  const clearScreen = () => (api()?.clear(), api()?.focus());

  // What a finger holds for its keys, the letters' own among them.
  const [mods, setMods] = createSignal(MODS_OFF, { ownedWrite: true });
  const modKeys = new ModKeys(setMods);
  const [panel, setPanel] = createSignal<Panel>("rest", { ownedWrite: true });
  /** The keyboard is kept away: from the deck's opening until letters are asked for, the deck closed or not. */
  const [noLetters, setNoLetters] = createSignal(false, { ownedWrite: true });
  let foot: FootControl | undefined;
  /** The deck is sliding: the panes wait to be fitted. */
  const [footMoving, setFootMoving] = createSignal(false, { ownedWrite: true });
  /** The page's Offline bar is up (`SyncOfflineBar`). */
  const sync = useSync();
  const offline = createMemo(() => syncOfflineShown(sync()));
  const onPanel = (p: Panel) => {
    setPanel(p);
    if (p === "deck") setNoLetters(true);
    else if (p === "letters") setNoLetters(false);
  };
  const footShown = createMemo(() => byFinger() && !!active());
  createEffect(footShown, (on) => void (!on && (setPanel("rest"), setNoLetters(false))));
  /** A tap on the terminal brings the keyboard, in the deck's place where that stands. */
  const tapped = () => {
    // Nothing typed there: no keyboard comes up for it.
    if (!noLetters() || selected() || dim()) return;
    if (panel() === "deck") return foot?.letters();
    setNoLetters(false);
    flush();
    api()?.letters();
  };

  // ------------------------------------------------------------------ the machine's clipboard
  const [asking, setAskingClip] = createSignal(false, { ownedWrite: true });
  /** The machines that said they have none to read, for this visit. */
  const [noClipboard, setNoClipboard] = createSignal<ReadonlySet<string>>(new Set(), { ownedWrite: true });
  const clipboardOffered = () => {
    const t = inUseInfo();
    return !!t && the().terminalClipboardOffered(t) && canType(t.node) && !isSandboxNode(t.node) && !noClipboard().has(t.node);
  };
  // The one toast of the clipboard, and the terminal its Paste goes into (none: it offers none). Another terminal in use,
  // or that one closed, takes such a toast down with what it holds: pasted into a tab out of sight, a line would run
  // there unseen, and into another machine's it would hand that one a clipboard it was never given.
  let pasteFor = "";
  const clipToast = (o: ToastOptions, pastesInto = "") => {
    pasteFor = pastesInto;
    toast({ ...o, id: CLIPBOARD_TOAST });
  };
  const dropPaste = () => {
    if (!pasteFor) return;
    pasteFor = "";
    dismissToast(CLIPBOARD_TOAST);
  };
  createEffect(inUse, (k) => void (k !== pasteFor && dropPaste()));
  const clip = createGetClipboard({
    read: (node) => the().terminalClipboardRead({ node }),
    name: nodeName,
    toast: (o, pastesInto) => void (alive && clipToast(o, pastesInto)),
    refused: (node, reason) =>
      void (alive && ((pasteFor = ""), refused(node, reason, reason.includes(NODE_TOO_OLD) ? { label: t("terminal.screen.updates"), run: updates } : reason.includes(REMOTE_OFF) ? { label: t("terminal.screen.turnOn"), run: () => remoteSettings(node) } : undefined, CLIPBOARD_TOAST))),
    asking: (on) => void (alive && setAskingClip(on)),
    unavailable: (node) => void (alive && setNoClipboard((was) => new Set([...was, node]))),
  });
  const getClipboard = () => {
    const t = inUseInfo();
    if (!t) return;
    const k = keyOf(t);
    void clip.get(t.node, { key: k, here: () => alive && untrack(inUse) === k && !!apis.at(k), paste: (text) => apis.at(k)?.pasteText(text) });
    // Asked from the desktop's bar: the keyboard goes back to the shell, as after Clear.
    if (!byFinger()) api()?.focus();
  };
  const pasteFailed = (reason: "blocked" | "empty") => clipToast({ text: t(reason === "empty" ? "terminal.reason.clipboardEmpty" : "terminal.reason.clipboardBlocked"), ...(reason === "blocked" ? { tone: "fault" as const } : {}) });
  /** Copied by a press here: said where it could not be. */
  const copyHere = async (text: string): Promise<boolean> => {
    const ok = await copyText(text);
    if (!ok) clipToast({ text: t(text ? "terminal.reason.clipboardBlocked" : "terminal.screen.screenEmpty"), ...(text ? { tone: "fault" as const } : {}) });
    return ok;
  };
  const copyScreen = () => void copyHere(api()?.screenText() ?? "").then((ok) => ok && clipToast({ text: t("terminal.screen.screenCopied"), icon: "i-copy" }));

  // ------------------------------------------------------------------ closing
  const [ending, setEnding] = createSignal<CloseAsk<TerminalSessionInfo> | null>(null, { ownedWrite: true });
  const [closing, setClosing] = createSignal(false, { ownedWrite: true });
  const closeNow = async (t: TerminalSessionInfo) => {
    setClosing(true);
    try {
      await the().terminalClose({ node: t.node, terminalId: t.id });
    } catch (err) {
      const reason = reasonOf(err);
      // Its machine is away: the tab goes all the same, and it is closed there once that is back (`listed`).
      if (isAway(reason)) {
        setClosing(false);
        closer.closed(t);
        return forget(t, true);
      }
      if (!reason.includes(NOT_FOUND)) {
        setClosing(false);
        return refused(t.node, reason);
      }
    }
    setClosing(false);
    closer.closed(t);
    forget(t);
  };
  /** A terminal gone from this screen: its tab, its subscription, and the address moved to a neighbour. `later`: still to be closed on its machine. */
  const forget = (t: TerminalSessionInfo, later = false) => {
    const all = sessionsNow();
    const at = all.findIndex((s) => keyOf(s) === keyOf(t));
    if (pasteFor === keyOf(t)) dropPaste();
    terminals().drop(t.node, t.id);
    (later ? dropLater : dropSession)(t.node, t.id);
    if (secondKey() === keyOf(t)) setSecondKey("");
    if (activeKey() !== keyOf(t)) return;
    const next = all[at + 1] ?? all[at - 1];
    replacePlace(next && keyOf(next) !== keyOf(t) ? addressKey(next) : { project: null, screen: { kind: "terminal" } });
  };
  /** Close, asking first where a program runs in it, or its machine can't say (`screen.ts`). */
  const closer = createCloser<TerminalSessionInfo>({
    status: (t) => the().terminalStatus({ node: t.node, terminalId: t.id }),
    ask: setEnding,
    close: (t) => void closeNow(t),
    ended: (err) => reasonOf(err).includes(NOT_FOUND),
  });
  /** What would end with it, as rows. */
  const askFacts = (a: CloseAsk<TerminalSessionInfo> | null): [string, string][] => {
    if (!a) return [];
    return [
      [t("terminal.screen.program"), programOf(a.t)],
      [t("terminal.screen.status"), t(a.running ? "terminal.screen.running" : "terminal.screen.unknown")],
      [t("terminal.screen.folder"), a.t.cwd || "~"],
      [t(isSandboxNode(a.t.node) ? "terminal.screen.sandbox" : "terminal.screen.machine"), nodeName(a.t.node)],
    ];
  };
  const facts = (rows: () => [string, string][]) => (
    <dl class="u-facts tm-facts">
      <For each={rows()}>
        {([k, v]) => (
          <div>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        )}
      </For>
    </dl>
  );
  /** A new shell in the same folder, in the same pane, in place of one that ended. */
  const restart = async (t: TerminalSessionInfo, index: 0 | 1) => {
    if (opening()) return;
    const beside = index === 1;
    const got = await openOn(t.node, t.cwd, beside ? "beside" : "replace");
    // Gone elsewhere meanwhile: the ended one is kept to read, the new one is a tab.
    if (!got || !got.stayed) return;
    if (beside) setSecondKey(keyOf(got.info));
    terminals().drop(t.node, t.id);
    dropSession(t.node, t.id);
    // Dropped again once it is closed: a list asked for in between still had it.
    void the().terminalClose({ node: t.node, terminalId: t.id }).then(() => dropSession(t.node, t.id), () => undefined);
  };
  // Restarted from the deck while it still runs: a program in it is asked about first, as for a close.
  const [restarting, setRestarting] = createSignal<CloseAsk<TerminalSessionInfo> | null>(null, { ownedWrite: true });
  const restarter = createCloser<TerminalSessionInfo>({
    status: (t) => the().terminalStatus({ node: t.node, terminalId: t.id }),
    ask: setRestarting,
    close: (t) => (restarter.closed(t), void restart(t, split() && focusPane() === 1 ? 1 : 0)),
    ended: (err) => reasonOf(err).includes(NOT_FOUND),
  });

  // ------------------------------------------------------------------ what can be opened
  const [sessionSheet, setSessionSheet] = createSignal(false, { ownedWrite: true });
  /** What tells a place from another of its name, and what stands in the way there, on one line of tokens. */
  const factsOf = (t: Target) => [...(t.facts ?? []), t.note ?? ""].filter(Boolean).join(" \u00b7 ");
  /** The picker's choices, under their kinds' names as in the sheet and on the page with none open. */
  const pickGroups = () =>
    targetGroups(targets()).map((g) => ({
      head: g.head,
      items: g.targets.map((t): MenuChoice => ({ value: t.node, label: t.name, sub: factsOf(t) || undefined, icon: KIND_ICON[t.kind], disabled: !!opening() })),
    }));
  const pick = (node: string) => {
    const t = targets().find((x) => x.node === node);
    if (t?.tooOld) return updates();
    if (t?.watchOnly) return remoteSettings(node);
    void openOn(node, undefined, "push");
  };
  /** Where a machine's remote commands are turned on (`instead` of the address now, one that has nothing to show). */
  const remoteSettings = (node: string, instead = false) => (instead ? replacePlace : go)(settingsAt("places", node, "remote-commands"));
  /** Where a machine's Pill Node is updated. */
  const updates = () => go(settingsAt("updates"));
  const tabLabel = (t: TerminalSessionInfo) => sessionLabel(t);
  /** Its words on one line: its machine, then what runs there and where, a dot between those two. */
  const tabWords = (t: () => TerminalSessionInfo) => (
    <span class="tm-words">
      <For each={sessionWords(t())} keyed={false}>
        {(w) => <span>{w()}</span>}
      </For>
    </span>
  );
  /** A place to start one, as a pill: its name, what tells it from another, and what stands in the way there. */
  const startB = (t: () => Target, press: () => void) => {
    const words = () => [...(t().facts ?? []), t().note ?? ""].filter(Boolean);
    return (
      <button
        type="button"
        class="tm-pill tm-start"
        data-kind={t().kind}
        data-node={t().node}
        data-note={t().note ? "" : undefined}
        aria-label={[newAt(t()), ...words()].reduce(both)}
        onClick={press}
      >
        <Ic i={KIND_ICON[t().kind]} class="u-ic" />
        <span class="one">{t().name}</span>
        <Show when={factsOf(t())}>{(w) => <span class="tm-start-q">{w()}</span>}</Show>
      </button>
    );
  };
  /** The places to start one, under their kinds' names. Each by its own id, so a list read again keeps the pill the focus is on. */
  const starts = (list: () => readonly Target[], press: (t: Target) => void) => (
    <div class="tm-groups">
      <For each={targetGroups(list())} keyed={(g) => g.kind}>
        {(g) => (
          <div class="tm-group" role="group" aria-label={t(KIND_HEAD[g().kind])}>
            <Show when={g().head}>
              <span class="tm-group-h" aria-hidden="true">
                {g().head}
              </span>
            </Show>
            <div class="tm-starts">
              <For each={g().targets} keyed={(t) => t.node}>
                {(t) => startB(t, () => press(t()))}
              </For>
            </div>
          </div>
        )}
      </For>
    </div>
  );

  // The palette's own key over the terminal (Ctrl+Shift+K off Apple devices; ⌘K reaches it unasked on one).
  const palette = () => setSearching(true);

  /** A pane for the terminal keyed `k` (`node/id`), read live from the list as it changes; on screen or kept for later. */
  const paneOf = (k: string) => {
    const t = () => sessions().find((s) => keyOf(s) === k) ?? sessionsNow().find((s) => keyOf(s) === k)!;
    // Read once, untracked: the list changing (a status, a pane's own subscribe) must never make the pane again.
    return untrack(t) ? pane(k, t) : null;
  };
  const inputLost = () => toast({ id: "terminal-input", text: t("terminal.screen.inputNotSent"), tone: "fault" });
  const pane = (k: string, t: () => TerminalSessionInfo) => (
    <TerminalView
      session={t()}
      canType={canType(t().node)}
      mode={mode()}
      fontPct={fontPct()}
      active={inUse() === k}
      shown={slotOf(k) !== null}
      quiet={split() && slotOf(k) !== null && inUse() !== k}
      letters={!noLetters()}
      moving={footMoving()}
      offline={offline()}
      apple={apple}
      takeMods={() => modKeys.take()}
      onActive={() => setFocusPane(untrack(() => slotOf(k)) ?? 0)}
      onApi={(a, on) => {
        apis.put(k, a, on);
        if (!on) setStands(({ [k]: _gone, ...rest }) => rest);
      }}
      onFindKey={openFind}
      onPaletteKey={palette}
      onFindResults={(r) => void (untrack(inUse) === k && setFindCount(r))}
      onRestart={() => void restart(t(), untrack(() => slotOf(k)) ?? 0)}
      onClose={() => void closeNow(t())}
      onGone={(reason) => {
        const gone = t() as TerminalSessionInfo | undefined;
        if (gone && reason.includes(NOT_FOUND)) forget(gone);
      }}
      onInputLost={inputLost}
      onSelection={(text) => void ((text || untrack(selection).key === k) && setSelection({ key: k, text }))}
      onPasteFailed={pasteFailed}
      onStands={(p) => setStands((was) => ({ ...was, [k]: p }))}
      onRemoteSettings={() => remoteSettings(t().node)}
      onUpdates={updates}
    />
  );

  return (
    <div class="main tm-host" ref={(el) => (root = el)} data-coarse={coarse() ? "" : undefined} data-phone={phone() ? "" : undefined}>
      <section class="u-page tm-page" data-layout="full" aria-label={t("terminal.screen.title")}>
        <header class="u-bar tm-bar">
          <ScreenTrail />
          <Show
            when={byFinger()}
            fallback={
              <div class="u-bar-who tm-who">
                <h1 class="u-bar-t" tabindex={-1}>
                  {t("terminal.screen.title")}
                </h1>
              </div>
            }
          >
            <div class="u-bar-who tm-who">
              <h1 class="sr">{t("terminal.screen.title")}</h1>
              <button type="button" class="tm-sess" aria-haspopup="dialog" onClick={() => (reach(), setSessionSheet(true))}>
                {/* On a phone a terminal's words stand alone: the mark only took the folder's room. */}
                <Show when={!phone() || !active()}>
                  <Ic i="i-term" class="u-ic" />
                </Show>
                <Show when={active()} fallback={<span class="one">{t("terminal.screen.title")}</span>}>
                  {(t) => tabWords(t)}
                </Show>
                <Show when={sessions().length > 1}>
                  <span class="tm-n num">{sessions().length}</span>
                </Show>
                <Ic i="i-down" class="u-ic" />
              </button>
            </div>
          </Show>
          <div class="u-bar-tools tm-tools">
            <SyncChromeStatus />
            <Show when={active()}>
              {/* First, so it opens into the bar's empty middle and no other tool moves. */}
              <Show
                when={finding() && !findAtFoot()}
                fallback={
                  <button type="button" class="tm-tool" aria-label={t("terminal.screen.find")} title={t(apple ? "terminal.screen.findApple" : "terminal.screen.findCtrl")} aria-pressed={finding() ? "true" : "false"} onClick={() => (finding() ? closeFind() : openFind())}>
                    <Ic i="i-search" class="u-ic" />
                  </button>
                }
              >
                {findBar()}
              </Show>
              <Show when={splitFits()}>
                <button type="button" class="tm-tool" aria-label={t("terminal.screen.split")} title={t("terminal.screen.split")} aria-pressed={split() ? "true" : "false"} onClick={toggleSplit}>
                  <Ic i="i-beside" class="u-ic" />
                </button>
              </Show>
              <Show when={toolsInBar()}>
                <Show when={clipboardOffered()}>
                  <button type="button" class="tm-tool tm-tool-w" aria-busy={asking() ? "true" : undefined} onClick={getClipboard}>
                    {t("terminal.screen.getClipboard")}
                  </button>
                </Show>
                <button type="button" class="tm-tool tm-tool-w" onClick={clearScreen}>
                  {t("terminal.screen.clear")}
                </button>
                {sizeSeg()}
              </Show>
            </Show>
          </div>
        </header>
        <SyncOfflineBar />
        {/* Tabs: on a desktop and an iPad with a pointer; a finger has the session pill and its sheet. None open, the page
            itself says where one can start, and holds no empty row of them (unless there are more places than it shows). */}
        <Show when={!byFinger() && (sessions().length > 0 || targets().length > STARTS_MOST)}>
          <nav class="tm-tabs" aria-label={t("terminal.screen.terminals")}>
            {/* These scroll sideways on purpose (layout-lint's data-scroll-x). */}
            <div class="tm-tabs-l" role="tablist" data-scroll-x="">
              <For each={sessions()} keyed={(t) => keyOf(t)}>
                {(t) => {
                  const inSecond = () => split() && keyOf(t()) === keyOf(second() ?? { node: "", id: "" });
                  /** The tab of the pane the keyboard is in; the other pane's is `shown`. */
                  const on = () => (split() && focusPane() === 1 ? inSecond() : keyOf(t()) === activeKey());
                  const shownToo = () => split() && !on() && (inSecond() || keyOf(t()) === activeKey());
                  return (
                    <span class="tm-tab" data-on={on() ? "" : undefined} data-shown={shownToo() ? "" : undefined} data-exited={t().exited ? "" : undefined}>
                      <button type="button" role="tab" class="tm-tab-b" aria-selected={keyOf(t()) === activeKey() ? "true" : "false"} aria-label={tabLabel(t())} title={tabLabel(t())} onClick={() => show(t())}>
                        <Show when={t().busy && !t().exited}>
                          <Ic i="i-play" class="u-ic tm-tab-busy" />
                        </Show>
                        {tabWords(t)}
                      </button>
                      <button type="button" class="tm-tab-x" aria-label={closeSays(tabLabel(t()))} title={closeWord()} onClick={() => void closer.want(t())}>
                        <Ic i="i-x" class="u-ic" />
                      </button>
                    </span>
                  );
                }}
              </For>
            </div>
            <Show when={targets().length > 0}>
              <span class="tm-new-w" onPointerEnter={reach} onFocusIn={reach}>
                <Menu label={t("terminal.screen.newTerminal")} triggerClass="tm-new" trigger={<><Ic i="i-plus" class="u-ic" /><span>{t("terminal.screen.newTerminal")}</span></>} groups={pickGroups()} onSelect={pick} align="end" />
              </span>
            </Show>
          </nav>
        </Show>
        <div class="tm-body" ref={(el) => (body = el)}>
          <Switch>
            {/* With no machine to show, whether there is a sandbox is waited for: never "none online" while it is asked. */}
            <Match when={!nodesLoaded() || (!listedOnce() && !listFailed()) || (!active() && targets().length === 0 && hasProviders() && sandboxes() === null)}>
              <div class="tm-wait" aria-busy="true" />
            </Match>
            <Match when={opening() && !active()}>
              <div class="tm-wait" aria-busy="true">
                <span class="tm-chip" data-tone="busy">
                  <Ic i="i-term" class="u-ic" />
                  <span>{nodeName(opening())}</span>
                  <span class="tm-chip-q">{t("terminal.screen.opening")}</span>
                </span>
              </div>
            </Match>
            <Match when={!active() && targets().length === 0 && sessions().length === 0}>
              <Empty
                icon="i-term"
                title={t("terminal.screen.noMachine")}
                actions={
                  <>
                    <button type="button" class="tm-pill" onClick={() => go(settingsAt("places"))}>
                      {t("terminal.screen.places")}
                    </button>
                    <button type="button" class="tm-pill" onClick={() => go(settingsAt("places", "sandboxes"))}>
                      {t("terminal.screen.sandboxes")}
                    </button>
                  </>
                }
              />
            </Match>
            <Match when={!active()}>
              <Empty
                icon="i-term"
                title={t("terminal.screen.noTerminal")}
                actions={starts(() => startsShown(targets(), STARTS_MOST), (t) => pick(t.node))}
              />
            </Match>
          </Switch>
          {/* None on screen (a new one opening by its address), those kept wait here all the same. */}
          <Show when={nodesLoaded() && (listedOnce() || listFailed()) && mounted().length > 0}>
            <div class="tm-panes" hidden={!active()} data-split={split() ? "" : undefined} onClick={tapped}>
              <For each={mounted()}>
                {(k) => (
                  <div class="tm-pane" hidden={slotOf(k) === null} inert={slotOf(k) === null} aria-hidden={slotOf(k) === null ? "true" : undefined} data-slot={slotOf(k) ?? undefined}>
                    {paneOf(k)}
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
        {/* A finger's keys and Controls, over the keyboard or in its place; Find in the keys' while it is open. */}
        <Show when={footShown()}>
          <TerminalFoot
            term={inUse()}
            api={api}
            panes={() => shownKeys().flatMap((k) => apis.at(k) ?? [])}
            width={width()}
            modKeys={modKeys}
            mods={mods()}
            dim={dim()}
            away={!!standing()?.offline}
            panel={panel()}
            onPanel={onPanel}
            onMoving={setFootMoving}
            selection={selected()}
            onCopy={copyHere}
            finding={finding()}
            find={findBar}
            onFind={openFind}
            onClear={() => api()?.clear()}
            size={sizeSeg}
            onRestart={() => {
              const t = inUseInfo();
              if (t) void restarter.want(t);
            }}
            onCopyScreen={copyScreen}
            clipboard={{ offered: clipboardOffered(), asking: asking(), get: getClipboard }}
            control={(c) => (foot = c)}
          />
        </Show>
      </section>
      <Sheet open={sessionSheet()} title={t("terminal.screen.terminals")} onClose={() => setSessionSheet(false)} class="tm-sheet">
        <ul class="tm-sheet-l" aria-label={t("terminal.screen.openTerminals")}>
          <For each={sessions()} keyed={(t) => keyOf(t)}>
            {(t) => (
              <li class="tm-sheet-r" data-on={keyOf(t()) === activeKey() ? "" : undefined}>
                <button type="button" class="tm-sheet-b" aria-current={keyOf(t()) === activeKey() ? "true" : undefined} onClick={() => (setSessionSheet(false), show(t()))}>
                  <Ic i={t().busy && !t().exited ? "i-play" : "i-term"} class="u-ic" />
                  {tabWords(t)}
                  <Show when={t().exited}>
                    <span class="tm-chip num">{exitOf({ code: t().exit_code ?? null }).word}</span>
                  </Show>
                </button>
                <button type="button" class="tm-tab-x" data-tip={closeWord()} aria-label={closeSays(tabLabel(t()))} onClick={() => void closer.want(t())}>
                  <Ic i="i-x" class="u-ic" />
                </button>
              </li>
            )}
          </For>
        </ul>
        <Show when={targets().length > 0}>
          <h3 class="tm-sheet-h">{t("terminal.screen.newTerminal")}</h3>
          {starts(targets, (t) => (setSessionSheet(false), pick(t.node)))}
        </Show>
      </Sheet>
      <Confirm open={!!ending()} title={t("terminal.screen.closeAsk")} lead="" ok={t("terminal.screen.close")} danger busy={closing()} onOk={() => closer.yes()} onCancel={() => closer.cancel()}>
        {facts(() => askFacts(ending()))}
      </Confirm>
      <Confirm open={!!restarting()} title={t("terminal.screen.restartAsk")} lead="" ok={t("terminal.screen.restart")} danger onOk={() => restarter.yes()} onCancel={() => restarter.cancel()}>
        {facts(() => askFacts(restarting()))}
      </Confirm>
    </div>
  );
}
