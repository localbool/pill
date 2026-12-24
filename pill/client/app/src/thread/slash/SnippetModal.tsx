// The snippets of a place (waves/active #45451): reached from the composer's `/` list (`/snippet`, Manage snippets,
// Save draft as snippet). A soft modal on a desktop or a tablet, a sheet from the bottom on a phone (`kit/Sheet`): the
// list, filtered as typed, each snippet put in at the composer's caret with one press, changed or taken off (with
// Undo); a new one written in a borderless composer of its own, the draft given as its words when asked.

import { For, Show, createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Sheet } from "../../kit/Sheet";
import { Btn, IconBtn } from "../../kit/Button";
import { Field } from "../../kit/Field";
import { Search } from "../../kit/Search";
import { toast } from "../../kit/Toast";
import { Ic } from "../../ui";
import { RESERVED_SLUGS } from "./registry";
import { deleteSnippet, linesWord, restoreSnippet, saveSnippet, searchSnippets, snippetsOf, uniqueSlug, SLUG_MOST, TITLE_MOST } from "./snippets";
import type { Snippet } from "./snippets";

/** A slug as it is typed: what a slug may hold, a dash at its end kept (`normalizeSlug` trims it once saved). */
const typedSlug = (v: string): string =>
  v
    .toLowerCase()
    .replace(/^\/+/, "")
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .slice(0, SLUG_MOST);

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
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  const all = () => snippetsOf(props.scope);
  const shown = createMemo(() => searchSnippets(all(), query()));
  let body: HTMLTextAreaElement | undefined;
  const bodyId = `snp-b-${Math.random().toString(36).slice(2, 8)}`;
  const focusSoon = (sel: string) => setTimeout(() => document.querySelector<HTMLElement>(`.snp-sheet ${sel}`)?.focus({ preventScroll: true }));
  // Opened afresh: on the list, or on a new snippet holding the draft.
  createEffect(
    () => props.open,
    (open) => {
      if (!open) return;
      setQuery("");
      setWhy("");
      const start = untrack(() => props.start);
      const draft = untrack(() => props.draft).trim();
      // A new one: the draft as its words, or empty to write.
      setEditing(start === "save-draft" ? { title: "", slug: "", body: draft } : null);
    },
  );
  const startNew = (words = "") => {
    setWhy("");
    setEditing({ title: "", slug: "", body: words });
    focusSoon(".snp-title input");
  };
  const startEdit = (s: Snippet) => {
    setWhy("");
    setEditing({ id: s.id, title: s.title, slug: s.slug, body: s.body });
    focusSoon(".snp-title input");
  };
  const back = () => {
    setEditing(null);
    setWhy("");
    focusSoon(".snp-search input");
  };
  const patch = (p: Partial<{ title: string; slug: string; body: string }>) => {
    const e = editing();
    if (e) setEditing({ ...e, ...p });
    setWhy("");
  };
  /** The slug as it will be saved: its own, made unique among the place's and the app's. */
  const slugWillBe = () => {
    const e = editing();
    if (!e) return "";
    return uniqueSlug(e.slug, all().filter((s) => s.id !== e.id).map((s) => s.slug), RESERVED_SLUGS);
  };
  const save = () => {
    const e = editing();
    if (!e) return;
    if (!e.body.trim()) {
      setWhy("Body required");
      body?.focus();
      return;
    }
    const saved = saveSnippet(props.scope, e);
    if (!saved) return;
    toast({ text: e.id ? "Snippet saved" : "Snippet added", subtitle: saved.slug ? `/${saved.slug}` : saved.title });
    back();
  };
  const remove = (s: Snippet) => {
    const scope = props.scope;
    const gone = deleteSnippet(scope, s.id);
    if (!gone) return;
    toast({ text: "Snippet deleted", subtitle: s.title, actions: [{ label: "Undo", run: () => restoreSnippet(scope, gone.snippet, gone.at) }], undoShortcut: true });
  };
  const count = () => {
    const n = all().length;
    return `${n} ${n === 1 ? "snippet" : "snippets"} · ${props.scopeLabel}`;
  };
  return (
    <Sheet
      open={props.open}
      title={editing() ? (editing()!.id ? "Edit snippet" : "New snippet") : "Snippets"}
      onClose={props.onClose}
      class="snp-sheet"
      initialFocus={props.start === "save-draft" ? ".snp-title input" : ".snp-search input"}
    >
      <Show
        when={editing()}
        fallback={
          <div class="snp-list-v">
            <div class="snp-bar">
              <Search class="snp-search" label="Filter snippets" value={query()} onInput={setQuery} controls="snp-list" />
            </div>
            <div class="snp-meta">
              <span class="snp-count num">{count()}</span>
              <span class="snp-sp" />
              <Show when={props.draft.trim()}>
                <Btn kind="quiet" class="snp-from" icon="i-save" onClick={() => startNew(props.draft.trim())}>
                  Save draft
                </Btn>
              </Show>
              <Btn kind="pri" class="snp-new" icon="i-plus" onClick={() => startNew()}>
                New
              </Btn>
            </div>
            <Show
              when={shown().length}
              fallback={
                <p class="snp-empty">
                  <Ic i="i-words" class="ic" />
                  <span>{all().length ? "No matches" : "No snippets"}</span>
                </p>
              }
            >
              <ul class="snp-list" id="snp-list" aria-label="Snippets">
                <For each={shown()} keyed={(s) => s.id}>
                  {(s) => (
                    <li class="snp-row">
                      <button type="button" class="snp-ins" aria-label={`Insert ${s().title}`} onClick={() => props.onInsert(s())}>
                        <Ic i="i-words" class="ic s snp-ic" />
                        <span class="snp-t">{s().title}</span>
                        <Show when={s().slug}>
                          <code class="snp-slug">/{s().slug}</code>
                        </Show>
                        <span class="snp-l num">{linesWord(s().body)}</span>
                      </button>
                      <IconBtn class="snp-x" icon="i-edit" label={`Edit ${s().title}`} onClick={() => startEdit(s())} />
                      <IconBtn class="snp-x" icon="i-trash" label={`Delete ${s().title}`} onClick={() => remove(s())} />
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </div>
        }
      >
        {(e) => (
          <form
            class="snp-form"
            onSubmit={(ev) => {
              ev.preventDefault();
              save();
            }}
          >
            <div class="snp-title">
              <Field label="Title" value={e().title} placeholder="Release checklist" onInput={(v) => patch({ title: v.slice(0, TITLE_MOST) })} />
            </div>
            <div class="snp-slugf">
              <Field label="Slug" mono value={e().slug} placeholder="release" onInput={(v) => patch({ slug: typedSlug(v) })} />
              <Show when={slugWillBe()}>
                <span class="snp-slug snp-will" aria-label={`Typed as /${slugWillBe()}`}>
                  /{slugWillBe()}
                </span>
              </Show>
            </div>
            <div class="u-field snp-pf">
            <label for={bodyId}>Prompt</label>
            <div class="snp-comp u-on-float" data-state={why() ? "error" : undefined}>
              <textarea
                ref={(el) => {
                  body = el;
                  // The caret at the words' start: the first key never jumps to their last line.
                  el.value = untrack(() => e().body);
                  el.setSelectionRange(0, 0);
                }}
                id={bodyId}
                class="snp-b"
                aria-invalid={why() ? "true" : undefined}
                placeholder="Prompt text"
                onInput={(ev) => patch({ body: (ev.currentTarget as HTMLTextAreaElement).value })}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
                    ev.preventDefault();
                    save();
                  }
                }}
              />
              <div class="snp-a">
                <span class="snp-l num">{linesWord(e().body)}</span>
                <Show when={why()}>
                  <span class="snp-why" role="alert">
                    {why()}
                  </span>
                </Show>
                <span class="snp-sp" />
                <Btn kind="quiet" class="snp-cancel" onClick={back}>
                  Cancel
                </Btn>
                <Btn kind="pri" type="submit" class="snp-save">
                  Save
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
