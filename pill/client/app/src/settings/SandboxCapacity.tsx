// "Capacity" on Settings, Places, Cloud sandboxes: how many sandboxes run at once, for every provider (its list) or one
// (its page). One limit on them all first; under Advanced, jobs' and threads' own, folded to what they are: with a most
// on them all, a number up to it for each; with none, each unlimited or a number. The rules are sandboxCaps.ts's; a
// write is sent at once, and refused, the row says what is saved again.

import { Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { Chip } from "../kit/Button";
import { toast } from "../kit/Toast";
import { HeldCount, LSwitch, uid } from "./Form";
import type { Wrote } from "./Form";
import { LRow, LRows, LSection } from "./DetailParts";
import { CAP_MOST, SAME, canReset, capLine, capWords, effective, followed, kindUnlimited, resetTo, sandboxesFrom, underMax } from "./sandboxCaps";
import type { Cap, CapKind, Caps } from "./sandboxCaps";
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";

export function CapacitySection(props: {
  /** The limits the member set. */
  own: Caps;
  /** Jobs' limit with nothing set. */
  jobsDefault: Cap;
  /** How many run now. */
  live: Record<CapKind, number>;
  /** Whose limits: "All providers"; left out on a provider's own page. */
  scope?: string;
  note?: JSX.Element | string;
  /** Opens the queue: offered while something waits. */
  onQueue?: () => void;
  write: (to: Caps) => Promise<Wrote>;
}): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const id = uid("sbxcap");
  const now = () => effective(props.own, props.jobsDefault);
  const free = (c: Cap | undefined) => c === "unlimited";
  const reset = async () => {
    const w = await props.write(resetTo(props.own));
    if (w !== true) toast({ text: typeof w === "string" && w ? w : t("settingsInline.settings.notSaved"), tone: "fault" });
  };
  // The most on them all; 0 while there is none.
  const most = () => (free(now().sandboxes) ? 0 : Number(now().sandboxes));
  const kind = (k: "jobs" | "threads") => {
    const name = t(k === "jobs" ? "settings.sandboxCapacity.maxJobs" : "settings.sandboxCapacity.maxThreads");
    const at = () => followed(props.own, k, props.jobsDefault);
    const line = () => capLine(props.own, k) || undefined;
    return (
      <LRows label={k === "jobs" ? t("settings.sandboxes.jobs2") : t("settingsInline.places.threads")} class={most() ? "sbxcap-in" : "sbxcap-in sbxcap-pair"}>
        <Show
          when={!most()}
          fallback={<HeldCount name={name} saved={Number(now()[k])} min={1} max={most()} refused={t("settingsInline.settings.notSaved")} line={now()[k] === most() ? SAME() : undefined} write={(n) => props.write({ [k]: underMax(n, most()) })} />}
        >
          <LSwitch
            name={t(k === "jobs" ? "settings.sandboxCapacity.unlimitedJobs" : "settings.sandboxCapacity.unlimitedThreads")}
            line={free(at()) ? line() : undefined}
            checked={free(at())}
            refused={t("settingsInline.settings.notSaved")}
            onChange={(on) => props.write({ [k]: kindUnlimited(props.own, k, props.jobsDefault, on, props.live[k]) })}
          />
          <Show when={!free(at())}>
            <HeldCount name={name} saved={Number(at())} min={1} max={CAP_MOST} refused={t("settingsInline.settings.notSaved")} line={line()} write={(n) => props.write({ [k]: n })} />
          </Show>
        </Show>
      </LRows>
    );
  };
  return (
    <LSection find="Capacity" name={t("settings.sandboxCapacity.capacity")} class="sbxcap" note={props.note} action={props.onQueue ? { label: t("settings.sandboxes.viewQueue"), onPress: props.onQueue } : undefined}>
      <LRows label={t("settings.sandboxCapacity.capacity")}>
        <LSwitch
          find="Unlimited" name={t("settings.sandboxes.unlimited")}
          line={props.scope}
          checked={free(now().sandboxes)}
          refused={t("settingsInline.settings.notSaved")}
          // On again is as it was with none set (0), never a word that lifts jobs' default limit as well: off and on
          // again changes nothing. Unlimited jobs are chosen under Advanced.
          onChange={(on) => props.write({ sandboxes: on ? 0 : sandboxesFrom(props.own, props.jobsDefault, props.live.sandboxes) })}
        />
        <Show when={!free(now().sandboxes)}>
          <HeldCount name={t("settings.sandboxCapacity.maxSandboxes")} line={t("settings.sandboxCapacity.jobsThreadsTogether")} saved={Number(now().sandboxes)} min={1} max={CAP_MOST} refused={t("settingsInline.settings.notSaved")} write={(n) => props.write({ sandboxes: n })} />
        </Show>
        <li class="sbxcap-adv">
          <button type="button" class="us-row" aria-expanded={open() ? "true" : "false"} aria-controls={id} onClick={() => setOpen(!open())}>
            <span class="us-row-t">
              <span class="us-row-n">{t("settings.settings.advanced")}</span>
              {/* Folded, what is in it: jobs' and threads' limits as they hold. */}
              <Show when={!open()}>
                <span class="us-row-s sbx-line">
                  {(["jobs", "threads"] as const).map((k) => (
                    <Chip class="sbx-chip">
                      <span class="u-sr">, </span>
                      <span class="sbx-chip-k">{k === "jobs" ? t("settings.sandboxes.jobs2") : t("settingsInline.places.threads")}</span>
                      <span>{capWords(now()[k])}</span>
                    </Chip>
                  ))}
                </span>
              </Show>
            </span>
            <span class="us-row-e">
              <Ic i="i-down" class="ic s sbxcap-c" />
            </span>
          </button>
          <div id={id} hidden={!open()}>
            <Show when={open()}>
              {kind("jobs")}
              {kind("threads")}
              <Show when={canReset(props.own)}>
                <LRows label={t("settings.sandboxCapacity.customLimits")} class="sbxcap-in">
                  <LRow
                    find="Custom limits" name={t("settings.sandboxCapacity.customLimits")}
                    end={
                      <button type="button" class="u-btn" onClick={() => void reset()}>
                        {t("settingsInline.settings.reset")}
                      </button>
                    }
                  />
                </LRows>
              </Show>
            </Show>
          </div>
        </li>
      </LRows>
    </LSection>
  );
}
