// Newer versions of the built-in Views on this member's sidebars: what the hub ships now against what each was made of
// (`view_offer.updates`), and one taken (`view_offer.update`). Only a built-in View as it shipped has one: once edited it
// is the member's own, and is left alone. Asked only of a hub that offers it (`feat:stock_view_updates`).

import { createEffect, createSignal } from "solid-js";
import { hasFeature } from "../features";
import { caughtUps, lineDown, read } from "../sync";
import type { ToastOptions } from "../kit/Toast";
import { plainWords } from "../shell/refusals";
import type { Done } from "./commands";
import { stockAsk, stockUpdatesIn, updateOf, type StockUpdate, type ViewRow } from "./model";
import "../i18n/catalogs/en/views";
import { t } from "../i18n/t";

/** The update each View drawn has now, if any: asked again as a built-in View changes and on each new line to the hub. */
export function useStockUpdates(views: () => readonly ViewRow[]): (view: ViewRow) => StockUpdate | null {
  const [updates, setUpdates] = createSignal<readonly StockUpdate[]>([]);
  let asked = "";
  createEffect(
    () => {
      const built = hasFeature("stock_view_updates") ? stockAsk(views()) : "";
      return built && `${caughtUps()}|${built}`;
    },
    (key) => {
      asked = key;
      if (!key) return void setUpdates([]);
      read("view_offer.updates").then(
        (answer) => void (asked === key && setUpdates(stockUpdatesIn(answer))),
        () => {
          // Not read now: nothing is offered, and the next line to the hub asks again.
        },
      );
    },
  );
  return (view) => updateOf(updates(), view);
}

const failed = () => t("views.update.failed");
// The hub finishes an update whose line dropped, so whether this one was taken is not known here.
const cutOff = () => t("views.update.cutOff");

/** One update taken, on the version it was read at: never over a change made since. */
export async function takeUpdate(update: StockUpdate): Promise<Done> {
  try {
    const a = await read<{ ok?: unknown; code?: unknown }>("view_offer.update", { page: update.page, expected_version: update.version });
    if (a.ok === true) return { ok: true };
    return { ok: false, why: a.code === "conflict" ? t("views.update.thisViewJustChangedTryAgain") : failed() };
  } catch (e) {
    if (lineDown(e)) return { ok: false, why: cutOff() };
    return { ok: false, why: plainWords(e instanceof Error ? e.message : null, failed()) };
  }
}

/** What an update says once answered: its new version, or why not, as a fault. */
export const stockUpdateToast = (update: StockUpdate, done: Done): ToastOptions => (done.ok ? { text: t("views.update.done", { version: update.to }) } : { text: done.why, tone: "fault" });
