// Settings → Integrations, the sign-in sheet: an extension in the member's own browser, paired with the tool on the
// same machine (`extension_pair`, Your Browser; INTEGRATIONS_UNIFIED_SPEC 6.8, rulings 35, 38, 39, 40, 41, 44; the
// preview's `int-3-setup-kinds-5.js`).
//
// Two halves, which are the frame's own stages:
//   idle      Decide. Which browser (the manifest's `stores[]`, hinted by the browsers the machine has seen), the
//             manifest's own words on what agents can then do (the first, which the member agrees to, in the text
//             colour), the entry it is told apart from, "Can do", and the frame's "Runs on", which starts on the
//             machine the member is at. "Continue" is the consent: it adds the tool to that machine.
//   working   Set up, live: three rows (Extension, Pairing, Test) that turn over as the machine answers, polled every
//             `verify_poll_ms`. "Connect" stays off until the test has passed.
//   done      The frame's last step: "Connected to Chrome on Sam's MacBook Pro.", the name offered ("Chrome", then
//             "Chrome 2"), and who can use it so far.
// Not at that machine (another is chosen, a phone, or no proof that this screen is on it: Ruling 44): the same words,
// "Open Pill on Mac Studio to connect its Chrome." under "Runs on", and no primary. Where this app cannot prove which
// machine it is on at all (no desktop host-proof bridge), it says pairing needs that and cannot start here, rather than
// send the member to a machine where it could not start either; and it never pretends to have checked.
//
// The profile is bound to the browser that answered by the record's own fields, and only those (`browser_id`,
// `browser_app`, `browser_name`): "Pair again" replaces that browser's pairing, revoking names it, and whether it answers
// is what the machine's checklist and tests say, never a field of the row.
//
// Every step names its profile (Track 1's `owners_profile`: with 2+ browsers an unnamed step is refused, and the hub
// finds the machine through the profile, else the connection's `default_node`). "Pair again" names the browser's own;
// a new browser's profile is made on the chosen machine at "Continue", with the connection where there is none, before
// the tool is added or the machine polled, and bound to the browser that answered at "Connect". Called off, the frame
// takes back both, after the helper's own cancel (which names that profile) is done.
//
// The pairing link holds a secret that works once. It is never drawn, logged or kept here: the machine puts it on its
// own clipboard, or `copyPairLink` puts the one the hub handed over on this screen's clipboard and lets it go.

import { Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Btn, Note, Seg, Spin, toast } from "../../kit";
import { LRow, LRows } from "../DetailParts";
import { Apart } from "./parts";
import { browserAppOf, browserIdOf, copyPairLink, dropPairLink, hostProof, hostProofOffered, hubHereKnown, hubHereWaitMs, hubIsHere, install, integrationRows, noteTested, pairPoll, pairStep, profileUpdate, profilesOf } from "./api";
import { count, profileMachine, said as saidList } from "./catalog";
import { Wait, clock } from "./SetupFields";
import { freeName } from "./SetupSheet";
import type { Setup } from "./SetupSheet";
import type { PairStatus, RawStore } from "./types";

/** `{browser}` and `{machine}` filled in a manifest's sentence. */
export const fillWords = (text: string | undefined, vars: { browser: string; machine: string }): string =>
  (text ?? "").replace(/\{(browser|machine)\}/g, (_, k: "browser" | "machine") => vars[k]);

/** Ruling 44 (and ruling 5 of #10026): where to finish, when the member is not at the machine. */
export const awaySays = (machine: string, browser: string): string => `Open Pill on ${machine} to connect its ${browser}.`;

/**
 * Ruling 44, where this app cannot prove which machine it is on at all (no desktop host-proof bridge): pairing cannot
 * start here, and the sheet says why rather than send the member to a machine where it could not start either. A
 * browser already paired is still tested and revoked from here.
 */
export const appSays = (machine: string, browser: string): string => `Pairing ${browser} needs Pill's desktop app to confirm it is on ${machine}. This screen cannot confirm that, so pairing cannot start here.`;

