// What the adapters share on screen: a file's bytes read once per address (bounded, cancelled when the address changes
// or the adapter leaves), the calm notice a file that can't be drawn shows instead, a tool row's parts (a tool as its
// icon or its word, a group of tools, the rule between two groups), and the notes of one selector kind.

import { readHeldBounded } from "../localBytes";
import { useDeliverableHost, type DeliverableHost } from "../hostContext";
import { isTicketAddress } from "./remint";
import { decodeText } from "./textEdit";
import { Show, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { DeliverableNoteInfo, SelectorKind, SelectorOf } from "./types";

export type Bytes = { s: "wait" } | { s: "ok"; bytes: Uint8Array } | { s: "big"; size: number } | { s: "no"; why: string; status?: number; dropped?: boolean };

/** What a file whose read broke off says (`Bytes` `dropped`): worth Try again, never said of a file too large. */
export const DROPPED = { title: "This file didn’t load", detail: "The connection may have dropped" } as const;

/**
 * The bytes at `url`, at most `most` of them (past it the read stops and says how large it was), stopped by `signal`.
 * A refused answer says its HTTP status, so a caller can tell an address that ran out from a file that is gone.
 */
export async function fetchBounded(url: string, most: number, signal: AbortSignal): Promise<Bytes> {
  // Bytes held on this device (a line through a relay alone), or a stream or a range read over pill.link: read from
  // here, never fetched (`localBytes.ts` `readHeldBounded`): a stream's address is a token-bearing proxy, no CORS.
  const held = await readHeldBounded(url, most, signal);
  if (held) return held;
  const res = await fetch(url, { signal, referrerPolicy: "no-referrer" });
  if (!res.ok) return { s: "no", why: res.status === 404 ? "This file isn’t there anymore" : "This file couldn’t be read", status: res.status };
  return readBounded(res, most, signal);
}

/** A response's body, read up to `most` bytes; past it, the read stops and says how large it was. */
async function readBounded(res: Response, most: number, signal: AbortSignal): Promise<Bytes> {
  const said = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(said) && said > most) {
    // Nothing of it is read: the body is let go, not left to download behind the notice.
    await res.body?.cancel().catch(() => undefined);
    return { s: "big", size: said };
  }
  const reader = res.body?.getReader();
  if (!reader) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength > most ? { s: "big", size: buf.byteLength } : { s: "ok", bytes: buf };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > most) {
      await reader.cancel().catch(() => undefined);
      return { s: "big", size: total };
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return { s: "ok", bytes: out };
}

/**
 * The bytes at `url()`, at most `most`, read again when the address changes, or when `again()` does (the same address
 * read afresh: Try again, or a re-mint that gave the same address back); the read in flight is cancelled.
 */
export function useBytes(url: () => string, most: number, again?: () => number): () => Bytes {
  const [state, setState] = createSignal<Bytes>({ s: "wait" }, { ownedWrite: true });
  let ctl: AbortController | undefined;
  onCleanup(() => ctl?.abort());
  // Memos: the read starts again only when the address itself (or the ask to read it again) changes, never when what
  // it is read from does. The pair is made anew only when one of the two memos changes.
  const address = createMemo(url);
  const turn = createMemo(() => again?.() ?? 0);
  createEffect(() => [address(), turn()] as const, ([u]) => {
    ctl?.abort();
    const mine = new AbortController();
    ctl = mine;
    setState({ s: "wait" });
    if (!u) return void setState({ s: "no", why: "This file has no address to read" });
    fetchBounded(u, most, mine.signal).then(
        (b) => !mine.signal.aborted && setState(b),
        (e: unknown) => !mine.signal.aborted && setState({ s: "no", why: e instanceof Error && e.name === "AbortError" ? "Stopped" : "This file couldn’t be read", ...(e instanceof Error && e.name === "AbortError" ? {} : { dropped: true }) }),
      );
  });
  return state;
}

/**
 * Try again for a read that broke off part way (`dropped`: the line dropped, the machine went away), and the same by
 * itself once when a new line opens. `again(fresh)` reads the file anew: from the same address where it is held here (a
 * range read keeps the blocks it has), else from a fresh one the host mints (`fresh`), as a ticket may have run out
 * meanwhile. `follows` (the default): the reader reads again by itself when its address changes, so it is told only when
 * the host gave none or the same one.
 */
