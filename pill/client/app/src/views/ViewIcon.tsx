// A View's icon and its status badge, drawn alike wherever a View is named: the sidebar, All views, its own screen, the
// menu between Views, a thread's suggestion, and a reference to one (its chip, its card, the lists it is picked from and
// what a drag of it carries).
//
// Its icon is one of the kit's strokes, or one of its own where the hub keeps those (`feat:sidebar_view_badges`): a
// brand's mark (a built-in integration's, or one of `brand-icons/`; a step deeper where the page would lose it,
// `markInk.ts`), a picture the hub keeps, or an SVG read again here against the app's own allowlist (`iconParse.ts`) and
// drawn as shapes. Nothing is ever set as HTML. What cannot be drawn (a brand this app does not know, a picture still on
// its way) is the kit's stroke the row names beside it.

import { Show, createEffect, createMemo, createRoot, createSignal, runWithOwner } from "solid-js";
import type { JSX } from "@solidjs/web";
import { palette, paletteKey, shadeFor } from "../appearance/active";
import { mix } from "../appearance/color";
import type { Hex } from "../appearance/types";
import { hasFeature } from "../features";
import { loadPicture, pictureInMemory, usePicture } from "../pictures";
import type { PluginIconDef } from "../settings/integrations/iconParse";
import { ICON_SYMBOLS } from "../sidebar-pages/icons";
import { mode } from "../theme";
import { Ic } from "../ui";
import { badgeCount, badgeWords, type ViewBadge as Badge, type ViewOwnIcon } from "./model";

type BrandTable = Readonly<Record<string, PluginIconDef>>;
export interface OwnMarks {
  readonly integration: BrandTable;
  readonly extra: BrandTable;
  readonly parsePluginIcon: (svg: string | null | undefined) => PluginIconDef | null;
  readonly markOn: (def: PluginIconDef, grounds: readonly Hex[]) => PluginIconDef;
  readonly IconGlyph: (props: { def: PluginIconDef; class?: string }) => JSX.Element;
}

const [ownMarks, setOwnMarks] = createSignal<OwnMarks | null>(null, { ownedWrite: true });
let loadingMarks: Promise<void> | null = null;

/** Seed the brand marks and parsers when a later screen (Rename's icon picker) already holds them. */
export function seedOwnMarks(marks: OwnMarks): void {
  if (!ownMarks()) setOwnMarks(marks);
}

function needOwnMarks(): OwnMarks | null {
  const loaded = ownMarks();
  if (loaded) return loaded;
  loadingMarks ??= Promise.all([
    import("../settings/integrations/icons.gen"),
    import("./brandIcons.gen"),
    import("../settings/integrations/iconParse"),
    import("./markInk"),
    import("../settings/integrations/iconGlyph"),
  ])
    .then(([i, x, p, k, g]) => {
      setOwnMarks({
        integration: i.INTEGRATION_ICONS,
        extra: x.EXTRA_BRAND_ICONS,
        parsePluginIcon: p.parsePluginIcon,
        markOn: k.markOn,
        IconGlyph: g.IconGlyph,
      });
    })
    .catch(() => {
      loadingMarks = null;
    });
  return null;
}

/** Whether the hub keeps Views' badges and icons of their own: unsaid, a View's row is drawn as it was before them. */
export const viewBadges = (): boolean => hasFeature("sidebar_view_badges");

/** A brand's mark, by its slug; none for one this app does not know, or while the marks chunk is still loading. */
export const brandMark = (slug: string): PluginIconDef | null => {
  const marks = needOwnMarks();
  if (!marks) return null;
  return Object.hasOwn(marks.integration, slug) ? marks.integration[slug]! : Object.hasOwn(marks.extra, slug) ? marks.extra[slug]! : null;
};

/**
 * What a mark stands on, in the theme shown now: the page and a step up from it (a chosen row, a sheet); `raised`, a
 * reference's places too, each a step further: a chip, what floats (its card, the lists it is picked from), and the chip
 * a drag carries (`.ref-ghost`: 18% of the text over a panel).
 */
const groundsNow = (raised?: boolean): Hex[] => {
  const { ground, panel, float, float_step, text } = palette()[shadeFor(mode())];
  return raised ? [ground, panel, float, float_step, mix(panel, text, 0.18)] : [ground, panel];
};

/** A brand's or an SVG's shapes as drawn here; null for a picture, one not known, and until the marks are in. */
function markOf(o: ViewOwnIcon, raised?: boolean): PluginIconDef | null {
  if (o.kind === "picture") return null;
  const loaded = needOwnMarks();
  if (!loaded) return null;
  if (o.kind === "svg") return loaded.parsePluginIcon(o.svg);
  const brand = brandMark(o.brand);
  return brand && loaded.markOn(brand, groundsNow(raised));
}