/** The fields a paired browser's profile keeps, and only those (Track 1's `BOUND_BROWSER_FIELDS`). */
export function boundFields(b: { browser_id?: string; app?: string; name?: string }): Record<string, string> {
  return { ...(b.browser_id ? { browser_id: b.browser_id } : {}), ...(b.app ? { browser_app: b.app } : {}), ...(b.name ? { browser_name: b.name } : {}) };
}

/** Ruling 38: the browser that answered is not the one chosen. Said once. */
export const answeredSays = (answered: string, chosen: string): string => `${answered} answered, not ${chosen}.`;

/** The store a browser's name or app names, where one does. */
export const storeOf = (stores: readonly RawStore[], name: string | undefined): RawStore | undefined => {
  const n = (name ?? "").toLowerCase();
  return n ? stores.find((s) => s.browser.toLowerCase() === n || s.name.toLowerCase() === n || n.includes(s.browser.toLowerCase())) : undefined;
};

/** The browsers the machine has seen, in words: "Chrome is on this machine.", "Chrome and Edge are on this machine." */
export function detectedSays(stores: readonly RawStore[], detected: readonly string[]): string {
  const names = [...new Set(detected.map((d) => storeOf(stores, d)?.name).filter((n): n is string => !!n))];
  if (!names.length) return "";
  return `${saidList(names)} ${names.length === 1 ? "is" : "are"} on this machine.`;
}

/**
 * The browser that answered and is not one a profile already holds: the one this setup pairs. `known`: the browser
 * ids the integration's other profiles hold (a second browser on the same machine is a new profile).
 */
export function newcomer(s: PairStatus, known: readonly string[]): { name: string; browser_id?: string; app?: string; paired: boolean } | undefined {
  const fresh = (s.browsers ?? []).filter((b) => !b.browser_id || !known.includes(b.browser_id));
  return fresh.find((b) => b.paired) ?? fresh[0];
}

type Test = "" | "run" | "ok" | "bad";

