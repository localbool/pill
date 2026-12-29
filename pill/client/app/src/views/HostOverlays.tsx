// What a View asks the app to draw over it (Sidebar Pages S4, Surface 3): `pill.menu`, `pill.confirm` and `pill.select`
// as the app's own sheet and confirm, never drawn inside the frame. One at a time: a second ask while one is open
// answers the first as dismissed. Each resolves the View's promise once (Escape, a press outside and Close dismiss).
//
// A menu asked for with the box it was pressed in (`anchor`) opens there on a desktop or a tablet: the app's one context
// menu (`kit/ContextMenu.tsx`), under the box and held whole inside the View's frame (`menuInFrame`), so no View puts
// Pill's own menu over Pill's own chrome. On a phone, with no anchor, or in a frame too small for one, it is the sheet.
// The screen hands the menu in (`MenuAt`). Any way it closes (Escape, a press elsewhere, the address moving, another
// menu, a new version of the View) answers null. Behind the App lock the frame is still running: whatever it asks for is
// answered dismissed, and what it had open goes as the lock comes up (the screen's `closeAsks`).
//
// A write to a Data Contract slot (F3) is the host's own sheet (`mutation`): one card of what the hub prepared, headed by
// the item's own name, what changes as old → new, the rest of the item quietly under it, and a strip only for a write
// that does more than change data or waits on Inbox. Confirm (or, for one sent to Inbox, Check again) is the only way a write is
// committed; the frame's own asks never draw over it (each is answered dismissed while it shows), and its actions wait
// a moment once it opens, so a press meant for what was there before never lands on it. Taken down with its View
// (`close`) or by the address moving under it (Back, a route switch), a write's sheet is said `away`, never Cancel: one
// waiting on Inbox is kept and shown again on return. For one waiting on Inbox, Close, Escape, a press outside, the
// phone's swipe down and another sheet over it are `away` too: the sheet keeps the page (the Dock, the sidebar) inert,
// so closing it is how the member reaches Inbox at all. Only its Cancel button lets it go. A write confirmed here is
// let go (`cancel`) by any of the member's own ways out, as before, and by another sheet over it.
//
// A web page a View opens for the first time on its site (`links.ts`) is asked about here too: the site as the title, the
// whole address under it, never cut. Its actions wait a moment with nothing pressed (`atRest`): a View says when it opens,
// so it may have the member tapping where they will stand. One asked for while another shows is answered dismissed, so
// what is under a press is what was read.

import { For, Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Sheet, Confirm } from "../kit/Sheet";
import { Btn } from "../kit/Button";
import { Ic } from "../ui";
import type { ConfirmOpts, SelectOpts } from "../sidebar-pages/types";
import type { HostMenuItem, MenuAnchor, MenuLine } from "../sidebar-pages/bridge";
import type { CtxLine, CtxOpenSpec } from "../kit/ContextMenu";
import type { LinkAsk, LinkChoice } from "./links";
import { effectWord, humanLabel, mutationFields, mutationSummary, type MutationChoice, type MutationConfirm, type MutationPrompt } from "./contracts";
import "../i18n/catalogs/en/views";
import { t } from "../i18n/t";

/** How long a write's sheet, or a web page's, waits before its actions answer a press (a press meant for what it replaced). */
const ARM_MS = 500;

/**
 * Calls `then` once nothing was pressed in the window for `ARM_MS`: counted anew from each key, and from each pointer as it
 * is let go, never while one is down. So a run of taps or keys that began before is over, its last one too.
 */
function atRest(then: () => void): void {
  const on = globalThis.window as Window | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hold = () => clearTimeout(timer);
  const wait = () => {
    hold();
    timer = setTimeout(() => {
      for (const [type, heard] of PRESSES) on?.removeEventListener(type, heard, true);
      then();
    }, ARM_MS);
  };
  const PRESSES = [["pointerdown", hold], ["pointerup", wait], ["pointercancel", wait], ["keydown", wait], ["keyup", wait]] as const;
  for (const [type, heard] of PRESSES) on?.addEventListener(type, heard, true);
  wait();
}

