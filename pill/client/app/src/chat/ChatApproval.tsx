// A share the assistant wants approved, answered in the In-app chat where it was asked for (N3c): the Inbox's own ask
// (`asks/CardApprovalPart.tsx`) in a bubble of the assistant's, so the member never leaves the chat to let a card out.
// The same ask stays in Inbox; answered in either place, it is answered in both.

import { createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { RewriteWatch } from "../asks/AskCard";
import { CardApprovalPart } from "../asks/CardApprovalPart";
import { str } from "../ui";
import { shareAskPart } from "./approvals";
import { drawsCardApproval } from "./cardsData";

export function ChatApproval(props: { ask: Row; onAnswer: (word: string) => void; onLoad?: () => void }): JSX.Element {
  // Its part while it waits; the last one kept as the ask closes and the bubble goes.
  const part = createMemo<Row>((was) => shareAskPart(props.ask, drawsCardApproval) ?? was ?? {});
  return (
    <div class="iac-run in">
      <div class="iac-b solo" data-ask={str(props.ask.id)}>
        <div class="iac-bw">
          <div class="iac-card iac-appr">
            <RewriteWatch ask={str(props.ask.id)} part={part()} />
            <CardApprovalPart ask={props.ask} part={part()} inline headed onAnswer={props.onAnswer} onLoad={props.onLoad} />
          </div>
        </div>
      </div>
    </div>
  );
}