/** The kind's body for the frame: the first half at `idle` (and `failed`), the rows at `working`. */
export function ExtensionPairSetup(props: { x: Setup }): JSX.Element {
  const x = props.x;
  const e = x.entry;
  const ep = x.way.extension_pair ?? {};
  const stores = ep.stores ?? [];
  const label = ep.stores_label ?? "Browser";
  const tool = ep.extension_name ?? e.runs.name ?? e.name;
  const ttl = ep.pair_ttl_secs ?? 300;
  const pollMs = ep.verify_poll_ms ?? 2000;
  const rows = integrationRows();
  const again = x.again;
  const known = () =>
    profilesOf(rows.profiles(), e.id)
      .filter((p) => p.id !== again?.id)
      .map((p) => browserIdOf(p))
      .filter(Boolean);

  const firstStore = storeOf(stores, browserAppOf(again) || again?.name) ?? stores[0];
  const [browser, setBrowser] = createSignal(firstStore?.browser ?? "", { ownedWrite: true });
  const [chosen, setChosen] = createSignal(!!again, { ownedWrite: true });
  const [detected, setDetected] = createSignal<string[]>([], { ownedWrite: true });
  const store = () => stores.find((s) => s.browser === browser()) ?? stores[0];
  // Ruling 38: the browser that answered, where it is not the one chosen. The setup goes on under its name.
  const [answered, setAnswered] = createSignal("", { ownedWrite: true });
  const [asked, setAsked] = createSignal("", { ownedWrite: true });
  const name = () => answered() || store()?.name || label;
  // Ruling 44: the screen's proof that it is on the machine. Without it the steps cannot run from here.
  const offered = hostProofOffered();
  const [proof, setProof] = createSignal<boolean | null>(offered ? null : false, { ownedWrite: true });
  if (offered) void hostProof().then((p) => setProof(!!p));
  // The workspace `hubIsHere` reads, asked for as the sheet opens (warm): the proof goes to this machine's own hub
  // alone, so the rows run from here only once the hub this screen is connected to is known to be it.
  if (offered) hubHereKnown();
  // Latched once known: a later catch-up (the hub restarting, a wake, a reconnect) leaves the last answer shown rather
  // than taking the rows away mid-setup. `pairStep` still asks `hubIsHereSoon` before the proof goes anywhere.
  const hubHere = createMemo<boolean | null>((prev) => (hubHereKnown() ? hubIsHere() : (prev ?? null)));
  const at = () => offered && x.here() && hubHere() === true && proof() === true;
  // Finding out is bounded by the wait a step gives the workspace (`hubIsHereSoon`): offline, or before a large
  // workspace's first full catch-up, the note on where to finish shows then, and goes once the rows can run here.
  const [waited, setWaited] = createSignal(false, { ownedWrite: true });
  const waiting = setTimeout(() => setWaited(true), hubHereWaitMs());
  onCleanup(() => clearTimeout(waiting));
  /** Still finding out whether the steps can run from here: neither half known false, one not known yet, not for long. */
  const finding = () => offered && x.here() && !waited() && proof() !== false && hubHere() !== false && (proof() === null || hubHere() === null);
  /** Where to finish, when it is not here: the app (no proof can be given from a web page), or the machine. */
  const elsewhere = () => (offered ? awaySays(x.hostName(), name()) : appSays(x.hostName(), name()));

  // Where the setup stands.
  const [added, setAdded] = createSignal(false, { ownedWrite: true });
  const [opened, setOpened] = createSignal(false, { ownedWrite: true });
  const [seen, setSeen] = createSignal(!!again, { ownedWrite: true });
  const [until, setUntil] = createSignal(0, { ownedWrite: true });
  const [held, setHeld] = createSignal(false, { ownedWrite: true });
  const [over, setOver] = createSignal(false, { ownedWrite: true });
  const [paired, setPaired] = createSignal(false, { ownedWrite: true });
  const [test, setTest] = createSignal<Test>("", { ownedWrite: true });
  const [testWhy, setTestWhy] = createSignal("", { ownedWrite: true });
  const [rowWhy, setRowWhy] = createSignal("", { ownedWrite: true });
  const [browserId, setBrowserId] = createSignal(browserIdOf(again), { ownedWrite: true });
  /** The browser's app as the machine named it ("Google Chrome"), from the checklist. */
  const [app, setApp] = createSignal(browserAppOf(again), { ownedWrite: true });
  /** The link this screen holds (Ruling 44's fallback), while it works: a second press copies it again. */
  const [local, setLocal] = createSignal(false, { ownedWrite: true });
  /**
   * "Continue" was pressed. It stays set through `x.finish`, whose last write may still be called off (Cancel, "Back") or
   * refused: the pairing is then cancelled on the machine too (#54904). A finished sheet never asks for that.
   */
  let started = false;
  /** "Back" called the pairing off and took its rows back: a close has nothing more to cancel until Continue. */
  let backedOut = false;
  let toolAdded = false;
  /** Whether the connection was there before this sheet: read once, at the first "Continue". */
  let hadConn: boolean | undefined;
  /** The profile every step names: the browser paired again, or the new one made at "Continue". */
  let pid = again?.id ?? "";
  const named = (): { profile?: string } => (pid ? { profile: pid } : {});
  const list = () => document.querySelector<HTMLElement>(".um-int-sheet .um-int-pairrows") ?? undefined;

  const reset = () => {
    setAdded(false);
    setOpened(false);
    setSeen(!!again);
    setUntil(0);
    setHeld(false);
    setOver(false);
    setPaired(false);
    setTest("");
    setTestWhy("");
    setRowWhy("");
    setAnswered("");
    setAsked("");
    setLocal(false);
    dropPairLink();
  };
  const rowsOn = () => x.stage() === "working";
  const left = () => Math.max(0, Math.round((until() - x.now()) / 1000));

  /** A row turned over: said once, and the focus follows only from that row's own button (or from nowhere). */
  const step = (tell: string) => {
    x.say(tell);
    requestAnimationFrame(() => {
      const a = document.activeElement;
      const lost = !a || a === document.body || !a.isConnected;
      const rowsEl = list();
      if (!lost && !(rowsEl && rowsEl.contains(a))) return;
      const next = rowsEl?.querySelector<HTMLButtonElement>("button:not(:disabled)");
      const pri = document.querySelector<HTMLButtonElement>(".um-int-sheet .u-sheet-f .u-btn.pri:not(:disabled)");
      (next ?? pri ?? document.querySelector<HTMLElement>(".um-int-sheet"))?.focus({ preventScroll: true });
    });
  };

  // ---------------------------------------------------------------- the machine's answers
  const poll = async () => {
    const gen = x.gen();
    const a = await pairPoll(e.id, pid || undefined);
    if (!x.live(gen) || !a.ok) return;
    const s = a.output;
    if (s.detected_browsers?.length) setDetected(s.detected_browsers);
    const b = newcomer(s, known());
    if (b) {
      if (b.browser_id) setBrowserId(b.browser_id);
      if (b.app) setApp(b.app);
      const other = storeOf(stores, b.app || b.name)?.name ?? b.name;
      if (other && store() && other.toLowerCase() !== store()!.name.toLowerCase() && !answered()) {
        const before = store()!.name;
        setAsked(before);
        setAnswered(other);
        const match = storeOf(stores, b.app || b.name);
        if (match) setBrowser(match.browser);
        x.say(answeredSays(other, before));
      }
    }
    if (!seen() && (s.extension_connected || !!b)) {
      setSeen(true);
      step(`${name()} is connected. Pairing is next.`);
    }
    const nowPaired = b ? b.paired : s.paired && !known().length;
    if (nowPaired && !paired()) {
      setPaired(true);
      setUntil(0);
      setHeld(false);
      setLocal(false);
      dropPairLink();
      // The id this poll just read, handed in: the signal's write is not read back in the same tick.
      void runTest(b?.browser_id || browserId());
    }
  };
  // Before anything runs, one look at which browsers the machine has: the choice starts on one it has. Only where the
  // hub can tell which machine without a profile made for it: a browser already on this machine names its profile, or
  // the connection is on it with no profile yet. Else the first poll after "Continue" says.
  const lookFirst = (): ReturnType<typeof pairPoll> | null => {
    const mine = profilesOf(rows.profiles(), e.id);
    const onHost = mine.find((p) => profileMachine(x.conn(), p) === x.host());
    if (onHost) return pairPoll(e.id, onHost.id);
    return !mine.length && x.conn()?.default_node_id === x.host() ? pairPoll(e.id) : null;
  };
  if (!again) {
    void lookFirst()?.then((a) => {
      if (!a.ok || !a.output.detected_browsers?.length) return;
      setDetected(a.output.detected_browsers);
      const d = a.output.detected_browsers.map((n) => storeOf(stores, n)).find(Boolean);
      if (d && !chosen()) setBrowser(d.browser);
    });
  }

  // ---------------------------------------------------------------- what each press does
  /**
   * "Continue": the connection (where there is none) and this browser's profile made on the chosen machine, the tool
   * added there and its service started, then the rows. The machine is found through the profile from here on (N1).
   */
  const start = async () => {
    reset();
    started = true;
    backedOut = false;
    x.to("working");
    const gen = x.gen();
    // A "Back" just before: its take-back ends first, so this try makes its own rows.
    await backing;
    if (!x.live(gen)) return;
    if (!again) {
      hadConn ??= !!x.conn();
      const k = await x.connection();
      if (!x.live(gen)) return;
      if ("reason" in k) return void x.to("failed", k.reason);
      const taken = profilesOf(rows.profiles(), e.id)
        .filter((p) => p.id !== pid)
        .map((p) => p.name);
      const p = await x.profile({ name: freeName(store()?.name ?? label, taken), node: x.host(), fields: {} });
      if (!x.live(gen)) return;
      if ("reason" in p) return void x.to("failed", p.reason);
      pid = p.id;
      x.say(`Adding ${tool} to ${x.hostName()}`);
      const a = await install(e.id, x.host());
      if (!x.live(gen)) return;
      if (!a.ok) return void x.to("failed", x.words(a.reason, `${tool} could not be added to ${x.hostName()}.`));
      toolAdded = !hadConn && a.output.installed !== false;
      x.say(`${tool} is running. Add the extension next.`);
    }
    setAdded(true);
    void poll();
    x.every(pollMs, () => void poll());
  };
  /**
   * Ruling 40: a new browser's setup called off on its machine, the tool this sheet added taken off, naming its
   * profile. Never for "Pair X again" (the hub's cancel would stop the helper's service, #14650 R1), nor twice after a
   * "Back" already called it off.
   */
  const cancelPairing = () => (started && !again && !backedOut ? pairStep(e.id, "cancel", { remove_helper: toolAdded, ...named() }) : undefined);
  /**
   * The last take-back of what a "Back" left (the helper's cancel, then the profile and the connection the sheet made):
   * the stage moves on at once, and the next "Continue" waits for it, so it never builds on a connection about to go.
   */
  let backing: Promise<unknown> = Promise.resolve();
  /**
   * "Back" from the rows to the first half: a new browser's pairing is called off on its machine (the step names its
   * profile, so it goes first), then the profile and the connection this sheet made are taken back, so going back never
   * leaves a profile behind reading as Connected. Only a new browser's: "Pair again" has no Back.
   */
  const back = () => {
    dropPairLink();
    // Sent before anything is let go: it names this browser's profile, and takes off the tool the sheet added.
    const cancelled = cancelPairing();
    reset();
    x.to("idle");
    if (!cancelled) return;
    // `started` stays set, so "Pair another browser" does not start again by itself; only Continue does.
    backedOut = true;
    toolAdded = false;
    pid = "";
    backing = cancelled
      .catch(() => undefined)
      .then(() => x.takeBack())
      .catch(() => undefined);
  };
  // A step that may carry the host proof is in flight (it may first wait for the workspace, then read the proof): its
  // button says it waits and a second press is not taken (K21).
  const [busy, setBusy] = createSignal<"" | "open" | "link">("", { ownedWrite: true });
  const openStore = async () => {
    const s = store();
    if (!s || busy()) return;
    setRowWhy("");
    const gen = x.gen();
    setBusy("open");
    const a = await pairStep(e.id, "open_store", { browser: s.browser, ...named() }).finally(() => setBusy(""));
    if (!x.live(gen)) return;
    if (!a.ok) return void setRowWhy(x.words(a.reason, elsewhere()));
    setOpened(true);
    step(`Waiting for ${name()}`);
  };
  /** "Copy link": the machine makes one; it is put on that machine's clipboard, or handed to this screen's. */
  const newLink = async () => {
    if (busy()) return;
    const s = store();
    setRowWhy("");
    const gen = x.gen();
    const replacing = browserIdOf(again);
    setBusy("link");
    const a = await pairStep(e.id, "start", { ...(s ? { browser: s.browser } : {}), ...(replacing ? { replace_browser_id: replacing } : {}), ...named() }).finally(() => setBusy(""));
    if (!x.live(gen)) return;
    if (!a.ok) return void setRowWhy(x.words(a.reason, elsewhere()));
    setUntil(a.expiresAt ?? Date.now() + ttl * 1000);
    setOver(false);
    const mins = count(Math.round(ttl / 60), "minute");
    if (a.copiedOnHost) {
      setHeld(false);
      toast(`Copied on ${x.hostName()}`);
      step(`Link copied on ${x.hostName()}. It works once, for ${mins}.`);
    } else if (a.linkWaiting) {
      // The hub handed the link over: the next press copies it, while the press still counts as the member's.
      setHeld(true);
      setLocal(true);
      step("The link is ready to copy.");
    }
  };
  const copyHeld = () => {
    void copyPairLink().then((ok) => {
      setHeld(false);
      if (ok) {
        toast("Link copied");
        step(`Link copied. It works once, for ${count(Math.round(ttl / 60), "minute")}.`);
      } else {
        setUntil(0);
        setRowWhy("The link could not be copied. Make a new one.");
      }
    });
  };
  const runTest = async (id = browserId()) => {
    setTest("run");
    setTestWhy("");
    step("Testing");
    const gen = x.gen();
    const a = await pairStep(e.id, "test", { ...(id ? { browser_id: id } : {}), ...named() });
    if (!x.live(gen)) return;
    // What the test said of this browser is what the area's pages say of it ("Not answering"): of this one only.
    if (id) noteTested(e.id, a.ok ? [] : [id], Date.now(), [id]);
    if (a.ok) {
      setTest("ok");
      step(`Test passed. ${name()} is ready to connect.`);
      requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".um-int-sheet .u-sheet-f .u-btn.pri:not(:disabled)")?.focus({ preventScroll: true }));
    } else {
      setTest("bad");
      setTestWhy(x.words(a.reason, `${name()} did not open a window. Check that it is open on ${x.hostName()}, then test again.`));
    }
  };
  /** "Connect": the profile made at "Continue" (or the one paired again), bound to the browser that answered. */
  const connectIt = async () => {
    const gen = x.gen();
    const b = name();
    const account = `${b} on ${x.hostName()}`;
    const k = await x.connection();
    if (!x.live(gen)) return;
    if ("reason" in k) return void x.to("failed", k.reason);
    if (!pid) return void x.to("failed", `${b} could not be connected. Start again.`);
    // The record's own fields, and only those (Track 1's `BOUND_BROWSER_FIELDS`).
    const u = await profileUpdate({ profile: pid, account_label: account, fields: boundFields({ browser_id: browserId(), app: app() || store()?.name, name: b }) });
    if (!x.live(gen)) return;
    if (!u.ok) return void x.to("failed", x.words(u.reason, `${b} could not be connected.`));
    await x.finish(
      again
        ? { closes: true, toast: `${again.name} paired again`, account, profile: pid, connection: k.id }
        : { account, lead: "Connected to ", called: b, profile: pid, connection: k.id, reach: `Your own threads on ${x.hostName()} can use it. Projects cannot until you give them access.` },
    );
  };

  // A link that ran out is replaced in its own row: one press.
  createEffect(
    () => rowsOn() && until() > 0 && left() === 0,
    (out) => {
      if (!out) return;
      setUntil(0);
      setHeld(false);
      setLocal(false);
      setOver(true);
      dropPairLink();
      step("The link ran out");
    },
  );
  // "Pair another browser" and "Pair Chrome again" start at the rows, once this screen is known to be at the machine.
  createEffect(
    () => (x.request.stage === "working" || !!again) && at() && !started && x.stage() === "idle",
    (go) => {
      if (go) void start();
    },
  );
  onCleanup(() => dropPairLink());

  x.use({
    fail: () => `${tool} could not be added to ${x.hostName()}.`,
    last: () => (at() || finding() ? null : <Note>{elsewhere()}</Note>),
    act: () => {
      if (!at()) return null;
      if (rowsOn()) return { label: "Connect", on: () => void connectIt(), disabled: test() !== "ok" };
      return { label: "Continue", on: () => void start() };
    },
    alt: () => (rowsOn() && !again && at() ? { label: "Back", on: back } : null),
    // Ruling 40: a tool this sheet added is taken off again; the extension stays in the browser. The step names this
    // browser's profile, so the frame takes that profile back only once it is done. "Pair X again" never cancels: the
    // hub's cancel stops the helper's service where no other profile is on that machine (#14650 R1), and the browser
    // paired again is still the one that answers.
    cancel: () => {
      dropPairLink();
      return cancelPairing();
    },
  });

  // ---------------------------------------------------------------- the first half
  const which = () => (
    <div class="um-int-f" data-k="browser">
      <span class="um-int-k">{label}</span>
      <Show when={stores.length > 1 && !again} fallback={<p class="um-int-v">{again ? `${name()} on ${x.hostName()}` : name()}</p>}>
        <Seg
          label={label}
          value={browser()}
          options={stores.map((s) => ({ value: s.browser, name: s.name }))}
          onChange={(v) => {
            setBrowser(v);
            setChosen(true);
            x.say(store()?.name ?? "");
          }}
        />
      </Show>
      <Show when={!again && detectedSays(stores, detected())}>
        <p class="u-field-h">{detectedSays(stores, detected())}</p>
      </Show>
    </div>
  );
  const disclosure = () => (ep.trust_disclosure ?? []).map((p, i) => <p class={i ? "um-int-say" : "um-int-say um-int-now"}>{fillWords(p, { browser: name(), machine: x.hostName() })}</p>);

  // ---------------------------------------------------------------- the rows
  const rowsPart = () => {
    const s = store();
    const by = e.runs.by ? `, by ${e.runs.by}` : "";
    return (
      <LRows label={`Setting up ${name()} on ${x.hostName()}`} class="um-int-pairrows">
        <LRow
          lead={<span>1</span>}
          name="Extension"
          line={`${tool}${by}`}
          value={seen() ? "Connected" : <span class="u-sr">Not connected yet</span>}
          end={
            !seen() && s ? (
              <Btn icon="i-open" disabled={!added()} aria-busy={busy() === "open" ? "true" : undefined} aria-disabled={busy() ? "true" : undefined} aria-label={`Open ${s.label}, in ${s.name}`} onClick={() => void openStore()}>
                {`Open ${s.label}`}
              </Btn>
            ) : undefined
          }
        />
        <LRow
          lead={<span>2</span>}
          name="Pairing"
          line={ep.pair_note ?? ""}
          value={paired() ? "Paired" : <span class="u-sr">Not paired yet</span>}
          end={
            seen() && !paired() ? (
              <Btn icon="i-copy" aria-busy={busy() === "link" ? "true" : undefined} aria-disabled={busy() && !held() ? "true" : undefined} onClick={() => (held() || (local() && until() > 0) ? copyHeld() : void newLink())}>
                {over() ? "New link" : "Copy link"}
              </Btn>
            ) : undefined
          }
        />
        <LRow
          lead={<span>3</span>}
          name="Test"
          line={ep.test_note ?? ""}
          value={test() === "ok" ? "Passed" : test() === "bad" ? "Failed" : test() === "run" ? <Spin label="Testing" /> : <span class="u-sr">Not run yet</span>}
          fault={test() === "bad"}
          end={test() === "bad" ? <Btn onClick={() => void runTest(browserId())}>Test again</Btn> : undefined}
        />
      </LRows>
    );
  };
  /** What is the member's to do now (in the text colour), and what Pill waits for. */
  const now = () => {
    const words = { browser: name(), machine: x.hostName() };
    if (test() === "ok" || test() === "bad") return null;
    if (test() === "run") return <Wait label="Testing">{`Testing ${name()}.`}</Wait>;
    if (!seen()) {
      return (
        <>
          <p class="um-int-say um-int-now">{fillWords(ep.enable_instructions, words)}</p>
          <Show when={!added()}>
            <Wait>{`Adding ${tool} to ${x.hostName()}.`}</Wait>
          </Show>
          <Show when={added() && opened()}>
            <Wait>{`Waiting for ${name()}. Checked every ${count(Math.round(pollMs / 1000), "second")}.`.replace("every 1 second", "every second")}</Wait>
          </Show>
        </>
      );
    }
    if (over()) return <p class="um-int-say um-int-now">That link ran out. Make a new one.</p>;
    return (
      <>
        <p class="um-int-say um-int-now">{fillWords(ep.pair_instructions, words)}</p>
        <Show when={until() > 0 && !held()}>
          <Wait>
            {`Waiting for ${name()}. The link works once, for `}
            <span class="um-int-clock">{clock(left())}</span>.
          </Wait>
        </Show>
      </>
    );
  };

  return (
    <Show
      when={rowsOn()}
      fallback={
        <>
          {which()}
          <Show when={!again}>
            {disclosure()}
            <Apart entry={e} catalog={x.catalog()} onGo={x.goTo} own={false} />
          </Show>
          {x.Can()}
        </>
      }
    >
      <Show when={again}>{which()}</Show>
      <Show when={!at()}>
        <Note>{elsewhere()}</Note>
      </Show>
      <Show when={at()}>
        <Show when={answered() && asked()}>
          <Note>{answeredSays(answered(), asked())}</Note>
        </Show>
        <Show when={testWhy()}>
          <Note fault>{testWhy()}</Note>
        </Show>
        <Show when={rowWhy()}>
          <Note fault>{rowWhy()}</Note>
        </Show>
        {rowsPart()}
        {now()}
      </Show>
    </Show>
  );
}