type Ask =
  | { kind: "menu"; lines: MenuLine[]; done: (v: string | null) => void }
  | { kind: "confirm"; opts: ConfirmOpts; done: (v: boolean) => void }
  | { kind: "select"; opts: SelectOpts; done: (v: unknown) => void }
  | { kind: "link"; link: LinkAsk; go: (choice: LinkChoice) => boolean; done: (opened: boolean) => void }
  | { kind: "mutation"; c: MutationConfirm; press: (v: MutationChoice) => void };

/** A write's sheet now: its actions armed yet, a commit out, the Inbox Ask still unanswered after a check. */
interface MutationState {
  armed: boolean;
  busy: boolean;
  checked: boolean;
}

/** A box in the window, in CSS pixels. */
export interface FrameBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The least room a menu keeps from its frame's edges, and from the box it opens under (px). */
const MENU_INSET = 8;
const MENU_GAP = 4;
/** The most a menu is wide (`.cxm`), and the smallest frame one opens in: under it, the sheet. */
const MENU_WIDE = 320;
const FRAME_LEAST = { width: 240, height: 160 };
/** How long a menu is waited for to be drawn (the app's menu may still be on its way just after launch): then, the sheet. */
const DRAWN_MOST_MS = 2_000;

const within = (v: number, lo: number, hi: number) => (hi < lo ? lo : Math.min(hi, Math.max(lo, v)));

/** A View's frame in the window: what is seen of it, and where its own corner is, off the window's edge or not. */
export interface MenuFrame {
  seen: FrameBox;
  /** What an anchor is measured from. */
  corner: { left: number; top: number };
}

/**
 * Where a menu of this size stands in the window: 4px under the box it was asked for from, its leading edges in line, or
 * its trailing ones where that would run past the frame's side; over the box where there is no room under it; and always
 * whole inside what is seen of the frame, wherever the View said the box is.
 */
export function menuInFrame(p: { frame: MenuFrame; anchor: MenuAnchor; width: number; height: number; rtl?: boolean }): { left: number; top: number } {
  const { anchor: a } = p;
  const { seen: f, corner } = p.frame;
  const [lo, hi] = [f.left + MENU_INSET, f.left + f.width - MENU_INSET - p.width];
  const fits = (left: number) => left >= lo && left <= hi;
  const sides = [corner.left + a.x, corner.left + a.x + a.w - p.width] as const;
  const [leading, trailing] = p.rtl ? [sides[1], sides[0]] : sides;
  const under = corner.top + a.y + a.h + MENU_GAP;
  const over = corner.top + a.y - MENU_GAP - p.height;
  const first = f.top + MENU_INSET;
  const last = f.top + f.height - MENU_INSET - p.height;
  return {
    left: within(!fits(leading) && fits(trailing) ? trailing : leading, lo, hi),
    top: within(under > last && over >= first ? over : under, first, last),
  };
}

/** The app's own context menu, as the screen hands it in. Left out, every menu is a sheet. */
export interface MenuAt {
  /** The View's frame, or null where a menu is always a sheet (a phone, no frame). */
  frame(): MenuFrame | null;
  /** Whether the App lock is up: nothing a frame asks for is drawn, and each is answered dismissed. */
  locked(): boolean;
  rtl(): boolean;
  /**
   * Calls `then` once the frame has the focus, at once if it has it, and soon in any case. A first press in a View gives
   * its frame the focus too, and a browser that runs the frame apart says so a moment after the View has asked: a menu
   * open by then would lose the focus to the frame, and close as if the window had been left.
   */
  settled(then: () => void): void;
  open(spec: CtxOpenSpec): unknown;
  /** Closes the menu whose rows are `lines`, if it is the one open. */
  close(lines: CtxLine[]): void;
  /** Hears the rows of the menu open in the app, or null, each time that changes. */
  watch(heard: (lines: CtxLine[] | null) => void): void;
}

