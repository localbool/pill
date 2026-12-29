// Review: a page of the record (`pag_…`), full size, with notes kept out of the way until Add notes. A note sits on
// what it is about: an element of the page picked by pointing at it, or words selected in it, or the whole page (a
// page's words reflow with its width, so nothing is drawn on it in shares of its box, which would drift off what it
// meant). Where a note goes is what Review was opened for: a message being written (its draft), the page itself (each
// note kept on the page at once, `note.add`), or an ask (kept until the ask is answered, and sent in its comment).
//
// A picture, a recording, a clip or a PDF never opens here: every file opens in the Deliverable Surface, over the
// screen it came from (`deliverables/DeliverableOverlay.tsx`), its notes going to the same places
// (`deliverables/noteSinkBridge.ts`).

import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/solid/dialog";
import { Ic } from "../ui";
import { Words } from "../md/Words";
import { IMG_HOST, pictureKey, srcOfMarker } from "../md/imageRef";
import type { PictureNotesTo } from "../files/threadFile";
import { addNote, dropNote, notesFor } from "../attach/batch";
import { notePlace } from "../attach/format";
import type { Anchor, PendingNote } from "../attach/format";
import { CommentBox } from "../attach/CommentBox";
import { addAskNote, askNotesFor, dropAskNote } from "../asks/askNotes";
import { notesOf, usePageText } from "../asks/pageCache";
import { addPageNote, dismissPageNote, placeWords, shownOf, standing } from "../asks/pageNotes";
import type { Shown } from "../asks/pageNotes";
import { pageKindOf, pageViewId } from "../asks/pageKind";
import { HtmlView } from "../viz/HtmlView";
import { cleanHtml, elementAt, heldBy, keyStyles, quoteText, selectorOf } from "./marks";
import { raisesKeyboard } from "../shell/focusBack";
import "../i18n/catalogs/en/review";
import { t } from "../i18n/t";

/**
 * A page of the record. `project`: the project the page belongs to, whose wiki's pictures it draws (none: only
 * attachments). `pageKind`: what it is written in (`asks/pageKind.ts`): a web page is drawn in its own frame, plain text
 * as it is; Markdown (or none said) is read as Markdown.
 */
export type Subject = { kind: "page"; name: string; page: string; version?: number; content: string; project?: string; pageKind?: string };

/**
 * Where notes go besides a message's draft: a page of the record, each kept on it as it is added (`onChanged` once it
 * is; `ask`: the ask it is read for, offered as View when a note the hub refused is told in a toast); or an ask's part,
 * kept with the ask until it is answered; `noteAs`, what its notes call the one thing it was opened for
 * (`attachmentNoteName`: `Picture #39`).
 */
export type Sink = { kind: "page"; page: string; version: number; ask?: string; onChanged?: () => void } | { kind: "ask"; ask: string; part: string; noteAs?: string };

interface Open {
  subject: Subject;
  /** The draft notes go on, in a thread that takes messages. */
  draft: string | null;
  /** Or where else they go; with neither, the subject is only viewed. */
  sink: Sink | null;
  /** Run by Done, when the draft is not on screen (a new discussion). */
  after?: () => void;
  /** Run once it closes, however (or another is opened in its place): its opener lets go of what it made for it. */
  closed?: () => void;
}

const [shown, setShown] = createSignal<Open | null>(null, { ownedWrite: true });
// What is open now, as set (a signal's write is seen by its readers only once flushed).
let current: Open | null = null;
// How many times Review has been opened: an opener that waits (a picture pressed while still read) opens only if no
// other Review was opened in the meantime, never in place of one the member is in.
let opened = 0;
/** How many times Review has been opened so far. */
export const reviewsOpened = (): number => opened;
/** The Review open now, if any (a waiting opener reads it to let go the moment another is opened). */
export const reviewShown = shown;
// Whether the focus stays off what had it as Review opened (`raisesKeyboard`).
const [quietClose, setQuietClose] = createSignal(false, { ownedWrite: true });
function show(next: Open | null): void {
  const was = current;
  if (next && !was) setQuietClose(document.activeElement instanceof HTMLElement && raisesKeyboard(document.activeElement));
  current = next;
  if (next) opened += 1;
  setShown(next);
  if (was && was !== next) was.closed?.();
}

