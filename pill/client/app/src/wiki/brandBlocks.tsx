// A brand guide's blocks on a wiki page, as `brand.ts` reads them: a palette's swatch cards (a tile, its values, its
// CSS token, each copied with a tap, and how text reads on it by WCAG), a type scale's live specimens (each value
// checked before it is set) and a gallery of the wiki's own pictures with Do and Don't marks (a tap opens Review). A
// block that reads as nothing shows its text as written.

import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { LocalImage } from "../md/LocalImage";
import { parseGallery, parsePalette, parseTypography, ratioWords } from "./brand";
import type { Grade, Swatch } from "./brand";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/wiki";
import { joinList } from "../i18n/join";

/** A block that reads as nothing: its words, as code. */
function AsWritten(props: { body: string; why: string }): JSX.Element {
  return (
    <div class="wk-blk-x">
      <p class="wk-blk-why">{props.why}</p>
      <pre class="wk-blk-src">
        <code>{props.body}</code>
      </pre>
    </div>
  );
}

/**
 * One value of a swatch, copied with a tap; whether it was copied is said for a moment, to a screen reader too, and
 * said too when the device would not copy it.
 */
function Copy(props: { value: string; label: string; class?: string }): JSX.Element {
  const [said, setSaid] = createSignal<"" | "done" | "failed">("", { ownedWrite: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;
  onCleanup(() => {
    gone = true;
    clearTimeout(timer);
  });
  const show = (what: "done" | "failed") => {
    if (gone) return;
    setSaid(what);
    clearTimeout(timer);
    timer = setTimeout(() => setSaid(""), 1400);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.value);
      show("done");
    } catch {
      show("failed");
    }
  };
  return (
    <button type="button" class={`wk-cp${props.class ? ` ${props.class}` : ""}`} data-failed={said() === "failed" ? "" : undefined} aria-label={t("wiki.brand.copy", { what: props.label, value: props.value })} onClick={() => void copy()}>
      <span class="wk-cpv">{props.value}</span>
      <span class="wk-cpd" aria-live="polite">
        {said() === "done" ? t("wiki.copied") : said() === "failed" ? t("wiki.couldntCopy") : ""}
      </span>
    </button>
  );
}

/** A contrast grade as it is read: WCAG's own names, and a word for one that falls short. */
const gradeWords = (g: Grade): string => (g === "Fail" ? t("wiki.brand.fail") : g === "AA Large" ? t("wiki.brand.aaLarge") : g);

/** How many more a block holds than it shows: said under it, so a cut list never reads as the whole. */
function More(props: { shown: number; more: number; what: "colours" | "styles" | "pictures" }): JSX.Element {
  return (
    <Show when={props.more > 0}>
      <p class="wk-blk-why">
        {t(({ colours: "wiki.brand.showingColours", styles: "wiki.brand.showingStyles", pictures: "wiki.brand.showingPictures" } as const)[props.what], { shown: props.shown, n: props.shown + props.more })}
      </p>
    </Show>
  );
}

function SwatchCard(props: { s: Swatch }): JSX.Element {
  const s = () => props.s;
  return (
    <li class="wk-sw">
      <div class="wk-swt" style={{ "background-color": s().rgb, color: s().on.hex }}>
        <span class="wk-swa" aria-hidden="true">
          Aa
        </span>
        <span class="wk-swg" data-g={s().on.grade === "Fail" ? "fail" : "pass"}>
          <span class="sr">{s().on.words}: </span>
          {gradeWords(s().on.grade)} <span class="num">{ratioWords(s().on.ratio)}:1</span>
        </span>
      </div>
      <div class="wk-swb">
        <p class="wk-swn">{s().name}</p>
        <Show when={s().token}>
          <Copy value={`var(${s().token})`} label={t("wiki.brand.token")} class="wk-swk" />
        </Show>
        <div class="wk-swv">
          <Copy value={s().hex} label={t("wiki.brand.hex")} />
          <Copy value={s().rgb} label="RGB" />
          <Copy value={s().hsl} label="HSL" />
        </div>
        <p class="wk-swc">
          {t("wiki.brand.graded", { on: s().on.words, grade: gradeWords(s().on.grade) })}{" "}<span class="num">{ratioWords(s().on.ratio)}:1</span>
        </p>
        <Show when={s().usage}>
          <p class="wk-swu">{s().usage}</p>
        </Show>
      </div>
    </li>
  );
}

