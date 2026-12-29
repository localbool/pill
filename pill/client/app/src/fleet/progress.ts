// How far an update under way has come, as Updates and the hub's restart overlay show it: each machine's and the
// hub's stage in words ("Downloading 42%", "Waiting for 2 to finish"), one weighted share of the whole rollout for its
// bar, the rollout's steps (machines, then the hub, then done) with who is at each, and how long it has run and when
// the hub last heard of it. Pure: no page, no clock of its own (`now` is passed), so the tests read it as it is.
//
// Every finer word is optional (`UpdateProgress`, said by a node or hub that says it): without it a part is placed
// by its state alone, and with no part placed at all the bar is indeterminate, never a made-up share.

import type { FleetRollout, HubUpdate, NodeUpdate, NodeUpdateState, UpdateProgress, UpdateStage } from "./data";
import "../i18n/catalogs/en/fleet";
import { t } from "../i18n/t";

/** The rollout's wave for the hub's own update (`pill_hub::fleet::HUB_WAVE`): every machine's wave is before it. */
export const HUB_WAVE = 4;

/**
 * Where each stage starts on a part's way from 0 to 1, weighted by how long it takes: the download is most of it,
 * spread over its bytes once their total is known. A swap's restart is near the end, never the end: only "Updated"
 * (or a part that settled otherwise) is a whole one.
 */
export const STAGE_AT: Readonly<Record<Exclude<UpdateStage, "unknown">, number>> = {
  fetching_manifest: 0.02,
  downloading: 0.05,
  verifying: 0.7,
  unpacking: 0.78,
  draining: 0.85,
  restarting: 0.93,
};
/** The download's share: from `downloading`'s start up to `verifying`'s. */
const DOWNLOAD_SPAN = STAGE_AT.verifying - STAGE_AT.downloading;

/** A part placed by its state alone, when it says no stage: where that state starts. */
const STATE_AT: Readonly<Record<NodeUpdateState, number>> = {
  waiting: 0,
  queued_offline: 0,
  staging: STAGE_AT.fetching_manifest,
  unknown: STAGE_AT.fetching_manifest,
  draining: STAGE_AT.draining,
  swapping: STAGE_AT.restarting,
  // Settled. Done is whole; one that failed or rolled back is no progress at all, never a finished part (a rollout
  // that ends is whole by its own state, `rolloutShare`).
  done: 1,
  current: 1,
  failed: 0,
  rolled_back: 0,
  skipped: 1,
};

/** A part's update under way: told, staging, draining or swapping (as the hub's `busy`). */
export const busy = (s: NodeUpdateState): boolean => s === "staging" || s === "draining" || s === "swapping" || s === "unknown";

/** Bytes fetched of the total, 0 to 1; none when the total is not known (or nothing). */
export function downloaded(p: UpdateProgress | undefined): number | null {
  if (!p || typeof p.bytes_done !== "number" || typeof p.bytes_total !== "number" || p.bytes_total <= 0) return null;
  return Math.min(1, Math.max(0, p.bytes_done / p.bytes_total));
}

/** How far one part (a machine, or the hub) has come, 0 to 1: by its stage when it says one, else by its state. */
export function partShare(state: NodeUpdateState, p?: UpdateProgress): number {
  if (!busy(state)) return STATE_AT[state];
  const stage = p?.stage;
  if (!stage || stage === "unknown") return STATE_AT[state];
  if (stage === "downloading") return STAGE_AT.downloading + DOWNLOAD_SPAN * (downloaded(p) ?? 0);
  return STAGE_AT[stage];
}

/** A size in words: `512 KB`, `12 MB`, `1.4 GB` (decimal, as a download is said). */
export function size(bytes: number): string {
  const b = Math.max(0, bytes);
  if (b < 1_000_000) return `${Math.max(1, Math.round(b / 1000))} KB`;
  if (b < 1_000_000_000) return `${Math.round(b / 1_000_000)} MB`;
  return `${(b / 1_000_000_000).toFixed(1)} GB`;
}

/** A share as a whole percent: 0 to 100, never 100 until it is whole. */
export const percent = (share: number): number => (share >= 1 ? 100 : Math.min(99, Math.floor(Math.max(0, share) * 100)));

/**
 * A part's stage in words, or none when it says none (its state's own words stand): only while its update is under way.
 * "Checking release", "Downloading 42%" (or "Downloading 12 MB" with no total), "Verifying", "Unpacking", "Waiting
 * for 2 to finish" (or none known: the state's words), "Restarting". A drain's count is all the work it waits on, turns,
 * background agents and jobs as one (`pill_node::update::drain_counting`), so its words name none of them.
 */
