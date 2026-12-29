// "Lineage" on the phone (UNIFIED_SPEC 7.2; T9): one pushed screen with the same rows as the panel, over the thread with
// no dock, as the thread has none. Its bar names the screen once, after its trail, which ends in the
// thread or the run it is the lineage of. The phone has no panel and saves no choice: the thread's Lineage control
// pushes this screen (the address gains `/lineage`) and a step up or back closes it. A row opens its thread; a row that shows
// something inside the thread steps back to it first (the thread opens it once the step back has landed).

import type { JSX } from "@solidjs/web";
import { ScreenTrail } from "../shell/ScreenTrail";
import { LineageBody } from "./Lineage";
import type { ThreadLineage } from "./Lineage";
import type { LineageTarget } from "./lineage";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";
import "../i18n/catalogs/en/threadBoot";
import "./thread-lineage.css";

export function LineageScreen(props: { lineage: ThreadLineage; current?: string | null; onShow: (t: LineageTarget, from: HTMLElement) => void }): JSX.Element {
  return (
    <div class="lns" role="region" aria-labelledby="lns-t">
      <header class="lns-bar">
        <ScreenTrail />
        <h1 class="lns-t" id="lns-t">
          {t("threadBoot.lineage.title")}
        </h1>
      </header>
      <div class="lns-bd">
        <LineageBody
          lineage={props.lineage}
          current={props.current}
          scope="lns"
          // What it shows is inside the thread: the thread steps back to itself first and shows it once it is back.
          onShow={props.onShow}
        />
      </div>
    </div>
  );
}