/**
 * Opens Review on a page; its notes go on a message's draft (`to` a thread id), on the page or an ask (`to` a `Sink`),
 * or, with none, it is only viewed. `closed` runs once it closes.
 */
export function openReview(subject: Subject, to: string | null | Sink, after?: () => void, closed?: () => void): void {
  if (subject?.kind !== "page") return;
  show({ subject, draft: typeof to === "string" ? to : null, sink: to && typeof to === "object" ? to : null, after, closed });
}

/** Whether a note is on this page. */
export function isOn(a: Anchor, s: Subject): boolean {
  return a.on === "element" && a.page === s.page;
}

/** What a note waiting to be written is on: none for the whole page. */
type Pending = { anchor: Anchor | null; where: string };

/** A pending note as the screens draw it. */
const asShown = (n: PendingNote, i: number): Shown => ({ id: n.id, n: i + 1, anchor: n.anchor, text: n.text, kind: "", version: 0, state: "open", how: "", ...(n.title ? { title: n.title } : {}) });

type Ring = { left: number; top: number; width: number; height: number };

/**
 * A page of the record, where Pick points at one of its elements, or words selected in it are noted. `marks`: the
 * notes on its elements, numbered where each element is. The page's own links and buttons never act while picking.
 * Its pictures are the ones the hub keeps (`Words` `hubImages`): an attachment, and its project's wiki pictures with
 * `project`. `still`: they are only drawn, never opened (Review's own page, which opening one would replace). A picture
 * is picked whole, by the placeholder the renderer drew for it, never by what is drawn inside it.
 */
/**
 * `noteTo`: where notes on a picture opened from the page go (an ask's answer, the page's own notes); each such note on
 * the page is numbered beside its picture.
 */
