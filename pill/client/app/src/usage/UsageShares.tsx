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
import "../i18n/catalogs/en/usage";
import { t } from "../i18n/t";

export function UsageShares(props: { rows: BreakdownRow[]; label: string; total: number; part: (id: number) => BreakdownPart }): JSX.Element {
  const rows = () => breakdownRows(props.rows);
  return (
    <Show when={rows().length} fallback={<p class="uu-none">{t("usage.usageLedger.nothingWasUsedRange")}</p>}>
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
                    second={leftOut(r) ? t("usage.usageShares.tokensLeftOutTotal", { tok: tok(rowTokens(r)) }) : t("usage.usageShares.totalTokens", { pct: pct(props.total > 0 ? r[6] / props.total : 0), tok: tok(rowTokens(r)) })}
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
