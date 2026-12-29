// What an ask brings, drawn where it is read (B66). In full (the ask's own screen, `Ledger.tsx`): one row each, a picture drawn
// in place, a recording or a clip with its player under its name, a PDF or any other file as its name that opens it, a
// page that opens beside the ask, a web address that opens in the browser. On the card (`AskCard.tsx`): a strip, the
// pictures as small pictures and everything else by its name, so they show in Needs you without reading it all. Each
// opens full size in the Deliverable Overlay, over the ask, its notes going with the ask's answer; a PDF opens at once,
// read a part at a time, never downloaded whole first. Read from where it is (`askMedia.ts`), never the web; what is
// read is bounded, and shared by the card and the ask's own screen.

import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Ic, cap, str } from "../ui";
import { reviewShown, reviewsOpened } from "../review/Review";
import type { Sink } from "../review/Review";
import { extOf, kindOf, nameOf, openKeptFile, openThreadFile, safeMediaType, showFile } from "../files/threadFile";
import { blobOfDataUrl, overlayShown, overlaysOpened, type OverlayNav } from "../deliverables/overlayStore";
import { loadPicture } from "../pictures";
import { announce } from "../shell/Announcer";
import { usePageText } from "./pageCache";
import { askMediaBytes, mimeOf, useAskMedia } from "./askMedia";
import { openAskPage } from "./askPage";
import { createNativeVideo } from "../media/nativeVideo";
import { decideLowBandwidth } from "../lowBandwidth";
import { attachmentKeys, attachmentName, attachmentNoteName, iconOf, kindWord, needsNoThread, shownAs } from "./attachmentKind";
import type { MediaKind, Shown } from "./attachmentKind";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";
import { joinFacts, labelled } from "../i18n/join";

/**
 * The most bytes a picture it brings is read for, on its card and in full alike (so the two share one read): a phone
 * holds several cards at once. A larger one is named, and opens full size.
 */
const PICTURE_MOST = 12 << 20;
/** How many things a card's strip shows before the rest is counted. */
const STRIP_MOST = 6;

/** What a picture the ask brings is called in its notes: its file's name, never a hash or an attachment's id. */
export function pictureTitle(at: string): string {
  const name = at.split("/").pop() ?? "";
  return /^(sha256:|pill-att:|att_)/i.test(at) || /^[0-9a-f]{32,}$/i.test(name) || !name ? t("asks.picture") : name;
}

type Media = Extract<Shown, { as: "media" }>;
type Opens = { item: Row; thread: string | null; to: Sink | string | null; shown: Media; name: string; code: boolean; nav?: () => OverlayNav | null };

const asMedia = (s: Shown, m: MediaKind): Media | null => (s.as === "media" && s.media === m ? s : null);

/**
 * Its name in the code face only when it is a file's own name, untitled: a title its asker gave, a page's title or words
 * are read as names, in the name type.
 */
const bareName = (item: Row) => !str(item.title).trim();

/** A row's leading mark: its kind's glyph on a small tile. */
const Mark = (props: { i: string }) => (
  <span class="lge-ic" aria-hidden="true">
    <Ic i={props.i} class="ic s" />
  </span>
);

/** What a file whose name has no ending is opened as, by the type its asker gave. */
const saidOf = (type: string | undefined) => {
  const said = type ? safeMediaType(type) : null;
  return said ? { as: said } : {};
};

const ATT_SRC = /^pill-att:\/\/(att_[0-9A-Za-z]+)\/?$/;

/**
 * Where notes on one thing the ask brings go: with the ask's answer, named as its list names it (`Picture #39`), so the
 * asker knows which one a note is on; `n` its place among all `of` the ask brings, counted from 1. Anywhere else, as
 * `to` says.
 */
export function notesToOne(to: Sink | string | null, item: Row, n?: number, of?: number): Sink | string | null {
  if (!to || typeof to !== "object" || to.kind !== "ask" || !n || !of) return to;
  return { ...to, noteAs: attachmentNoteName(item, n, of) };
}

/** The things an ask brings that open over it, in its own order: each is opened with the way to the others. */
export interface AttachedWalk {
  /** The way along from the `n`th; null where it is the only one. */
  nav: (n: number) => OverlayNav | null;
  /** The `n`th opens over the ask, by `open`; the function returned takes it out. */
  join: (n: number, open: () => void) => () => void;
}