export function stageWords(state: NodeUpdateState, p?: UpdateProgress): string {
  if (!busy(state) || !p?.stage) return "";
  switch (p.stage) {
    case "fetching_manifest":
      return t("fleet.progress.checkingRelease");
    case "downloading": {
      const d = downloaded(p);
      if (d !== null) return t("fleet.progress.downloading", { percent: percent(d) });
      return typeof p.bytes_done === "number" && p.bytes_done > 0 ? t("fleet.progress.downloading2", { n: size(p.bytes_done) }) : t("fleet.progress.downloading3");
    }
    case "verifying":
      return t("fleet.progress.verifying");
    case "unpacking":
      return t("fleet.progress.unpacking");
    case "draining":
      return typeof p.active_turns === "number" && p.active_turns > 0 ? t("fleet.progress.waitingFinish", { activeTurns: p.active_turns }) : "";
    case "restarting":
      return t("fleet.progress.restarting");
    default:
      return "";
  }
}

/**
 * The whole rollout's share, 0 to 1, for its bar: each machine in its plan and the hub (when it goes) one part each.
 * The machines are the record's counts, which are the plan's alone (`pill_hub::fleet` `counts`): the machine list also
 * names machines the rollout keeps out as `current` (and those that joined after it began, until the hub's next look
 * adds them to the plan), and is capped, so it never sets how many parts there are. Done machines are whole, failed ones none; those under way (`counts.updating`) are placed by
 * the list's busy rows, as far as each one's stage says, and any the list does not reach at a busy state's start. Null,
 * an indeterminate bar: nothing placed yet (no machine in it and the hub saying no stage, or the first word not come).
 */
export function rolloutShare(
  r: Pick<FleetRollout, "state" | "wave" | "include_hub" | "counts"> & Partial<Pick<FleetRollout, "started_at">>,
  nodes: ReadonlyArray<Pick<NodeUpdate, "state" | "progress"> & Partial<Pick<NodeUpdate, "at">>> | null,
  hub: Pick<HubUpdate, "state" | "progress"> | null | undefined,
): number | null {
  if (r.state === "done") return 1;
  const machines = r.counts.nodes;
  let parts = 0;
  let sum = 0;
  if (machines > 0) {
    const c = r.counts;
    // A machine under way is always in the plan: the list refines as many as the record counts, no more.
    const underWay = (nodes ?? []).filter((n) => busy(n.state)).slice(0, Math.max(0, c.updating));
    // One the list already shows done (back on the target) may still be counted under way by the record for a moment:
    // whole, never dropped back to a busy state's start (46%, then 1%, then 50%). The record's done also counts the
    // plan's machines already on the target (a catch-up plans every machine, a re-run those a cancel left updated):
    // listed `current` with this run's time (`at` > 0 and from its start on), never those outside it (`at` 0), nor the
    // last run's (a re-run read before the hub rebuilds its plan, `at` before `started_at`), so they are matched too.
    const missing = Math.max(0, c.updating - underWay.length);
    const listedDone = (nodes ?? []).filter((n) => n.state === "done").length;
    const since = r.started_at ?? 0;
    const planCurrent = (nodes ?? []).filter((n) => n.state === "current" && (n.at ?? 0) > 0 && (n.at ?? 0) >= since).length;
    const justDone = Math.min(missing, Math.max(0, listedDone + planCurrent - c.done));
    sum += c.done + justDone;
    for (const n of underWay) sum += partShare(n.state, n.progress);
    sum += (missing - justDone) * STATE_AT.staging;
    parts += machines;
  }
  if (r.include_hub !== false) {
    const hubState = hub?.state ?? (r.wave >= HUB_WAVE ? "staging" : "waiting");
    // The hub alone, saying nothing finer than "updating": no share to give, the bar sweeps.
    if (parts === 0 && busy(hubState) && !hub?.progress?.stage) return null;
    sum += partShare(hubState, hub?.progress);
    parts += 1;
  }
  // Nothing in it yet: the update starting, before its first word.
  if (parts === 0 || (machines === 0 && r.wave < HUB_WAVE)) return null;
  return Math.min(1, sum / parts);
}

/**
 * One step of the stepper: who it is, where it stands, and what it says beside its name. `stopped`: paused by the
 * member (a pause mark); `fault`: halted, or the hub's own update failed (a warning mark).
 */
export interface Step {
  key: "machines" | "hub" | "done";
  name: string;
  state: "done" | "active" | "next" | "stopped" | "fault";
  detail: string;
}

