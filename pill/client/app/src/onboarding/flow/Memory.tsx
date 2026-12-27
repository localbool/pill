// Past sessions: what the person did in these harnesses before Pill, imported to Memory with a press. A row for each
// harness, machine and home (memory/found.ts, as Settings, Memory lists them), and one button for all of them. Pill
// reads them in the background, so the way on is there at once. Only where a machine has some.

import { For, Show, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import { announce } from "../../shell/Announcer";
import { sessionsWord } from "../../memory/count";
import { Pg } from "../../ui";
import type { MemoryRow, Setup } from "../live";
import { I } from "../parts";
import { Pane, SAME_PRESS_MS, useSamePress } from "./parts";

export function Memory(props: { s: Setup; /** On to the step after this one. */ onNext: () => void }): JSX.Element {
  const m = props.s.memory;
  const rows = m.rows;
  const open = (r: MemoryRow) => r.now.state === "new" && !r.pressed;
  /** What the main button does: import them `all`, or the `one` there is, or go `on` once anything was pressed. */
  const does = createMemo(() => (m.took() || rows().some((r) => !open(r)) ? "on" : rows().length > 1 ? "all" : "one"));
  const same = useSamePress(does, true);
  const nameOf = (r: MemoryRow) => [r.name, r.via, m.several() ? r.machine : ""].filter(Boolean).join(", ");
  const add = (which: readonly MemoryRow[]) => {
    if (!which.length) return;
    announce(`Importing ${which.length > 1 ? sessionsWord(which.reduce((n, r) => n + r.now.left, 0)) : nameOf(which[0]!)}`);
    void m.add(which);
  };
  const main = () => {
    if (same()) return;
    if (does() === "on") return props.onNext();
    add(rows().filter(open));
  };

  // ── A row's button goes as it is pressed: the keyboard that was on it goes on to the next, else to the way on ──
  let list: HTMLUListElement | undefined;
  let moved = { to: null as Element | null, at: -Infinity };
  const press = (e: MouseEvent & { currentTarget: Element }, at: number, act: () => void) => {
    // A key held, or pressed twice, is one press: never the next row's too, where the focus has just come.
    if (e.detail === 0 && moved.to === e.currentTarget && performance.now() - moved.at < SAME_PRESS_MS) return;
    act();
    requestAnimationFrame(() => {
      const a = document.activeElement;
      // Only where the focus was dropped: never taken from wherever the person has put it since.
      if (a && a !== document.body && !a.matches(".onb")) return;
      const all = rows();
      const next = [...all.keys()].map((i) => (at + 1 + i) % all.length).find((i) => i !== at && open(all[i]!));
      const to = (next === undefined ? null : list?.querySelector<HTMLElement>(`[data-row="${next}"] button`)) ?? document.querySelector<HTMLElement>(".ofl-acts .onb-btn");
      moved = { to, at: performance.now() };
      to?.focus({ preventScroll: true });
      to?.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  };

  /** How far one that was pressed has come; "" where there is something to press, or its machine is away. */
  const come = (r: MemoryRow) => (r.pressed || r.now.state === "reading" ? "Importing" : r.now.state === "read" ? "Imported" : "");
  const fault = (r: MemoryRow) => (r.pressed ? "" : r.now.state === "failed" ? "Couldn't be read" : r.now.state === "new" ? m.whyFor(r) : "");
  return (
    <Pane
      h="Import your past sessions"
      lede="So agents can look up what you did before Pill."
      acts={
        <>
          <button type="button" class="onb-btn pri" aria-label={does() === "one" && rows()[0] ? `Import ${nameOf(rows()[0]!)}` : undefined} onClick={main}>
            {does() === "on" ? "Continue" : does() === "all" ? "Import all" : "Import"}
          </button>
          <Show when={does() !== "on"}>
            <button type="button" class="onb-btn q" onClick={() => !same() && props.onNext()}>
              Skip for now
            </button>
          </Show>
        </>
      }
    >
      <ul class="ofl-list ofl-mem" aria-label="Past sessions found" ref={(el: HTMLUListElement) => (list = el)}>
        <For each={rows()} keyed={(r) => r.key}>
          {(r, i) => (
            <li class="onb-hr" data-row={i()} data-state={r().pressed ? "pressed" : r().now.state}>
              <Pg harness={r().harness} />
              <span>
                <span class="nm">
                  <bdi>{r().name}</bdi>
                </span>
                <Show
                  when={fault(r())}
                  fallback={
                    <span class="st2">
                      <For each={r().line}>
                        {(fact, n) => (
                          <>
                            <span class="ofl-fact">
                              <bdi>{fact}</bdi>
                              {n() < r().line.length - 1 ? " ·" : ""}
                            </span>{" "}
                          </>
                        )}
                      </For>
                    </span>
                  }
                >
                  <span class="st2 onb-fault" role="alert">
                    {fault(r())}
                  </span>
                </Show>
              </span>
              <Show when={come(r())}>
                {/* the check comes once it is in Memory; its place is kept from the press on, so nothing makes room for it */}
                <span class="ok" data-wait={come(r()) === "Importing" ? "" : undefined}>
                  <I i="i-check" s />
                  {come(r())}
                </span>
              </Show>
              <Show when={!r().pressed && r().now.state === "offline"}>
                <span class="ofl-end">
                  <span>Offline</span>
                </span>
              </Show>
              <Show when={!r().pressed && r().now.state === "failed"}>
                <button type="button" class="onb-btn sm" aria-label={`Try again, ${nameOf(r())}`} onClick={(e) => press(e, i(), () => (announce(`Importing ${nameOf(r())}`), void m.again(r())))}>
                  Try again
                </button>
              </Show>
              <Show when={open(r()) && does() !== "one"}>
                <button type="button" class="onb-btn sm" aria-label={`Import ${nameOf(r())}`} onClick={(e) => press(e, i(), () => add([r()]))}>
                  Import
                </button>
              </Show>
            </li>
          )}
        </For>
      </ul>
      {/* each sentence whole: on a phone the second goes under the first */}
      <p class="ofl-note">
        <Show when={m.apps()}>
          <span>{m.apps()}</span>{" "}
        </Show>
        <span>New ones are added as you work.</span>
      </p>
    </Pane>
  );
}