export function useReread(dropped: () => boolean, url: () => string, again: (fresh: string | null) => void, opts: { follows?: boolean; host?: Pick<DeliverableHost, "remintFileUrl" | "line"> | null } = {}): () => void {
  const host = opts.host !== undefined ? opts.host : useDeliverableHost();
  let gone = false;
  let minting = false;
  onCleanup(() => void (gone = true));
  const retry = () => {
    if (minting) return;
    const was = untrack(url);
    if (!host?.remintFileUrl || !isTicketAddress(was)) return again(null);
    minting = true;
    const done = (fresh: string | null) => {
      minting = false;
      if (!gone && (opts.follows === false || !fresh || fresh === was)) again(fresh);
    };
    void host.remintFileUrl().then(done, () => done(null));
  };
  createEffect(
    () => host?.line?.() ?? 0,
    () => {
      if (untrack(dropped)) retry();
    },
    { defer: true },
  );
  return retry;
}

/** `useBytes`, with Try again for a read that broke off (`useReread`): `dropped` says it did. */
export function useBytesAgain(url: () => string, most: number): { bytes: () => Bytes; dropped: () => boolean; retry: () => void } {
  const [turn, setTurn] = createSignal(0, { ownedWrite: true });
  const bytes = useBytes(url, most, turn);
  const dropped = () => {
    const b = bytes();
    return b.s === "no" && !!b.dropped;
  };
  return { bytes, dropped, retry: useReread(dropped, url, () => setTurn((n) => n + 1)) };
}

/** A file's text: UTF-8, or UTF-16 by its byte-order mark (the mark dropped). */
export const textOf = (bytes: Uint8Array): string => {
  const t = decodeText(bytes);
  return t.charCodeAt(0) === 0xfeff ? t.slice(1) : t;
};

/**
 * A byte count as people read it, word for word as a Files row says it (`files/explorer.ts` `bytes`): 1 KB is 1024
 * bytes, one decimal under 10 and none from 10 ("812 B", "1.5 KB", "256 KB", "4.9 MB", "12 MB"), and a size that would
 * round to 1024 of a unit said in the next one ("1 MB", never "1024 KB"). Its own copy: this layer imports nothing
 * outside it.
 */
export function sizeWords(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let u = 0;
  while (v >= 1023.5 && u < units.length - 1) (v /= 1024), u++;
  return `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} ${units[u]}`;
}

/** Where a file that can't be drawn says why, plainly, with an action when there is one. */
export function Notice(props: { title: string; detail?: string; action?: { label: string; run: () => void }; children?: JSX.Element }): JSX.Element {
  return (
    <div class="dla-notice" role="status">
      <p class="dla-notice-t">{props.title}</p>
      <Show when={props.detail}>
        <p class="dla-notice-d">{props.detail}</p>
      </Show>
      {props.children}
      <Show when={props.action}>
        {(a) => (
          <button type="button" class="btn dla-tool dla-notice-b" onClick={() => a().run()}>
            {a().label}
          </button>
        )}
      </Show>
    </div>
  );
}

/**
 * Download in a notice, for a file this app does not open here: the page card's own button, dimmed the same while the
 * file is read over the line. Nothing where the host offers no Download.
 */
export function NoticeDownload(): JSX.Element {
  const host = useDeliverableHost();
  return (
    <Show when={host?.download}>
      <div class="dlv-fallback-actions">
        <DownloadButton primary />
      </div>
    </Show>
  );
}

/** The host's own Download, on a card: the filled one where nothing else is pressed first. Nothing where the host offers none. */
function DownloadButton(props: { primary?: boolean }): JSX.Element {
  const host = useDeliverableHost();
  return (
    <Show when={host?.download}>
      <button type="button" class={props.primary ? "dlv-btn is-primary" : "dlv-btn"} data-download="" aria-disabled={host?.downloading?.() ? "true" : undefined} onClick={() => void host?.download?.()}>
        <Glyph i="i-dl" />
        Download
      </button>
    </Show>
  );
}

/**
 * A file whose read broke off, as Pill Office's own card says it (`FallbackCard`, which this layer never imports: it
 * saves straight from an address, and a file here is saved by the host alone): why, then Try again, then Download.
 */
export function DroppedCard(props: { why: string; retry: () => void }): JSX.Element {
  return (
    <div class="dlv-fallback">
      <Glyph i="i-fault" class="ic dlv-fallback-i" />
      <div class="dlv-fallback-said" role="alert">
        <p class="dlv-fallback-why">{props.why}</p>
        <p class="dlv-fallback-next">{DROPPED.detail}</p>
      </div>
      <div class="dlv-fallback-actions">
        <button type="button" class="dlv-btn is-primary" onClick={() => props.retry()}>
          Try again
        </button>
        <DownloadButton />
      </div>
    </div>
  );
}

