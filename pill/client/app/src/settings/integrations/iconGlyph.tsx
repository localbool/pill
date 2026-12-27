// An icon's shapes as one `<svg>`, kept in a small module of its own so callers on the first screen's path can draw
// a brand or custom SVG without bringing Settings → Integrations' catalog or stylesheet into the boot bundle.

import { For } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { IconNode } from "./icons.gen";
import type { PluginIconDef } from "./iconParse";

/** One shape, drawn as the element it names: nothing is ever set as HTML. */
function Shape(props: { node: IconNode }): JSX.Element {
  const a = props.node[1];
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

/**
 * An icon's shapes as one `<svg>`, each in its own paint (a brand's colour, or the text's for `currentColor`), on its own
 * grid (`viewBox`, 24 when it says none). Never given `.ic`, whose fill and stroke would wipe a brand's colours. Nothing
 * is ever set as HTML. Decoration: what it stands beside says what it is.
 */
export function IconGlyph(props: { def: PluginIconDef; class?: string }): JSX.Element {
  return (
    <svg class={props.class} viewBox={props.def.viewBox ?? "0 0 24 24"} aria-hidden="true" {...props.def.attrs}>
      <For each={props.def.nodes}>{(n) => <Shape node={n} />}</For>
    </svg>
  );
}
