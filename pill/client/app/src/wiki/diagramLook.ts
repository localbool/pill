// How a Mermaid diagram looks in the app: its theme from the app's own colours (`Mermaid.tsx` reads them from the tokens
// where it is drawn), its spacing, and the few things Mermaid has no setting for, put right in the drawing itself. Pure
// but for the DOM's own calls, so `test/wiki-diagram-look.test.mjs` reads it against Mermaid's own bundle.
//
// One look for every kind: words in the text's colour, flat steps of the frame's surface, and the app's six series
// where a thing must be told from the next (a branch, a period, a curve), each a tint of the surface in an outline of
// the series itself, so the words on it read as they do on the surface.

export interface DiagramColours {
  /** The frame's surface, which the diagram sits on. */
  surf: string;
  /** A node's fill, one step up from it. */
  fill: string;
  text: string;
  text2: string;
  line: string;
  /** What must not slip: a critical task, a card of the highest priority. */
  fault: string;
  /** A chart's series, in the app's order: six. */
  series: readonly string[];
}

/** `share` of `b` laid over `a`, both `#rrggbb`. */
export function mix(a: string, b: string, share: number): string {
  const at = (hex: string, i: number) => parseInt(hex.slice(i, i + 2), 16);
  return `#${[1, 3, 5].map((i) => Math.round(at(a, i) * (1 - share) + at(b, i) * share).toString(16).padStart(2, "0")).join("")}`;
}

/** How much of a series is in its tint: enough to tell it by, and the words on it still read. */
const TINT = 0.16;
/** A small box's corners. */
const ROUND = 5;
/** Mermaid's palettes hold twelve colours, whatever a theme gives. */
const SLOTS = 12;
const slots = <T>(of: (slot: number) => T): T[] => Array.from({ length: SLOTS }, (_, i) => of(i));
/** `name0`…`name11`, each its slot's. */
const each = (name: string, of: (slot: number) => string): Record<string, string> => Object.fromEntries(slots(of).map((v, i) => [`${name}${i}`, v]));

/**
 * The kinds that draw from Mermaid's one shared scale (`cScale`), each its own way: a radar's curves are the series
 * themselves, a treemap's rooms are see-through unless told, and a mind map's and a timeline's boxes take a tint and an
 * outline only once `borderColorArray` is given, which a flowchart, a class or an entity would then take too. So these
 * are given for their own kind alone.
 */
const SCALES: Readonly<Record<string, (c: DiagramColours) => Record<string, unknown>>> = {
  radar: ({ surf, text, text2, series }) => ({
    cScale: slots((i) => series[i % series.length]!),
    // Its rings are discs, one on another: a wash so faint that five of them are still a ground.
    radar: { curveOpacity: 0.16, axisColor: text2, axisStrokeWidth: 1, graticuleColor: mix(surf, text, 0.24), graticuleOpacity: 0.12 },
  }),
  mindmap: ({ surf, text2, series }) => {
    // A branch's slot is its number and one more: the first is the root's.
    const of = (slot: number) => series[(slot + series.length - 1) % series.length]!;
    return {
      borderColorArray: [...series],
      mindmapOutlinedNodes: true,
      mindmapRoundedNodes: true,
      mindmapTintedNodes: true,
      mindmapRootStrokeWidth: 1,
      mindmapRootFontWeight: 600,
      ...each("mindmapSectionFill", (i) => mix(surf, of(i), TINT)),
      ...each("mindmapSectionBorder", of),
      // Its branches are up to ten wide: a step back from the words, still three to one on the surface.
      lineColor: mix(surf, text2, 0.8),
    };
  },
  timeline: ({ surf, series }) => ({
    borderColorArray: [...series],
    timelineScaleColors: false,
    timelineTintedBoxes: true,
    timelineRadius: ROUND,
    // Its lines' arrowheads grow with their width.
    strokeWidth: 2,
    ...each("timelineSlotFill", (i) => mix(surf, series[i % series.length]!, TINT)),
    ...each("timelineSlotBorder", (i) => series[i % series.length]!),
  }),
  treemap: ({ surf, text, series }) => ({
    ...each("treemapSectionFill", (i) => mix(surf, series[i % series.length]!, TINT / 2)),
    ...each("treemapLeafFill", (i) => mix(surf, series[i % series.length]!, TINT)),
    ...each("cScalePeer", (i) => series[i % series.length]!),
    ...each("cScaleLeafLabel", () => text),
    treemapSectionLabelColor: text,
    treemapTinted: true,
    // A room is a flat step of its own; its leaves keep an outline, as in Dark they barely part without one.
    treemapSectionStrokeWidth: 0,
    treemapLeafStrokeWidth: 1,
    treemapSectionFillOpacity: 1,
    treemapSectionStrokeOpacity: 1,
    treemapLeafFillOpacity: 1,
  }),
};

