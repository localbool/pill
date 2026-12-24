// The harness compacted its context: a break across the thread's column, as a session divider is (`SessionDivider`,
// board9a `.tdiv`): two hairlines and, at the centre, how far it brought the context down (`Compacted: 437k → 23k`,
// or `Compacted from 437k` until what it left is known).

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { fullTime } from "../ui";
import type { Block } from "./blocks";

type Compaction = Extract<Block, { kind: "compaction" }>;

/** A token count, short: `850`, `1.2k`, `23k`, `437k`, `1.2M` (an upper-case M, never read as minutes). */
export function formatCompactionTokens(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v < 1_000) return String(v);
  // Rounded half up at every step, in whole hundreds and hundred-thousands: never a float's `toFixed` (1.05 reads 1.1,
  // 1.15 reads 1.1).
  if (v < 9_950) return `${Math.round(v / 100) / 10}k`;
  if (v < 999_500) return `${Math.round(v / 1e3)}k`;
  return `${Math.round(v / 1e5) / 10}M`;
}

/** A token count in full, for its tooltip: `437,000`. */
const exact = (n: number): string => Math.round(n).toLocaleString("en-US");

/** What a compaction's counts read as: the words before them, then the count before (`from`), after (`to`), or both. */
export type CompactionDelta = { lead: string; from: string | null; to: string | null; text: string; title: string; label: string };

/**
 * How far a compaction brought the context down, as the divider says it: "Compacted: 437k → 23k"; "Compacted from
 * 437k" while the after is not known (the harness says it with the next figure, or never); "Compacted to 23k" with no
 * before. With the exact counts for its tooltip and the words a screen reader says. Neither said: none, and the
 * divider reads "Compacted" alone.
 */
export function compactionDelta(block: Pick<Compaction, "before" | "after">): CompactionDelta | null {
  const { before, after } = block;
  const from = before === null ? null : formatCompactionTokens(before);
  const to = after === null ? null : formatCompactionTokens(after);
  if (before !== null && after !== null) {
    return { lead: "Compacted:", from, to, text: `${from} \u2192 ${to}`, title: `${exact(before)} \u2192 ${exact(after)} tokens`, label: `${from} to ${to} tokens` };
  }
  if (before !== null) return { lead: "Compacted from", from, to, text: `${from}`, title: `${exact(before)} tokens before compaction`, label: `${from} tokens` };
  if (after !== null) return { lead: "Compacted to", from, to, text: `${to}`, title: `${exact(after)} tokens after compaction`, label: `${to} tokens` };
  return null;
}

/** The divider's words: what it shows (`lead`, what stands before its counts), what a screen reader says, its tooltip (the exact counts, then when). */
export function compactionLabel(block: Pick<Compaction, "before" | "after" | "at">, when: (at: number) => string = fullTime): { lead: string; text: string; label: string; title: string } {
  const d = compactionDelta(block);
  const time = block.at > 0 ? when(block.at) : null;
  return {
    lead: d ? `${d.lead} ` : "Compacted",
    text: d ? `${d.lead} ${d.text}` : "Compacted",
    label: d ? `${d.lead} ${d.label}` : "Compacted",
    title: [d ? d.title : "Compacted", time].filter(Boolean).join(" \u00b7 "),
  };
}

export function CompactionRow(props: { block: Compaction }): JSX.Element {
  const delta = () => compactionDelta(props.block);
  const words = () => compactionLabel(props.block);
  return (
    // As a session divider: the first rule is the separator, named in words; the label beside it is the tab stop with
    // the exact counts and the time in its title, its drawn words hidden from a reader. Steady on hover: no clock.
    <div class="tdiv cmp" data-compaction={props.block.key}>
      <span class="tdiv-r" role="separator" aria-label={words().label} />
      <span class="tdiv-l num" role="note" tabindex="0" aria-label={words().label} title={words().title}>
        <span aria-hidden="true">
          {words().lead}
          <Show when={delta()}>
            {(d) => (
              // Left to right whatever the page's direction: a right-to-left page would turn "437k → 23k" around.
              <span class="cmp-delta">
                {d().from}
                <Show when={d().from !== null && d().to !== null}>
                  {" "}
                  <span class="cmp-arw">{"\u2192"}</span>{" "}
                </Show>
                {d().to}
              </span>
            )}
          </Show>
        </span>
      </span>
      <span class="tdiv-r" aria-hidden="true" />
    </div>
  );
}