export function attachedWalk(): AttachedWalk {
  const rows = new Map<number, () => void>();
  return {
    nav: (n) => {
      const order = [...rows.keys()].sort((a, b) => a - b);
      const at = order.indexOf(n);
      return at < 0 || order.length < 2 ? null : { at, of: order.length, go: (i) => rows.get(order[i]!)?.() };
    },
    join: (n, open) => {
      rows.set(n, open);
      return () => void (rows.get(n) === open && rows.delete(n));
    },
  };
}

/** Puts a row in its walk while it opens over the ask (`opens`); a web link, a page or words never do. */
function useWalk(at: { walk?: AttachedWalk; n?: number }, opens: () => boolean, open: () => void): () => OverlayNav | null {
  createEffect(
    () => (at.walk && at.n && opens() ? ([at.walk, at.n] as const) : null),
    (on) => (on ? on[0].join(on[1], open) : undefined),
  );
  return () => (at.walk && at.n ? at.walk.nav(at.n) : null);
}

/**
 * Whether a file it names opens over the ask, never in Files or beside its thread: any, while notes go with the ask's
 * answer; else a picture, a PDF, a recording or a clip, by its name (`threadFile.ts`).
 */
const opensOver = (to: Sink | string | null, name: string, type?: string): boolean =>
  (!!to && typeof to === "object" && to.kind === "ask") || (!extOf(name) && !!type && !!safeMediaType(type)) || !["text", "html", "binary"].includes(kindOf(name));

/** How many files and Reviews have been opened so far: a press that waits opens only if none was since. */
const openedCount = (): number => overlaysOpened() + reviewsOpened();

/**
 * Opens what the ask brings full size, in the Deliverable Overlay over the ask: at once, never read whole first (the
 * surface reads it, a PDF by range, a recording from its address). A file where its thread runs is opened there
 * (`node`), named by its path, its notes going where `to` says; an attachment the hub keeps by its own address
 * (`artifact`); a picture the hub keeps by its hash, from the bytes that show it already (`data:`).
 */
function expand(o: Opens, url: string | null): void {
  const { shown, thread, to, name } = o;
  const nav = o.nav?.();
  const at = str(o.item.at);
  // A picture already drawn here opens from the bytes that draw it: at once, never read again. Its notes are on its
  // path (or its address), as they always were.
  const read = shown.media === "image" ? askMediaBytes(url) : null;
  // Typed as it was read and drawn (a file whose name has no ending, as its asker said).
  const drawn = read && !read.type ? new Blob([read], { type: mimeOf(shown.path ?? shown.src, "image", shown.type) }) : read;
  if (drawn) return showFile({ kind: "local", blob: drawn, name: shown.path ? nameOf(shown.path) : name }, to, shown.path ?? (at || shown.src), { title: name, nav });
  // A file where its thread runs: as a reply's file link opens it (a phone's photo by its preview where the browser
  // draws no HEIC), at once, called by its title; a file whose name has no ending that says, by what its asker said.
  if (shown.path && thread) return void openThreadFile(thread, shown.path, to, { ...saidOf(shown.type), title: name, nav });
  const att = ATT_SRC.exec(shown.src.trim());
  if (att) return showFile({ kind: "artifact", attachment: att[1]!, name, thread }, to, at || shown.src, { title: name, nav });
  // A picture the hub keeps (`sha256:`), shown from its own `data:` address: its bytes are already here, or read now
  // when it was pressed before they came (the shared picture cache answers once).
  const open = (u: string | null) => {
    const blob = u ? blobOfDataUrl(u) : null;
    if (blob) showFile({ kind: "local", blob, name }, to, at || shown.src, { title: name, nav });
  };
  if (url) return open(url);
  if (/^sha256:[0-9a-f]{64}$/i.test(shown.src.trim())) void loadPicture(shown.src.trim()).then(open, () => undefined);
}

/**
 * A thing the ask brings. Notes on it go where `to` says: with its answer while the ask is open (the ask), whatever
 * thread raised it; once nothing is left to answer, on its thread's draft where that thread takes messages, else
 * nowhere (a helper's or a task thread's only shows it). A file where its thread runs (a path, relative or absolute, or
 * `file://`) opens there, as a reply's file link does (`files/threadFile.ts`), its notes going to the same place. A
 * reference that is neither an address nor a file is its words, never drawn as a link.
 */