export function PickPage(props: { content: string; id: string; on: boolean; onPick: (el: Element, root: Element, quote?: string) => void; marks?: Shown[]; project?: string; still?: boolean; noteTo?: PictureNotesTo }): JSX.Element {
  let root: HTMLDivElement | undefined;
  const [ring, setRing] = createSignal<Ring | null>(null);
  const [placed, setPlaced] = createSignal<Array<{ n: number; left: number; top: number; done: boolean }>>([]);
  const target = (e: Event) => {
    const hit = e.target instanceof Element ? e.target : null;
    const el = hit && (hit.closest(IMG_HOST) ?? heldBy(hit));
    return el && root && root.contains(el) && el !== root ? el : null;
  };
  /** Words selected in the page, and the element that holds them all. */
  const selected = (): { el: Element; quote: string } | null => {
    const sel = typeof window !== "undefined" ? window.getSelection() : null;
    if (!sel || sel.isCollapsed || !root) return null;
    const quote = sel.toString().replace(/\s+/g, " ").trim();
    const range = sel.rangeCount ? sel.getRangeAt(0) : null;
    let el: Node | null = range?.commonAncestorContainer ?? null;
    if (el && !(el instanceof Element)) el = el.parentElement;
    if (el instanceof Element) el = heldBy(el);
    if (!quote || !(el instanceof Element) || !root.contains(el) || el === root) return null;
    const chars = Array.from(quote);
    return { el, quote: chars.length > 200 ? `${chars.slice(0, 200).join("")}…` : quote };
  };
  // Each mark where its element is drawn: again as the page is drawn, grows or changes. Unchanged, nothing is drawn
  // again (the marks are in the page's box, and drawing them must not set this off once more).
  let last = "";
  const place = () => {
    if (!root) return;
    const o = root.getBoundingClientRect();
    const out: Array<{ n: number; left: number; top: number; done: boolean }> = [];
    for (const m of props.marks ?? []) {
      const a = m.anchor;
      // A note on a picture opened from the page: beside the picture it is on.
      const el = a?.on === "element" ? elementAt(root, a.selector) : a?.on === "image" ? pictureAt(root, a.name) : null;
      if (!el) continue;
      const r = el.getBoundingClientRect();
      // In the gutter beside its element, level with its first line: never over its words.
      out.push({ n: m.n, left: Math.round(r.left - o.left + root.scrollLeft), top: Math.round(r.top - o.top + root.scrollTop + Math.min(r.height, 24) / 2), done: m.state !== "open" });
    }
    const key = JSON.stringify(out);
    if (key === last) return;
    last = key;
    setPlaced(out);
  };
  // The ref only takes the element; what listens to it starts here, as it mounts, and stops as it goes.
  onSettled(() => {
    const el = root;
    if (!el) return;
    let picked = false;
    // Taken before the page's own links and buttons, so a pick never follows one.
    const onClick = (e: MouseEvent) => {
      if (!props.on) return;
      e.preventDefault();
      e.stopPropagation();
      if (picked) return void (picked = false);
      const t = target(e);
      if (!t) return;
      setRing(null);
      const words = selected();
      if (words) return props.onPick(words.el, el, words.quote);
      props.onPick(t, el);
    };
    // Words selected by a drag are noted as the drag ends; the click it may make after is not a second pick.
    const onUp = () => {
      if (!props.on) return;
      const words = selected();
      if (!words) return;
      picked = true;
      setTimeout(() => (picked = false), 0);
      setRing(null);
      props.onPick(words.el, el, words.quote);
    };
    el.addEventListener("click", onClick, true);
    el.addEventListener("pointerup", onUp);
    const seen = new ResizeObserver(place);
    seen.observe(el);
    // The page's words alone are watched as they are drawn: never the marks and the ring drawn over them.
    const words = el.querySelector(".pgc") ?? el.firstElementChild;
    const changed = new MutationObserver(() => queueMicrotask(place));
    if (words) {
      changed.observe(words, { childList: true, subtree: true, characterData: true });
      seen.observe(words);
    }
    place();
    return () => {
      el.removeEventListener("click", onClick, true);
      el.removeEventListener("pointerup", onUp);
      seen.disconnect();
      changed.disconnect();
    };
  });
  // The marks are placed again as notes come and go.
  createEffect(
    () => (props.marks ?? []).map((m) => `${m.n}:${m.state}:${m.anchor?.on === "element" ? m.anchor.selector : m.anchor?.on === "image" ? m.anchor.name : ""}`).join("|"),
    () => queueMicrotask(place),
  );
  return (
    <div
      class={{ rvpg: true, on: props.on }}
      ref={(el) => (root = el)}
      onPointerOver={(e) => {
        if (!props.on) return;
        const el = target(e);
        if (!el || !root) return setRing(null);
        const r = el.getBoundingClientRect();
        const o = root.getBoundingClientRect();
        setRing({ left: r.left - o.left + root.scrollLeft, top: r.top - o.top + root.scrollTop, width: r.width, height: r.height });
      }}
      onPointerLeave={() => setRing(null)}
    >
      <Words text={props.content} id={props.id} class="rp-p pgc" hubImages project={props.project} stillImages={props.still} noteTo={props.noteTo} />
      <Show when={props.on && ring()} keyed>
        {(r) => <span class="rvr" style={{ left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` }} aria-hidden="true" />}
      </Show>
      <For each={placed()}>
        {(m) => (
          <span class={{ rvn: true, el: true, done: m.done }} style={{ left: `${m.left}px`, top: `${m.top}px` }} aria-hidden="true">
            <span>{m.n}</span>
          </span>
        )}
      </For>
    </div>
  );
}

/** The placeholder a picture of the page is drawn in, by the address its notes name it with. */
function pictureAt(root: Element, name: string): Element | null {
  const want = pictureKey(name);
  for (const host of root.querySelectorAll<HTMLElement>(IMG_HOST)) {
    const src = srcOfMarker(host.dataset.limg);
    if (src !== null && pictureKey(src) === want) return host;
  }
  return null;
}

/** An element picked on a page, as a note's anchor: never by an id, which differs where the page is drawn. */
export function elementAnchor(el: Element, root: Element, sub: { name: string; page: string; version?: number }, quote?: string, ids = true): Anchor {
  const q = quote || quoteText(el);
  return {
    on: "element",
    name: sub.name,
    page: sub.page,
    ...(sub.version ? { version: sub.version } : {}),
    selector: selectorOf(el, root, ids),
    html: cleanHtml(el),
    styles: keyStyles((p) => getComputedStyle(el).getPropertyValue(p)),
    ...(q ? { quote: q } : {}),
  };
}

/** Where a picked element is, for the note being written: its kind and its words (a picture's, its own). */
export const pickedWhere = (el: Element, quote?: string) => {
  const picture = el.matches(IMG_HOST);
  const q = quote || quoteText(el) || (picture ? (el.getAttribute("data-alt") ?? "").trim() : "");
  const tag = picture ? "picture" : el.tagName.toLowerCase();
  return q ? `${tag}, “${Array.from(q).slice(0, 60).join("")}”` : tag;
};

function Stage(props: { open: Open }): JSX.Element {
  const s = () => props.open.subject;
  const draft = () => props.open.draft;
  const sink = () => props.open.sink;
  const pageSink = () => {
    const k = sink();
    return k?.kind === "page" ? k : null;
  };
  const askSink = () => {
    const k = sink();
    return k?.kind === "ask" ? k : null;
  };
  const canNote = () => !!draft() || !!sink();
  /** What the page is written in: a web page's elements are noted in its own frame, so it has no Add notes here. */
  const kind = () => pageKindOf(s().pageKind);
  // A page's notes are the page's, read through the hub; the rest wait on a draft or an ask.
  const pg = usePageText(
    () => pageSink()?.page ?? null,
    () => pageSink()?.version,
  );
  const notes = createMemo((): Shown[] => {
    const p = pageSink();
    if (p) return shownOf(pg.read()?.notes ?? notesOf(p.page)).filter((n) => n.version === p.version);
    const a = askSink();
    if (a) return askNotesFor(a.ask, a.part).filter((n) => isOn(n.anchor, s())).map(asShown);
    const d = draft();
    return d ? notesFor(d).filter((n) => isOn(n.anchor, s())).map(asShown) : [];
  });
  const [noting, setNoting] = createSignal(false);
  const [pending, setPending] = createSignal<Pending | null>(null);
  const [why, setWhy] = createSignal("");
  const toggle = () => {
    if (!canNote()) return;
    setNoting(!noting());
    setPending(null);
    setWhy("");
  };
  const pick = (el: Element, root: Element, quote?: string) => {
    const sub = s();
    const p = pageSink();
    setPending({ anchor: elementAnchor(el, root, { name: sub.name, page: sub.page, version: p?.version ?? sub.version }, quote, !p), where: pickedWhere(el, quote) });
  };
  /** Taken, the box closes; refused (a page's note the hub would not keep), it stays with its words and says why. */
  const add = async (text: string, voice: boolean): Promise<boolean> => {
    const p = pending();
    if (!p) return false;
    const ps = pageSink();
    const as = askSink();
    const d = draft();
    if (ps) {
      setWhy("");
      const refused = await addPageNote(ps.page, ps.version, p.anchor, text, voice);
      if (refused) {
        setWhy(refused);
        return false;
      }
      ps.onChanged?.();
    } else if (as && p.anchor) addAskNote(as.ask, as.part, p.anchor, text, voice);
    else if (d && p.anchor) addNote(d, p.anchor, text, voice);
    setPending(null);
    return true;
  };
  const remove = async (n: Shown) => {
    const ps = pageSink();
    const as = askSink();
    const d = draft();
    if (ps) {
      setWhy("");
      const refused = await dismissPageNote(ps.page, n.id);
      if (refused) return void setWhy(refused);
      ps.onChanged?.();
    } else if (as) dropAskNote(as.ask, as.part, n.id);
    else if (d) dropNote(d, n.id);
  };
  const done = () => {
    show(null);
    if (draft() && notes().length) props.open.after?.();
  };
  const open = () => notes().filter((n) => n.state === "open").length;
  const place = (n: Shown) => (pageSink() ? placeWords(n) : n.anchor ? notePlace(n.anchor, n.title) : t("review.review.wholeDeliverable"));
  return (
    <>
      <header class="rvh">
        <DialogTitle class="rvt one">{s().name}</DialogTitle>
        <Show when={canNote() && kind() === "markdown"}>
          <button type="button" class={{ btn: true, ton: !noting(), pri: noting() }} aria-pressed={noting() ? "true" : "false"} onClick={toggle}>
            <Ic i="i-note" class="ic s" />
            {noting() ? t("review.review.done") : t("review.review.addNotes")}
          </button>
        </Show>
        <button type="button" class="ib" aria-label={t("review.review.close")} onClick={done}>
          <Ic i="i-x" />
        </button>
      </header>
      <div class="rvb">
        <Switch>
          <Match when={kind() === "html"}>
            {/* Defense in depth: PageReview never opens a web page here (its frame's own Full screen stands in for Expand). */}
            <div class="rvpw">
              <HtmlView
                spec={{ id: pageViewId(s().page, pageSink()?.version ?? s().version ?? 0), title: s().name, html: s().content, height: 520 }}
                thread={askSink()?.ask ?? draft() ?? s().page}
                to={sink() ?? draft() ?? null}
                tools
                fit
                inlineTitle={false}
              />
            </div>
          </Match>
          <Match when={kind() === "text"}>
            <div class="rvpw">
              <pre class="pgr-txt">{s().content}</pre>
              {/* As for Markdown: a note on the whole deliverable is the page's own (a draft or an ask takes one on an element). */}
              <Show when={pageSink() && !pending()}>
                <div class="rvsk">
                  <button type="button" class="btn ghost" onClick={() => setPending({ anchor: null, where: t("review.review.wholeDeliverable2") })}>
                    {t("review.review.noteWholeDeliverable")}
                  </button>
                </div>
              </Show>
            </div>
          </Match>
          <Match when={true}>
            <Show
              when={pageSink()}
              fallback={<PickPage content={s().content} id="rv-pg" on={noting() && !pending()} onPick={pick} project={s().project} still />}
            >
              <div class="rvpw">
                <PickPage content={s().content} id="rv-pg" on={noting() && !pending()} onPick={pick} marks={notes()} project={s().project} still />
                <Show when={noting() && !pending()}>
                  <div class="rvsk">
                    <button type="button" class="btn ghost" onClick={() => setPending({ anchor: null, where: t("review.review.wholeDeliverable2") })}>
                      {t("review.review.noteWholeDeliverable")}
                    </button>
                  </div>
                </Show>
              </div>
            </Show>
          </Match>
        </Switch>
      </div>
      <Show when={pending()} keyed>
        {(p) => <CommentBox class="rvc" noun="Note" where={p.where} onAdd={add} onCancel={() => setPending(null)} />}
      </Show>
      <Show when={why()}>
        <p class="ask-err rvc" role="alert">
          <Ic i="i-fault" class="ic s" />
          <span>{why()}</span>
        </p>
      </Show>
      <Show when={notes().length > 0}>
        <ol class="anl rvl" aria-label={t("review.review.notes")}>
          <For each={notes()}>
            {(n) => (
              <li class={{ done: n.state !== "open" }}>
                <span class="anw">
                  <span class="rvln num">{n.n}</span>
                  <code>{place(n)}</code>
                </span>
                <span class="anx">
                  {n.text}
                  <Show when={standing(n)}>
                    <span class="q"> · {standing(n)}</span>
                  </Show>
                </span>
                <Show when={n.state === "open"}>
                  <button type="button" class="ib" data-tip={pageSink() ? t("review.review.dismiss") : t("review.review.remove")} aria-label={pageSink() ? t("review.review.dismissNote", { n: n.n }) : t("review.review.removeNote", { n: n.n })} onClick={() => void remove(n)}>
                    <Ic i="i-x" class="ic s" />
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ol>
      </Show>
      <footer class="rvft">
        <Show when={notes().length > 0}>
          <span class="q num">{pageSink() ? (open() === 1 ? t("review.review.n1OpenNote") : t("review.review.openNotes", { open: open() })) : notes().length === 1 ? t("review.review.n1Note") : t("review.review.notes2", { n: notes().length })}</span>
        </Show>
        <button type="button" class="btn pri" onClick={done}>
          {t("review.review.done")}
        </button>
      </footer>
    </>
  );
}

/** Where Review opens, once in the app. */
export function ReviewHost(): JSX.Element {
  return (
    <Dialog open={!!shown()} onOpenChange={(o: boolean) => o || show(null)}>
      <div class="s10h rvw">
        <DialogBackdrop class="veil" />
        <DialogContent class="rvx" finalFocus={quietClose() ? "none" : "trigger"}>
          <Show when={shown()} keyed>
            {(o) => <Stage open={o} />}
          </Show>
        </DialogContent>
      </div>
    </Dialog>
  );
}
