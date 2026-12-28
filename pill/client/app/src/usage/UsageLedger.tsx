// The breakdown on the desktop (UNIFIED_SPEC 7.13): one at a time, the grouping "Group by" names, as a table that
// starts and ends on the column's edges. The name with its swatch, a bar of its share (4px, square where it starts),
// the four kinds of token, "API value" and "Of total", the largest first, with a foot "Total". A model with no price
// says "No price yet" and "Left out"; one priced as another for now is "≈", read "About". The phone's rows are
// `UsageShares.tsx`.

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { BreakdownRow } from "@pill/sync";
import { breakdownRows, money, pct, rowTokens, tok } from "./price";
import "../i18n/catalogs/en/usage";
import { t } from "../i18n/t";

export interface BreakdownPart {
  id: number;
  name: string;
  /** Its step of the text colour: its lane's in the chart. */
  tone: number;
  /** Priced as another model for now: that model's name. */
  estimatedAs: string | null;
}


/** No price: nothing of value, and tokens left out of the total. */
export const leftOut = (r: BreakdownRow) => r[6] === 0 && r[7] > 0;

/** A row's value: "No price yet", "≈ $4.00" (read "About $4.00"), or the value. */
export function Worth(props: { row: BreakdownRow; estimatedAs: string | null }): JSX.Element {
  return (
    <Show when={!leftOut(props.row)} fallback={t("usage.usageLedger.noPriceYet")}>
      <Show when={props.estimatedAs} fallback={money(props.row[6])}>
        <span title={t("usage.usageLedger.priced", { estimatedAs: props.estimatedAs! })}>
          <span class="u-sr">{t("usage.usage.about")}{" "}</span>
          <span aria-hidden="true">≈ </span>
          {money(props.row[6])}
        </span>
      </Show>
    </Show>
  );
}

export function UsageLedger(props: { rows: BreakdownRow[]; head: string; label: string; total: number; part: (id: number) => BreakdownPart }): JSX.Element {
  const rows = () => breakdownRows(props.rows);
  const share = (r: BreakdownRow) => (props.total > 0 ? r[6] / props.total : 0);
  const sum = (k: 2 | 3 | 4 | 5) => rows().reduce((t, r) => t + r[k], 0);
  return (
    <Show when={rows().length} fallback={<p class="uu-none">{t("usage.usageLedger.nothingWasUsedRange")}</p>}>
      <div class="uu-split">
        <table class="uu-t uu-bd" aria-label={props.label}>
          <thead>
            <tr>
              <th scope="col" class="who">
                {props.head}
              </th>
              <td class="bar" aria-hidden="true" />
              <th scope="col" class="num kind">
                {t("usage.usageSettings.input")}
              </th>
              <th scope="col" class="num kind">
                {t("usage.usageSettings.output")}
              </th>
              <th scope="col" class="num kind">
                {t("usage.usageSettings.cacheRead")}
              </th>
              <th scope="col" class="num kind">
                {t("usage.usageSettings.cacheWrite")}
              </th>
              <th scope="col" class="num sum">
                {t("usage.usage.tokens")}
              </th>
              <th scope="col" class="num">
                {t("usage.usage.apiValue")}
              </th>
              <th scope="col" class="num">
                {t("usage.usageLedger.total")}
              </th>
            </tr>
          </thead>
          <tbody>
            <For each={rows()}>
              {(r) => {
                const p = () => props.part(r[0]);
                return (
                  <tr>
                    <th scope="row" class="who">
                      <span class="uu-nm">
                        <i class="uu-sw" data-tone={p().tone} aria-hidden="true" />
                        <span>{p().name}</span>
                      </span>
                    </th>
                    <td class="bar" aria-hidden="true">
                      <span class="uu-share">
                        <i style={{ width: share(r) > 0 ? `max(2px, ${(share(r) * 100).toFixed(2)}%)` : "0" }} />
                      </span>
                    </td>
                    <td class="num kind">{tok(r[2])}</td>
                    <td class="num kind">{tok(r[3])}</td>
                    <td class="num kind">{tok(r[4])}</td>
                    <td class="num kind">{tok(r[5])}</td>
                    <td class="num sum">{tok(rowTokens(r))}</td>
                    <td class="num">
                      <Worth row={r} estimatedAs={p().estimatedAs} />
                    </td>
                    <td class="num">{leftOut(r) ? t("usage.usageLedger.leftOut") : pct(share(r))}</td>
                  </tr>
                );
              }}
            </For>
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" class="who">
                {t("usage.usageLedger.total2")}
              </th>
              <td class="bar" aria-hidden="true" />
              <td class="num kind">{tok(sum(2))}</td>
              <td class="num kind">{tok(sum(3))}</td>
              <td class="num kind">{tok(sum(4))}</td>
              <td class="num kind">{tok(sum(5))}</td>
              <td class="num sum">{tok(sum(2) + sum(3) + sum(4) + sum(5))}</td>
              <td class="num">{money(props.total)}</td>
              <td class="num">{props.total > 0 ? "100%" : "0%"}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </Show>
  );
}