export function Evidence(props: { item: Row; thread: string | null; onPage: (page: string) => void; to: Sink | string | null; n?: number; of?: number; walk?: AttachedWalk }): JSX.Element {
  const shown = createMemo(() => shownAs(props.item));
  // Its notes name it by its place among all the ask brings (`notesToOne`).
  const to = () => notesToOne(props.to, props.item, props.n, props.of);
  const askTo = () => {
    const t = to();
    return typeof t === "object" ? t : null;
  };
  const kind = () => str(props.item.kind);
  const at = () => str(props.item.at);
  const note = () => str(props.item.note);
  const name = () => attachmentName(props.item, shown());
  // Read through the thread it came from: with none, a file is named, not opened.
  const open = (f: Extract<Shown, { as: "file" }>) => void openThreadFile(props.thread!, f.path, to(), { ...saidOf(f.type), ...(str(props.item.title) ? { title: str(props.item.title) } : {}), nav: nav() });
  const openKept = (k: Extract<Shown, { as: "kept" }>) => void openKeptFile(props.thread, k.id, name(), typeof to() === "string", askTo(), nav());
  // A picture, a recording or a clip joins the walk by its own row, which knows what it has read of it.
  const nav = useWalk(
    props,
    () => {
      const s = shown();
      return s.as === "kept" ? opensOver(to(), name()) : s.as === "file" && !!props.thread && opensOver(to(), s.path, s.type);
    },
    () => {
      const s = shown();
      if (s.as === "kept") openKept(s);
      else if (s.as === "file") open(s);
    },
  );
  const opens = (m: Media): Opens => ({ item: props.item, thread: props.thread, to: to(), shown: m, name: name(), code: bareName(props.item) && !!m.path, nav });
  const words = () => (kind() === "picture" ? pictureTitle(at()) : str(props.item.title) || at());
  const aside = () => (kind() === "picture" ? t("asks.aPicture") : note() || (kind() === "file" ? kindWord(shown()) : ""));
  return (
    <Switch
      fallback={
        <li class="lge-item">
          <Mark i={kind() === "picture" || kind() === "file" ? "i-clip" : "i-link"} />
          <span class="lge-t">{words()}</span>
          <Show when={aside()}>
            <span class="q">{aside()}</span>
          </Show>
        </li>
      }
    >
      <Match when={shown().as === "page" ? (shown() as Extract<Shown, { as: "page" }>).page : null}>{(page) => <PageEvidence page={page()} note={note()} onPage={props.onPage} />}</Match>
      <Match when={shown().as === "web"}>
        <li class="lge-item">
          <Mark i="i-link" />
          <a class="ln lge-open lge-t" href={at().trim()} target="_blank" rel="noreferrer">
            {str(props.item.title) || at()}
          </a>
          <Show when={note()}>
            <span class="q">{note()}</span>
          </Show>
        </li>
      </Match>
      <Match when={props.thread || needsNoThread(shown()) ? asMedia(shown(), "image") : null}>{(m) => <PictureEvidence o={opens(m())} walk={props.walk} n={props.n} note={note()} legacy={kind() === "picture"} />}</Match>
      <Match when={props.thread ? (asMedia(shown(), "video") ?? asMedia(shown(), "audio")) : null}>{(m) => <PlayedEvidence o={opens(m())} walk={props.walk} n={props.n} note={note()} />}</Match>
      <Match when={props.thread && shown().as === "file" ? (shown() as Extract<Shown, { as: "file" }>) : null}>
        {(f) => (
          <li class="lge-item">
            <Mark i={iconOf(f(), kind())} />
            <button type="button" class={`ln lge-open lge-t${bareName(props.item) ? " lge-code" : ""}`} title={f().path} onClick={() => open(f())}>
              {str(props.item.title) || nameOf(f().path)}
            </button>
            <Show when={aside()}>
              <span class="q">{aside()}</span>
            </Show>
          </li>
        )}
      </Match>
      <Match when={shown().as === "kept" ? (shown() as Extract<Shown, { as: "kept" }>) : null}>
        {(k) => (
          <li class="lge-item">
            <Mark i="i-clip" />
            <button type="button" class="ln lge-open lge-t" onClick={() => openKept(k())}>
              {name()}
            </button>
            <Show when={note()}>
              <span class="q">{note()}</span>
            </Show>
          </li>
        )}
      </Match>
    </Switch>
  );
}

