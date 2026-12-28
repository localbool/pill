// How a Mermaid diagram looks in the app: its theme from the app's own colours (`Mermaid.tsx` reads them from the tokens
// where it is drawn), its spacing, and the two things Mermaid has no setting for, put right in the drawing itself. Pure
// but for the DOM's own calls, so `test/wiki-diagram-look.test.mjs` reads it against Mermaid's own bundle.

export interface DiagramColours {
  /** The frame's surface, which the diagram sits on. */
  surf: string;
  /** A node's fill, one step up from it. */
  fill: string;
  text: string;
  text2: string;
  line: string;
  /** A chart's series, in the app's order: six. */
  series: readonly string[];
}

/** Mermaid's theme variables for a diagram in the app's colours. */
export function themeFor({ surf, fill, text, text2, line, series }: DiagramColours, dark: boolean) {
  return {
    background: surf,
    primaryColor: fill,
    primaryTextColor: text,
    primaryBorderColor: text2,
    secondaryColor: fill,
    tertiaryColor: surf,
    lineColor: text2,
    textColor: text,
    mainBkg: fill,
    nodeBorder: text2,
    // A box's sides: Mermaid 13's own 30 makes an everyday flowchart wider than a tablet's column.
    nodePaddingX: 16,
    clusterBkg: surf,
    // A group is filled as its ground is, so its outline alone says where it ends: a node's own.
    clusterBorder: text2,
    edgeLabelBackground: surf,
    noteBkgColor: fill,
    noteTextColor: text,
    noteBorderColor: line,
    actorBkg: fill,
    actorBorder: text2,
    actorTextColor: text,
    activationBorderColor: text2,
    signalColor: text,
    signalTextColor: text,
    labelBoxBkgColor: fill,
    labelTextColor: text,
    // The ring of a "zero or" end, hollow: white unless said, in dark too.
    erMarkerFill: surf,
    // An entity's rows, all on the ground: its name alone is filled, and lines part the rows.
    rowOdd: surf,
    rowEven: surf,
    plotColorArray: [...series],
    // A pie has twelve colours before it starts again, and makes near-blacks of its own for any not given.
    seriesColorArray: [...series, ...series],
    darkMode: dark,
  };
}

/** What a kind is laid out with. A class's lines need room to turn before the arrowhead. */
export const LAYOUT = { class: { rankSpacing: 100 } } as const;

/** The most a line's label is rounded by: half of one line's height, so two lines are no oval. */
const LABEL_ROUND = 13.2;

/**
 * A cleaned drawing, finished in place. The words on a line lose Mermaid's outline, which made nodes of them, and keep
 * their ground, a capsule. A chart's line gets an edge in the chart's ground, so it reads over a bar of near its own
 * lightness.
 */
export function finish(root: Element): void {
  for (const r of Array.from(root.querySelectorAll(".edgeLabel > rect"))) {
    r.setAttribute("stroke", "none");
    const h = Number(r.getAttribute("height"));
    if (Number.isFinite(h) && h > 0) r.setAttribute("rx", String(Math.min(h / 2, LABEL_ROUND)));
  }
  const ground = root.querySelector("rect.background")?.getAttribute("fill");
  if (!ground) return;
  for (const p of Array.from(root.querySelectorAll('[class^="line-plot"] > path'))) {
    const edge = p.cloneNode() as Element;
    edge.setAttribute("stroke", ground);
    edge.setAttribute("stroke-width", "6");
    edge.removeAttribute("data-id");
    p.before(edge);
    p.setAttribute("stroke-width", "2.5");
  }
}
