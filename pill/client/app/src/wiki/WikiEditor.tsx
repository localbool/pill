// A wiki page's Markdown, written: a plain textarea (no rich-text engine), the page as it will read drawn beside it
// (Split) or in its place (Preview) by the same `WikiBody` a page is read with, and a small toolbar that writes the
// blocks a page draws (a picture, a link to a page, a callout, a palette, a gallery). A picture dropped on it, pasted
// into it or picked goes to the wiki (`assetUpload.ts`) and its Markdown, `![…](pill-wiki-asset://was_…)`, takes the
// place of a line saying so, put where the caret was when it started; a gallery of picked pictures the same, one line
// for all of them. A line deleted while its picture uploads: the picture goes at the end, the caret left where it is.
// A paste is files only when they are what was meant (`pastedFiles`: a spreadsheet's cells paste as words), WebKit's
// HDR screenshot too (`captureGhostFilePaste`). Too narrow for two columns, Split is Write and Preview one at a time.

import { For, Show, createEffect, createSignal, onSettled, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Ic } from "../ui";
import { WikiBody } from "./WikiBody";
import { scopeKey } from "./scope";
import type { WikiScope } from "./scope";
import { filesOf, pastedFiles } from "../attach/pastedFiles";
import { captureGhostFilePaste } from "../attach/webkitImagePaste";
import { UploadError, UploadStopped, uploadWikiImage } from "./assetUpload";
import { CALLOUT, GALLERY_PICK, IMAGE_ACCEPT, NOT_A_PICTURE, PALETTE, asBlock, assetsIn, gallerySnippet, hasFiles, imageFiles, imageMarkdown, insertAt, linkSnippet, pastedName } from "./editing";
import type { Snippet } from "./editing";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/wiki";
import { labelled } from "../i18n/join";

export type EditMode = "write" | "split" | "preview";
const MODES = (): ReadonlyArray<[EditMode, string]> => [
  ["write", t("wiki.ed.write")],
  ["split", t("wiki.ed.split")],
  ["preview", t("wiki.ed.preview")],
];
/** Where the member's last choice of Write, Split or Preview is kept on this device. */
const MODE_KEY = "pill.wiki.editor";
/** The narrowest the field may be for Split's two columns: below it, one at a time. */
export const SPLIT_MIN = 680;
/** How long the page beside the words waits after a key before it is drawn again. */
const PREVIEW_WAIT = 160;
/**
 * Whether there is room for Split before the field is measured: a guess from the window (a phone's is never near it),
 * so a phone's first draw is Write alone and never draws the page beside it (nor loads the diagram drawer) for nothing.
 */
const roomy = (): boolean => typeof window === "undefined" || window.innerWidth >= 900;

const savedMode = (): EditMode | null => {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v === "write" || v === "split" || v === "preview" ? v : null;
  } catch {
    return null;
  }
};
const saveMode = (m: EditMode) => {
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {
    /* this visit only */
  }
};

/** An upload under way, or one that failed: said under the field until it is done or put away. */
interface Upload {
  key: number;
  name: string;
  why: string;
}

let uploads = 0;

/**
 * The body of a page being written. `slug`: the page's whole slug (its links read from its folder); `pages`: the
 * wiki's pages (a link to one is live; `scope`: whose wiki, which its pictures are sent to); `value`/`onInput`: the Markdown. `onBusy`: whether a picture is still
 * uploading (Save is refused until it is in).
 */
