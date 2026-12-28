// What tells sandbox providers apart before one is set up, as chips: its GPUs (`T4–L4`) and its Macs (`Xcode`,
// `24h min`). Read from a provider's or a plugin's `resources` (v1.2/v1.3 `describe.resources`; a plugin's manifest
// may say them for the Attach a plugin list, `plugins.available[].resources`). The same words as Add cloud sandboxes'
// Providers list (Sandboxes.tsx `macosParts`, its GPU range), drawn as its `sbx-chip`s. Its own module so the attach
// form (which Sandboxes.tsx imports) reads them with no import back.

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Chip } from "../kit/Button";
import "../design/r5b-ops.css";
import "../i18n/catalogs/en/settings";
import { t } from "../i18n/t";

/** A chip's words: its label, then its value's parts. */
export type BadgeWords = { k: string; parts: string[] };

/** How the parts of a chip are read aloud: drawn, they stand apart with no character between. */
const PART_SAID = ", ";

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const above0 = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined);

/** A run of GPUs in their provider's order, first to last: `T4–L4`, or one alone. */
export const gpuRun = (gpus: string[]): string => (gpus.length > 1 ? `${gpus[0]}–${gpus[gpus.length - 1]}` : (gpus[0] ?? ""));

/**
 * The GPU and macOS chips `resources` earns: `GPUs` with its range where it names any, `macOS` with `Xcode` where full
 * Xcode comes with it and its least lease (`24h min`) where it says one. None for a Linux-only, CPU-only provider, or
 * anything that is not a catalog.
 */
export function capabilityChips(raw: unknown): BadgeWords[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const r = raw as Record<string, unknown>;
  const gpus = (Array.isArray(r.gpus) ? r.gpus : []).map(text).filter(Boolean);
  const out: BadgeWords[] = gpus.length ? [{ k: "GPUs", parts: [gpuRun(gpus)] }] : [];
  const mac = r.macos;
  if (mac && typeof mac === "object" && !Array.isArray(mac)) {
    const m = mac as Record<string, unknown>;
    const lease = above0(m.min_lease_hours);
    out.push({ k: "macOS", parts: [m.xcode_preinstalled === true ? "Xcode" : "", lease ? t("settings.sandboxBadges.hMin", { lease }) : ""].filter(Boolean) });
  }
  return out;
}

/** A chip: its label in the quiet colour, then its value's parts, a gap between (read with a comma). */
export function BadgeChip(props: { chip: BadgeWords }): JSX.Element {
  return (
    <Chip class="sbx-chip">
      <span class="u-sr">{PART_SAID}</span>
      <span class="sbx-chip-k">{props.chip.k}</span>
      <For each={props.chip.parts}>
        {(t) => (
          <>
            <span class="u-sr">{PART_SAID}</span>
            <span>{t}</span>
          </>
        )}
      </For>
    </Chip>
  );
}

/** A row of chips (`sbx-line`), or nothing for none; `id` names it for a control it describes. */
export function BadgeLine(props: { chips: BadgeWords[]; class?: string; id?: string }): JSX.Element {
  return (
    <Show when={props.chips.length}>
      <span id={props.id} class={props.class ? `sbx-line ${props.class}` : "sbx-line"}>
        <For each={props.chips}>{(c) => <BadgeChip chip={c} />}</For>
      </span>
    </Show>
  );
}
