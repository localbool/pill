// An agent's picture: its Pill Pal, the 3D bot keyed by its role, handle and hue, wearing its
// harness's mark when the harness is known. Always the whole bot, feet to hat, in a portrait box it
// fills, with no tile behind it (pillPal/cut.ts): `size` is its height. From 56px up (or when asked) it
// is the live stage (pillPal/Stage.tsx): the bot breathes, blinks, looks at the cursor and plays its
// clips. Below that, a still picture in the small cut: the box shows the brand capsule in the agent's
// hue at once, and the bot replaces it, in the same box, once its picture is drawn. Under 28px the
// capsule is all there is. The renderer (three and the Pill Pal
// engine) loads on the first avatar that shows, in a chunk of its own, and draws every avatar on the
// page with one shared WebGL context. Without WebGL the capsule stays.

import { crafted } from "../craft/which";
import { Pg } from "../ui";
import { Show, createEffect, createMemo, createSignal, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { PalStage } from "./pillPal/Stage";
import type { PalClip } from "./pillPal/Stage";
import { cutFor, widthFor } from "./pillPal/cut";
import { palTraits } from "./pillPal/traits";
import type { Facing } from "./pillPal/cut";
import type { Twin } from "./pillPal/snap";

export interface RoleBotAvatarProps {
  /** The role's slug, as the handle starts (`workhorse`). */
  role: string;
  /** The agent's hue, 0 to 9; none for a member or the hub. */
  hue?: number | null;
  /** The agent's handle: the picture is named for it. Without one it is decoration. */
  handle?: string;
  /** The pal's height, in pixels: its width follows. */
  size?: number;
  /** The harness the agent runs on, when known (`claude-code`, `codex`, `antigravity`): its mark floats over the bot. */
  harness?: string | null;
  /** Overrides the (role, handle, hue) hash: the same seed, the same bot. */
  seed?: string | null;
  /** The agent is running a turn: its halo glows brighter. */
  glow?: boolean;
  /** The live 3D stage at any size from 28px (from 56px it is live anyway). */
  live?: boolean;
  /** A cached still even from 56px (a long list's rest, until hovered): wins over `live`. */
  still?: boolean;
  /** Hover tracks the pointer, drag spins the bot round. */
  interactive?: boolean;
  /** Plays the spawn clip once, on mount or when it turns true, then idle. */
  spawn?: boolean;
  /** What the agent is doing (one of the eight clips); wins over `spawn`. */
  clip?: PalClip;
  /** Its accessible name, when not the handle. */
  label?: string;
  /** Which way it turns (front by default). */
  facing?: Facing;
  /** Stands on a 2D UI edge (the Desk, an ask, a plinth card): a tight contact shadow. Off for a pal standing in the open. */
  edge?: boolean;
  class?: string;
}

/** Smallest side drawn live by default. */
export const LIVE_FROM = 56;

/** An agent beside its words, with no character: the mark of what it runs on, in the text's own colour. */
function Mark(props: { harness?: string | null; size: number; class?: string }): JSX.Element {
  return (
    <span class={["ab-av", "cft-mark", props.class].filter(Boolean).join(" ")} aria-hidden="true">
      <Pg harness={props.harness} />
    </span>
  );
}

export function RoleBotAvatar(props: RoleBotAvatarProps): JSX.Element {
  const size = () => props.size ?? 48;
  return (
    <Show when={!crafted()} fallback={<Show when={size() < LIVE_FROM && props.harness}><Mark harness={props.harness} size={size()} class={props.class} /></Show>}>
    <Show when={!props.still && (props.live || size() >= LIVE_FROM)} fallback={<StaticAvatar role={props.role} hue={props.hue} handle={props.handle} size={props.size} harness={props.harness} seed={props.seed} glow={props.glow} label={props.label} facing={props.facing} edge={props.edge} class={props.class} />}>
      <PalStage
        role={props.role}
        handle={props.handle ?? null}
        hue={props.hue ?? null}
        seed={props.seed ?? null}
        harness={props.harness ?? null}
        size={size()}
        glow={props.glow}
        interactive={props.interactive}
        clip={props.clip ?? (props.spawn ? "spawn" : "idle")}
        label={props.label ?? props.handle}
        facing={props.facing}
        edge={props.edge}
        class={["ab-av", props.class].filter(Boolean).join(" ")}
      />
    </Show>
    </Show>
  );
}

/** A handle's colour, as CSS: its hue, or the quiet text colour for a member or the hub. */
export const hueColor = (hue?: number | null): string => (hue === null || hue === undefined ? "var(--text-2)" : `var(--u${hue % 10})`);

type Snap = typeof import("./pillPal/snap");
let snap: Promise<Snap | null> | null = null;
// For the tests only: where each avatar has got to.
const trace = (what: string): void => {
  const g = globalThis as { __PILL_TEST__?: boolean; __pillPalTrace?: string[] };
  if (g.__PILL_TEST__) (g.__pillPalTrace ??= []).push(what);
};
const loadSnap = (): Promise<Snap | null> =>
  (snap ??= import("./pillPal/snap").then(
    (m) => (trace("loaded"), m),
    (e: unknown) => (trace(`not loaded: ${String(e).slice(0, 200)}`), (snap = null), null),
  ));

/** Resolves once the picture is decoded (or failed: the <img> says so itself). */
const decoded = (u: string): Promise<void> =>
  new Promise((done) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = img.onerror = () => done();
    img.src = u;
    if (typeof img.decode === "function") img.decode().then(() => done(), () => {});
  });