export function MarkdownField(props: {
  scope: WikiScope;
  slug: () => string;
  pages: () => readonly Row[];
  value: () => string;
  onInput: (v: string) => void;
  onBusy?: (busy: boolean) => void;
  id: string;
}): JSX.Element {
  let ta: HTMLTextAreaElement | undefined;
  let field: HTMLDivElement | undefined;
  let picker: HTMLInputElement | undefined;
  const [chosen, setChosen] = createSignal<EditMode | null>(savedMode(), { ownedWrite: true });
  const [wide, setWide] = createSignal(roomy(), { ownedWrite: true });
  const [shown, setShown] = createSignal(untrack(props.value), { ownedWrite: true });
  const [list, setList] = createSignal<Upload[]>([], { ownedWrite: true });
  const [over, setOver] = createSignal(false, { ownedWrite: true });
  /** What the file picker's pictures are for: one each where the caret is, or a gallery of them. */
  let picking: "image" | "gallery" = "image";
  /** The field gone (the page saved, the edit put away): uploads under way send nothing more and change nothing. */
  let gone = false;
  const stopped = () => gone;
  /**
   * Words written with no textarea (Preview), not yet read back from `props.value`: `value`, written over `base`. Read
   * in their place only while the field still holds `base`; once it holds anything else (they came back, or other
   * words came in) they are dropped. So pictures dropped together in Preview each find the line before theirs.
   */
  let staged: { base: string; value: string } | null = null;

  // Split when the member chose it, or chose nothing and there is room; one at a time on a narrow field.
  const mode = (): EditMode => {
    const m = chosen() ?? (wide() ? "split" : "write");
    return m === "split" && !wide() ? "write" : m;
  };
  const choose = (m: EditMode) => {
    setChosen(m);
    saveMode(m);
    if (m !== "write") setShown(now());
  };

  // The page beside the words follows them a moment after the last key, so typing never waits on a redraw.
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    () => props.value(),
    (v) => {
      if (staged && v !== staged.base) staged = null;
      clearTimeout(timer);
      if (untrack(mode) === "write") return;
      timer = setTimeout(() => setShown(v), PREVIEW_WAIT);
    },
  );
  createEffect(
    () => list().some((u) => !u.why),
    (b) => {
      props.onBusy?.(b);
    },
  );
  // Room for Split or not, as the field is measured; grown into Split, the page beside the words is drawn at once.
  const measure = (width: number) => {
    const w = width >= SPLIT_MIN;
    if (w && !untrack(wide)) setShown(now());
    setWide(w);
  };
  onSettled(() => {
    const ro = typeof ResizeObserver === "function" && field ? new ResizeObserver(([e]) => measure(e?.contentRect.width ?? 0)) : null;
    if (field) {
      measure(field.getBoundingClientRect().width);
      ro?.observe(field);
    }
    return () => {
      gone = true;
      ro?.disconnect();
      clearTimeout(timer);
    };
  });

  /** The textarea while it is on the page: Preview takes it away, and one taken away is never read or written. */
  const live = (): HTMLTextAreaElement | undefined => (ta?.isConnected ? ta : undefined);
  /**
   * The words as the field holds them now: a value just set may not be read back from its signal yet, so the
   * textarea's own, or with none (Preview) the words last written while the field still holds what they were written
   * over.
   */
  const now = (): string => {
    const el = live();
    if (el) return el.value;
    const v = props.value();
    if (staged && staged.base !== v) staged = null;
    return staged ? staged.value : v;
  };

  /** Puts `text` in place of `from`..`to`, as typing would (so Undo takes it back), and chooses `select` after it. */
  const put = (from: number, to: number, text: string, select?: { from: number; to: number }) => {
    const el = live();
    const before = now();
    const expected = insertAt(before, from, to, text).value;
    if (!el) {
      staged = { base: props.value(), value: expected };
      return props.onInput(expected);
    }
    staged = null;
    const typed = document.activeElement === el;
    let done = false;
    if (typed) {
      el.setSelectionRange(from, to);
      // The browser's own insert keeps the field's undo; where there is none, the words are set as typing would.
      try {
        done = document.execCommand("insertText", false, text);
      } catch {
        done = false;
      }
    }
    // Not being typed in, its caret stays where the member left it (`preserve`), moved only by what came before it.
    if (!done) el.setRangeText(text, Math.min(from, before.length), Math.min(to, before.length), typed ? "end" : "preserve");
    if (el.value !== expected) el.value = expected;
    props.onInput(el.value);
    const at = select ? { from: from + select.from, to: from + select.to } : { from: from + text.length, to: from + text.length };
    if (typed) el.setSelectionRange(at.from, at.to);
  };

  /** A toolbar block, put in where the caret is (on lines of its own for a block), its words to type over chosen. */
  const insert = (s: Snippet) => {
    const el = live();
    const from = el ? el.selectionStart : now().length;
    const to = el ? el.selectionEnd : from;
    el?.focus();
    if (!s.block) return put(from, to, s.text, s.select);
    const b = asBlock(now(), from, s.text);
    put(from, to, b.text, { from: b.lead + s.select.from, to: b.lead + s.select.to });
  };

  /**
   * A line saying what is uploading, put in where the caret is (in place of what is chosen, as typing would), each on
   * a line of its own after the one before: the marks, in order.
   */
  const place = (count: number, nameOf: (key: number, i: number) => string): Array<{ key: number; name: string; mark: string }> => {
    const el = live();
    let from = el ? el.selectionStart : now().length;
    let to = el ? el.selectionEnd : from;
    return Array.from({ length: count }, (_, i) => {
      const key = ++uploads;
      const name = nameOf(key, i);
      const mark = t("wiki.ed.uploadingMark", { name, key });
      const b = asBlock(now().slice(0, from) + now().slice(to), from, mark);
      put(from, to, b.text);
      from = to = from + b.text.length;
      return { key, name, mark };
    });
  };
  const failed = (e: unknown) => (e instanceof UploadError ? e.message : t("wiki.pic.notUploaded"));

  /**
   * Pictures sent to the wiki, each said in the text where the caret was until its Markdown takes its place. A paste
   * WebKit hands over late (its HDR screenshot) comes as a promise of its picture, its line put in at once.
   */
  const upload = (files: ReadonlyArray<File | Promise<File | null>>, pasted = false) => {
    const marks = place(files.length, (key, i) => {
      const f = files[i]!;
      return f instanceof File ? (pasted ? pastedName(f, key) : f.name) : pastedName({ name: "", type: "image/png" }, key);
    });
    marks.forEach(({ key, mark, name: said }, i) => {
      const f = files[i]!;
      let name = said;
      setList((l) => [...l, { key, name, why: "" }]);
      void Promise.resolve(f)
        .then((file) => {
          if (!file) throw new UploadError(t("wiki.pic.unreadable"));
          if (!(f instanceof File)) name = pastedName(file, key);
          return uploadWikiImage(scopeKey(props.scope), file, name, { stopped });
        })
        .then(
          (u) => {
            if (gone) return;
            swap(mark, imageMarkdown(u.alt, u.asset));
            setList((l) => l.filter((x) => x.key !== key));
          },
          (e: unknown) => {
            if (gone || e instanceof UploadStopped) return;
            swap(mark, "");
            setList((l) => l.map((x) => (x.key === key ? { ...x, why: failed(e) } : x)));
          },
        );
    });
  };

  /**
   * The words saying a picture is uploading, swapped for its Markdown (or taken out), the caret kept where it was. Its
   * words deleted while it uploaded: the picture goes at the end, on lines of its own, the focus and caret untouched.
   */
  const swap = (mark: string, text: string) => {
    const el = live();
    const v = now();
    const i = v.indexOf(mark);
    const focused = !!el && document.activeElement === el;
    const [s, e] = el ? [el.selectionStart, el.selectionEnd] : [0, 0];
    if (i < 0) {
      if (!text) return;
      put(v.length, v.length, asBlock(v, v.length, text).text);
      if (focused) el.setSelectionRange(s, e);
      return;
    }
    const end = i + mark.length;
    // With nothing put in its place, the blank line it stood on goes too.
    const cut = text ? end : v.slice(end).startsWith("\n") ? end + 1 : end;
    put(i, cut, text);
    if (focused) {
      const shift = (p: number) => (p >= cut ? p + text.length - (cut - i) : p > i ? i + text.length : p);
      el.setSelectionRange(shift(s), shift(e));
    }
  };

  /** A gallery of the page's own pictures, or, with none yet, of pictures picked for it. */
  const gallery = () => {
    const have = assetsIn(now());
    if (have.length) return insert(gallerySnippet(have.slice(0, GALLERY_PICK)));
    picking = "gallery";
    picker?.click();
  };

  const picked = async (files: File[]) => {
    if (picking === "image" || !files.length) return upload(files);
    // A gallery: one line for all its pictures where the caret is, swapped for the block once every one is in.
    picking = "image";
    const chosen = files.slice(0, GALLERY_PICK);
    const name = chosen.length === 1 ? chosen[0]!.name : t("wiki.pic.many", { n: chosen.length });
    const { key, mark } = place(1, () => name)[0]!;
    setList((l) => [...l, { key, name, why: "" }]);
    const done = await Promise.allSettled(chosen.map((f) => uploadWikiImage(scopeKey(props.scope), f, f.name, { stopped })));
    if (gone) return;
    const got = done.flatMap((d) => (d.status === "fulfilled" ? [d.value.asset] : []));
    const lost = done.find((d): d is PromiseRejectedResult => d.status === "rejected" && !(d.reason instanceof UploadStopped));
    swap(mark, got.length ? gallerySnippet(got).text : "");
    setList((l) => (lost ? l.map((x) => (x.key === key ? { ...x, why: failed(lost.reason) } : x)) : l.filter((x) => x.key !== key)));
  };

  /** Files that are no picture the wiki keeps: said under the field, nothing sent. */
  const refuse = (name: string) => setList((l) => [...l, { key: ++uploads, name, why: NOT_A_PICTURE() }]);

  // A link in the page beside the words is never followed: the draft would be left behind.
  const stay = (el: HTMLElement) => {
    el.addEventListener(
      "click",
      (e) => {
        if ((e.target as Element | null)?.closest?.("a[href]")) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      true,
    );
  };

  return (
    <div
      class="wk-mdf"
      ref={(el) => (field = el)}
      data-mode={mode()}
      data-drop={over() ? "" : undefined}
      // Files dropped anywhere on the editor (its words, the preview beside them, its bar) go up as pictures: never
      // opened by the browser in the tab, which would leave the draft behind.
      onDragOver={(e) => {
        if (!hasFiles(e.dataTransfer)) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        setOver(true);
      }}
      // Only leaving the editor itself, not one part of it for another.
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        if (!hasFiles(e.dataTransfer)) return;
        e.preventDefault();
        const all = filesOf(e.dataTransfer);
        const files = imageFiles(all);
        if (files.length) upload(files);
        else refuse(all[0]?.name ?? t("wiki.pic.thatFile"));
      }}
    >
      <div class="wk-mdbar">
        <div class="wk-seg" role="group" aria-label={t("wiki.ed.view")}>
          {/* By its mode: Split comes and goes with the width, and the button in use keeps its place and the focus. */}
          <For each={MODES().filter(([m]) => m !== "split" || wide())} keyed={([m]) => m}>
            {(x) => (
              <button type="button" class="wk-sg" data-mode={x()[0]} aria-pressed={mode() === x()[0] ? "true" : "false"} onClick={() => choose(x()[0])}>
                {x()[1]}
              </button>
            )}
          </For>
        </div>
        <Show when={mode() !== "preview"}>
          <div class="wk-tbs" role="group" aria-label={t("wiki.ed.insert")}>
            <button type="button" class="wk-tb" data-insert="image" aria-label={t("wiki.ed.image")} title={t("wiki.ed.image")} onClick={() => ((picking = "image"), picker?.click())}>
              <Ic i="i-image" class="ic" />
            </button>
            <button type="button" class="wk-tb" data-insert="link" aria-label={t("wiki.ed.link")} title={t("wiki.ed.link")} onClick={() => insert(linkSnippet())}>
              <Ic i="i-link" class="ic" />
            </button>
            <button type="button" class="wk-tb" data-insert="callout" aria-label={t("wiki.ed.callout")} title={t("wiki.ed.callout")} onClick={() => insert(CALLOUT())}>
              <Ic i="i-note" class="ic" />
            </button>
            <button type="button" class="wk-tb" data-insert="palette" aria-label={t("wiki.ed.palette")} title={t("wiki.ed.palette")} onClick={() => insert(PALETTE())}>
              <Ic i="i-draw" class="ic" />
            </button>
            <button type="button" class="wk-tb" data-insert="gallery" aria-label={t("wiki.ed.gallery")} title={t("wiki.ed.gallery")} onClick={gallery}>
              <Ic i="i-img" class="ic" />
            </button>
          </div>
        </Show>
        <input
          ref={(el) => (picker = el)}
          type="file"
          class="sr"
          tabindex="-1"
          aria-hidden="true"
          accept={IMAGE_ACCEPT}
          multiple
          onChange={(e) => {
            const files = [...(e.currentTarget.files ?? [])];
            e.currentTarget.value = "";
            void picked(files);
          }}
        />
      </div>
      <div class="wk-mdp">
        <Show when={mode() !== "preview"}>
          <textarea
            ref={(el) => (ta = el)}
            name="body"
            id={`${props.id}-in`}
            class="wk-mono wk-body-in"
            aria-label={t("wiki.body")}
            spellcheck="true"
            placeholder={t("wiki.ed.bodyHint")}
            value={props.value()}
            onInput={(e) => props.onInput(e.currentTarget.value)}
            onPaste={(e) => {
              // Files only when they are what was meant: a spreadsheet's cells, or a document's words, paste as words.
              const all = pastedFiles(e.clipboardData);
              // WebKit's HDR screenshot, a paste of no file: read through the trap, never cancelled (WebKit would then
              // hand over no picture), and kept from anyone else.
              if (!all.length) {
                if (captureGhostFilePaste(e, (works) => !gone && upload(works, true))) e.stopPropagation();
                return;
              }
              e.preventDefault();
              const files = imageFiles(all);
              if (files.length) upload(files, true);
              else refuse(all[0]!.name);
            }}
          />
        </Show>
        <Show when={mode() !== "write"}>
          <div class="wk-pv" ref={stay} aria-label={t("wiki.ed.preview")} role="region" tabindex="0">
            <Show when={shown().trim()} fallback={<p class="wk-nil">{t("wiki.ed.nothing")}</p>}>
              <WikiBody scope={props.scope} slug={props.slug()} body={shown()} pages={props.pages} id={`${props.id}-pv`} backlinks={false} />
            </Show>
          </div>
        </Show>
      </div>
      <Show when={list().length}>
        <ul class="wk-ups">
          <For each={list()} keyed={(u) => u.key}>
            {(u) => (
              <li class="wk-up" data-failed={u().why ? "" : undefined} role={u().why ? "alert" : "status"}>
                <Show when={u().why} fallback={<span>{t("wiki.ed.uploading", { name: u().name })}</span>}>
                  <Ic i="i-warn" class="ic" />
                  <span>
                    {labelled(u().name, u().why)}
                  </span>
                  <button type="button" class="wk-lk" onClick={() => setList((l) => l.filter((x) => x.key !== u().key))}>
                    {t("wiki.w.dismiss")}
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}