/** A kind that draws from the shared scale and is not said above: flat tints, never Mermaid's own, near black in Dark. */
const scale = ({ surf, text, series }: DiagramColours) => ({
  cScale: slots((i) => mix(surf, series[i % series.length]!, TINT)),
  cScaleInv: slots((i) => series[i % series.length]!),
  cScaleLabel: slots(() => text),
});

/** What `table` holds for `name`, a diagram's own word: never what every object has (`constructor`). */
const own = <T>(table: Readonly<Record<string, T>>, name: string | null | undefined): T | undefined => (name && Object.hasOwn(table, name) ? table[name] : undefined);

/** The variables one kind alone reads, so they may be said for every diagram. */
function kindsFor({ surf, fill, text, text2, fault, series }: DiagramColours) {
  const [blue, orange, green, amber, violet] = series as readonly [string, string, string, string, string];
  const tint = (hex: string) => mix(surf, hex, TINT);
  return {
    // Kanban: a column is a flat step of the surface, and its cards sit on it as the surface again.
    ...each("kanbanColumn", () => fill),
    ...each("kanbanColumnLabel", () => text),
    kanbanLowPriorityColor: blue,
    // Gantt: every other section on a faint band (drawn at a fifth), days off a step past it.
    sectionBkgColor: mix(surf, text, 0.4),
    sectionBkgColor2: mix(surf, text, 0.4),
    altSectionBkgColor: surf,
    excludeBkgColor: mix(surf, text, 0.1),
    gridColor: mix(surf, text, 0.2),
    taskBkgColor: fill,
    taskBorderColor: text2,
    activeTaskBkgColor: tint(blue),
    activeTaskBorderColor: blue,
    doneTaskBkgColor: mix(surf, text, 0.24),
    doneTaskBorderColor: text2,
    critBkgColor: tint(fault),
    critBorderColor: fault,
    todayLineColor: text,
    vertLineColor: text2,
    taskTextColor: text,
    critTextColor: text,
    taskTextOutsideColor: text,
    taskTextDarkColor: text,
    // Journey: a section and its tasks in one tint; a face is the surface, drawn in lines.
    ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`fillType${i}`, tint(series[i % series.length]!)])),
    faceColor: surf,
    treeView: { labelColor: text, dirLabelColor: text, lineColor: text2, iconColor: text2, descriptionColor: text2, highlightBg: fill, highlightStroke: blue },
    packet: { startByteColor: text2, endByteColor: text2, labelColor: text, titleColor: text, blockStrokeColor: text2, blockFillColor: fill },
    // Venn: its eight, the series again from the first.
    ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`venn${i + 1}`, series[i % series.length]!])),
    vennTitleTextColor: text,
    vennSetTextColor: text,
    // Event modeling: lanes a flat step, a screen the surface, and each other kind of step a series.
    emSwimlaneBackgroundOdd: fill,
    emSwimlaneBackgroundStroke: fill,
    emSwimlaneRadius: 12,
    emBoxRadius: ROUND,
    emUiFill: surf,
    emUiStroke: text2,
    emProcessorFill: tint(violet),
    emProcessorStroke: violet,
    emReadModelFill: tint(green),
    emReadModelStroke: green,
    emCommandFill: tint(blue),
    emCommandStroke: blue,
    emEventFill: tint(orange),
    emEventStroke: orange,
    emRelationStroke: text2,
    emTextColor: text,
    // Cynefin: a domain's ground is drawn at four tenths, and its items in the same colour whole.
    cynefin: {
      complexBg: mix(surf, green, 0.3),
      complicatedBg: mix(surf, blue, 0.3),
      chaoticBg: mix(surf, orange, 0.3),
      clearBg: mix(surf, amber, 0.3),
      confusionBg: mix(surf, violet, 0.3),
      boundaryColor: text2,
      // A boundary as the others are, whole and heavier where they are dashed.
      cliffColor: text,
      arrowColor: text2,
      textColor: text,
      labelColor: text,
    },
  };
}

/** Mermaid's theme variables for a diagram of `kind` (`diagramKind`) in the app's colours. */
export function themeFor(colours: DiagramColours, dark: boolean, kind = ""): Record<string, unknown> {
  const { surf, fill, text, text2, line, series } = colours;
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
    ...kindsFor(colours),
    ...(own(SCALES, kind) ?? scale)(colours),
    darkMode: dark,
  };
}