/** How long a mounted avatar is given to be placed (a popover laid out a few frames late) before it is looked at again. */
const SETTLE_MS = 1000;

const themeNow = (): "dark" | "light" => (document.documentElement.dataset.mode === "paper" ? "light" : "dark");

type StillProps = { role: string; hue?: number | null; handle?: string; size?: number; harness?: string | null; seed?: string | null; glow?: boolean; label?: string; class?: string; facing?: Facing; yaw?: number; edge?: boolean };
export function StaticAvatar(props: StillProps): JSX.Element {
  return (
    <Show when={!crafted()} fallback={<Mark harness={props.harness} size={props.size ?? 48} class={props.class} />}>
      <StillPal {...props} />
    </Show>
  );
}
/** The still picture (and the live stage's fallback): drawn once per look, cached, one at a time. */
function StillPal(props: { role: string; hue?: number | null; handle?: string; size?: number; harness?: string | null; seed?: string | null; glow?: boolean; label?: string; class?: string; facing?: Facing; yaw?: number; edge?: boolean }): JSX.Element {
  const size = () => props.size ?? 48;
  // The halo shows only for a harness the bot can wear (as the stage and the stills cache read it).
  const worn = createMemo(() => !!palTraits({ role: props.role, handle: props.handle ?? null, hue: props.hue ?? null, harness: props.harness ?? null, seed: props.seed ?? null }).harness);
  const cut = () => cutFor(size(), worn());
  const width = () => widthFor(size(), worn());
  const bright = () => !!props.glow;
  const name = () => props.label || props.handle || undefined;
  const [seen, setSeen] = createSignal(false, { ownedWrite: true });
  const [url, setUrl] = createSignal<string | null>(null, { ownedWrite: true });
  const [shown, setShown] = createSignal(false, { ownedWrite: true });
  // Followed as it changes, as the live stage does: a still may outlive a change of theme (on screen, or in a thread kept out of sight).
  const [theme, setTheme] = createSignal(themeNow(), { ownedWrite: true });
  let box: HTMLSpanElement | undefined;

  onSettled(() => {
    if (typeof MutationObserver === "undefined") return;
    const mo = new MutationObserver(() => setTheme(themeNow()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-mode"] });
    return () => mo.disconnect();
  });

  onSettled(() => {
    trace(box ? "settled" : "settled without a box");
    if (!box || typeof IntersectionObserver === "undefined") {
      setSeen(true);
      return;
    }
    const el = box;
    let done = false;
    const see = () => {
      if (done) return;
      done = true;
      trace("seen");
      setSeen(true);
      io.disconnect();
      ro?.disconnect();
    };
    // Off screen (a long list): drawn as it nears the screen, as the observer sees it. On screen (a card, a
    // popover placed a few frames after it mounts, which an observer can miss): measured once it has had a
    // frame to be placed, and once more when it has settled, never each frame (a read of where it is lays
    // the page out, every frame, for every avatar mounted).
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && see(), { rootMargin: "200px" });
    io.observe(el);
    const look = () => {
      if (done || !el.isConnected) return;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.bottom > -200 && r.top < innerHeight + 200 && r.right > -200 && r.left < innerWidth + 200) see();
    };
    // Mounted before the popover it is in is shown (the composer's @ list on a phone): its box is 0 wide at the frame
    // and the settle, and WebKit may not tell the observer of a top-layer popover that opens over it, so it stayed the
    // capsule (UX-29). Its box getting a size is what shows it: looked at again then, once per change of size.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => look());
    ro?.observe(el);
    const frame = requestAnimationFrame(look);
    const later = setTimeout(look, SETTLE_MS);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(later);
      io.disconnect();
      ro?.disconnect();
    };
  });

  // What the picture is drawn from, as one string: a fresh thread row (a new title, a counter) that leaves
  // these alone compares equal, so the picture is not asked for again.
  const want = createMemo(() =>
    seen() && !cut().capsule ? JSON.stringify([props.role, props.handle ?? null, props.hue ?? null, props.harness ?? null, props.seed ?? null, bright(), size(), theme(), props.facing ?? null, props.yaw ?? null, !!props.edge]) : "",
  );
  // The picture on screen holds its cache entry until another has replaced it (or the avatar goes), so
  // the cache can never revoke a picture still showing.
  let mod: Snap | null = null;
  let held: string | null = null;
  const hold = (key: string | null): void => {
    const prev = held;
    held = key;
    if (prev && mod) mod.release(prev);
  };
  // Its pictures with the other glow it had drawn ahead (`prefetch`): given back with the avatar, and let go if their draw
  // has not started and no other avatar still wants them.
  const twins = new Set<Twin>();
  onCleanup(() => {
    hold(null);
    for (const t of twins) mod?.cancelPrefetch(t);
    twins.clear();
  });

  createEffect(want, (w) => {
    trace(w ? "wanted" : "not yet");
    if (!w) return;
    const [role, handle, hue, harness, seed, live, side, tone, facing, yaw, edge] = JSON.parse(w) as [string, string | null, number | null, string | null, string | null, boolean, number, "dark" | "light", Facing | null, number | null, boolean];
    let gone = false;
    let pending: string | null = null;
    void loadSnap().then((m) => {
      if (gone || !m) return;
      mod = m;
      const req = { role, handle, hue, harness, seed, live, size: side, dpr: globalThis.devicePixelRatio || 1, theme: tone, facing: facing ?? undefined, yaw: yaw ?? undefined, edge };
      const got = m.acquire(req);
      pending = got.key;
      void got.url.then(async (u) => {
        trace(u ? "drawn" : "not drawn");
        if (gone) return;
        if (!u) {
          // Not drawn: the cache dropped the failed entry itself, so it is drawn again when next asked.
          // Releasing it here could take a hold off a fresh entry another avatar acquired since.
          pending = null;
          setShown(false);
          setUrl(null);
          hold(null);
          return;
        }
        // The same picture already on screen (or loading): nothing changes but who holds it.
        if (u !== url()) {
          // The old bot stays until the new one is decoded: no blink back to the capsule.
          await decoded(u);
          if (gone) return;
          setUrl(u);
        }
        const key = pending;
        pending = null;
        hold(key);
        // Its picture with the other glow, drawn ahead while the renderer is up: a turn that starts (or ends) shows it
        // at once, with no renderer made again for it (snap.ts `prefetch`). Only where the glow is bound to a turn (the
        // Desk's pal, an agent's card): an avatar whose glow never changes is never drawn twice.
        if (props.glow === undefined) return;
        const twin = m.prefetch({ ...req, live: !live });
        if (twin) twins.add(twin);
      });
    });
    return () => {
      gone = true;
      if (mod && pending) mod.release(pending);
      pending = null;
    };
  });

  return (
    <span
      ref={(el) => (box = el)}
      class={["ab-av", ...(props.class ?? "").split(" ").filter((c) => c && c !== "ab-av")].join(" ")}
      data-role={props.role}
      data-pal={url() ? (shown() ? "3d" : "loading") : "capsule"}
      data-win={cut().capsule ? undefined : cut().win}
      data-cut={cut().capsule ? "capsule" : cut().small ? "small" : "full"}
      style={{ width: `${width()}px`, height: `${size()}px`, "--c": hueColor(props.hue) }}
      role={name() ? "img" : undefined}
      aria-label={name()}
      title={name()}
      aria-hidden={name() ? undefined : "true"}
    >
      <svg class={{ "ab-cap": true, off: shown() }} viewBox="0 0 48 48" width={width()} height={width()} aria-hidden="true">
        <g transform="rotate(-12 24 24)">
          <rect x="9" y="17" width="30" height="14" rx="7" fill="none" stroke="currentColor" stroke-width="1.35" vector-effect="non-scaling-stroke" />
          <path d="M24 17h-8a7 7 0 0 0 0 14h8z" fill="var(--c)" />
        </g>
      </svg>
      <Show when={url()} keyed>
        {(u) => <img class={{ "ab-pal": true, on: shown() }} src={u} alt="" width={width()} height={size()} decoding="async" draggable="false" onLoad={() => u === url() && setShown(true)} onError={() => u === url() && (setShown(false), setUrl(null), hold(null))} />}
      </Show>
    </span>
  );
}