/**
 * The rollout's steps, in order: "Machines" (only with machines in it), "Hub" (only when the hub goes), "Done". The one
 * under way is `active` ("stopped" while it is paused or halted), those behind it `done`, those after it `next`. Each
 * says where it is: the machines their phase (Updating, Paused, Stopped, Updated: their count is the "Machines updated"
 * row's), the hub its stage in words ("Downloading 34%", "Restarting"), or "Not updated" when it was skipped.
 */
export function rolloutSteps(
  r: Pick<FleetRollout, "state" | "wave" | "include_hub" | "counts">,
  hub: Pick<HubUpdate, "state" | "progress" | "code"> | null | undefined,
): Step[] {
  const steps: Step[] = [];
  const ended = r.state === "done";
  const stopped = r.state === "paused" || r.state === "halted";
  const atHub = r.wave >= HUB_WAVE;
  const c = r.counts;
  const halted = r.state === "halted";
  // The step under way: a pause mark while paused, a warning while halted (the breaker, or the hub's own failure).
  const under = (here: boolean): Step["state"] => (ended ? "done" : here ? (halted ? "fault" : stopped ? "stopped" : "active") : "next");
  const held = halted ? t("fleet.progress.stopped") : t("fleet.progress.paused");
  if (c.nodes > 0) {
    // Its phase alone: how many, and how many failed, is the "Machines updated" row's, never said twice. Past it with
    // some failed or rolled back, it "Finished", never "Updated".
    const past = ended || atHub;
    const words = past ? (c.failed + c.rolled_back > 0 ? t("fleet.progress.finished") : t("fleet.progress.updated")) : stopped ? held : t("fleet.progress.updating");
    steps.push({ key: "machines", name: t("fleet.progress.machines"), state: past ? "done" : under(true), detail: words });
  }
  if (r.include_hub !== false) {
    const hubState = hub?.state;
    // The hub's turn: its wave reached, or from the start when no machine is in it.
    const here = atHub || c.nodes === 0;
    const settled = ended || hubState === "done" || hubState === "skipped" || hubState === "failed" || hubState === "rolled_back";
    // Its download failed and the hub tries again at its next look (`waiting` with `fetch_failed`, its wave reached).
    const retrying = here && !ended && hubState === "waiting" && hub?.code === "fetch_failed";
    const detail =
      retrying
        ? t("fleet.progress.retrying")
        : hubState === "skipped"
        ? t("fleet.progress.notUpdated")
        : hubState === "failed" || hubState === "rolled_back"
          ? t("fleet.progress.failed")
          : settled
            ? t("fleet.progress.updated")
            : here
              ? (hubState && stageWords(hubState, hub?.progress)) || (stopped ? held : t("fleet.progress.updating"))
              : t("fleet.progress.waiting");
    const failed = hubState === "failed" || hubState === "rolled_back";
    steps.push({ key: "hub", name: t("fleet.progress.hub"), state: failed ? "fault" : settled ? "done" : under(here), detail });
  }
  steps.push({ key: "done", name: t("fleet.progress.done"), state: ended ? "done" : "next", detail: "" });
  return steps;
}

/** How a step stands, said to a screen reader: only where its own words do not say it (`aria-current` marks the one under way). */
const STEP_HEARD: Readonly<Record<Step["state"], string>> = { done: "done", active: "", next: "next", stopped: "paused", fault: "stopped" };

/** What a screen reader hears after a step's name and words: nothing when its words say it ("Paused", "Updated"). */
export const stepHeard = (s: Step): string => (s.detail || (s.key === "done" && s.state === "done") ? "" : STEP_HEARD[s.state]);

/** A length of time as a clock: `0:42`, `25:12`, `1:05:00` past an hour. */
export function elapsed(ms: number): string {
  const v = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  return v >= 3600 ? `${Math.floor(v / 3600)}:${pad(Math.floor((v % 3600) / 60))}:${pad(v % 60)}` : `${Math.floor(v / 60)}:${pad(v % 60)}`;
}

/** When the hub last heard of the rollout: its record's last move, a machine's or the hub's own last word. Unix ms. */
export function lastHeard(r: Pick<FleetRollout, "updated_at">, nodes: ReadonlyArray<Pick<NodeUpdate, "state" | "at">> | null, hub: Pick<HubUpdate, "at"> | null | undefined): number {
  let at = r.updated_at || 0;
  for (const n of nodes ?? []) if (busy(n.state) && n.at > at) at = n.at;
  if (hub?.at && hub.at > at) at = hub.at;
  return at;
}

/** Past this with no word while it rolls, the update is said to be quiet: never a fault, a look may be due. */
export const QUIET_MS = 120_000;
