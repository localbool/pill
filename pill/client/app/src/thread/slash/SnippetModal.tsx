// The snippets of a place (waves/active #45451, #72710): reached from the composer's `/` list (`/snippet`, Manage
// snippets, Save draft as snippet). A soft modal on a desktop or a tablet, a sheet from the bottom on a phone
// (`kit/Sheet`): one card for each snippet, its name, its slug and the first of its words, put in at the composer's caret
// with one press, changed or taken off (with Undo); New and the draft kept as one at its foot, always in reach; a filter
// once there are enough to look through. One is written in a borderless composer of its own, with the way back to the
// list, its trail, before the title.

import { For, Show, createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Crumbs } from "../../kit/Crumbs";
import { Sheet } from "../../kit/Sheet";
import { Btn, IconBtn } from "../../kit/Button";
import { Field } from "../../kit/Field";
import { Search } from "../../kit/Search";
import { TOAST_ACTION_MS } from "../../kit/say";
import { dismissToast, toast } from "../../kit/Toast";
import { Ic } from "../../ui";
import { useTouchOnlyPointer } from "../composerKeys";
import { RESERVED_SLUGS } from "./registry";
import { backInForm, deleteSnippet, linesWord, normalizeSlug, restoreSnippet, saveSnippet, searchSnippets, snippetLines, snippetNotSynced, snippetTaken, snippetTooLong, snippetWhyNot, snippetsOf, uniqueSlug, NOT_SYNCED, SLUG_MOST, TITLE_MOST, TOO_LONG } from "./snippets";
import type { Snippet } from "./snippets";
import { t } from "../../i18n/t";
import "../../i18n/catalogs/en/composer";
import type { Key } from "../../i18n/types";

/** A slug as it is typed: what a slug may hold, a dash at its end kept (`normalizeSlug` trims it once saved). */
const typedSlug = (v: string): string =>
  v
    .toLowerCase()
    .replace(/^\/+/, "")
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .slice(0, SLUG_MOST);

/** A list this long is looked through: it has a filter, and a height of its own that typing in it never moves. */
const FILTER_FROM = 6;

/** A list's or a heading's mark at a line's start, with what a checkbox adds. */
const MARK = /^(?:[-*+•]|\d+[.)]|#{1,6}|>)(?:\s+(?:\[[ xX]\]\s*)?|$)/;
/**
 * What a card shows of a snippet's words, run on as one: no blank line, no list mark, no `{{cursor}}`, and not the first
 * line where the title says it already, as it is written (the title a snippet with none was given) or as it is shown.
 */
function previewOf(s: Snippet): string {
  const lines = s.body
    .slice(0, 1200)
    .split(/\r?\n/)
    .map((l) => ({ written: l.trim(), shown: l.replaceAll("{{cursor}}", "").trim().replace(MARK, "").trim() }))
    .filter((l) => l.shown);
  if (lines.length > 1 && (lines[0]!.written === s.title || lines[0]!.shown === s.title)) lines.shift();
  return lines.reduce((said, { shown: l }) => (said ? `${said}${/[.,:;!?]$/.test(said) ? " " : " · "}${l}` : l), "");
}
/** The title a snippet with none is saved under: its words' first line (`saveSnippet`). */
const titleOf = (body: string): string => body.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, TITLE_MOST) ?? "";

/** What is wrong with the one written, and where it is said: beside the slug, or at the composer's foot, of the prompt itself
 *  or of the save alone (nothing in the form is wrong then). */
type Wrong = { at: "slug" | "prompt" | "save"; text: string };
/** Where what `snippetTaken` answers is said, and as what: the Slug label stands beside it. */
const wrongOf = (no: string): Wrong => (no === "Slug taken" ? { at: "slug", text: "Taken" } : { at: no === TOO_LONG ? "prompt" : "save", text: no });

/** Why, as it is drawn: `snippets.ts` tells one from another by its English. */
const SAYS = {
  Taken: "composer.snippet.taken",
  "Slug taken": "composer.snippet.slugTaken",
  "Prompt required": "composer.snippet.noPrompt",
  "Prompt over 16 KB": "composer.snippet.tooLong",
  "Snippet limit reached": "composer.snippet.limit",
  "Project archived": "composer.snippet.archived",
  "Not synced": "composer.snippet.local",
} as const satisfies Record<string, Key>;
const whySaid = (no: string): string => (Object.hasOwn(SAYS, no) ? t(SAYS[no as keyof typeof SAYS]) : no);

