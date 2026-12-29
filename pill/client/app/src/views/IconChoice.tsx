// A View's icon, chosen (Rename, where the hub keeps icons of a View's own): one of the kit's strokes, a brand's mark,
// or a file of the member's. The strokes and the brands are each one radio group with one Tab stop: the arrows walk it
// as it is laid out, Home and End go to its ends, and Space or Enter takes the one under the focus (walking alone
// changes nothing, so a look through the brands is never a choice).
//
// A picture goes to the hub first (`picture.upload`), drawn down as a project's is, and Save waits for it (`onBusy`); an
// SVG stays here until Save, read against the app's allowlist and written again as the hub will keep it before it is
// offered, so what the hub would refuse is refused here. The hub reads it again.

import { For, Show, createMemo, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Btn } from "../kit/Button";
import { Seg } from "../kit/Field";
import { Search } from "../kit/Search";
import { PICTURE_ACCEPT, detectPictureMediaType, prepareIconUpload, seedPicture } from "../pictures";
import { IconGlyph } from "../settings/integrations/iconGlyph";
import { PLUGIN_ICON_MOST, parsePluginIcon, pluginIconSvg } from "../settings/integrations/iconParse";
import { announce } from "../shell/Announcer";
import { ICON_NAMES } from "../sidebar-pages/icons";
import { send } from "../sync";
import { str } from "../ui";
import { brandMarkTables, brandsFor } from "./brands";
import { markOn } from "./markInk";
import { iconWords, type ViewOwnIcon } from "./model";
import { ViewIcon, seedOwnMarks } from "./ViewIcon";
import "../i18n/catalogs/en/views";
import { t } from "../i18n/t";
import "./icon-choice.css";
import { pictureWhy } from "../kit/pictureWhy";

type Tab = "icons" | "brands" | "custom";
const TABS: ReadonlyArray<{ value: Tab; name: string }> = [
  { value: "icons", get name() { return t("views.icon.icons"); } },
  { value: "brands", get name() { return t("views.icon.brands"); } },
  { value: "custom", get name() { return t("views.icon.custom"); } },
];
const tabOf = (own: ViewOwnIcon | null): Tab => (!own ? "icons" : own.kind === "brand" ? "brands" : "custom");

interface Choice {
  id: string;
  name: string;
  draw: () => JSX.Element;
}

