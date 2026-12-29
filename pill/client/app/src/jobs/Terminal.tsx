// A thread's terminal: a drawer under its turns where the member runs
// commands on the thread's machine, in its folder, each a job
// (`job.start`), with its output as it comes, Stop, and Clear. Up and Down
// go through what was run here before.

import { For, Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useRows } from "../sync";
import { Ic, str } from "../ui";
import { Output } from "./Output";
import { runJob } from "./Play";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/jobs";

const [openFor, setOpenFor] = createSignal<string | null>(null);
export { openFor };

/** Opens a thread's terminal, or closes it. */
export function toggleTerminal(thread: string): void {
  setOpenFor(openFor() === thread ? null : thread);
}

const CLEARED = "pill:term:cleared:";

function clearedAt(thread: string): number {
  try {
    return Number(sessionStorage.getItem(CLEARED + thread)) || 0;
  } catch {
    return 0;
  }
}

export function Terminal(props: { thread: string }): JSX.Element {
  const jobs = useRows("job", () => ({ kind: "job", where: { thread: props.thread }, order: [{ field: "at" }] }));
  const [cleared, setCleared] = createSignal(clearedAt(props.thread));
  const shown = createMemo(() => jobs().filter((j) => Number(j.at) > cleared()));
  const history = createMemo(() => jobs().map((j) => str(j.command)));
  const [why, setWhy] = createSignal("");
  const [back, setBack] = createSignal(-1);
  let field: HTMLInputElement | undefined;
  const run = async (command: string) => {
    if (!command.trim()) return;
    setWhy("");
    const got = await runJob(props.thread, command);
    if ("why" in got) return setWhy(got.why);
    if (field) field.value = "";
    setBack(-1);
  };
  // Cleared up to the newest job shown, by the hub's own times: a device
  // clock that runs ahead or behind clears neither too much nor too little.
  const clear = () => {
    const at = Math.max(cleared(), ...shown().map((j) => Number(j.at) || 0));
    try {
      sessionStorage.setItem(CLEARED + props.thread, String(at));
    } catch {
      // Cleared on screen only.
    }
    setCleared(at);
  };
  const recall = (step: number) => {
    const h = history();
    if (!h.length || !field) return;
    const next = Math.min(h.length - 1, Math.max(-1, back() + step));
    setBack(next);
    field.value = next < 0 ? "" : h[h.length - 1 - next]!;
  };
  return (
    <section class="term" aria-label={t("jobs.job.terminal")}>
      <header class="trh">
        <Ic i="i-term" class="ic s" />
        <span class="trt">{t("jobs.job.terminal")}</span>
        <span class="tra">
          <Show when={shown().length > 0}>
            <button type="button" class="btn ghost" onClick={clear}>
              {t("jobs.job.clear")}
            </button>
          </Show>
          <button type="button" class="ib" aria-label={t("jobs.job.closeTerminal")} onClick={() => setOpenFor(null)}>
            <Ic i="i-x" class="ic s" />
          </button>
        </span>
      </header>
      <div class="trb">
        <For each={shown()} keyed={(j) => str(j.id)}>
          {(j) => (
            <div class="trj">
              <p class="trc">
                <span aria-hidden="true">$ </span>
                <code>{str(j().command)}</code>
              </p>
              <Output job={str(j().id)} compact />
            </div>
          )}
        </For>
      </div>
      <form
        class="tri"
        onSubmit={(e) => {
          e.preventDefault();
          void run(field?.value ?? "");
        }}
      >
        <span class="trp" aria-hidden="true">
          $
        </span>
        <label class="sr" for={`term-${props.thread}`}>
          {t("jobs.job.command")}
        </label>
        <input
          id={`term-${props.thread}`}
          ref={(el) => (field = el)}
          autocomplete="off"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          onKeyDown={(e) => {
            if (e.key === "ArrowUp") (e.preventDefault(), recall(1));
            if (e.key === "ArrowDown") (e.preventDefault(), recall(-1));
          }}
        />
        <button type="submit" class="ib" aria-label={t("jobs.job.run")}>
          <Ic i="i-play" class="ic s" />
        </button>
      </form>
      <Show when={why()}>
        <p class="why trwy" role="status">
          {why()}
        </p>
      </Show>
    </section>
  );
}