export interface Overlays {
  menu(lines: MenuLine[], anchor?: MenuAnchor): Promise<string | null>;
  confirm(opts: ConfirmOpts): Promise<boolean>;
  select(opts: SelectOpts): Promise<unknown>;
  /** Asks whether a web page may be opened; `go` runs in the member's own press. Answers whether it opened. */
  link(link: LinkAsk, go: (choice: LinkChoice) => boolean): Promise<boolean>;
  /** The web page asked about answered as dismissed: the hub offers them no more. */
  closeLink(): void;
  /** The host's own sheet for a prepared write (F3): never asked for by the frame. */
  mutation(c: MutationConfirm): MutationPrompt;
  /** What the frame itself asked for answered as dismissed (its document is replaced, the App lock came up); a write's sheet is not its. */
  closeAsks(): void;
  /** Whether a menu stands over the frame: a press there is then to close it, never the View's. */
  menuOver(): boolean;
  /** Everything open answered as dismissed (the View went away): a write's sheet as `away`, never Cancel. */
  close(): void;
  view(): JSX.Element;
}

export function makeOverlays(at?: MenuAt): Overlays {
  const [ask, setAsk] = createSignal<Ask | null>(null, { ownedWrite: true });
  const [picked, setPicked] = createSignal<string[]>([], { ownedWrite: true });
  const [mut, setMut] = createSignal<MutationState>({ armed: false, busy: false, checked: false }, { ownedWrite: true });
  // The menu open where it was pressed, and whether one is.
  let under: { lines: CtxLine[]; done: (v: string | null) => void; shown: boolean } | null = null;
  const [over, setOver] = createSignal(false, { ownedWrite: true });
  const endUnder = (v: string | null) => {
    const u = under;
    if (!u) return;
    under = null;
    setOver(false);
    at?.close(u.lines);
    u.done(v);
  };
  at?.watch((lines) => {
    const u = under;
    // Closed, or another menu in its place. A row chosen closes it first and says which right after: that comes first.
    // Not open yet (`settled`), only another menu ends it: the one before it closing does not.
    if (u && lines !== u.lines && (u.shown || lines)) setTimeout(() => under === u && endUnder(null));
  });
  /**
   * Closed by the member (`cancel`: Cancel; for a write confirmed on the sheet, and any other sheet, Close, Escape, a
   * press outside, a swipe and another sheet over it too), or left (`away`): taken down with the View, Back, or for a
   * write waiting on Inbox its Close, Escape, a press outside, a swipe or another sheet over it. Only Cancel lets an
   * Inbox write go.
   */
  const dismissAs = (why: "cancel" | "away") => {
    endUnder(null);
    const a = ask();
    setAsk(null);
    if (!a) return;
    if (a.kind === "menu") a.done(null);
    else if (a.kind === "confirm" || a.kind === "link") a.done(false);
    else if (a.kind === "mutation") a.press(why);
    else a.done(a.opts.multiple ? [] : null);
  };
  const dismiss = () => dismissAs("cancel");
  /** The open write waits on Inbox: leaving it keeps it. */
  const inboxOpen = () => mutationOf()?.c.gate === "inbox";
  /** The write's sheet closed by Close, Escape, a press outside or a swipe: kept when it waits on Inbox. */
  const closeMutation = () => (inboxOpen() ? dismissAs("away") : dismiss());
  const open = (a: Ask) => {
    // Another sheet over a write waiting on Inbox keeps the write; anything else open is answered dismissed.
    if (inboxOpen()) dismissAs("away");
    else dismiss();
    setPicked([]);
    setAsk(a);
  };
  const answer = (fn: (a: Ask) => void) => {
    const a = ask();
    if (!a) return;
    setAsk(null);
    fn(a);
  };
  const menuOf = () => (ask()?.kind === "menu" ? (ask() as Extract<Ask, { kind: "menu" }>) : null);
  const confirmOf = () => (ask()?.kind === "confirm" ? (ask() as Extract<Ask, { kind: "confirm" }>) : null);
  const selectOf = () => (ask()?.kind === "select" ? (ask() as Extract<Ask, { kind: "select" }>) : null);
  const linkOf = () => (ask()?.kind === "link" ? (ask() as Extract<Ask, { kind: "link" }>) : null);
  const mutationOf = () => (ask()?.kind === "mutation" ? (ask() as Extract<Ask, { kind: "mutation" }>) : null);
  /** Lines as groups, parted where a "-" was. */
  const groups = (lines: MenuLine[]) => {
    const out: HostMenuItem[][] = [[]];
    for (const l of lines) l === "-" ? out.push([]) : out[out.length - 1]!.push(l);
    return out;
  };
  const menuGroups = () => groups(menuOf()?.lines ?? []);

  /**
   * Holds the menu just opened inside the frame, before it is first painted: its size is known only once it is drawn.
   * One never drawn (its chunk did not come) is `never`'s: the frame is not left under a menu no one can see.
   */
  const hold = (lines: CtxLine[], frame: MenuFrame, anchor: MenuAnchor, never: () => void) => {
    const until = Date.now() + DRAWN_MOST_MS;
    const place = () => {
      if (under?.lines !== lines) return;
      const el = document.querySelector<HTMLElement>(".cxm-layer:not([data-u-leave]) > .cxm");
      if (!el) return void (Date.now() < until ? requestAnimationFrame(place) : never());
      // A View's hint may be long: it gives way before the action's own name (`.vw-cxm`, design/views.css).
      el.classList.add("vw-cxm");
      el.style.maxWidth = `${Math.min(MENU_WIDE, frame.seen.width - 2 * MENU_INSET)}px`;
      el.style.maxHeight = `${frame.seen.height - 2 * MENU_INSET}px`;
      const to = menuInFrame({ frame, anchor, width: el.offsetWidth, height: el.offsetHeight, rtl: at!.rtl() });
      el.style.left = `${to.left}px`;
      el.style.top = `${to.top}px`;
    };
    requestAnimationFrame(place);
  };
  /** Opens a menu where it was pressed; false where it is to be a sheet. */
  const openUnder = (lines: MenuLine[], anchor: MenuAnchor, done: (v: string | null) => void): boolean => {
    const frame = at?.frame();
    if (!at || !frame || frame.seen.width < FRAME_LEAST.width || frame.seen.height < FRAME_LEAST.height) return false;
    dismiss();
    const rows: CtxLine[] = lines.map((l) =>
      l === "-" ? l : { id: l.id, label: l.label, hint: l.hint, danger: l.danger, disabled: l.disabled, checked: l.checked, run: () => under?.lines === rows && endUnder(l.id) },
    );
    under = { lines: rows, done, shown: false };
    setOver(true);
    const rtl = at.rtl();
    const point = menuInFrame({ frame, anchor, width: 0, height: 0, rtl });
    at.settled(() => {
      // Dismissed while it waited: answered already.
      if (under?.lines !== rows) return;
      under.shown = true;
      // A View does not say whether a key opened it: the menu itself takes the focus, and Down goes to its first row.
      at.open({ label: t("views.change.choose"), lines: rows, x: point.left, y: point.top, keyboard: false });
      hold(rows, frame, anchor, () => {
        under = null;
        setOver(false);
        at.close(rows);
        open({ kind: "menu", lines, done });
      });
    });
    return true;
  };

  /** A write's sheet shows: the host's own, never the frame's to take down. */
  const writing = () => ask()?.kind === "mutation";
  /** The frame's own asks never draw over a write's sheet, nor over the App lock: each is answered dismissed. */
  const held = () => writing() || !!at?.locked();

  // The web page asked about whose actions answer a press by now.
  const [linkArmed, setLinkArmed] = createSignal<Ask | null>(null, { ownedWrite: true });
  const link = (asked: LinkAsk, go: (choice: LinkChoice) => boolean): Promise<boolean> =>
    held() || linkOf()
      ? Promise.resolve(false)
      : new Promise((done) => {
          const a: Ask = { kind: "link", link: asked, go, done };
          open(a);
          atRest(() => ask() === a && setLinkArmed(a));
        });
  const linkReady = () => !!linkOf() && linkArmed() === linkOf();
  const openLink = (choice: LinkChoice) => {
    const a = linkOf();
    if (!a || !linkReady()) return;
    // In the press itself, before the sheet goes: a browser opens a window for that press alone.
    const opened = a.go(choice);
    setAsk(null);
    a.done(opened);
  };
  /** An address in three: what stands before its host, the host, and the rest. */
  const linkParts = () => {
    const l = linkOf()?.link;
    if (!l) return ["", "", ""] as const;
    // After the scheme, whose own letters a short host may be (`https://s/`).
    const at = "https://".length;
    if (!l.url.startsWith(l.host, at)) return [l.url, "", ""] as const;
    return [l.url.slice(0, at), l.host, l.url.slice(at + l.host.length)] as const;
  };

  const mutation = (c: MutationConfirm): MutationPrompt => {
    let over = false;
    let wake: ((v: MutationChoice) => void) | null = null;
    let kept: MutationChoice | null = null;
    // How it ended: Cancel, or taken down with its View.
    let end: MutationChoice = "cancel";
    const press = (v: MutationChoice) => {
      if (over) return;
      if (v !== "approve") {
        over = true;
        end = v;
      }
      if (wake) {
        const w = wake;
        wake = null;
        w(v);
      } else kept = v;
    };
    const a: Ask = { kind: "mutation", c, press };
    open(a);
    setMut({ armed: false, busy: false, checked: false });
    const arm = setTimeout(() => ask() === a && setMut((m) => ({ ...m, armed: true })), ARM_MS);
    return {
      next: () =>
        new Promise((r) => {
          if (kept) {
            const k = kept;
            kept = over ? end : null;
            return r(k);
          }
          if (over) return r(end);
          wake = r;
        }),
      busy: (on) => void (ask() === a && setMut((m) => ({ ...m, busy: on }))),
      waiting: () => void (ask() === a && setMut((m) => ({ ...m, busy: false, checked: true }))),
      done: () => {
        over = true;
        clearTimeout(arm);
        if (ask() === a) setAsk(null);
        const w = wake;
        wake = null;
        w?.(end);
      },
    };
  };
  /** Confirm or Check again: only once armed, and never twice while a commit is out. */
  const approve = () => {
    const a = mutationOf();
    if (!a || !mut().armed || mut().busy) return;
    a.press("approve");
  };
  const fields = () => {
    const a = mutationOf();
    return a ? mutationFields(a.c.before, a.c.after) : [];
  };
  const summary = () => {
    const a = mutationOf();
    return a ? mutationSummary(a.c) : { heading: "", headingField: null, sub: [] };
  };
  // The strip over the card: only for a write that is more than a change of data, or one waiting on Inbox.
  const flag = () => {
    const a = mutationOf();
    if (!a) return null;
    const words = [...(a.c.effect !== "write" ? [effectWord(a.c.effect)] : []), ...(a.c.gate === "inbox" ? [mut().checked ? t("views.change.stillWaiting") : t("views.change.waitingInInbox")] : [])];
    if (!words.length) return null;
    const icon = a.c.effect === "destructive" || a.c.effect === "costly" ? "i-warn" : a.c.effect === "external" ? "i-out" : a.c.effect === "sensitive" ? "i-shield" : "i-clock";
    return { words: words.join(" \u00b7 "), icon, danger: a.c.effect === "destructive" };
  };
  const changed = () => fields().filter((f) => f.changed);
  // What did not change, less the field the heading already says.
  const context = () => fields().filter((f) => !f.changed && f.field !== summary().headingField);

  return {
    menu: (lines, anchor) => (held() ? Promise.resolve(null) : new Promise((done) => void ((anchor && openUnder(lines, anchor, done)) || open({ kind: "menu", lines, done })))),
    confirm: (opts) => (held() ? Promise.resolve(false) : new Promise((done) => open({ kind: "confirm", opts, done }))),
    select: (opts) => (held() ? Promise.resolve(opts.multiple ? [] : null) : new Promise((done) => open({ kind: "select", opts, done }))),
    link,
    closeLink: () => void (linkOf() && dismiss()),
    mutation,
    closeAsks: () => void (writing() || dismiss()),
    menuOver: over,
    close: () => dismissAs("away"),
    view: () => (
      <>
        <Sheet open={!!menuOf()} title={t("views.change.choose")} onClose={dismiss} class="vw-sheet vw-ov-menu">
          <div role="group" aria-label={t("views.change.choices")} data-grouped={menuGroups().length > 1 ? "" : undefined}>
            <For each={menuGroups()}>
              {(items, n) => (
                <ul class="u-list vw-ledger" style={n() ? { "margin-top": "8px", "padding-top": "8px", "border-top": "1px solid var(--u-rule)" } : undefined}>
                  <For each={items}>
                    {(it) => (
                      <li>
                        <button
                          type="button"
                          class={it.danger ? "vw-lrow vw-pick danger" : "vw-lrow vw-pick"}
                          disabled={it.disabled}
                          aria-pressed={it.checked === undefined ? undefined : it.checked ? "true" : "false"}
                          onClick={() => answer((a) => (a as Extract<Ask, { kind: "menu" }>).done(it.id))}
                        >
                          <span class="vw-lt">
                            <span class="vw-ln">{it.label}</span>
                          </span>
                          <Show when={it.hint || it.checked}>
                            <span class="vw-le">
                              <Show when={it.hint}>
                                <span class="vw-tag num">{it.hint}</span>
                              </Show>
                              <Show when={it.checked}>
                                <Ic i="i-check" class="u-ic" />
                              </Show>
                            </span>
                          </Show>
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              )}
            </For>
          </div>
        </Sheet>
        <Confirm
          open={!!confirmOf()}
          title={confirmOf()?.opts.title ?? ""}
          lead={confirmOf()?.opts.body ?? ""}
          ok={confirmOf()?.opts.confirm || t("views.change.ok")}
          danger={confirmOf()?.opts.danger}
          onOk={() => answer((a) => (a as Extract<Ask, { kind: "confirm" }>).done(true))}
          onCancel={dismiss}
        />
        <Sheet
          open={!!selectOf()}
          title={selectOf()?.opts.title ?? t("views.change.choose")}
          onClose={dismiss}
          class="vw-sheet vw-ov-select"
          foot={
            <Show when={selectOf()?.opts.multiple}>
              <Btn onClick={dismiss}>{t("views.cancel")}</Btn>
              <Btn kind="pri" onClick={() => answer((a) => (a as Extract<Ask, { kind: "select" }>).done(picked()))}>
                {t("views.change.done")}
              </Btn>
            </Show>
          }
        >
          <ul class="u-list vw-ledger" aria-label={t("views.change.options")}>
            <For each={selectOf()?.opts.options ?? []}>
              {(o) => (
                <li>
                  <Show
                    when={selectOf()?.opts.multiple}
                    fallback={
                      <button type="button" class="vw-lrow vw-pick" onClick={() => answer((a) => (a as Extract<Ask, { kind: "select" }>).done(o.id))}>
                        <span class="vw-lt">
                          <span class="vw-ln">{o.label}</span>
                        </span>
                      </button>
                    }
                  >
                    <label class="vw-lrow vw-pick">
                      <input type="checkbox" checked={picked().includes(o.id)} onChange={(e) => setPicked((p) => (e.currentTarget.checked ? [...p, o.id] : p.filter((x) => x !== o.id)))} />
                      <span class="vw-lt">
                        <span class="vw-ln">{o.label}</span>
                      </span>
                    </label>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Sheet>
        <Sheet
          open={!!linkOf()}
          title={t("views.link.openHost", { host: linkOf()?.link.host ?? "" })}
          onClose={dismiss}
          class="vw-sheet vw-ov-link"
          foot={
            <>
              <Btn onClick={dismiss}>{t("views.cancel")}</Btn>
              <Show when={linkOf()?.link.keep}>
                <Btn aria-disabled={linkReady() ? undefined : "true"} onClick={() => openLink("always")}>
                  {t("views.link.always")}
                </Btn>
              </Show>
              <Btn kind="pri" aria-disabled={linkReady() ? undefined : "true"} onClick={() => openLink("once")}>
                {t("views.link.open")}
              </Btn>
            </>
          }
        >
          <div class="vw-url" dir="ltr" translate="no" role="group" tabindex="0" aria-label={t("views.link.address")}>
            {linkParts()[0]}
            <b>{linkParts()[1]}</b>
            {linkParts()[2]}
          </div>
        </Sheet>
        <Sheet
          open={!!mutationOf()}
          title={mutationOf()?.c.gate === "inbox" ? t("views.change.approveInInbox") : t("views.change.confirmChange")}
          onClose={closeMutation}
          onAway={() => dismissAs("away")}
          class="vw-sheet vw-ov-mutation"
          foot={
            <>
              <Btn onClick={dismiss}>{t("views.cancel")}</Btn>
              <Btn
                kind={mutationOf()?.c.effect === "destructive" ? "danger" : "pri"}
                aria-disabled={!mut().armed || mut().busy ? "true" : undefined}
                aria-busy={mut().busy ? "true" : undefined}
                onClick={approve}
              >
                {mutationOf()?.c.gate === "inbox" ? t("views.change.checkAgain") : t("views.change.confirm")}
              </Btn>
            </>
          }
        >
          <div class="vw-mcard">
            <Show when={flag()}>
              {(f) => (
                <div class="vw-mflag" role="status" data-danger={f().danger ? "" : undefined}>
                  <Ic i={f().icon} class="u-ic" />
                  <span>{f().words}</span>
                </div>
              )}
            </Show>
            <div class="vw-mhead">
              <div class="vw-mtitle">{summary().heading}</div>
              <Show when={summary().sub.length}>
                <div class="vw-msub">{summary().sub.join(" \u00b7 ")}</div>
              </Show>
            </div>
            <Show when={changed().length}>
              <ul class="u-list vw-mdiff" aria-label={t("views.change.changes")}>
                <For each={changed()}>
                  {(f) => (
                    <li class="vw-mrow">
                      <span class="vw-mk">{humanLabel(f.field)}</span>
                      <span class="vw-mv">
                        <Show when={f.before !== null}>
                          <del class="vw-mold">{f.before || t("views.change.empty")}</del>
                          <Ic i="i-go" class="ic s vw-marr" />
                        </Show>
                        <ins class="vw-mnew">{f.after || t("views.change.empty")}</ins>
                      </span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
            <Show when={context().length}>
              <ul class="u-list vw-mctx" aria-label={t("views.change.alsoOnThisItem")}>
                <For each={context()}>
                  {(f) => (
                    <li class="vw-mrow">
                      <span class="vw-mk">{humanLabel(f.field)}</span>
                      <span class="vw-mv">{f.after || t("views.change.empty")}</span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </div>
        </Sheet>
      </>
    ),
  };
}