/** One radio group, laid out as a grid of round presses. */
function Choices(props: { label: string; choices: readonly Choice[]; chosen: string | null; onPick: (id: string) => void }): JSX.Element {
  let grid: HTMLDivElement | undefined;
  // The Tab stop: where the arrows last went, else the chosen one, else the first.
  const [walked, setWalked] = createSignal<string | null>(null);
  const stop = createMemo(() => {
    const has = (id: string | null) => id !== null && props.choices.some((c) => c.id === id);
    return has(walked()) ? walked() : has(props.chosen) ? props.chosen : (props.choices[0]?.id ?? null);
  });
  const onKey = (e: KeyboardEvent) => {
    const cells = [...(grid?.querySelectorAll<HTMLButtonElement>("[role=radio]") ?? [])];
    const at = cells.indexOf(e.target as HTMLButtonElement);
    if (at < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    // As many to a row as stand on the first one's line.
    const wide = Math.max(1, cells.filter((c) => c.offsetTop === cells[0]!.offsetTop).length);
    const side = getComputedStyle(grid!).direction === "rtl" ? -1 : 1;
    const to = ({ ArrowRight: at + side, ArrowLeft: at - side, ArrowDown: at + wide, ArrowUp: at - wide, Home: 0, End: cells.length - 1 } as Record<string, number>)[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = cells[Math.max(0, Math.min(cells.length - 1, to))]!;
    setWalked(next.dataset.choice ?? null);
    next.focus();
  };
  return (
    <div class="vw-igrid" role="radiogroup" aria-label={props.label} ref={(el) => (grid = el)} onKeyDown={onKey}>
      <For each={props.choices} keyed={(c) => c.id}>
        {(c) => (
          <button
            type="button"
            class="vw-ibtn"
            role="radio"
            data-choice={c().id}
            aria-checked={props.chosen === c().id ? "true" : "false"}
            aria-label={c().name}
            title={c().name}
            tabindex={stop() === c().id ? 0 : -1}
            onClick={() => (setWalked(c().id), props.onPick(c().id))}
          >
            {c().draw()}
          </button>
        )}
      </For>
    </div>
  );
}

const STROKES: readonly Choice[] = (ICON_NAMES as readonly string[]).map((name) => ({ id: name, name: iconWords(name), draw: () => <ViewIcon name={name} /> }));

/** The brands, found by name in a box of their own: it opens at the one chosen, and at the first of those found. */
function Brands(props: { icon: string; chosen: string | null; onPick: (slug: string) => void }): JSX.Element {
  const [typed, setTyped] = createSignal("");
  const found = createMemo(() => brandsFor(typed()).map((b): Choice => ({ id: b.slug, name: b.name, draw: () => <ViewIcon name={props.icon} own={{ kind: "brand", brand: b.slug }} /> })));
  let box: HTMLDivElement | undefined;
  onSettled(() => {
    const cells = [...(box?.querySelectorAll<HTMLElement>("[role=radio]") ?? [])];
    const cell = cells.find((c) => c.getAttribute("aria-checked") === "true");
    if (!box || !cell) return;
    // On the second row in sight, under one whole: the box starts on a row's own edge, never part way through one. By
    // where they are laid out (`offsetTop`), not drawn: the sheet may still be growing into its place.
    const over = cells.filter((c) => c.offsetTop < cell.offsetTop).at(-1);
    box.scrollTop = (over ?? cell).offsetTop - box.offsetTop;
  });
  const find = (text: string) => {
    setTyped(text);
    if (box) box.scrollTop = 0;
  };
  return (
    <>
      <Search value={typed()} onInput={find} label={t("views.icon.findABrand")} controls="vw-brands" />
      <div class="vw-brands" id="vw-brands" ref={(el) => (box = el)}>
        <Show when={found().length} fallback={<p class="vw-quiet">{t("views.icon.noBrandsFound")}</p>}>
          <Choices label={t("views.icon.brands")} choices={found()} chosen={props.chosen} onPick={props.onPick} />
        </Show>
      </div>
    </>
  );
}

const notRead = () => t("views.icon.notRead");
const tooLong = () => t("views.icon.tooLong", { n: String(PLUGIN_ICON_MOST / 1024) });
const notSent = () => t("views.icon.notSent");

/**
 * The choice: the stroke (`icon`), or one of the View's own (`own`) in its place. Taking a stroke lets `own` go. `onBusy`
 * is told while a file is on its way, and that it is done; another choice made meanwhile stands, and the file is let go.
 */
export function IconChoice(props: { icon: string; own: ViewOwnIcon | null; onIcon: (name: string) => void; onOwn: (own: ViewOwnIcon | null) => void; onBusy: (busy: boolean) => void }): JSX.Element {
  seedOwnMarks({ ...brandMarkTables(), parsePluginIcon, markOn, IconGlyph });
  const [tab, setTab] = createSignal<Tab>(tabOf(props.own));
  const [why, setWhy] = createSignal("");
  const [sending, setSending] = createSignal(false);
  let file: HTMLInputElement | undefined;
  const brand = () => (props.own?.kind === "brand" ? props.own.brand : null);
  const ownFile = () => (props.own && props.own.kind !== "brand" ? props.own : null);
  const refuse = (words: string) => {
    setWhy(words);
    announce(words, { urgent: true });
  };
  const busy = (is: boolean) => {
    setSending(is);
    props.onBusy(is);
  };
  /** The file being taken: a choice made since is a newer turn. */
  let turn = 0;
  const choose = (pick: () => void) => {
    turn++;
    if (sending()) busy(false);
    setWhy("");
    pick();
  };
  const take = async (f: File) => {
    const mine = ++turn;
    const late = () => mine !== turn;
    setWhy("");
    if (f.type === "image/svg+xml" || /\.svg$/i.test(f.name)) {
      if (f.size >= PLUGIN_ICON_MOST) return refuse(tooLong());
      busy(true);
      const def = parsePluginIcon((await f.text().catch(() => "")).trim());
      if (late()) return;
      busy(false);
      if (!def) return refuse(notRead());
      const svg = pluginIconSvg(def);
      // Plain text alone, as the hub reads it: a space of another kind between two numbers is refused there.
      if (/[^\x20-\x7e\t\r\n]/.test(svg)) return refuse(notRead());
      return svg.length >= PLUGIN_ICON_MOST ? refuse(tooLong()) : props.onOwn({ kind: "svg", svg });
    }
    busy(true);
    try {
      const prepared = await prepareIconUpload(f);
      const kept = await send("picture.upload", { data: prepared.data }).answer;
      if (late()) return;
      if (!kept.ok) return refuse(kept.reason);
      const at = str((kept.output as Row).at);
      if (!at) return refuse(notSent());
      // Drawn from what was sent: the hub is not asked for it again.
      const type = detectPictureMediaType(prepared.data);
      if (type) seedPicture(at, type, prepared.data);
      props.onOwn({ kind: "picture", at });
    } catch (e) {
      if (!late()) refuse(e instanceof Error ? pictureWhy(e.message) : notSent());
    } finally {
      if (!late()) busy(false);
    }
  };
  return (
    <fieldset class="vw-icons vw-choice">
      <legend>{t("views.icon.icon")}</legend>
      <Seg label={t("views.icon.kindOfIcon")} value={tab()} options={TABS} onChange={(t) => (setTab(t), setWhy(""))} class="vw-choice-seg" />
      {/* One height for all three, so the switch over it and the sheet's foot stay where they are. */}
      <div class="vw-choice-b">
        <Show when={tab() === "icons"}>
          <Choices label={t("views.icon.icons")} choices={STROKES} chosen={props.own ? null : props.icon} onPick={(name) => choose(() => props.onIcon(name))} />
        </Show>
        <Show when={tab() === "brands"}>
          <Brands icon={props.icon} chosen={brand()} onPick={(slug) => choose(() => props.onOwn({ kind: "brand", brand: slug }))} />
        </Show>
        <Show when={tab() === "custom"}>
          <div class="vw-own">
            <span class="vw-own-now" aria-hidden="true">
              <ViewIcon name={props.icon} own={ownFile()} />
            </span>
            <span class="vw-own-a">
              <Btn icon="i-upl" disabled={sending()} aria-busy={sending() ? "true" : undefined} onClick={() => file?.click()}>
                {sending() ? t("views.icon.uploading") : ownFile() ? t("views.icon.replace") : t("views.icon.upload")}
              </Btn>
              <Show when={ownFile()}>
                <Btn kind="quiet" onClick={() => choose(() => props.onOwn(null))}>
                  {t("views.icon.remove")}
                </Btn>
              </Show>
            </span>
            <Show when={why()} fallback={<span class="vw-own-s">SVG, PNG, JPEG, GIF, WebP</span>}>
              <span class="vw-own-s vw-own-why">{why()}</span>
            </Show>
            <input
              ref={(el) => (file = el)}
              type="file"
              accept={`.svg,image/svg+xml,${PICTURE_ACCEPT}`}
              hidden
              aria-hidden="true"
              tabindex="-1"
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (f) void take(f);
              }}
            />
          </div>
        </Show>
      </div>
    </fieldset>
  );
}