function PageEvidence(props: { page: string; note: string; onPage: (page: string) => void }): JSX.Element {
  const got = usePageText(() => props.page).read;
  const page = () => got()?.page;
  const versions = () => ((page()?.versions as Row[] | undefined) ?? []).length;
  const aside = () => props.note || joinFacts([cap(str(page()?.kind)), versions() > 1 ? t("asks.version", { n: String(versions()) }) : ""].filter(Boolean));
  return (
    <li class="lge-item">
      <Mark i="i-doc" />
      <button type="button" class="ln lge-open lge-t" onClick={() => props.onPage(props.page)}>
        {str(page()?.title) || t("asks.deliverable")}
      </button>
      <Show when={aside()}>
        <span class="q num">{aside()}</span>
      </Show>
    </li>
  );
}

/**
 * A picture, drawn in place once read, whole and as wide as its row lets it be, its name under it: the picture is a
 * button, opening it full size. Until then, the shape it takes; if it cannot be read, or read but not drawn, its name
 * (a button that opens it where it is) and why.
 */
function PictureEvidence(props: { o: Opens; note: string; legacy: boolean; walk?: AttachedWalk; n?: number }): JSX.Element {
  // In low-bandwidth mode it is a row, as a file is: its name opens it, and nothing is read until then. Decided once.
  const spares = decideLowBandwidth();
  useWalk(props, () => spares() === true, () => expand(props.o, null));
  return (
    <Show when={spares()} fallback={<PictureDrawn o={props.o} note={props.note} legacy={props.legacy} walk={props.walk} n={props.n} waits={spares() === null} keep={spares.keep} />}>
      <li class="lge-item">
        <Mark i="i-img" />
        <button type="button" class={`ln lge-open lge-t${props.o.code ? " lge-code" : ""}`} title={props.o.shown.path ?? undefined} onClick={() => expand(props.o, null)}>
          {props.o.name}
        </button>
        <span class="q">{props.note || kindWord(props.o.shown)}</span>
      </li>
    </Show>
  );
}

