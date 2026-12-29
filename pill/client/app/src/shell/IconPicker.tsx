// A project's icon (board 9a's icon picker, 14a's "Icon, Change"): the
// first letter, then the built-in glyphs six to a row, then Upload a
// picture. The grid (`IconGrid`) is shared with New project, which keeps the
// choice for `project.create` instead of sending it. The glyphs are the record's (`pill_proto::GLYPHS`), read from the
// settings list as the enum `project.set_icon` takes; this client only knows
// how to draw each. The chosen one is pressed; choosing sends
// `project.set_icon`. A picture goes to the hub first (`picture.upload`),
// drawn down to 256px when that makes it smaller, which keeps it and answers
// with where, and it is drawn at once from what was sent; a chosen picture shows a quiet
// "Remove picture". One that cannot be made 512 KB or less is refused here
// (`ICON_MOST`), so it never reaches a pill.link relay too large for it; the
// command is sent from memory only, never kept on the device to go again.

import { For, Show, createMemo, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Popover, PopoverContent, PopoverTrigger, createPopoverController } from "@ui-sdk/solid/popover";
import "../i18n/catalogs/en/panels";
import { t } from "../i18n/t";
import { PICTURE_ACCEPT, detectPictureMediaType, prepareIconUpload, seedPicture } from "../pictures";
import { useSettings } from "../settings/state";
import { send } from "../sync";
import { sendSaid } from "./sendSaid";
import { CAPSULES, capsuleIcon, capsuleLabel, capsuleOf, shownIcon } from "../craft/capsules";
import { crafted } from "../craft/which";
import { announce } from "./Announcer";
import { GLYPH_DRAWINGS, Ic, ProjectIcon, str } from "../ui";
import { pictureWhy } from "../kit/pictureWhy";

/** The glyph names a schema allows: the enum found under its `glyph` property. */
function glyphEnum(schema: unknown): string[] {
  if (!schema || typeof schema !== "object") return [];
  const o = schema as Record<string, unknown>;
  const props = o.properties as Record<string, unknown> | undefined;
  const glyph = props?.glyph as Record<string, unknown> | undefined;
  if (glyph && Array.isArray(glyph.enum)) return glyph.enum.map(String);
  for (const v of Object.values(o)) {
    const found = Array.isArray(v) ? v.flatMap(glyphEnum) : glyphEnum(v);
    if (found.length) return found;
  }
  return [];
}

/** The record's glyphs, in its order, that this client can draw. */
function useGlyphs(): () => string[] {
  const settings = useSettings();
  return createMemo(() => {
    const command = (settings() ?? []).flatMap((s) => (s.commands as Row[] | undefined) ?? []).find((c) => c.name === "project.set_icon");
    const names = [...new Set(glyphEnum(command?.args))];
    // The app's own to offer, where the hub keeps them (`craft/capsules.ts`): its schema names none.
    const capsules = crafted() ? CAPSULES.map(([id]) => str(capsuleIcon(id).glyph)) : [];
    return [...capsules, ...names.filter((g) => GLYPH_DRAWINGS[g])];
  });
}

/**
 * The grid itself, shared by the project's settings (`IconPicker`, which sends `project.set_icon`) and New project
 * (which keeps the choice for `project.create`): "First letter", the record's glyphs, then Upload a picture, six to a
 * row; under them "Remove picture" while a picture is chosen. `onChange` is told every choice, a picture once the hub
 * keeps it (`picture.upload`, its answer's `at`); a picture that cannot be made 512 KB or less is refused here. The
 * arrow keys walk the cells; `focus` puts the focus on the chosen cell as it is drawn.
 */
