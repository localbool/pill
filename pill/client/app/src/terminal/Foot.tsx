// A finger's keys, at the Terminal's foot: the key bar, and under it, in the keyboard's own room, the Controls deck
// (`deck.ts` says what each holds and how tall). Spec: wiki
// architecture/standalone-terminal/wave-3-ux-v3/controls-deck-and-clipboard-ux.
//
// - Keys answer as the finger lands (`pointerdown`) and never take the focus; the bar does not scroll, so no press waits
//   to be told from one. What needs a press the browser counts as one (the clipboard, the keyboard, a menu) is a `click`.
// - Letters to deck: the slot under the bar is exactly what the keyboard is not covering (`terminal.css` `.tm-slot`), in
//   the same style pass, however fast the keys move: the terminal's height never changes, so its shell is told nothing.
// - From rest the deck slides up over the terminal, which is given its new size once, at the end; and back the other way.

import { For, Show, createEffect, createMemo, createSignal, flush, onSettled, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { lessMotion } from "../appearance/motion";
import { hapticDetent, hapticTick } from "../platform/haptics";
import { holdSystemBack } from "../shell/swipeBack";
import { onKeys, restHeight } from "../shell/viewport";
import { Ic } from "../ui";
import { ARROWS, BAR_SIGNS, ESC, SETS, TAB, footprintOf, keepKeyboard, keepSet, keptKeyboard, keptSet, rowsOf, tierOf } from "./deck";
import type { Footprint, Key, SetName } from "./deck";
import { selectedWords } from "./glide";
import { MOD_LABEL, REPEAT_SLIP_PX, Repeat, modSaid } from "./mods";
import type { ModKeys, ModName, ModStates } from "./mods";
import type { ViewApi } from "./TerminalView";

/** What stands under the bar: nothing, the deck, or the deck still as the keyboard comes up over it. */
export type Panel = "rest" | "deck" | "letters";

/** The keyboard has this long to come up over the deck; with none (a hardware one), the deck is let go. */
const LETTERS_MS = 900;
/** The bar over the keyboard or the deck: 6 + 44 + 6. */
const BAR_PX = 56;
/** `Copied` stands this long, then the keys are back. */
const COPIED_MS = 900;

export interface FootControl {
  /** The device's keyboard in the deck's place, for the press this runs in. */
  letters(): void;
  /** The deck away at once, nothing slid. */
  close(): void;
}

export function TerminalFoot(props: {
  /** The terminal in use, by its key: another one lets go of every modifier. */
  term: string;
  api: () => ViewApi | null;
  /** The pane's width. */
  width: number;
  modKeys: ModKeys;
  mods: ModStates;
  /** Nothing can be typed there (watched only, ended). */
  dim: boolean;
  /** Its machine is away: Restart reads Reconnect. */
  away: boolean;
  panel: Panel;
  onPanel: (p: Panel) => void;
  /** Words selected in it. */
  selection: string;
  onCopy: (text: string) => Promise<boolean>;
  /** Find, while it is open: in the keys' place. */
  finding: boolean;
  find: () => JSX.Element;
  onFind: () => void;
  onClear: () => void;
  size: () => JSX.Element;
  onRestart: () => void;
  onCopyScreen: () => void;
  clipboard: { offered: boolean; asking: boolean; get: () => void };
  control?: (c: FootControl) => void;
}): JSX.Element {
  let foot: HTMLDivElement | undefined;
  let slot: HTMLDivElement | undefined;
  let safeProbe: HTMLElement | undefined;
  const tier = createMemo(() => tierOf(props.width));
  const [set, setSet] = createSignal<SetName>(keptSet(), { ownedWrite: true });
  const [moving, setMoving] = createSignal<"" | "in" | "out">("", { ownedWrite: true });
  const [copied, setCopied] = createSignal(false, { ownedWrite: true });

  // ------------------------------------------------------------------ the footprint
  let kept = keptKeyboard();
  const sideways = () => window.innerWidth > restHeight();
  const measured = (): Footprint & { kb: number } => {
    const kb = kept[sideways() ? "side" : "up"];
    return { kb, ...footprintOf({ width: untrack(() => props.width), full: restHeight(), sideways: sideways(), safe: safeProbe?.offsetHeight ?? 0, kb }) };
  };
  const [foots, setFoots] = createSignal<(Footprint & { kb: number; full: number }) | null>(null, { ownedWrite: true });
  const measure = () => {
    const m = measured();
    const was = untrack(foots);
    const full = restHeight();
    if (!was || was.k !== m.k || was.lay !== m.lay || was.kb !== m.kb || was.full !== full) setFoots({ ...m, full });
  };
  /** As tall as the keyboard alone while it comes up over the deck: then nothing of the slot is left under the bar. */
  const slotK = () => {
    const f = foots();
    return f ? (props.panel === "letters" && f.kb > 0 ? f.kb : f.k) : 0;
  };
  // Another width, or the device turned: laid out again for it.
  createEffect(
    createMemo(() => `${props.width} ${props.panel}`),
    () => void (untrack(() => props.panel) !== "rest" && measure()),
  );

  let settled: ReturnType<typeof setTimeout> | undefined;
  let lettersEnd: ReturnType<typeof setTimeout> | undefined;
  const rest = () => {
    if (lettersEnd !== undefined) clearTimeout(lettersEnd);
    lettersEnd = undefined;
    if (untrack(() => props.panel) === "letters") props.onPanel("rest");
  };
  onSettled(() => {
    const offKeys = onKeys(({ up, covers }) => {
      const panel = untrack(() => props.panel);
      if (up && panel === "letters" && covers >= slotK() - 1) rest();
      if (settled !== undefined) clearTimeout(settled);
      // How tall it is once it stands still: never one of the heights it passes on its way.
      if (!up || panel === "deck") return;
      settled = setTimeout(() => {
        const turn = sideways() ? "side" : "up";
        if (kept[turn] === covers) return;
        kept = { ...kept, [turn]: covers };
        keepKeyboard(kept);
      }, 150);
    });
    const turned = () => requestAnimationFrame(() => untrack(() => props.panel) !== "rest" && measure());
    window.addEventListener("resize", turned);
    // Android's Back lowers the deck before it leaves the screen.
    const offBack = holdSystemBack(
      () => (untrack(() => props.panel) === "deck" ? foot : null),
      () => (lower(), true),
    );
    props.control?.({ letters, close: () => (land(), props.onPanel("rest")) });
    return () => {
      offKeys();
      offBack();
      window.removeEventListener("resize", turned);
      for (const t of [settled, lettersEnd, copiedEnd]) if (t !== undefined) clearTimeout(t);
      repeat.stop();
      land();
    };
  });

  // ------------------------------------------------------------------ up and down
  let running: Animation[] = [];
  /** Whatever slides is where it was going. */
  const land = () => {
    const was = running;
    running = [];
    for (const a of was) a.cancel();
    if (untrack(moving)) setMoving("");
  };
  const token = (name: string, or: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || or;
  const msOf = (v: string) => (v.endsWith("ms") ? parseFloat(v) : parseFloat(v) * 1000) || 0;
  /** The terminal's rows moved up only as far as the line the cursor is on needs. */
  const rowsNeed = (by: number) => {
    const x = foot?.parentElement?.querySelector<HTMLElement>(".tm-view[data-active] .tm-x");
    const at = untrack(props.api)?.cursorFoot() ?? 0;
    return x ? { x: x.querySelector<HTMLElement>(".xterm"), by: Math.max(0, Math.min(by, at - (x.clientHeight - by))) } : { x: null, by: 0 };
  };
  const slide = (from: number, to: number, ms: number, ease: string, rows: { x: HTMLElement | null; by: number } | null, done: () => void) => {
    const o: KeyframeAnimationOptions = { duration: ms, easing: ease, fill: "both" };
    running = [foot!.animate([{ translate: `0 ${-from}px` }, { translate: `0 ${-to}px` }], o)];
    if (rows?.x && rows.by > 0) running.push(rows.x.animate([{ translate: "0 0" }, { translate: `0 ${-rows.by}px` }], o));
    const mine = running[0]!;
    mine.finished.then(
      () => {
        if (running[0] !== mine) return;
        done();
        land();
        flush();
      },
      () => undefined,
    );
  };
  const raise = () => {
    land();
    measure();
    hapticDetent();
    const keysUp = document.documentElement.dataset.uKb !== undefined;
    const ms = keysUp || lessMotion() ? 0 : msOf(token("--u-move", "220ms"));
    const was = foot?.offsetHeight ?? 0;
    props.onPanel("deck");
    if (ms) setMoving("in");
    flush();
    // Kept on the terminal, with no keyboard for it (`inputmode`): a hardware one types on. With the keys up it is there
    // already, and the pane lets it go and takes it again where they stay up otherwise (Android, `TerminalView.tsx`).
    if (!keysUp) props.api()?.focus();
    if (!ms || !foot || !slot) return;
    const by = slot.offsetHeight - (was - BAR_PX);
    slide(0, by, ms, token("--u-ease", "ease-out"), rowsNeed(by), () => undefined);
  };
  const lower = () => {
    land();
    hapticDetent();
    const ms = lessMotion() ? 0 : msOf(token("--u-fast", "120ms"));
    const tall = slot?.offsetHeight ?? 0;
    if (ms) setMoving("out");
    props.onPanel("rest");
    flush();
    if (!ms || !foot || !tall) return;
    // The terminal has its whole height again already; the deck slides off it.
    slide(tall - (foot.offsetHeight - BAR_PX), 0, ms, token("--u-ease-out", "ease-in"), null, () => undefined);
  };
  const letters = () => {
    land();
    hapticDetent();
    props.onPanel("letters");
    flush();
    props.api()?.letters();
    if (lettersEnd !== undefined) clearTimeout(lettersEnd);
    lettersEnd = setTimeout(rest, LETTERS_MS);
  };

  // ------------------------------------------------------------------ keys
  const repeat = new Repeat();
  // Through a memo: an effect runs for the same one again as the list of terminals changes, and let go of a lock.
  createEffect(
    createMemo(() => props.term),
    () => {
      repeat.stop();
      props.modKeys.clear();
    },
    { defer: true },
  );
  const send = (key: Key, held = props.modKeys.take()) => {
    const a = props.api();
    if (!a || props.dim) return;
    const mods = key.shift ? { ...held, shift: true } : held;
    if (key.name) a.press(key.name, mods);
    else a.send(key.text ?? "", mods);
  };
  /** The focus stays where it is: a press here never takes it from the terminal. */
  const keep = { onPointerDown: (e: PointerEvent) => e.preventDefault(), onMouseDown: (e: MouseEvent) => e.preventDefault() };
  let lift: (() => void) | null = null;
  const onDown = (e: PointerEvent & { currentTarget: HTMLElement }, key: Key) => {
    e.preventDefault();
    if (e.button !== 0 || props.dim) return;
    lift?.();
    const el = e.currentTarget;
    const { clientX: x, clientY: y, pointerId } = e;
    el.dataset.down = "";
    hapticTick();
    // Ctrl Left held goes on as Ctrl Left, though Ctrl was held for one key.
    const held = props.modKeys.take();
    send(key, held);
    if (key.repeat) repeat.start(() => send(key, held), () => props.api()?.waiting() ?? 0, () => (el.dataset.down = "again"));
    const over = () => {
      lift = null;
      delete el.dataset.down;
      if (key.repeat) repeat.stop();
      for (const [type, fn] of heard) window.removeEventListener(type, fn as EventListener, true);
      document.removeEventListener("visibilitychange", over);
    };
    const mine = (fn: (p: PointerEvent) => void) => (p: PointerEvent) => void (p.pointerId === pointerId && fn(p));
    const heard: [string, (p: PointerEvent) => void][] = [
      ["pointerup", mine(over)],
      ["pointercancel", mine(over)],
      ["pointermove", mine((p) => void (Math.hypot(p.clientX - x, p.clientY - y) > REPEAT_SLIP_PX && offKey(el, p) && over()))],
    ];
    for (const [type, fn] of heard) window.addEventListener(type, fn as EventListener, true);
    document.addEventListener("visibilitychange", over);
    lift = over;
  };
  const offKey = (el: HTMLElement, p: PointerEvent) => {
    const r = el.getBoundingClientRect();
    return p.clientX < r.left - REPEAT_SLIP_PX || p.clientX > r.right + REPEAT_SLIP_PX || p.clientY < r.top - REPEAT_SLIP_PX || p.clientY > r.bottom + REPEAT_SLIP_PX;
  };
  const keyB = (key: Key) => (
    <button
      type="button"
      class="tm-key"
      data-k={key.k}
      data-soft={key.soft ? "" : undefined}
      data-two={key.caption || key.over ? "" : undefined}
      aria-label={key.said ?? key.label}
      aria-disabled={props.dim ? "true" : undefined}
      onPointerDown={(e) => onDown(e, key)}
      onMouseDown={keep.onMouseDown}
      // A finger's or a mouse's press went as it landed: this is a screen reader's, or a keyboard's.
      onClick={(e) => void (e.detail === 0 && send(key))}
    >
      <Show when={key.over}>
        <span class="tm-key-q">{key.over}</span>
      </Show>
      <Show when={key.icon} fallback={<span>{key.label}</span>}>
        {(i) => <Ic i={i()} class="u-ic" />}
      </Show>
      <Show when={key.caption}>
        <span class="tm-key-q">{key.caption}</span>
      </Show>
    </button>
  );
  const modB = (name: ModName) => (
    <button
      type="button"
      class="tm-key tm-mod"
      data-k={name}
      data-mod={props.mods[name] === "off" ? undefined : props.mods[name]}
      aria-label={modSaid(name, props.mods[name])}
      aria-pressed={props.mods[name] === "off" ? "false" : "true"}
      aria-disabled={props.dim ? "true" : undefined}
      onPointerDown={(e) => {
        e.preventDefault();
        if (e.button !== 0 || props.dim) return;
        hapticTick();
        props.modKeys.down(name);
        const up = (p: PointerEvent) => {
          if (p.pointerId !== e.pointerId) return;
          window.removeEventListener("pointerup", up, true);
          window.removeEventListener("pointercancel", up, true);
          props.modKeys.up(name);
        };
        window.addEventListener("pointerup", up, true);
        window.addEventListener("pointercancel", up, true);
      }}
      onMouseDown={keep.onMouseDown}
      onClick={(e) => void (e.detail === 0 && !props.dim && props.modKeys.tap(name))}
    >
      <span>{MOD_LABEL[name]}</span>
    </button>
  );
  /** Asked for by a click: a press as it lands is not one the browser lets reach the clipboard or the keyboard. */
  const actB = (o: { k: string; label: string; dim?: boolean; busy?: boolean; run: () => void }) => (
    <button
      type="button"
      class="tm-key tm-act"
      data-k={o.k}
      aria-disabled={o.dim ? "true" : undefined}
      aria-busy={o.busy ? "true" : undefined}
      {...keep}
      onClick={() => !o.dim && !o.busy && o.run()}
    >
      <span>{o.label}</span>
    </button>
  );
  const pasteB = () => actB({ k: "paste", label: "Paste", get dim() { return props.dim; }, run: () => void props.api()?.paste() });

  /** What is held and has no key on the bar to say so. */
  const unseen = createMemo(() => (["ctrl", "alt", "meta", "shift"] as const).filter((n) => props.mods[n] !== "off" && n !== "ctrl" && !(n === "alt" && (tier() === "wide" || tier() === "full"))));
  const open = () => props.panel === "deck";
  const triggerB = () => (
    <button
      type="button"
      class="tm-key tm-trig"
      data-k="controls"
      data-mod={!open() && unseen().length ? (unseen().every((n) => props.mods[n] === "locked") ? "locked" : "next") : undefined}
      aria-label={open() ? (props.dim ? "Close controls" : "Letters") : ["Controls", ...unseen().map((n) => modSaid(n, props.mods[n]))].join(", ")}
      aria-expanded={open() ? "true" : "false"}
      aria-controls={open() ? "tm-deck" : undefined}
      {...keep}
      onClick={() => {
        // Nothing typed there: no keyboard is brought up that could type nothing.
        if (open()) return props.dim ? lower() : letters();
        // Opened on what still can be done.
        if (props.dim) setSet("tools");
        raise();
      }}
    >
      <Show when={open() && !props.dim} fallback={
        <Show when={!open() && unseen().length} fallback={<Ic i="i-more" class="u-ic" />}>
          <span>{unseen().length > 1 ? `+${unseen().length}` : MOD_LABEL[unseen()[0]!]}</span>
        </Show>
      }>
        <span>abc</span>
      </Show>
    </button>
  );
  const bar = () => (
    <div class="tm-keys" role="toolbar" aria-label="Terminal keys" data-tier={tier()}>
      {keyB(ESC)}
      {keyB(TAB)}
      {modB("ctrl")}
      <span class="tm-key-g" dir="ltr" data-dim={props.dim ? "" : undefined}>
        <For each={tier() === "tiny" ? ARROWS.slice(1, 3) : ARROWS}>{(k) => keyB(k)}</For>
      </span>
      <Show when={tier() === "wide" || tier() === "full"}>
        {/* In the deck too: they make way for it. */}
        <span class="tm-keys-x" inert={props.panel === "deck"} data-off={props.panel === "deck" ? "" : undefined}>
          {modB("alt")}
          {pasteB()}
          <Show when={tier() === "full"}>
            <span class="tm-key-g" dir="ltr" data-dim={props.dim ? "" : undefined}>
              <For each={BAR_SIGNS}>{(k) => keyB(k)}</For>
            </span>
          </Show>
        </span>
      </Show>
      {triggerB()}
    </div>
  );

  // ------------------------------------------------------------------ what is selected
  let copiedEnd: ReturnType<typeof setTimeout> | undefined;
  const pickBar = () => (
    <div class="tm-pick" role="toolbar" aria-label="Selection">
      <span class="tm-pick-n num" role="status">
        {selectedWords(props.selection)}
      </span>
      <button
        type="button"
        class="tm-pill"
        data-pri=""
        {...keep}
        onClick={() => {
          if (copied()) return;
          void props.onCopy(props.selection).then((ok) => {
            if (!ok) return;
            setCopied(true);
            copiedEnd = setTimeout(() => {
              props.api()?.clearSelection();
              setCopied(false);
            }, COPIED_MS);
          });
        }}
      >
        <Show when={copied()} fallback="Copy">
          <Ic i="i-check" class="u-ic" />
          Copied
        </Show>
      </button>
      <button type="button" class="tm-key tm-pick-x" aria-label="Clear selection" {...keep} onClick={() => props.api()?.clearSelection()}>
        <Ic i="i-x" class="u-ic" />
      </button>
    </div>
  );

  // ------------------------------------------------------------------ the deck
  const lay = () => foots()?.lay ?? "pages";
  const choose = (s: SetName) => {
    if (s === set()) return;
    hapticTick();
    setSet(s);
    keepSet(s);
  };
  const switchB = () => (
    <span class="tm-key-g tm-sets" role="tablist" aria-label="Controls">
      <For each={SETS}>
        {(s) => (
          <button type="button" role="tab" class="tm-key tm-set-b" data-k={`set-${s.set}`} aria-selected={set() === s.set ? "true" : "false"} aria-controls={`tm-set-${s.set}`} {...keep} onClick={() => choose(s.set)}>
            <span>{s.label}</span>
          </button>
        )}
      </For>
    </span>
  );
  const downB = () => (
    <button type="button" class="tm-key tm-down" data-k="lower" aria-label="Close controls" {...keep} onClick={lower}>
      <Ic i="i-down" class="u-ic" />
    </button>
  );
  const toolsOf = () => (
    <div class="tm-tools-g">
      {actB({ k: "select-all", label: "Select all", run: () => props.api()?.selectAll() })}
      {actB({ k: "copy-screen", label: "Copy screen", run: props.onCopyScreen })}
      {actB({ k: "find", label: "Find", run: props.onFind })}
      {actB({ k: "clear", label: "Clear", run: props.onClear })}
      <span class="tm-size" {...keep}>
        {props.size()}
      </span>
      <Show when={props.away} fallback={actB({ k: "restart", label: "Restart", run: props.onRestart })}>
        {actB({ k: "restart", label: "Reconnect", run: () => props.api()?.reconnect() })}
      </Show>
    </div>
  );
  const setOf = (s: SetName) => (
    <div class="tm-set" id={`tm-set-${s}`} data-set={s} role={lay() === "all" ? "group" : "tabpanel"} aria-label={SETS.find((x) => x.set === s)!.label}>
      <Show when={s !== "tools"} fallback={toolsOf()}>
        <For each={rowsOf(s as Exclude<SetName, "tools">, lay(), tier() === "tiny")}>
          {(row) => (
            <div class="tm-row" dir="ltr" style={{ "--n": String(row.length) }}>
              <For each={row}>{(k) => keyB(k)}</For>
            </div>
          )}
        </For>
      </Show>
    </div>
  );
  const deck = () => (
    <div class="tm-deck" id="tm-deck" role="group" aria-label="Controls" data-lay={lay()} inert={props.panel !== "deck"}>
      <div class="tm-dk-top">
        {/* On the sets' own columns: without Get clipboard, Paste takes its room and the modifiers stay under the thumb. */}
        <div class="tm-dk-lead" data-two={props.clipboard.offered ? undefined : ""}>
          <span class="tm-key-g" data-dim={props.dim ? "" : undefined}>
            {modB("shift")}
            {modB("alt")}
            {modB("meta")}
          </span>
          {pasteB()}
          <Show when={props.clipboard.offered}>{actB({ k: "get-clipboard", label: "Get clipboard", get busy() { return props.clipboard.asking; }, run: () => props.clipboard.get() })}</Show>
        </div>
        <Show when={lay() === "short"}>{switchB()}</Show>
        <Show when={lay() !== "pages"}>{downB()}</Show>
      </div>
      <Show when={lay() === "all"} fallback={<Show when={set()} keyed>{(s) => setOf(s)}</Show>}>
        <div class="tm-dk-all">
          <For each={SETS}>{(s) => setOf(s.set)}</For>
        </div>
      </Show>
      <Show when={lay() === "pages"}>
        <div class="tm-dk-foot">
          {switchB()}
          {downB()}
        </div>
      </Show>
    </div>
  );

  return (
    <div
      class="tm-foot"
      ref={(el) => (foot = el)}
      data-no-swipe-back=""
      data-panel={props.panel}
      data-moving={moving() || undefined}
      style={{ "--tm-k": `${slotK()}px`, "--tm-full": `${foots()?.full ?? 0}px` }}
    >
      <i class="tm-safe" aria-hidden="true" ref={(el) => (safeProbe = el)} />
      <Show when={props.finding} fallback={<Show when={props.selection} fallback={bar()}>{pickBar()}</Show>}>
        {props.find()}
      </Show>
      <Show when={!props.finding && (props.panel !== "rest" || moving() === "out")}>
        <div class="tm-slot" ref={(el) => (slot = el)}>
          {deck()}
        </div>
      </Show>
    </div>
  );
}