/** `waits`: whether it may be read is not known yet, so it is not. `keep`: told once it is drawn or asked for, so it stays. */
function PictureDrawn(props: { o: Opens; note: string; legacy: boolean; walk?: AttachedWalk; n?: number; waits: boolean; keep: () => void }): JSX.Element {
  const { url, why } = useAskMedia(
    () => props.o.thread,
    () => (props.waits ? null : props.o.shown.src),
    () => "image",
    () => PICTURE_MOST,
    () => props.o.shown.type ?? null,
  );
  // Read, but this browser draws no picture of it: asked again of each picture read (another src, or read again).
  const [broken, setBroken] = createSignal(false, { ownedWrite: true });
  createEffect(url, () => void setBroken(false));
  createEffect(url, (u) => void (u && props.keep()));
  const path = () => props.o.shown.path;
  const fault = () => why() || (broken() ? t("asks.noPreview") : "");
  /** It opens full size: drawn or to be, or where it is. */
  useWalk(props, () => !fault() || !!path() || ATT_SRC.test(props.o.shown.src.trim()), () => expand(props.o, fault() ? null : url()));
  // Pressed while it is still read: opened full size once it is, never a press lost. One that cannot be read lets the
  // press go, its name and why shown in its place (and said); so does any file or Review opened after the press, which
  // it never replaces. A file where its thread runs, or one the hub keeps by its own address, opens at once (the
  // overlay reads it).
  const [wanted, setWanted] = createSignal(false, { ownedWrite: true });
  // A press that waited and could not be read: its row says why, never only "A picture".
  const [failedPending, setFailedPending] = createSignal(false, { ownedWrite: true });
  // As set, not as flushed: a second press before the first is drawn is not said again.
  let waiting = false;
  const want = (on: boolean) => {
    waiting = on;
    setWanted(on);
    if (on) props.keep();
  };
  let pressedAt = 0;
  const press = () => {
    const u = url();
    if (u || path() || ATT_SRC.test(props.o.shown.src.trim())) return expand(props.o, u);
    pressedAt = openedCount();
    // Said from the page's one live region (`Announcer`), never from inside the busy row, where it goes unheard.
    if (!waiting) announce(t("asks.opening"));
    want(true);
  };
  // The overlay and Review it reads are what let another file or page opened meanwhile end the wait at once, never left
  // saying it opens; either closed with nothing new opened keeps the press.
  createEffect(
    () => (wanted() ? { u: url(), f: fault(), ov: overlayShown(), rv: reviewShown() } : null),
    (w) => {
      if (!w) return;
      if (openedCount() !== pressedAt) return want(false);
      if (!w.u && !w.f) return;
      want(false);
      if (w.u && !w.f) return expand(props.o, w.u);
      setFailedPending(true);
      announce(labelled(props.o.name, w.f));
    },
  );
  // The picture's button goes when it cannot be read: focus on it (or a waiting press whose focus fell to the page)
  // moves to what takes its place, its name if that opens it, else its row, never left on the page's body. Read again
  // (a line opening again clears why), the picture's button comes back and takes the focus its stand-in held.
  let row: HTMLLIElement | undefined;
  let picFocused = false;
  // The stand-in name's focus, kept as the picture's is: a blur as it is taken off the page is not the member moving on.
  let openFocused = false;
  // Whether the row showed why it cannot be read when last seen: the picture takes focus back only as it returns.
  let wasFault = false;
  // Whether a blur on `el` is a window or app switch's (Cmd/Alt+Tab, an iPad's app switcher): the page's focus still on
  // it. Then `left` waits for the page's return and runs only if the focus moved on meanwhile, as a browser says no blur
  // for a focus moved while the page is away (a sheet, a `.focus()`, `el` made inert or hidden). One wait for each
  // `left`, the latest; all let go with the row.
  const waits = new Map<() => void, () => void>();
  const unwait = (left: () => void) => {
    const w = waits.get(left);
    if (w) window.removeEventListener("focus", w);
    waits.delete(left);
  };
  onCleanup(() => [...waits.keys()].forEach(unwait));
  const switchedAway = (el: Element, left: () => void): boolean => {
    if (document.activeElement !== el) return false;
    unwait(left);
    const back = () => {
      waits.delete(left);
      if (document.activeElement !== el) left();
    };
    waits.set(left, back);
    window.addEventListener("focus", back, { once: true });
    return true;
  };
  const picLeft = () => (picFocused = false);
  const openLeft = () => (openFocused = false);
  // The bare row is focusable only while it holds the focus: never a click's target, nor in Tab's order, once left.
  const letRowGo = () => row?.removeAttribute("tabindex");
  // Focus moved here while the page is away (a sheet, an app switch): the browser says no `focus` for it, nor a blur as
  // it moves on, so whether `el` holds it is read from the page, and `left` waits for the page's return. Whether it does.
  const moveTo = (el: HTMLElement, left: () => void): boolean => {
    el.focus({ preventScroll: true });
    if (document.activeElement !== el) return false;
    if (!document.hasFocus()) switchedAway(el, left);
    return true;
  };
  // Its blur, once it took the focus: a window or app switch (Cmd/Alt+Tab, an iPad's app switcher) blurs it still the
  // page's focus, so it keeps its tabindex (and holds the focus on return), waiting for the blur that leaves it, or for
  // the page's return with the focus moved on meanwhile (a sheet, a `.focus()`, the row made inert), which says no blur.
  const rowLeft = () => {
    if (row && switchedAway(row, letRowGo)) return void row.addEventListener("blur", rowLeft, { once: true });
    letRowGo();
  };
  // Whether a press waited is read with the fault, before the wait is let go.
  createEffect(
    () => (fault() ? { waited: wanted() } : null),
    (gone) => {
      const was = wasFault;
      wasFault = !!gone;
      if (!row) return;
      if (!gone) {
        const at = document.activeElement;
        if (was && (openFocused || at === row)) {
          openFocused = false;
          // Never taken from another control or a sheet over the ask: only a focus still on the row, or lost with it.
          if (!at || at === document.body || !at.isConnected || at === row) {
            const pic = row.querySelector<HTMLElement>("button.lge-pic");
            if (pic) picFocused = moveTo(pic, picLeft);
          }
        }
        // After the focus moves on, so the row is never left focusable, nor blurred by losing its tabindex first.
        letRowGo();
        return;
      }
      const at = document.activeElement;
      const lost = !at || at === document.body || !at.isConnected;
      // The picture's button is gone with it: its focus, held or not, is let go here. Only a focus lost with it moves.
      const held = picFocused || gone.waited;
      picFocused = false;
      if (!held || !lost) return;
      const to = row.querySelector<HTMLElement>("button.lge-open");
      if (to) {
        openFocused = moveTo(to, openLeft);
        return;
      }
      row.tabIndex = -1;
      // Behind a sheet (inert) it takes no focus: left as it was. Holding it, it lets its tabindex go as it is left (or,
      // taken while the page is away, as the page returns with the focus moved on).
      if (!moveTo(row, letRowGo)) letRowGo();
      else row.addEventListener("blur", rowLeft, { once: true });
    },
  );
  return (
    <li ref={row} class={fault() ? "lge-item" : "lge-item lge-media"} aria-busy={!url() && !fault() ? "true" : undefined}>
      <Show
        when={!fault()}
        fallback={
          <>
            <Mark i={props.legacy && !failedPending() ? "i-clip" : "i-img"} />
            {/* One where its thread runs, or one the hub keeps: its name opens it full size, where it is read again. */}
            <Show when={path() || ATT_SRC.test(props.o.shown.src.trim())} fallback={<span class="lge-t">{props.o.name}</span>}>
              <button
                type="button"
                class={`ln lge-open lge-t${props.o.code ? " lge-code" : ""}`}
                title={path() ?? undefined}
                onClick={() => expand(props.o, null)}
                onFocus={() => (openFocused = true)}
                onBlur={(e) => {
                  // A blur as it is taken off the page (read again), or a window or app switch's, is not the member
                  // moving on: the picture takes it.
                  if (switchedAway(e.currentTarget, openLeft)) return;
                  if (e.currentTarget.isConnected && fault()) openFocused = false;
                }}
              >
                {props.o.name}
              </button>
            </Show>
            {/* A legacy picture never pressed says only what it is; one pressed, or any other, why it cannot be shown. */}
            <span class={props.legacy && !failedPending() ? "q" : "q lge-f"}>{props.legacy && !failedPending() ? t("asks.aPicture") : fault()}</span>
          </>
        }
      >
        <button
          type="button"
          class="ln lge-pic"
          title={path() ?? undefined}
          aria-busy={wanted() ? "true" : undefined}
          onClick={press}
          onFocus={() => (picFocused = true)}
          onBlur={(e) => {
            // A blur as it is taken off the page, or a window or app switch's, is not the member moving on: the row's
            // fallback takes its focus (one it cannot be read meanwhile, its focus never left on the page's body).
            if (switchedAway(e.currentTarget, picLeft)) return;
            if (e.currentTarget.isConnected && !fault()) picFocused = false;
          }}
        >
          <Show when={url()} fallback={<span class="lge-sk" aria-hidden="true" />}>
            {(u) => <img src={u()} alt="" draggable="false" onError={() => setBroken(true)} />}
          </Show>
          <span class={`lge-t one${props.o.code ? " lge-code" : ""}`}>{props.o.name}</span>
        </button>
        <Show when={wanted()}>
          <span class="q lge-w">{t("asks.opening")}</span>
        </Show>
        <Show when={props.note}>
          <span class="q lge-n">{props.note}</span>
        </Show>
      </Show>
    </li>
  );
}

