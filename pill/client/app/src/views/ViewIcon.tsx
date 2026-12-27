// A View's icon and its status badge, drawn alike wherever a View is named: the sidebar, All views, its own screen, the
// menu between Views and a thread's suggestion.
//
// Its icon is one of the kit's strokes, or one of its own where the hub keeps those (`feat:sidebar_view_badges`): a
// brand's mark (a built-in integration's, or one of `brand-icons/`; a step deeper where the page would lose it,
// `markInk.ts`), a picture the hub keeps, or an SVG read again here against the app's own allowlist (`iconParse.ts`) and
// drawn as shapes. Nothing is ever set as HTML. What cannot be drawn (a brand this app does not know, a picture still on
// its way) is the kit's stroke the row names beside it.

import { Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { palette, shadeFor } from "../appearance/active";
import type { Hex } from "../appearance/types";
import { hasFeature } from "../features";
import { usePicture } from "../pictures";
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
 * The icon. `class` is the stroke's own (it takes the line's colour and width, which would wipe a brand's); `place` is
 * where it stands, given to all of them.
 */
export function ViewIcon(props: { name: string; own?: ViewOwnIcon | null; class?: string; place?: string }): JSX.Element {
  const own = createMemo(() => (viewBadges() ? (props.own ?? null) : null));
  const mark = createMemo(() => {
    const o = own();
    if (!o || o.kind === "picture") return null;
    const loaded = needOwnMarks();
    if (!loaded) return null;
    const { parsePluginIcon, markOn } = loaded;
    if (o?.kind === "svg") return parsePluginIcon(o.svg);
    const brand = o?.kind === "brand" ? brandMark(o.brand) : null;
    if (!brand) return null;
    // Where a View is named: on the page and on a step up from it (a chosen row, a sheet), in the theme shown now.
    const { ground, panel } = palette()[shadeFor(mode())];
    return markOn(brand, [ground, panel]);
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
        <Show when={picture()} fallback={<Ic i={ICON_SYMBOLS[props.name] ?? "i-overview"} class={`${props.class ?? "vw-ic"}${at()}`} />}>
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