/** What the modal opens on: the list, or a new snippet with the composer's words (if any) as its own. */
export type SnippetStart = "list" | "save-draft";

export function SnippetModal(props: {
  open: boolean;
  /** Whose snippets (`snippetScope`). */
  scope: string;
  /** `Project` or `Home`: the token the list is labelled with. */
  scopeLabel: string;
  /** The composer's words as they stand: Save draft as snippet takes them. */
  draft: string;
  start: SnippetStart;
  onInsert: (s: Snippet) => void;
  onClose: () => void;
}): JSX.Element {
  const [query, setQuery] = createSignal("", { ownedWrite: true });
  // The one written: a new one (no id) or one changed; null shows the list.
  const [editing, setEditing] = createSignal<{ id?: string; title: string; slug: string; body: string } | null>(null, { ownedWrite: true });
  const [why, setWhy] = createSignal<Wrong | null>(null, { ownedWrite: true });
  const wrongAt = (at: Wrong["at"]) => why()?.at === at;
  const all = () => snippetsOf(props.scope);
  const shown = createMemo(() => searchSnippets(all(), query()));
  let body: HTMLTextAreaElement | undefined;
  const bodyId = `snp-b-${Math.random().toString(36).slice(2, 8)}`;
  // A finger alone: nothing opened or gone back to takes the focus into a field, so no keyboard rises over the list.
  const touch = useTouchOnlyPointer();
  const focusSoon = (sel: string) => setTimeout(() => document.querySelector<HTMLElement>(`.snp-sheet ${sel}`)?.focus({ preventScroll: true }));
  /**
   * The list's focus: the filter, else the list, else New. Never a snippet: the Enter that opened this, still down or
   * pressed twice, would put it in. A finger's goes to Close, as any sheet's does.
   */
  const listFocus = () => (touch() ? ".u-sheet-x" : ":is(.snp-search input, .snp-list, .snp-new)");
  /** Back on the list with the snippet `id` in view, the focus on it. */
  const showList = (id?: string) =>
    setTimeout(() => {
      const row = [...document.querySelectorAll<HTMLElement>(".snp-sheet .snp-row")].find((r) => r.dataset.snp === id);
      row?.scrollIntoView({ block: "nearest" });
      const to = (!touch() && row?.querySelector<HTMLElement>(".snp-ins")) || document.querySelector<HTMLElement>(`.snp-sheet ${listFocus()}`);
      to?.focus({ preventScroll: true });
    });
  /** Down and Up, from the filter or the list, go through the snippets; Up from the first goes back to the filter. */
  const step = (ev: KeyboardEvent) => {
    const cards = [...document.querySelectorAll<HTMLElement>(".snp-sheet .snp-ins")];
    const at = cards.findIndex((c) => c.parentElement!.contains(ev.target as Node));
    const down = ev.key === "ArrowDown";
    if (at < 0 && !down) return;
    ev.preventDefault();
    const to = down ? cards[at + 1] : (cards[at - 1] ?? document.querySelector<HTMLElement>(".snp-sheet .snp-search input"));
    to?.focus({ preventScroll: true });
    to?.scrollIntoView({ block: "nearest" });
  };
  // Enter puts a snippet in as it is let go, and only where it was pressed: one held never closes this and goes on, in
  // the composer it leaves the focus to, to send what it put in.
  let pressed: HTMLElement | null = null;
  const listKeyDown = (ev: KeyboardEvent) => {
    // A key the IME holds (229, as `shouldSubmitOnEnter`) picks among its words: never a snippet, nor an Enter let go.
    if (ev.isComposing || ev.keyCode === 229) return void (pressed = null);
    const at = ev.target as HTMLElement;
    if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && at.closest(".snp-list, .snp-search")) return step(ev);
    if (ev.key !== "Enter") return;
    const puts = at.matches(".snp-ins, .snp-search input");
    if (puts || ev.repeat) ev.preventDefault();
    if (puts && !ev.repeat) pressed = at;
  };
  const listKeyUp = (ev: KeyboardEvent) => {
    if (ev.key !== "Enter") return;
    const at = pressed;
    pressed = null;
    if (!at || at !== ev.target) return;
    if (at.matches(".snp-ins")) return at.click();
    // From the filter, the first it found; one with nothing typed asks for none.
    const first = query().trim() ? shown()[0] : undefined;
    if (first) props.onInsert(first);
  };
  /** A held Enter writes lines in the prompt; anywhere else in the form it does nothing more (never a save not asked for). */
  const formKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === "Enter" && ev.repeat && !(ev.target instanceof HTMLTextAreaElement)) ev.preventDefault();
  };
  // Opened afresh: on the list, or on a new snippet holding the draft.
  createEffect(
    () => props.open,
    (open) => {
      if (!open) return;
      setQuery("");
      setWhy(null);
      const start = untrack(() => props.start);
      const draft = untrack(() => props.draft).trim();
      // A new one: the draft as its words, or empty to write.
      setEditing(start === "save-draft" ? { title: "", slug: "", body: draft } : null);
    },
  );
  const startNew = (words = "") => {
    setWhy(null);
    setEditing({ title: "", slug: "", body: words });
    focusSoon(".snp-title input");
  };
  const startEdit = (s: Snippet) => {
    // One the hub does not take opens with why, as it came back in its form when it was refused.
    const no = untrack(() => snippetWhyNot(s));
    setWhy(no ? wrongOf(no) : null);
    setEditing({ id: s.id, title: s.title, slug: s.slug, body: s.body });
    // One changed is read first: under a finger its words are not covered by a keyboard.
    focusSoon(touch() ? ".u-cr-a" : ".snp-title input");
  };
  const back = (id = editing()?.id) => {
    setEditing(null);
    setWhy(null);
    showList(id);
  };
  const patch = (p: Partial<{ title: string; slug: string; body: string }>) => {
    const e = editing();
    if (e) setEditing({ ...e, ...p });
    // Said until what it is of is changed: a slug's by the slug, a prompt's by the prompt, the save's by anything.
    const at = untrack(why)?.at;
    if (at === "save" || (at === "slug" && p.slug !== undefined) || (at === "prompt" && p.body !== undefined)) setWhy(null);
  };
  /** The slug it is saved under where the one typed is another snippet's or a command's; empty where it is its own. */
  const slugInstead = () => {
    const e = editing();
    const typed = e ? normalizeSlug(e.slug) : "";
    if (!e || !typed) return "";
    const will = uniqueSlug(typed, all().filter((s) => s.id !== e.id).map((s) => s.slug), RESERVED_SLUGS);
    return will === typed ? "" : will;
  };
  const save = () => {
    const e = editing();
    if (!e) return;
    if (!e.body.trim()) {
      setWhy({ at: "prompt", text: "Prompt required" });
      body?.focus();
      return;
    }
    // Where the hub keeps snippets it holds shorter ones than this device could.
    if (snippetTooLong(e.body)) {
      setWhy({ at: "prompt", text: TOO_LONG });
      body?.focus();
      return;
    }
    const scope = props.scope;
    const saved = saveSnippet(scope, e);
    if (!saved) return;
    // Refused by the hub after all (its slug taken on another device, say): back in its form with why, or said where
    // the form is gone. It stays on this device as it was saved. Either way the word that it was saved goes.
    const told = `snp-${saved.id}`;
    void snippetTaken(saved.id).then((no) => {
      if (!no) return;
      if (!backInForm({ scope }, { open: props.open, writing: !!untrack(editing), scope: props.scope })) {
        // Why first: a long title is what is cut.
        const subtitle = no === NOT_SYNCED ? saved.title : `${whySaid(no)} · ${saved.title}`;
        return void toast({ id: told, text: t("composer.snippet.notSynced"), subtitle, tone: "fault", duration: TOAST_ACTION_MS });
      }
      dismissToast(told);
      const wrong = wrongOf(no);
      setEditing({ id: saved.id, title: saved.title, slug: saved.slug, body: saved.body });
      setWhy(wrong);
      // To what is to be changed, or pressed again; under a finger to no field, so no keyboard rises.
      focusSoon(touch() ? ".u-cr-a" : { slug: ".snp-slugf input", prompt: ".snp-b", save: ".snp-save" }[wrong.at]);
    });
    toast({ id: told, text: t(e.id ? "composer.snippet.saved" : "composer.snippet.added"), subtitle: saved.slug ? `/${saved.slug}` : saved.title });
    back(saved.id);
  };
  const remove = (s: Snippet) => {
    const scope = props.scope;
    const near = shown();
    const at = near.findIndex((x) => x.id === s.id);
    const gone = deleteSnippet(scope, s.id);
    if (!gone) return;
    // Its button goes with it: the focus to the snippet that takes its place, or the one before.
    showList((near[at + 1] ?? near[at - 1])?.id);
    toast({ text: t("composer.snippet.deleted"), subtitle: s.title, actions: [{ label: t("composer.box.undo"), run: () => restoreSnippet(scope, gone.snippet, gone.at) }], undoShortcut: true });
  };
  const count = () => (all().length ? `${props.scopeLabel} · ${all().length}` : props.scopeLabel);
  // Kept until this closes: a snippet deleted never takes the field from under the words in it, nor moves the window.
  const filters = createMemo<boolean>((was) => props.open && (!!was || all().length >= FILTER_FROM));
  const newBtn = (kind: "" | "pri") => (
    <Btn kind={kind} class="snp-new" icon="i-plus" onClick={() => startNew()}>
      {t("composer.snippet.new")}
    </Btn>
  );
  const draftBtn = (kind: "" | "quiet") => (
    <Show when={props.draft.trim()}>
      <Btn kind={kind} class="snp-from" icon="i-save" onClick={() => startNew(props.draft.trim())}>
        {t("composer.snippet.draft")}
      </Btn>
    </Show>
  );
  return (
    <Sheet
      open={props.open}
      lead={<Crumbs trail={editing() ? [{ key: "snippets", to: null, run: () => back(), label: t("composer.snippet.names"), icon: { kind: "sprite", i: "i-doc" }, pending: false }] : []} />}
      title={
        <Show
          when={editing()}
          fallback={
            <span class="snp-n">
              <span class="snp-k">{t("composer.snippet.names")}</span> <span class="snp-count num">{count()}</span>
            </span>
          }
        >
          {(e) => <>{t(e().id ? "composer.snippet.edit" : "composer.snippet.new")}</>}
        </Show>
      }
      onClose={props.onClose}
      class="snp-sheet"
      initialFocus={props.start === "save-draft" ? ".snp-title input" : listFocus()}
    >
      <Show
        when={editing()}
        fallback={
          <div class="snp-list-v" onKeyDown={listKeyDown} onKeyUp={listKeyUp}>
            <Show
              when={all().length}
              fallback={
                <div class="snp-none">
                  <Ic i="i-words" class="ic" />
                  <p>{t("composer.snippet.none")}</p>
                  <div class="snp-none-a">
                    {draftBtn("")}
                    {newBtn("pri")}
                  </div>
                </div>
              }
            >
              <Show when={filters()}>
                <Search class="snp-search" label={t("composer.snippet.filter")} value={query()} onInput={setQuery} controls="snp-list" />
              </Show>
              <Show
                when={shown().length}
                fallback={
                  <div class="snp-none">
                    <p role="status">{t("composer.snippet.noMatches")}</p>
                    <div class="snp-none-a">
                      <Btn
                        class="snp-clear"
                        onClick={() => {
                          setQuery("");
                          focusSoon(listFocus());
                        }}
                      >
                        {t("composer.snippet.clear")}
                      </Btn>
                    </div>
                  </div>
                }
              >
                <ul class="snp-list" id="snp-list" aria-label={t("composer.snippet.names")} tabindex={-1}>
                  <For each={shown()} keyed={(s) => s.id}>
                    {(s) => {
                      const unsynced = createMemo(() => snippetNotSynced(s()));
                      return (
                        <li class="snp-row" data-snp={s().id}>
                          <button type="button" class="snp-ins" aria-label={t(unsynced() ? "composer.snippet.insertLocal" : "composer.snippet.insert", { title: s().title })} onClick={() => props.onInsert(s())}>
                            <span class="snp-hd">
                              <span class="snp-t">{s().title}</span>
                              <Show when={s().slug || snippetLines(s().body) > 1 || unsynced()}>
                                <span class="snp-m">
                                  <Show when={s().slug}>
                                    <code class="snp-slug">/{s().slug}</code>
                                  </Show>
                                  <Show when={snippetLines(s().body) > 1}>
                                    <span class="snp-l num">{linesWord(s().body)}</span>
                                  </Show>
                                  <Show when={unsynced()}>
                                    <span class="snp-ns">{t("composer.snippet.local")}</span>
                                  </Show>
                                </span>
                              </Show>
                            </span>
                            <span class="snp-p">{previewOf(s())}</span>
                          </button>
                          <span class="snp-x u-on-float">
                            <IconBtn class="snp-ed" icon="i-edit" label={t("composer.snippet.editOf", { title: s().title })} tip={t("composer.box.edit")} onClick={() => startEdit(s())} />
                            <IconBtn class="snp-rm" icon="i-trash" label={t("composer.snippet.deleteOf", { title: s().title })} tip={t("composer.snippet.delete")} onClick={() => remove(s())} />
                          </span>
                        </li>
                      );
                    }}
                  </For>
                </ul>
              </Show>
              <div class="snp-f">
                {draftBtn("quiet")}
                {newBtn("")}
              </div>
            </Show>
          </div>
        }
      >
        {(e) => (
          <form
            class="snp-form"
            onKeyDown={formKeyDown}
            onSubmit={(ev) => {
              ev.preventDefault();
              save();
            }}
          >
            <div class="snp-title">
              <Field label={t("composer.snippet.title")} value={e().title} placeholder={titleOf(e().body) || t("composer.snippet.titleHint")} onInput={(v) => patch({ title: v.slice(0, TITLE_MOST) })} />
            </div>
            <div class="snp-slugf">
              <Field label={t("composer.snippet.slug")} mono value={e().slug} placeholder="release" error={wrongAt("slug") ? whySaid(why()!.text) : undefined} onInput={(v) => patch({ slug: typedSlug(v) })} />
              <span class="snp-will" role="status">
                <Show when={slugInstead()}>
                  {(will) => (
                    <>
                      <span>{t("composer.snippet.savesAs")}</span>{" "}
                      <code>
                        <span class="snp-wb">/{will().replace(/-\d+$/, "")}</span>
                        <span>{will().match(/-\d+$/)?.[0]}</span>
                      </code>
                    </>
                  )}
                </Show>
              </span>
            </div>
            <div class="u-field snp-pf">
              <label for={bodyId}>{t("composer.snippet.prompt")}</label>
              <div class="snp-comp u-on-float" data-state={wrongAt("prompt") ? "error" : undefined}>
                <textarea
                  ref={(el) => {
                    body = el;
                    // The caret at the words' start: the first key never jumps to their last line.
                    el.value = untrack(() => e().body);
                    el.setSelectionRange(0, 0);
                  }}
                  id={bodyId}
                  class="snp-b"
                  aria-invalid={wrongAt("prompt") ? "true" : undefined}
                  aria-describedby={wrongAt("prompt") ? `${bodyId}-why` : undefined}
                  placeholder={t("composer.snippet.promptHint", { mark: "{{cursor}}" })}
                  onInput={(ev) => patch({ body: (ev.currentTarget as HTMLTextAreaElement).value })}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
                      ev.preventDefault();
                      save();
                    }
                  }}
                />
                <div class="snp-a">
                  <Show when={snippetLines(e().body) > 1}>
                    <span class="snp-l num">{linesWord(e().body)}</span>
                  </Show>
                  <Show when={why() && !wrongAt("slug")}>
                    <span class="snp-why" id={`${bodyId}-why`} role="alert">
                      {whySaid(why()?.text ?? "")}
                    </span>
                  </Show>
                  <span class="snp-sp" />
                  <Btn kind="quiet" class="snp-cancel" onClick={() => back()}>
                    {t("composer.box.cancel")}
                  </Btn>
                  <Btn kind="pri" type="submit" class="snp-save">
                    {t("composer.box.save")}
                  </Btn>
                </div>
              </div>
            </div>
          </form>
        )}
      </Show>
    </Sheet>
  );
}