/** Whether a label is only a symbol (`+`, `‹`, `−`): such a button is named by its `title`; a word names itself. */
const symbolOnly = (label: string): boolean => !/[\p{L}\p{N}]/u.test(label);

/** One of the sprite's icons (`design/sprite.svg`), drawn as the app draws them: this layer imports nothing outside it. */
export function Glyph(props: { i: string; class?: string }): JSX.Element {
  return (
    <svg class={props.class ?? "ic"} aria-hidden="true">
      <use href={`#${props.i}`} />
    </svg>
  );
}

/**
 * A tool row button, pressed or not. With an `icon` it is drawn as that glyph, and `label` is its accessible name and
 * its tip: the row reads as icons and still says every tool. Without one its visible word is its accessible name (so
 * a voice user can say what they see); `title` is then only its tooltip, and names it only when the label is a symbol.
 */
export function Tool(props: { label: string; onClick: () => void; pressed?: boolean; disabled?: boolean; title?: string; icon?: string; children?: JSX.Element }): JSX.Element {
  return (
    <button
      type="button"
      class={props.icon ? "dla-tool is-icon" : "dla-tool"}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed ? "true" : "false"}
      disabled={props.disabled}
      title={props.title ?? (props.icon ? props.label : undefined)}
      aria-label={props.icon ? props.label : props.title && symbolOnly(props.label) ? props.title : undefined}
      onClick={() => props.onClick()}
    >
      <Show when={props.icon} fallback={props.children ?? props.label}>
        {(i) => <Glyph i={i()} />}
      </Show>
    </button>
  );
}

/**
 * Tools that belong together (a recording's transport, a model's view), named for a screen reader. `stepper`: a value
 * between its two steps (a page of its count, a zoom), drawn as one capsule with the steps concentric inside it.
 */
export function ToolGroup(props: { label: string; stepper?: boolean; children: JSX.Element }): JSX.Element {
  return (
    <div class={props.stepper ? "dla-group dla-stepper" : "dla-group"} role="group" aria-label={props.label}>
      {props.children}
    </div>
  );
}

/** The rule between two groups of tools. */
export function ToolSep(): JSX.Element {
  return <span class="dla-sep" aria-hidden="true" />;
}

/**
 * Whether a key event's target is a control that has its own keys (a button, a field, a list, a link): an adapter's
 * canvas shortcuts (Space, arrows) leave those alone.
 */
export function isControl(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  return !!el.closest("button, input, select, textarea, a[href], [contenteditable=''], [contenteditable='true'], [role='slider'], [role='button']");
}

/** The notes anchored by one selector kind, each with its selector narrowed and its canvas number. */
export function notesOfKind<K extends SelectorKind>(notes: readonly DeliverableNoteInfo[], kind: K): { note: DeliverableNoteInfo; sel: SelectorOf<K>; n: number }[] {
  const out: { note: DeliverableNoteInfo; sel: SelectorOf<K>; n: number }[] = [];
  notes.forEach((note, i) => {
    if (note.selector.kind === kind) out.push({ note, sel: note.selector as SelectorOf<K>, n: note.number ?? i + 1 });
  });
  return out;
}

/** Whether the surface's theme asks for dark drawing (dark chrome; documents themselves stay true paper). */
export const darkOf = (theme: "dark" | "light"): boolean => theme === "dark";

/**
 * A viewer's save state: these adapters never write the file's bytes (notes are the surface's to keep), so the word is
 * `readonly` for a read-only surface and `saved` otherwise, said once and again as it changes.
 */
export function useViewerSaveState(props: { readOnly: boolean; onSaveStateChange: (s: "saved" | "readonly") => void }): void {
  createEffect(
    () => props.readOnly,
    // `void`: an effect's return is its cleanup (Solid 2.0), and a setter passed as this callback returns a value.
    (ro) => void props.onSaveStateChange(ro ? "readonly" : "saved"),
  );
}

/** Pointer coordinates in an element as `[0, 1]` fractions of its box. */
export function fractionIn(el: Element, clientX: number, clientY: number): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: r.width > 0 ? (clientX - r.left) / r.width : 0, y: r.height > 0 ? (clientY - r.top) / r.height : 0 };
}