/** A palette's swatches, a card each. */
export function PaletteBlock(props: { body: string }): JSX.Element {
  const p = createMemo(() => parsePalette(props.body));
  return (
    <Show when={p().swatches.length} fallback={<AsWritten body={props.body} why={t("wiki.brand.noColours")} />}>
      <figure class="wk-blk wk-pal" aria-label={t("wiki.brand.palette")}>
        <ul class="wk-pals">
          <For each={p().swatches}>{(s) => <SwatchCard s={s} />}</For>
        </ul>
        <More shown={p().swatches.length} more={p().more} what="colours" />
        <Show when={p().skipped.length}>
          <figcaption class="wk-blk-why">
            {p().skipped.length === 1 ? t("wiki.brand.badColour") : t("wiki.brand.badColours", { n: p().skipped.length })}
          </figcaption>
        </Show>
      </figure>
    </Show>
  );
}

/** A type scale's styles, a live specimen each with its values beside it. */
export function TypographyBlock(props: { body: string }): JSX.Element {
  const scale = createMemo(() => parseTypography(props.body));
  const styles = () => scale().styles;
  return (
    <Show when={styles().length} fallback={<AsWritten body={props.body} why={t("wiki.brand.noType")} />}>
      <figure class="wk-blk wk-ty" aria-label={t("wiki.brand.typeScale")}>
        <ul class="wk-tys">
          <For each={styles()}>
            {(x) => (
              <li class="wk-tyr">
                <div class="wk-tym">
                  <p class="wk-tyn">{x.role}</p>
                  <p class="wk-tyv">
                    <For each={x.specs}>{(v) => <span class="num">{v}</span>}</For>
                  </p>
                  <Show when={x.usage}>
                    <p class="wk-tyu">{x.usage}</p>
                  </Show>
                  <Show when={x.refused.length}>
                    <p class="wk-blk-why">{t("wiki.brand.notApplied", { what: joinList(x.refused) })}</p>
                  </Show>
                </div>
                {/* The values are set one by one as properties, each already checked to be only that value. */}
                <p class="wk-tyx" style={x.css}>
                  {x.sample}
                </p>
              </li>
            )}
          </For>
        </ul>
        <More shown={styles().length} more={scale().more} what="styles" />
      </figure>
    </Show>
  );
}

/** A gallery of the wiki's own pictures; any other is never fetched. A tap opens one in Review. */
/** `wiki`: the wiki the page is in (`scopeKey`), whose pictures alone it draws. */
export function GalleryBlock(props: { body: string; wiki: string }): JSX.Element {
  const g = createMemo(() => parseGallery(props.body));
  return (
    <Show when={g().figures.length || g().refused} fallback={<AsWritten body={props.body} why={t("wiki.brand.noPictures")} />}>
      <figure class="wk-blk wk-gal" aria-label={t("wiki.brand.gallery")}>
        <ul class="wk-gals" data-cols={g().columns}>
          <For each={g().figures}>
            {(f) => (
              <li class="wk-gf" data-v={f.verdict ?? undefined}>
                <Show when={f.verdict}>
                  {(v) => (
                    <span class="wk-gv" data-v={v()}>
                      {v() === "do" ? t("wiki.brand.do") : t("wiki.brand.dont")}
                    </span>
                  )}
                </Show>
                <LocalImage thread="" wiki={props.wiki} src={f.src} alt={f.alt} caption={f.caption} messageable={false} />
              </li>
            )}
          </For>
        </ul>
        <More shown={g().figures.length} more={g().more} what="pictures" />
        <Show when={g().refused}>
          <figcaption class="wk-blk-why">
            {g().refused === 1 ? t("wiki.brand.hidden1") : t("wiki.brand.hidden", { n: g().refused })}
          </figcaption>
        </Show>
      </figure>
    </Show>
  );
}