/**
 * A recording or a clip: its name (opening it full size, where notes are made at a moment of it), and under it Play,
 * which reads it then and plays it in place: nothing is read before. One that cannot be read or played says why, and
 * opens full size instead (Review, or the file sheet with Download).
 */
function PlayedEvidence(props: { o: Opens; note: string; walk?: AttachedWalk; n?: number }): JSX.Element {
  const kind = () => props.o.shown.media;
  const [want, setWant] = createSignal(false, { ownedWrite: true });
  const [broken, setBroken] = createSignal(false, { ownedWrite: true });
  const { url, why } = useAskMedia(
    () => props.o.thread,
    () => (want() ? props.o.shown.src : null),
    kind,
    () => undefined,
    () => props.o.shown.type ?? null,
  );
  // Asked again of each one read (another src, or read again), as a picture's is: never left saying it cannot play.
  createEffect(url, () => void setBroken(false));
  const word = () => (kind() === "audio" ? t("asks.recording") : t("asks.clip"));
  const fault = () => why() || (broken() ? t("asks.noPlayback") : "");
  const loading = () => want() && !url() && !fault();
  useWalk(props, () => true, () => expand(props.o, broken() ? null : url()));
  // Played once read: the press on Play asked for it. A browser that holds it back leaves its own controls to press.
  const play = (el: HTMLMediaElement) => queueMicrotask(() => void el.play?.()?.catch?.(() => {}));
  return (
    <li class="lge-item lge-play" aria-busy={loading() ? "true" : undefined}>
      <Mark i={kind() === "audio" ? "i-mic" : "i-play"} />
      <button type="button" class={`ln lge-open lge-t${props.o.code ? " lge-code" : ""}`} title={props.o.shown.path ?? undefined} onClick={() => expand(props.o, broken() ? null : url())}>
        {props.o.name}
      </button>
      <span class={fault() ? "q lge-f" : "q"}>{fault() || props.note || word()}</span>
      <Show when={url()}>
        {(u) => (
          <Show
            when={kind() === "audio"}
            fallback={createNativeVideo({
              class: "lge-v",
              src: u,
              controls: true,
              playsInline: true,
              preload: "metadata",
              "aria-label": () => props.o.name,
              hidden: broken,
              ref: play,
              onError: () => setBroken(true),
            })}
          >
            <audio class="lge-au" src={u()} controls preload="metadata" aria-label={props.o.name} hidden={broken()} ref={play} onError={() => setBroken(true)} />
          </Show>
        )}
      </Show>
      <Show when={!url() || broken()}>
        <Show
          when={!fault()}
          fallback={
            <button type="button" class="lge-go" onClick={() => expand(props.o, null)}>
              <Ic i="i-full" class="ic s" />
              <span>{t("asks.w.open")}</span>
            </button>
          }
        >
          <button type="button" class="lge-go" aria-label={t("asks.playWhat", { name: props.o.name })} aria-busy={loading() ? "true" : undefined} disabled={loading()} onClick={() => setWant(true)}>
            <Ic i="i-play" class="ic s" />
            <span>{loading() ? t("asks.w.loading") : t("asks.play")}</span>
          </button>
        </Show>
      </Show>
    </li>
  );
}

