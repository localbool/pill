// A line of an agent's thinking as it reads: its bold, italics and code drawn, never their asterisks. A harness's
// reasoning summary opens with its subject in bold (`**Simulating waves**`): that is the line's title.

import { For } from "solid-js";
import type { JSX } from "@solidjs/web";

import { type Span, spans } from "./inlineText";
export { plain, spans, titled } from "./inlineText";
export type { Span } from "./inlineText";

function Runs(props: { of: Span[] }): JSX.Element {
  return (
    <For each={props.of}>
      {(x) =>
        x.t === "b" ? (
          <b>{x.kids ? <Runs of={x.kids} /> : x.s}</b>
        ) : x.t === "i" ? (
          <em>{x.kids ? <Runs of={x.kids} /> : x.s}</em>
        ) : x.t === "code" ? (
          <code>{x.s}</code>
        ) : (
          x.s
        )
      }
    </For>
  );
}

/** One line of inline Markdown, drawn: code inside bold or italics too. */
export function Inline(props: { text: string }): JSX.Element {
  return <Runs of={spans(props.text)} />;
}