/**
 * What a kind is laid out with. A class's lines need room to turn before the arrowhead, whichever way it runs: at
 * Mermaid's own spacing the turn is on the arrowhead's edge left to right too. The room costs that way some 50px a rank,
 * 40 where its ends say how many.
 */
export const LAYOUT = { class: { rankSpacing: 100 } } as const;

/** The most a line's label is rounded by: half of one line's height, so two lines are no oval. */
const LABEL_ROUND = 13.2;

/** The paints Mermaid writes itself and no variable sets, by the kind that draws them: each the app's colour for it. */
const FIXED: Readonly<Record<string, (c: DiagramColours) => Record<string, string>>> = {
  // A card's priority, very high to very low.
  kanban: ({ fault, series, text2 }) => ({ red: fault, orange: series[3]!, blue: series[0]!, lightblue: text2 }),
  // The outlines of boxes, faces and what is on them; and round each person's dot, where two overlap.
  journey: ({ surf, text2 }) => ({ "#666": text2, "#999": text2, "#000": surf }),
  // The name of a task that opens something, navy whatever it is on.
  gantt: ({ text }) => ({ "#003163": text }),
};

/** Whether a sequence's message is from someone to themselves: Mermaid names each `m:from>to`, and `#2` on for its like. */
const toOneself = (message: Element) => /^m:(.+)>\1(#\d+)?$/.test(message.getAttribute("data-id") ?? "");

/**
 * A timeline's box with its lower corners round as its upper ones are, from Mermaid's own path: up the left side, over
 * two round corners and down the right. Null for any other path, which is left as it is.
 */
function closedBox(d: string): string | null {
  const n = d.match(/-?[\d.]+/g)?.map(Number) ?? [];
  if (n.length !== 16) return null;
  const [x, bottom, y, right] = [n[0]!, n[1]!, n[5]!, n[10]!];
  const c = ROUND;
  return `M${x + c},${y}L${right - c},${y}Q${right},${y} ${right},${y + c}L${right},${bottom - c}Q${right},${bottom} ${right - c},${bottom}L${x + c},${bottom}Q${x},${bottom} ${x},${bottom - c}L${x},${y + c}Q${x},${y} ${x + c},${y}Z`;
}

/**
 * A cleaned drawing, finished in place. The words on a line lose Mermaid's outline, which made nodes of them, and keep
 * their ground, a capsule. A chart's line gets an edge in the chart's ground, so it reads over a bar of near its own
 * lightness. A sequence's message to oneself gets the same round its words, as they are written across the sides of its
 * own activation; no other does, as larger, on the page's ground, it would show. A timeline's boxes are closed with all
 * four corners round (Mermaid rounds the upper two), a treemap's are rounded, and a journey's axis is as quiet as a
 * timeline's. And the paints Mermaid gives no setting for (`FIXED`) are the app's.
 */
export function finish(root: Element, colours: DiagramColours): void {
  const kind = root.getAttribute("aria-roledescription");
  const fixed = own(FIXED, kind)?.(colours);
  if (fixed)
    for (const el of Array.from(root.querySelectorAll("[fill], [stroke]")))
      for (const a of ["fill", "stroke"]) {
        const to = own(fixed, el.getAttribute(a)?.toLowerCase());
        if (to) el.setAttribute(a, to);
      }
  const set = (selector: string, attrs: Readonly<Record<string, string>>, only: (el: Element) => boolean = () => true) => {
    for (const el of Array.from(root.querySelectorAll(selector))) if (only(el)) for (const [a, v] of Object.entries(attrs)) el.setAttribute(a, v);
  };
  set("text.messageText", { stroke: colours.surf, "stroke-width": "4", "stroke-linejoin": "round", "paint-order": "stroke" }, toOneself);
  for (const p of Array.from(root.querySelectorAll(".timeline-node > path.node-bkg"))) {
    const d = closedBox(p.getAttribute("d") ?? "");
    if (!d) continue;
    p.setAttribute("d", d);
    p.setAttribute("stroke-width", "1");
  }
  set("rect.treemapSection", { rx: "8" });
  set("rect.treemapLeaf", { rx: String(ROUND) });
  // A journey's alone: a flowchart's box may be given a class of the same name.
  if (kind === "journey") {
    set(".activity-line", { stroke: colours.text2, "stroke-width": "2" });
    set(".activity > .arrowhead", { fill: colours.text2 });
    set(".task-line", { stroke: colours.text2 });
  }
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