/**
 * What an ask brings, on its card: the pictures small, each opening full size; a page by its title, opening on the
 * ask's own screen; anything else by its name, opening as it does in full; past `STRIP_MOST`, how many more, which reads it
 * all. Words that name nothing are left to that screen. Each is kept as its ask changes around it (`attachmentKeys`),
 * so a picture is not drawn and read again.
 */
export function AttachedStrip(props: { ask: string; items: Row[]; thread: string | null; to: Sink | string | null; onMore: () => void }): JSX.Element {
  const things = createMemo(() => attachmentKeys(props.items).filter((t) => {
    const shown = shownAs(t.item);
    return shown.as !== "words" && (!!props.thread || needsNoThread(shown));
  }));
  const strip = () => things().slice(0, STRIP_MOST);
  const more = () => things().length - strip().length;
  const walk = attachedWalk();
  return (
    <Show when={things().length > 0}>
      <ul class="ask-att" aria-label={t("asks.attached")}>
        <For each={strip()} keyed={(t) => t.key}>
          {(t) => <StripThing item={t().item} ask={props.ask} thread={props.thread} to={notesToOne(props.to, t().item, t().n, props.items.length)} n={t().n} walk={walk} onMore={props.onMore} />}
        </For>
        <Show when={more() > 0}>
          <li>
            <button type="button" class="ask-att-c ask-att-more" aria-label={t("asks.moreAttached", { n: more() })} onClick={() => props.onMore()}>
              <span class="num">+{more()}</span>
            </button>
          </li>
        </Show>
      </ul>
    </Show>
  );
}

