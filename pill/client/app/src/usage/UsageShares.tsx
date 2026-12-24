// The breakdown on the phone (UNIFIED_SPEC 7.13): the grouping "Group by" names, as rows from gutter to gutter. Each
// row is its swatch, the name, "{n}% of the total, {n} tokens" (a model with no price: "{n} tokens, left out of the
// total"), and its value at the end.

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { BreakdownRow } from "@pill/sync";
import { List, Row } from "../kit";
import { breakdownRows, pct, rowTokens, tok } from "./price";
import { Worth, leftOut } from "./UsageLedger";
import type { BreakdownPart } from "./UsageLedger";

export function UsageShares(props: { rows: BreakdownRow[]; label: string; total: number; part: (id: number) => BreakdownPart }): JSX.Element {
  const rows = () => breakdownRows(props.rows);
  return (
    <Show when={rows().length} fallback={<p class="uu-none">Nothing was used in this range.</p>}>
      <div class="uu-split">
        <List label={props.label}>
          <For each={rows()}>
            {(r) => {
              const p = () => props.part(r[0]);
              return (
                <li>
                  <Row
                    icon={<i class="uu-sw" data-tone={p().tone} aria-hidden="true" />}
                    name={p().name}
                    second={leftOut(r) ? `${tok(rowTokens(r))} tokens, left out of the total` : `${pct(props.total > 0 ? r[6] / props.total : 0)} of the total, ${tok(rowTokens(r))} tokens`}
                    trail={<Worth row={r} estimatedAs={p().estimatedAs} />}
                  />
                </li>
              );
            }}
          </For>
        </List>
      </div>
    </Show>
  );
}