export function IconGrid(props: { name: string; value: Row | null | undefined; onChange: (icon: Row | null) => void; focus?: boolean }): JSX.Element {
  const glyphs = useGlyphs();
  const icon = () => shownIcon(props.value ?? null) as Row | null;
  const [why, setWhy] = createSignal("");
  // A refusal is drawn under the grid and said by the app's announcer, never by a live region here: in place it would
  // keep the column (the project's popover is drawn there) live behind a modal, even for a moment.
  const refuse = (words: string) => {
    setWhy(words);
    announce(words, { urgent: true });
  };
  const [sending, setSending] = createSignal(false);
  let file: HTMLInputElement | undefined;
  let grid: HTMLDivElement | undefined;
  const upload = async (f: File) => {
    setWhy("");
    setSending(true);
    try {
      const prepared = await prepareIconUpload(f);
      const kept = await send("picture.upload", { data: prepared.data }).answer;
      if (!kept.ok) return void refuse(kept.reason);
      const at = str((kept.output as Row).at);
      if (!at) return void refuse(t("panels.icon.notUploaded"));
      // Drawn from what was sent, typed by its bytes as the hub types them: the hub is not asked for it again.
      const type = detectPictureMediaType(prepared.data);
      if (type) seedPicture(at, type, prepared.data);
      props.onChange({ kind: "picture", at });
    } catch (e) {
      refuse(pictureWhy(e instanceof Error ? e.message : String(e)));
    } finally {
      setSending(false);
    }
  };
  const cells = () => [...(grid?.querySelectorAll<HTMLButtonElement>(".ikc") ?? [])];
  // Six to a row: left and right walk a cell, up and down a row.
  const walk = (e: KeyboardEvent) => {
    const step = ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: 6, ArrowUp: -6 } as Record<string, number>)[e.key];
    const list = cells();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    if (step === undefined || at < 0) return;
    e.preventDefault();
    const rtl = !!grid && getComputedStyle(grid).direction === "rtl" && Math.abs(step) === 1;
    list[Math.max(0, Math.min(list.length - 1, at + (rtl ? -step : step)))]?.focus();
  };
  onSettled(() => {
    if (!props.focus) return;
    queueMicrotask(() => (grid?.querySelector<HTMLButtonElement>('.ikc[aria-pressed="true"]') ?? cells()[0])?.focus({ preventScroll: true }));
  });
  return (
    <>
      <div class="ikg" ref={(el) => (grid = el)} onKeyDown={walk}>
        <button type="button" class="ikc" aria-label={t("panels.icon.letter")} title={t("panels.icon.letter")} aria-pressed={icon() ? "false" : "true"} onClick={() => props.onChange(null)}>
          <ProjectIcon name={props.name} />
        </button>
        <For each={glyphs()}>
          {(name) => {
            const capsule = capsuleOf({ kind: "glyph", glyph: name });
            const [label, sprite] = capsule ? [capsuleLabel(capsule), ""] : GLYPH_DRAWINGS[name]!;
            return (
              <button type="button" class="ikc" aria-label={label} title={label} aria-pressed={icon()?.kind === "glyph" && icon()?.glyph === name ? "true" : "false"} onClick={() => props.onChange({ kind: "glyph", glyph: name })}>
                {capsule ? <ProjectIcon name="" icon={{ kind: "glyph", glyph: name }} /> : <Ic i={sprite} />}
              </button>
            );
          }}
        </For>
        <button type="button" class="ikc" aria-label={t("panels.icon.upload")} title={t("panels.icon.upload")} aria-pressed={icon()?.kind === "picture" ? "true" : "false"} aria-busy={sending() ? "true" : undefined} onClick={() => file?.click()}>
          <Show when={icon()?.kind === "picture"} fallback={<Ic i="i-upl" />}>
            <ProjectIcon name={props.name} icon={icon()} />
          </Show>
        </button>
        <input
          ref={(el) => (file = el)}
          type="file"
          accept={PICTURE_ACCEPT}
          hidden
          aria-hidden="true"
          tabindex="-1"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) void upload(f);
          }}
        />
      </div>
      <Show when={why()}>
        <p class="q">{why()}</p>
      </Show>
      <Show when={icon()?.kind === "picture"}>
        <button type="button" class="lk" onClick={() => props.onChange(null)}>
          {t("panels.icon.remove")}
        </button>
      </Show>
    </>
  );
}

/** The picker in the project's settings, opened by its own Change button (14a). */
export function IconPicker(props: { project: Row }): JSX.Element {
  const ctl = createPopoverController();
  return (
    <Popover controller={ctl}>
      <PopoverTrigger class="chip ich" aria-label={t("panels.icon.change")}>
        <ProjectIcon name={str(props.project.name)} icon={props.project.icon} />
        <Ic i="i-down" class="ic s" />
      </PopoverTrigger>
      {/* above the page, in the app's frame so the boards' rules reach it; in place it would be cut by the column */}
      <PopoverContent class="pop ik upop" container={document.querySelector(".bd > .scr")} side="bottom" align="start" sideOffset={8} collisionPadding={8} aria-labelledby={`ik-${str(props.project.id)}`}>
        <h3 class="pt" id={`ik-${str(props.project.id)}`}>
          {t("panels.icon.icon")}
        </h3>
        <IconGrid
          name={str(props.project.name)}
          value={(props.project.icon ?? null) as Row | null}
          focus
          onChange={(icon) => {
            sendSaid("project.set_icon", icon ? { project: str(props.project.id), icon } : { project: str(props.project.id) }, t("panels.icon.notChanged"));
            void ctl.close();
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
