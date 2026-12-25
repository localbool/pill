// The few controls the vault's pages and its Add source sheet share (VS-3R), so every setting lines up on the same two
// edges: a setting's name (and at most one quiet line under it) on the start edge, its one control on the end edge;
// a segmented choice always the same width; a list of names in one full-width field; and what is rarely needed folded
// under a row that says what it comes to.

import { For, Show, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { domainFromInput } from "@pill/sync";
import { Ic } from "../ui";
import { Seg } from "../kit/Field";
import { Btn } from "../kit/Button";
import { toast } from "../kit/Toast";
import { SwitchIn } from "./Form";
import type { Wrote } from "./Form";

/** One setting: its name, a quiet line, and the control it ends with. `sub`: it belongs to the row over it. */
export function SetRow(props: { name: JSX.Element | string; id?: string; line?: JSX.Element | string; sub?: boolean; fault?: string; data?: Record<`data-${string}`, string>; children?: JSX.Element }): JSX.Element {
  return (
    <li {...(props.data ?? {})}>
      <div class="us-row vt-set-r" data-sub={props.sub ? "" : undefined}>
        <span class="vt-set-t">
          <span class="vt-set-n" id={props.id}>
            {props.name}
          </span>
          <Show when={props.fault || props.line}>
            <span class={props.fault ? "vt-set-l fault" : "vt-set-l"} role={props.fault ? "alert" : undefined}>
              {props.fault || props.line}
            </span>
          </Show>
        </span>
        <span class="vt-set-e">{props.children}</span>
      </div>
    </li>
  );
}

/**
 * A setting that is a choice of two or three, written at once. What it shows is its owner's to keep: a source's page draws
 * a change before the hub has it, and takes it back when refused (`vaultWrites.ts`). `locked`: said, not offered.
 */
export function SegRow<T extends string>(props: { name: string; value: T; options: ReadonlyArray<{ value: T; name: string }>; onChange: (v: T) => Promise<Wrote>; locked?: boolean; data?: string; line?: JSX.Element | string }): JSX.Element {
  const pick = async (v: T) => {
    const w = await props.onChange(v);
    if (w !== true) toast({ text: typeof w === "string" ? w : "Not saved", tone: "fault" });
  };
  return (
    <SetRow name={props.name} line={props.line} data={props.data ? { "data-seg": props.data } : undefined}>
      <Show when={props.locked} fallback={<Seg label={props.name} class="vt-seg" value={props.value} options={props.options} onChange={(v) => void pick(v)} />}>
        <span class="vt-val">{props.options.find((o) => o.value === props.value)?.name}</span>
      </Show>
    </SetRow>
  );
}

/**
 * A list of names (websites, a manager's vaults) kept in one field: what is in it as chips, then where the next is
 * typed; empty, the field says in its placeholder what that means. Each change is written at once: Enter, a comma,
 * Add, or leaving the field. `domains`: what is typed is read as a website (`https://www.github.com/x` is
 * `www.github.com`). `offers`: likely ones, a press each, while they are not in the list.
 *
 * A change is what to do to the list, never the list as it was drawn: two made close together both stand.
 */
export type ListEdit = (now: readonly string[]) => string[];
export function TokenField(props: { id: string; name: string; value: readonly string[]; onChange: (edit: ListEdit) => Promise<Wrote>; placeholder: string; line?: string; domains?: boolean; check?: (v: string) => string; why?: string; offers?: readonly string[]; optional?: boolean }): JSX.Element {
  let field: HTMLInputElement | undefined;
  const [typed, setTyped] = createSignal("");
  const [own, setOwn] = createSignal("");
  const why = () => own() || props.why || "";
  const write = async (edit: ListEdit) => {
    const w = await props.onChange(edit);
    setOwn(w === true ? "" : typeof w === "string" ? w : "Not saved");
    return w === true;
  };
  const drop = (v: string) => void write((now) => now.filter((x) => x !== v));
  const put = (text: string) => {
    setTyped(text);
    if (field) field.value = text;
  };
  const add = async () => {
    // The field's own words, not the signal's: Enter in the same moment as a paste is ahead of it.
    const raw = (field?.value ?? typed()).trim();
    if (!raw) return;
    const more: string[] = [];
    for (const part of props.domains ? raw.split(/[\s,]+/) : [raw]) {
      if (!part) continue;
      const v = props.domains ? domainFromInput(part) : part.slice(0, 80);
      if (!v) return void setOwn("Not a website");
      const bad = props.check?.(v) ?? "";
      if (bad) return void setOwn(bad);
      if (!props.value.includes(v) && !more.includes(v)) more.push(v);
    }
    // Free for the next one at once; one refused comes back to be put right, unless another is being typed.
    put("");
    if (more.length && !(await write((now) => [...now, ...more.filter((v) => !now.includes(v))])) && !field?.value) put(raw);
  };
  const offers = () => (props.offers ?? []).filter((o) => !props.value.includes(o));
  return (
    <div class="vt-tf" data-chips={props.id}>
      <label class="vt-tf-n" for={`${props.id}-in`}>
        {props.name}
        <Show when={props.optional}>
          <span class="vf-opt">Optional</span>
        </Show>
      </label>
      <Show when={props.line}>
        <p class="vt-tf-l" id={`${props.id}-l`}>
          {props.line}
        </p>
      </Show>
      {/* The whole field is where it is typed: a press beside the chips puts the caret in it. */}
      <div class="vt-tf-f" data-state={why() ? "error" : undefined} onClick={(e) => e.target === e.currentTarget && field?.focus()}>
        <For each={props.value}>
          {(v) => (
            <span class="vt-tk">
              <span class="vt-tk-t">{v}</span>
              <button type="button" class="vt-tk-x" aria-label={`Remove ${v}`} onClick={() => drop(v)}>
                <Ic i="i-x" class="u-ic" />
              </button>
            </span>
          )}
        </For>
        <input
          id={`${props.id}-in`}
          ref={(el) => (field = el)}
          class="vt-tf-in"
          value={typed()}
          placeholder={props.value.length ? "Add another" : props.placeholder}
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          inputmode={props.domains ? "url" : "text"}
          enterkeyhint="done"
          aria-invalid={why() ? "true" : undefined}
          aria-describedby={why() ? `${props.id}-h` : props.line ? `${props.id}-l` : undefined}
          onInput={(e) => (setTyped(e.currentTarget.value), setOwn(""))}
          onKeyDown={(e) => {
            if (e.key === "Enter" || (e.key === "," && props.domains)) (e.preventDefault(), void add());
            // One press, one entry: a key held to clear what was typed never goes on into what is kept.
            else if (e.key === "Backspace" && !e.repeat && !e.currentTarget.value && props.value.length) drop(props.value[props.value.length - 1]!);
          }}
          onBlur={() => void add()}
        />
        <Show when={typed().trim()}>
          <Btn class="vt-tf-go" onClick={() => void add()}>
            Add
          </Btn>
        </Show>
      </div>
      <Show when={why()}>
        <p class="u-field-h vt-tf-h" id={`${props.id}-h`} role="alert">
          <Ic i="i-fault" class="u-ic" />
          {why()}
        </p>
      </Show>
      <Show when={offers().length}>
        <div class="vt-tf-o" role="group" aria-label="Suggested">
          <For each={offers()}>
            {(o) => (
              <button type="button" class="vt-offer" onClick={() => void write((now) => (now.includes(o) ? [...now] : [...now, o]))}>
                <Ic i="i-plus" class="u-ic" />
                {o}
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/**
 * What is rarely needed, folded under one row: its name, and at its end what it comes to while folded (`says`). Open
 * from the start when there is something in it (`open`), and opened by itself the moment something in it is wrong
 * (`fault`): a press that is refused never leaves its reason folded away. It is the person's to fold again.
 */
export function Fold(props: { name: string; says?: string; open?: boolean; fault?: boolean; data?: string; children: JSX.Element }): JSX.Element {
  const start = !!props.open;
  let fold: HTMLDetailsElement | undefined;
  createEffect(
    () => !!props.fault,
    (wrong) => {
      if (wrong && fold) fold.open = true;
    },
  );
  return (
    <details class="vt-fold" open={start} data-fold={props.data} ref={(el) => (fold = el)}>
      <summary class="us-row vt-fold-s">
        <span class="vt-set-n">{props.name}</span>
        <span class="vt-set-e">
          <Show when={props.says}>
            <span class="vt-val">{props.says}</span>
          </Show>
          <Ic i="i-chev" class="ic s vt-fold-c" />
        </span>
      </summary>
      <div class="vt-fold-b">{props.children}</div>
    </details>
  );
}

/** The Keychain item Apple Passwords is unlocked with, unattended: the owner makes it, on their own Mac. */
export const UNLOCK_ITEM = "dev.pill.node.macos-unlock";
/**
 * Unlock automatically (Apple Passwords), as Connect and the source's own page both ask it: a switch, and, on, the one
 * thing it needs, with the item's name to copy.
 */
export function UnlockRow(props: { id: string; checked: boolean; onChange: (on: boolean) => void }): JSX.Element {
  return (
    <>
      <SetRow name="Unlock automatically" id={props.id} line={props.checked ? "In Keychain Access, add a password item with this name and your Mac's password:" : "Otherwise it syncs while Passwords is unlocked"} data={{ "data-setting": "unattended" }}>
        <SwitchIn id={props.id} checked={props.checked} onChange={props.onChange} />
      </SetRow>
      <Show when={props.checked}>
        <li class="vt-code-li">
          <code class="vt-code">{UNLOCK_ITEM}</code>
        </li>
      </Show>
    </>
  );
}

/** What is wrong with a field, under it; nothing drawn while nothing is. */
export function FieldWhy(props: { id: string; why: string | undefined }): JSX.Element {
  return (
    <p class="u-field-h vf-h" id={props.id} role={props.why ? "alert" : undefined}>
      <Show when={props.why}>
        <Ic i="i-fault" class="u-ic" />
        {props.why}
      </Show>
    </p>
  );
}

/** A plain field (never a secret's): its label, a quiet line, its value, what is wrong with it. */
export function PlainField(props: { id: string; label: string; value: string; onInput: (v: string) => void; placeholder?: string; line?: string; why?: string; mono?: boolean; optional?: boolean; readonly?: boolean }): JSX.Element {
  return (
    <div class="u-field vf-f" data-state={props.why ? "error" : undefined}>
      <label for={props.id}>
        {props.label}
        <Show when={props.optional}>
          <span class="vf-opt">Optional</span>
        </Show>
      </label>
      <Show when={props.line}>
        <p class="vt-tf-l">{props.line}</p>
      </Show>
      <div class="vf-box">
        <input
          id={props.id}
          class={props.mono ? "u-input mono vf-in" : "u-input vf-in"}
          data-u-plain=""
          value={props.value}
          placeholder={props.placeholder}
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          maxlength={1024}
          readonly={props.readonly}
          aria-invalid={props.why ? "true" : undefined}
          aria-describedby={`${props.id}-h`}
          onInput={(e) => props.onInput(e.currentTarget.value)}
        />
      </div>
      <FieldWhy id={`${props.id}-h`} why={props.why} />
    </div>
  );
}
