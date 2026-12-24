// The media renders lab's world (NI-W7): a launch film's four renders as the hub answers them (`media_renders.list`),
// and the deliverables they made (`deliverables.list`, `deliverables.get`), with the ids the hub mints. Read by the lab's
// page (main.tsx), its server render (render.tsx) and test/media-render.test.mjs.

import type { MediaRenderJob } from "../../../src/thread/mediaRender";
import type { DeliverableRecord } from "../../../src/deliverables/types";

export const T0 = 1_797_700_000_000;
export const THREAD = "thr_01MA7Q2SJKY169YDT0VZNVM0D6";
export const PROJECT = "prj_01M97EWDP5QCEZDEZM20FGYDE0";
export const MASTER = "del_01MA7RAAAAAAAAAAAAAAAAAAA1";
export const STEM = "del_01MA7RAAAAAAAAAAAAAAAAAAA2";
export const ART = "del_01MA7RAAAAAAAAAAAAAAAAAAA3";
export const PLATE = "del_01MA7RAAAAAAAAAAAAAAAAAAA4";
export const R_BLENDER = "rnd_01MA7RBBBBBBBBBBBBBBBBBBB1";
export const R_RUNWAY = "rnd_01MA7RBBBBBBBBBBBBBBBBBBB2";
export const R_STEM = "rnd_01MA7RBBBBBBBBBBBBBBBBBBB3";
export const R_ART = "rnd_01MA7RBBBBBBBBBBBBBBBBBBB4";
export const R_FAILED = "rnd_01MA7RBBBBBBBBBBBBBBBBBBB5";

const base = { project: PROJECT, thread: THREAD };

export function renders(): MediaRenderJob[] {
  return [
    {
      ...base,
      id: R_RUNWAY,
      provider: "runway",
      operation: "image_to_video",
      model: "gen4_5",
      label: "Harbor teaser, 3 clips",
      state: "awaiting_approval",
      output_role: "final_deliverable",
      media_type: "video/mp4",
      cost_estimate: {
        provider: "runway",
        operation: "image_to_video",
        model: "gen4_5",
        batch_count: 3,
        duration_s: 10,
        credits_est: 150,
        usd_min: 1.5,
        usd_max: 1.5,
        currency: "USD",
        billing_unit: "credits",
        duration_est_s: 150,
        local_compute: false,
        requires_confirmation: true,
        confirmation_reasons: ["cost", "credits", "batch"],
        quote_source: "catalog_model",
        warnings: ["Unlisted model · default rate"],
        ask_figures: [],
      },
      created_at: T0 + 4_000,
      updated_at: T0 + 4_000,
    },
    {
      ...base,
      id: R_BLENDER,
      provider: "blender",
      operation: "render",
      model: "Cycles",
      label: "Pier lookdev stills, 24 frames",
      state: "running",
      output_role: "working_asset",
      parent_deliverable: MASTER,
      media_type: "image/png",
      cost_estimate: { provider: "blender", operation: "render", model: "Cycles", batch_count: 1, frame_count: 24, duration_est_s: 112, currency: "USD", billing_unit: "local-gpu", local_compute: true, requires_confirmation: true, confirmation_reasons: ["frames"], quote_source: "local_estimate", warnings: [], ask_figures: [] },
      progress: { stage: "rendering", percent: 64, frame_current: 16, frame_total: 24, elapsed_ms: 72_000, eta_s: 40 },
      created_at: T0 + 3_000,
      updated_at: T0 + 3_500,
    },
    {
      ...base,
      id: R_STEM,
      provider: "elevenlabs",
      operation: "sound_effects",
      model: "eleven_text_to_sound_v2",
      label: "Harbor horn SFX stem",
      state: "succeeded",
      output_role: "working_asset",
      parent_deliverable: MASTER,
      deliverable_id: STEM,
      deliverable_name: "Harbor horn SFX stem.wav",
      media_type: "audio/wav",
      actual_credits: 120,
      progress: { stage: "complete", percent: 100, elapsed_ms: 9_000 },
      created_at: T0 + 2_000,
      updated_at: T0 + 2_100,
      finished_at: T0 + 2_100,
    },
    {
      ...base,
      id: R_ART,
      provider: "replicate",
      operation: "text_to_image",
      model: "flux-1.1-pro",
      label: "Harbor key art",
      state: "succeeded",
      output_role: "final_deliverable",
      deliverable_id: ART,
      deliverable_name: "Harbor key art.png",
      media_type: "image/png",
      actual_usd: 0.04,
      progress: { stage: "complete", percent: 100, elapsed_ms: 14_000 },
      created_at: T0 + 1_000,
      updated_at: T0 + 1_100,
      finished_at: T0 + 1_100,
    },
    {
      ...base,
      id: R_FAILED,
      provider: "replicate",
      operation: "upscale",
      model: "real-esrgan",
      label: "Key art upscale",
      state: "failed",
      output_role: "working_asset",
      parent_deliverable: ART,
      error: `The provider refused the input (${R_FAILED}): image larger than 4096 px`,
      actual_usd: 0,
      created_at: T0 + 500,
      updated_at: T0 + 600,
      finished_at: T0 + 600,
    },
  ];
}

const actor = { kind: "member", member: "mem_01LAB000000000000000000001" };
const record = (id: string, name: string, media_type: string, more: Partial<DeliverableRecord> = {}): DeliverableRecord => ({
  id,
  project: PROJECT,
  scope: "work",
  thread: THREAD,
  name,
  media_type,
  source: { kind: "provider", provider: "runway", external_id: id },
  revision_count: 1,
  archived: false,
  created_at: T0,
  updated_at: T0,
  created_by: actor as DeliverableRecord["created_by"],
  rev: 1,
  created_rev: 1,
  ...more,
});

export function deliverables(): DeliverableRecord[] {
  return [
    record(MASTER, "Harbor launch film master.mp4", "video/mp4", { revision_count: 3 }),
    record(ART, "Harbor key art.png", "image/png"),
    record(STEM, "Harbor horn SFX stem.wav", "audio/wav", { role: "working_asset", parent_deliverable: MASTER, render_job_id: R_STEM }),
    record(PLATE, "Pier background plate.exr", "image/x-exr", { role: "working_asset", parent_deliverable: MASTER }),
  ];
}

const ACTIVE = new Set(["awaiting_approval", "queued", "running"]);

/**
 * The renders as the hub reads them back (`media_renders.list`/`.get`): a render whose deliverable was promoted since
 * reads as a Deliverable's, from the deliverable's own role (the hub reconciles on every read; `deliverable.promote`
 * itself only moves the deliverable). `active` keeps those still under way or waiting on the member.
 */
export function reconciled(list: readonly MediaRenderJob[], made: readonly DeliverableRecord[], active = false): MediaRenderJob[] {
  return list
    .filter((r) => !active || ACTIVE.has(r.state))
    .map((r) => {
      const d = r.deliverable_id ? made.find((x) => x.id === r.deliverable_id) : undefined;
      return d && r.output_role === "working_asset" && d.role !== "working_asset" ? { ...r, output_role: "final_deliverable" as const } : { ...r };
    });
}
