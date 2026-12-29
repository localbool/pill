// Open Source Licenses (Settings, General, About): the notices, the fonts and the licences the app carries, each a row
// that opens its text in the app. The texts are the app's own files (`texts.ts`), so they read with no network.

import { For, Show, createMemo, createSignal, onCleanup, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { LPage, LRow, LRows, LSection } from "../DetailParts";
import { fromTop } from "../appearance/Builder";
import { Search } from "../../kit/Search";
import { Fail, Skeleton } from "../../kit/States";
import { toast } from "../../kit/Toast";
import { copiedWord, copyFailedWord } from "../../kit/say";
import { copyText } from "../../clipboard";
import { Words } from "../../md/Words";
import { licenseSections, licenseText, rowValue, sectionName } from "./catalog";
import type { LicenseText } from "./catalog";
import { fencedParts, isMarkdown, mdSections, paragraphs } from "./textShape";
import { appNotices, askNotices } from "./notices";
import { readLicense } from "./texts";
import "../../design/licenses.css";
import "../../i18n/catalogs/en/settings";
import "../../i18n/catalogs/en/settingsInline";
import { t } from "../../i18n/t";

/** The pages under `general/licenses`: the list, or the text its path names. */
export function Licenses(props: { path: string[]; open: (id: string) => void }): JSX.Element {
  // The filter outlives the list, so Back from a text is to what was found.
  const [q, setQ] = createSignal("");
  onSettled(() => askNotices());
  return (
    <Show when={licenseText(props.path[0], appNotices() ?? [])} keyed fallback={<Show when={props.path.length} fallback={<LicenseList q={q()} onFilter={setQ} open={props.open} />}><Waiting /></Show>}>
      {(text) => <LicensePage text={text} />}
    </Show>
  );
}

/** The page of a text that may be the app's own, until the app has said (`licensesTitle`). */
function Waiting(): JSX.Element {
  return (
    <LPage class="lic-page">
      <div class="lic-body lic-wait" aria-busy="true">
        <Skeleton lines={10} />
      </div>
    </LPage>
  );
}

function LicenseList(props: { q: string; onFilter: (q: string) => void; open: (id: string) => void }): JSX.Element {
  let top!: HTMLDivElement;
  // Read from its top: General is left at its foot, where About is. Back from a text, the row pressed takes the keyboard
  // after this, and is brought into view by it.
  onSettled(() => fromTop(top));
  const sections = createMemo(() => licenseSections(props.q, appNotices() ?? []));
  return (
    <LPage class="lic-list">
      <div ref={(el) => (top = el)} class="lic-find">
        <Search label={t("settings.licenses.searchLicenses")} value={props.q} onInput={props.onFilter} />
      </div>
      <Show when={sections().length} fallback={<p class="us-none" role="status">{t("settings.settings.nothingFound")}</p>}>
        <For each={sections()} keyed={(s) => s.group}>
          {(s) => (
            <LSection name={s().name} note={s().spdx}>
              <LRows label={s().name}>
                <For each={s().texts} keyed={(t) => t.id}>
                  {(t) => <LRow name={t().name} value={rowValue(t())} onOpen={() => props.open(t().id)} detailKey={`license:${t().id}`} />}
                </For>
              </LRows>
            </LSection>
          )}
        </For>
      </Show>
    </LPage>
  );
}

function LicensePage(props: { text: LicenseText }): JSX.Element {
  const [body, setBody] = createSignal<string | null>(null);
  const [failed, setFailed] = createSignal(false);
  const [busy, setBusy] = createSignal(true);
  let gone = false;
  let top!: HTMLDivElement;
  onCleanup(() => (gone = true));
  const load = () =>
    (props.text.text === undefined ? readLicense(props.text.file) : Promise.resolve(props.text.text)).then(
      (t) => {
        if (gone) return;
        setBody(t);
        setFailed(false);
        setBusy(false);
      },
      () => {
        if (gone) return;
        setFailed(true);
        setBusy(false);
      },
    );
  onSettled(() => {
    fromTop(top);
    void load();
  });
  const again = () => {
    if (busy()) return;
    setBusy(true);
    void load();
  };
  const copy = async () => void toast((await copyText(body() ?? "")) ? copiedWord() : copyFailedWord());
  return (
    <LPage class="lic-page">
      <LSection name={sectionName(props.text.group)} note={props.text.license} action={{ label: t("settingsInline.form.copy"), name: t("settings.licenses.copy", { name: props.text.name }), disabled: body() === null, onPress: () => void copy() }}>
        <div ref={(el) => (top = el)} class="lic-body">
          <Show
            when={body()}
            fallback={
              <Show when={failed()} fallback={<div class="lic-wait" aria-busy="true"><Skeleton lines={10} /></div>}>
                <Fail text={t("settings.licenses.textDidNotLoad")} busy={busy()} onRetry={again} />
              </Show>
            }
          >
            {(text) => (
              // The texts are English and read left to right, whatever the app's own language.
              <div class="lic-doc" lang="en" dir="ltr" data-license={props.text.id}>
                <Show when={props.text.file.endsWith(".md")} fallback={<PlainText text={text()} />}>
                  <Notices md={text()} />
                </Show>
              </div>
            )}
          </Show>
        </div>
      </LSection>
    </LPage>
  );
}

/** A licence file, every character of it on the page, its hand-wrapped lines read as paragraphs (`textShape.ts`). */
function PlainText(props: { text: string }): JSX.Element {
  return (
    <div class="lic-text">
      {paragraphs(props.text).map((p) =>
        p.gap ? (
          p.text
        ) : (
          <p data-head={p.lines[0]?.head ? "" : undefined}>
            {p.lines.map((l) => (
              <span data-kind={l.kind === "text" ? undefined : l.kind} style={l.kind === "text" && l.indent > 3 ? { "--in": `${Math.min(l.indent, 10)}` } : undefined}>
                <Show when={l.head} fallback={l.text}>
                  <b>{l.text.slice(0, l.head)}</b>
                  {l.text.slice(l.head)}
                </Show>
              </span>
            ))}
          </p>
        ),
      )}
    </div>
  );
}

/** Each cell of a table given its column's name, which a page too narrow for the columns shows beside it (licenses.css). */
function labelCells(root: HTMLElement): void {
  for (const table of root.querySelectorAll<HTMLTableElement>(".pz-tw table")) {
    const names = [...table.querySelectorAll("thead th")].map((th) => (th.textContent ?? "").trim());
    for (const row of table.querySelectorAll<HTMLTableRowElement>("tbody > tr")) {
      [...row.cells].forEach((cell, i) => (cell.dataset.label = names[i] ?? ""));
    }
  }
}

/**
 * THIRD_PARTY_NOTICES.md: its words as the app draws Markdown, and what it quotes in full on a panel of its own: a
 * licence as a licence file is, a package's own Markdown notice as Markdown.
 */
function Notices(props: { md: string }): JSX.Element {
  return (
    <>
      {fencedParts(props.md).map((part) =>
        part.fenced ? (
          <div class="lic-quote">{isMarkdown(part.text) ? <Notices md={part.text} /> : <PlainText text={part.text} />}</div>
        ) : (
          mdSections(part.text).map((s) => <Words text={s} class="lic-md" onPaint={labelCells} />)
        ),
      )}
    </>
  );
}