/**
 * The icon. `class` is the stroke's own (it takes the line's colour and width, which would wipe a brand's); `place` is
 * where it stands, given to all of them. `symbol`: the stroke by the sprite's own name, over `name`. `raised`: it stands
 * where a reference does (`groundsNow`).
 */
export function ViewIcon(props: { name?: string; symbol?: string; own?: ViewOwnIcon | null; class?: string; place?: string; raised?: boolean }): JSX.Element {
  const own = createMemo(() => (viewBadges() ? (props.own ?? null) : null));
  const mark = createMemo(() => {
    const o = own();
    return o && markOf(o, props.raised);
  });
  const picture = usePicture(() => {
    const o = own();
    return o?.kind === "picture" ? o.at : null;
  });
  const at = () => (props.place ? ` ${props.place}` : "");
  return (
    <Show
      when={mark()}
      fallback={
        <Show when={picture()} fallback={<Ic i={props.symbol ?? ICON_SYMBOLS[props.name ?? ""] ?? "i-overview"} class={`${props.class ?? "vw-ic"}${at()}`} />}>
          {(src) => <img class={`vw-emblem vw-pic${at()}`} src={src()} alt="" draggable="false" />}
        </Show>
      }
    >
      {(def) => {
        const Glyph = ownMarks()!.IconGlyph;
        return <Glyph def={def()} class={`vw-emblem${at()}`} />;
      }}
    </Show>
  );
}

const SVG = "http://www.w3.org/2000/svg";
/** Who draws `ownIconNode`'s where no component does, told when one may be drawn another way. */
const redraws = new Set<() => void>();
const redraw = () => redraws.forEach((f) => f());

/**
 * A View's own icon as an element of its own, where no component draws it (a chip marked into Markdown, the chip a drag
 * carries), as `ViewIcon` draws it raised. Null where the hub keeps none, for one this app cannot draw, and until its mark
 * or its picture is in (`onOwnIcons` says when): the caller's stroke stands there.
 */
export function ownIconNode(own: ViewOwnIcon | null): Element | null {
  if (!own || !viewBadges()) return null;
  if (own.kind === "picture") {
    const src = pictureInMemory(own.at);
    if (!src) {
      void loadPicture(own.at).then((got) => {
        if (got) redraw();
      });
      return null;
    }
    const img = document.createElement("img");
    img.className = "vw-emblem vw-pic";
    img.src = src;
    img.alt = "";
    img.draggable = false;
    return img;
  }
  const def = markOf(own, true);
  if (!def) return null;
  const svg = document.createElementNS(SVG, "svg");
  for (const [k, v] of Object.entries({ class: "vw-emblem", viewBox: def.viewBox ?? "0 0 24 24", "aria-hidden": "true", ...def.attrs })) svg.setAttribute(k, v);
  for (const [shape, a] of def.nodes) {
    const one = document.createElementNS(SVG, shape);
    for (const [k, v] of Object.entries(a)) one.setAttribute(k, v);
    svg.append(one);
  }
  return svg;
}

/** Calls `f` whenever `ownIconNode` may draw one another way: the marks or a picture in, the theme or its colours changed. */
export function onOwnIcons(f: () => void): void {
  // Whether the hub keeps them, as one answer: its status says much else, often, and none of that draws one again. Owned
  // by nothing, so it outlives the words that asked first.
  if (!redraws.size)
    runWithOwner(null, () =>
      createRoot(() => {
        const kept = createMemo(viewBadges);
        createEffect(() => [ownMarks(), mode(), paletteKey(), kept()] as const, redraw, { defer: true });
      }),
    );
  redraws.add(f);
}

/** What waits in a View, at the end of its row: a filled pill for the member's, plain digits for a quiet total. */
export function ViewBadge(props: { badge: Badge | null }): JSX.Element {
  return (
    <Show when={viewBadges() ? props.badge : null}>
      {(b) => (
        <span class={b().tone === "neutral" ? "rc num vw-badge" : "np num vw-badge"} title={b().label}>
          <Show when={b().icon}>{(icon) => <Ic i={ICON_SYMBOLS[icon()]!} class="ic s" />}</Show>
          {/* Read left to right in any page, so `99+` never turns to `+99`. */}
          <Show when={badgeCount(b())}>{(n) => <bdi dir="ltr">{n()}</bdi>}</Show>
          <Show when={badgeWords(b())}>{(words) => <span class="sr">, {words()}</span>}</Show>
        </span>
      )}
    </Show>
  );
}