function StripThing(props: { item: Row; ask: string; thread: string | null; to: Sink | string | null; n: number; walk: AttachedWalk; onMore: () => void }): JSX.Element {
  const shown = createMemo(() => shownAs(props.item));
  const name = () => attachmentName(props.item, shown());
  const openFile = (f: Extract<Shown, { as: "file" }>) => void openThreadFile(props.thread!, f.path, props.to, { ...saidOf(f.type), nav: nav() });
  const openKept = (k: Extract<Shown, { as: "kept" }>) => void openKeptFile(props.thread, k.id, name(), typeof props.to === "string", typeof props.to === "object" ? props.to : null, nav());
  // A picture joins by its own button, which knows whether it can be read.
  const nav = useWalk(
    props,
    () => {
      const s = shown();
      if (s.as === "media") return s.media !== "image";
      return s.as === "kept" ? opensOver(props.to, name()) : s.as === "file" && opensOver(props.to, s.path, s.type);
    },
    () => {
      const s = shown();
      if (s.as === "media") expand(opens(s), null);
      else if (s.as === "kept") openKept(s);
      else if (s.as === "file") openFile(s);
    },
  );
  const opens = (m: Media): Opens => ({ item: props.item, thread: props.thread, to: props.to, shown: m, name: name(), code: bareName(props.item) && !!m.path, nav });
  const chip = (onClick: () => void) => (
    <button type="button" class="ask-att-c" title={name()} onClick={onClick}>
      <Ic i={iconOf(shown(), str(props.item.kind))} class="ic s" />
      <span class="one">{name()}</span>
    </button>
  );
  return (
    <li>
      <Switch fallback={chip(() => props.onMore())}>
        <Match when={shown().as === "page" ? (shown() as Extract<Shown, { as: "page" }>).page : null}>{(page) => <StripPage ask={props.ask} page={page()} title={str(props.item.title)} />}</Match>
        <Match when={asMedia(shown(), "image")}>{(m) => <StripPicture o={opens(m())} walk={props.walk} n={props.n} chip={chip} onMore={props.onMore} />}</Match>
        <Match when={shown().as === "web" ? (shown() as Extract<Shown, { as: "web" }>) : null}>
          {(w) => (
            <a class="ask-att-c" href={w().href} target="_blank" rel="noreferrer" title={name()}>
              <Ic i="i-link" class="ic s" />
              <span class="one">{str(props.item.title) || w().href}</span>
            </a>
          )}
        </Match>
        <Match when={shown().as === "media" ? (shown() as Media) : null}>{(m) => chip(() => expand(opens(m()), null))}</Match>
        <Match when={shown().as === "file" ? (shown() as Extract<Shown, { as: "file" }>) : null}>{(f) => chip(() => openFile(f()))}</Match>
        <Match when={shown().as === "kept" ? (shown() as Extract<Shown, { as: "kept" }>) : null}>
          {(k) => chip(() => openKept(k()))}
        </Match>
      </Switch>
    </li>
  );
}

/** A page on the card: by its title ("Deliverable" while it is read), opening on the ask's own screen, Back returning to the ask. */
function StripPage(props: { ask: string; page: string; title: string }): JSX.Element {
  const got = usePageText(() => props.page).read;
  const name = () => props.title || str(got()?.page?.title) || t("asks.deliverable");
  return (
    <button type="button" class="ask-att-c" title={name()} onClick={() => openAskPage(props.ask, props.page)}>
      <Ic i="i-doc" class="ic s" />
      <span class="one">{name()}</span>
    </button>
  );
}

/**
 * A picture on the card: small and whole, opening full size; by its name when it cannot be read or drawn. Pressed before
 * it is read, or when it cannot be, it opens where it is (a file where its thread runs) or on the ask's own screen.
 */
function StripPicture(props: { o: Opens; walk: AttachedWalk; n: number; chip: (onClick: () => void) => JSX.Element; onMore: () => void }): JSX.Element {
  // In low-bandwidth mode it is its name, as one that cannot be drawn is, and nothing is read. Decided once.
  const spares = decideLowBandwidth();
  const { url, why } = useAskMedia(
    () => props.o.thread,
    () => (spares() === false ? props.o.shown.src : null),
    () => "image",
    () => PICTURE_MOST,
    () => props.o.shown.type ?? null,
  );
  createEffect(url, (u) => void (u && spares.keep()));
  const [broken, setBroken] = createSignal(false, { ownedWrite: true });
  /** It has an address of its own to be opened at, read here or not. */
  const placed = () => !!props.o.shown.path || ATT_SRC.test(props.o.shown.src.trim());
  useWalk(props, () => placed() || !!spares() || (!!url() && !broken()), () => expand(props.o, broken() ? null : url()));
  const go = (u: Accessor<string | null>) => () => {
    const at = broken() ? null : u();
    if (at || placed() || spares()) expand(props.o, at);
    else props.onMore();
  };
  return (
    <Show when={!why() && !broken() && !spares()} fallback={props.chip(go(url))}>
      <button type="button" class="ask-att-pic" aria-label={t("asks.openWhat", { name: props.o.name })} title={props.o.name} aria-busy={!url() ? "true" : undefined} onClick={go(url)}>
        <Show when={url()} fallback={<span class="lge-sk" aria-hidden="true" />}>
          {(u) => <img src={u()} alt="" draggable="false" onError={() => setBroken(true)} />}
        </Show>
      </button>
    </Show>
  );
}
