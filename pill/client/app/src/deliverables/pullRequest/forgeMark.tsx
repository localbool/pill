// A forge's mark on a pull request card: GitHub's, GitLab's or Forgejo's own shapes from the integrations' icons
// (`icons.gen.ts`), drawn in the text's colour alone. The card carries no brand colour of its own (GitLab's and
// Forgejo's marks are orange, which the app keeps to its logo), so each reads in Dark and Light alike. Decoration: the
// words beside it (`acme/atlas #4182`, the Open on GitHub link) say which forge it is.

import { For } from "solid-js";
import type { JSX } from "@solidjs/web";
import { INTEGRATION_ICONS } from "../../settings/integrations/icons.gen";
import type { IconNode } from "../../settings/integrations/icons.gen";
import type { Forge } from "./prTypes";

/** A paint the mark keeps: none, or the text's colour; any brand colour is the text's. */
const ink = (v: string | undefined): string | undefined => (v === undefined || v === "none" || v === "currentColor" ? v : "currentColor");

/** A shape's attributes with every paint the text's. */
function monochrome(a: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = { ...a };
  for (const k of ["fill", "stroke"]) if (k in out) out[k] = ink(out[k])!;
  return out;
}

function Shape(props: { node: IconNode }): JSX.Element {
  const a = monochrome(props.node[1]);
  switch (props.node[0]) {
    case "path":
      return <path {...a} />;
    case "rect":
      return <rect {...a} />;
    case "circle":
      return <circle {...a} />;
    case "ellipse":
      return <ellipse {...a} />;
    case "line":
      return <line {...a} />;
    case "polyline":
      return <polyline {...a} />;
    case "polygon":
      return <polygon {...a} />;
  }
}

/** The forge's mark, 16px, in the text's colour. */
export function ForgeMark(props: { forge: Forge; class?: string }): JSX.Element {
  const def = () => INTEGRATION_ICONS[props.forge];
  const root = () => {
    const a = monochrome(def()?.attrs ?? {});
    // A mark drawn as filled shapes takes the text's colour as its fill where it names none.
    if (!("fill" in a)) a.fill = "currentColor";
    return a;
  };
  return (
    <svg class={["fpr-mark", props.class ?? ""]} data-forge={props.forge} viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" {...root()}>
      <For each={def()?.nodes ?? []}>{(n) => <Shape node={n} />}</For>
    </svg>
  );
}
