// "Lineage" on the phone (UNIFIED_SPEC 7.2; T9): one pushed screen with the same rows as the panel, over the thread with
// no dock, as the thread has none. Its bar names the screen once, with the thread's title as its second line, and its
// Back is named "Back to" and that title. The phone has no panel and saves no choice: the thread's Lineage control
// pushes this screen (the address gains `/lineage`) and Back closes it. A row opens its thread; a row that shows
// something inside the thread steps back to it first (the thread opens it once the step back has landed).

import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { LineageBody } from "./Lineage";
import type { ThreadLineage } from "./Lineage";
import type { LineageTarget } from "./lineage";
import "./thread-lineage.css";

export function LineageScreen(props: { title: string; lineage: ThreadLineage; current?: string | null; onBack: () => void; onShow: (t: LineageTarget, from: HTMLElement) => void }): JSX.Element {
  return (
    <div class="lns" role="region" aria-labelledby="lns-t">
      <header class="lns-bar">
        <button type="button" class="ib bk" data-tip={`Back to ${props.title}`} aria-label={`Back to ${props.title}`} onClick={() => props.onBack()}>
          <Ic i="i-back" />
        </button>
        <div class="lns-w">
          <h1 class="lns-t" id="lns-t">
            Lineage
          </h1>
          <p class="lns-s one">{props.title}</p>
        </div>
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
