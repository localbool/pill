// The Data sources lab's page (test/data-sources-lab.mjs): the real sheet over a View with two slots, in one state, as
// its address says. `?state=` kept (a required slot bound to Kept in Pill, read and write), readonly (bound to a
// read-only connection), unbound (a required slot left unbound) or refused (the hub refuses the list); `mode=` ink or
// paper. `window.__dsLab` says what it drew once it is drawn.

import { render } from "@solidjs/web";
import "virtual:data-sources-lab-css";
import sprite from "../../../src/design/sprite.svg?raw";
import { DataSourcesSheet } from "../../../src/views/DataSourcesSheet";
import { viewOf } from "../../../src/views/model";

const q = new URLSearchParams(location.search);
const state = q.get("state") ?? "kept";
const mode = q.get("mode") === "paper" ? "paper" : "ink";
const phone = innerWidth <= 600;
document.documentElement.dataset.mode = mode;
if (phone) document.documentElement.dataset.uAt = "phone";

const KEPT = { choice: "ch_kept0000000000000000001", source: "kept_in_pill", label: "Kept in Pill", modes: ["read_only", "read_write"] };
const TRACKER = { choice: "ch_track000000000000000002", source: "integration", label: "Acme tracker", modes: ["read_only"] };
const NOTES = { choice: "ch_notes000000000000000003", source: "kept_in_pill", label: "Kept in Pill", modes: ["read_only", "read_write"] };
const tasks = (bound: unknown) => ({ slot: "tasks", contract: "work.items@1", declared_mode: "read_write", optional: false, fallback: "project_store", bound, choices: [KEPT, TRACKER] });
const notes = { slot: "notes", contract: "storage.kv@1", declared_mode: "read_write", optional: true, fallback: "member_store", bound: null, choices: [NOTES] };
const SLOTS: Record<string, unknown[]> = {
  kept: [tasks({ choice: KEPT.choice, source: "kept_in_pill", label: "Kept in Pill", mode: "read_write", generation: 3 }), notes],
  readonly: [tasks({ choice: TRACKER.choice, source: "integration", label: "Acme tracker", mode: "read_only", generation: 2 }), notes],
  unbound: [tasks(null), notes],
};

(globalThis as { __ds?: unknown }).__ds = {
  reads: [],
  answer: (name: string) =>
    name === "view_contract.bindings_list" && state !== "refused"
      ? Promise.resolve({ page: "spg_01LAB", catalog_digest: "sha256:lab", slots: SLOTS[state] ?? SLOTS.kept })
      : Promise.reject(new Error("the View is not one you may see")),
};

const holder = document.createElement("div");
holder.style.display = "none";
holder.innerHTML = sprite;
document.body.prepend(holder);

const view = viewOf({ id: "spg_01LAB", title: "Release tasks", icon: "check-square", status: "pinned", version: 4, contracts: [{ slot: "tasks", contract: "work.items@1", mode: "read_write" }, { slot: "notes", contract: "storage.kv@1", mode: "read_write", optional: true }] });

render(
  () => (
    <div class="bd">
      <div class={phone ? "scr pd app r27 phn" : "scr pd app r27"} data-mode={mode} style={{ display: "block", "min-height": "100dvh" }}>
        <DataSourcesSheet open view={view!} onClose={() => {}} />
      </div>
    </div>
  ),
  document.getElementById("root")!,
);

// Drawn once the list (or its refusal) is on screen.
const t0 = Date.now();
const done = () => {
  const drawn = document.querySelector(".vw-sources .vw-src, .vw-sources .vw-why");
  if (drawn || Date.now() - t0 > 20_000) (window as { __dsLab?: unknown }).__dsLab = { state, mode, drawn: !!drawn };
  else setTimeout(done, 50);
};
done();
