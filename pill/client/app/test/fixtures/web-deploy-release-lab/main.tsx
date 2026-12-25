// The web deploy release lab's page (lab.mjs): one web deploy deliverable in one place, as its address says, drawn by the
// real Deliverable Surface and release adapter inside the markup of the screen it stands in.
//
//   ?surface= thread (a thread's card) | panel (beside a thread) | fullpage (Expanded) | mobile (the phone's Full
//             screen) | compare (the earlier deploy against this one) | notice (a Notice's page in Inbox) | card (the card alone, moved on by `__wdMove`)
//   &state=   preview (Vercel Preview, Deploy #1, Promote to Prod) | prod (Vercel Prod, Deploy #2, Roll back) | rolled
//             (Vercel Rolled back, Deploy #3) | building (Netlify Preview building) | failed (Fly.io Prod failed, with
//             warnings) | old (Deploy #1 drawn while the head is Deploy #3: superseded) | bad (an address on
//             the metadata service: no card)
//   &mode=    ink | paper
//
// Compare draws Deploy #1 against #2 for `prod` and `failed`, #2 against #3 for `rolled`. `window.__rlLab` says what it drew once the
// card (or its refusal) is on the page.

import { render } from "@solidjs/web";
import { Show, createSignal } from "solid-js";
import "virtual:wd-lab-css";
import sprite from "../../../src/design/sprite.svg?raw";
import { bootDeliverables } from "../../../src/deliverables/boot";
import { DeliverableSurface } from "../../../src/deliverables/DeliverableSurface";
import { holdLocalFile } from "../../../src/deliverables/localBytes";
import { WebDeployCard } from "../../../src/deliverables/release/WebDeployCard";
import { RELEASE_MEDIA_TYPE, parseReleasePayload, type WebDeployReleaseV1 } from "../../../src/deliverables/release/releaseTypes";

const q = new URLSearchParams(location.search);
const surface = q.get("surface") ?? "thread";
const state = q.get("state") ?? "preview";
const mode = q.get("mode") === "paper" ? "paper" : "ink";
// A phone as the app's frame says it (route.ts): a window 600px wide or less, or a finger with a phone's short side.
const phone = innerWidth <= 600 || (matchMedia("(pointer: coarse)").matches && Math.min(innerWidth, innerHeight) <= 600);
const theme = mode === "paper" ? "light" : "dark";

document.documentElement.dataset.mode = mode;
document.documentElement.dataset.uAt = phone ? "phone" : "desk";
document.body.insertAdjacentHTML("afterbegin", `<div hidden>${sprite}</div>`);
const scrolls = surface === "thread" || surface === "notice";
if (scrolls) {
  Object.assign(document.documentElement.style, { height: "auto", overflow: "visible" });
  Object.assign(document.body.style, { position: "static", inset: "auto", height: "auto", overflow: "visible" });
}
document.body.style.margin = "0";
document.body.style.background = "var(--u-ground)";
document.body.style.color = "var(--u-text)";

// What the hub says it does: `old` from before web deploys; `hidden` takes the two commands, its release keeps them dark.
const HUB_SAYS: Record<string, string[]> = { old: ["app_version"], hidden: ["app_version", "web_deploy_actions"] };
(globalThis as Record<string, unknown>).__rl = { list: { workspace: [{ id: "ws", connection: {} }], integration_connection: [] }, status: { activeRouteKind: "relay", routes: [], features: HUB_SAYS[q.get("hub") ?? ""] ?? ["app_version", "web_deploy_actions", "feat:web_deploy_release"] } };

const FILE: Record<string, string> = { preview: "vercel-preview-r1", prod: "vercel-prod-r2", rolled: "vercel-rolled-r3", building: "netlify-building-r1", failed: "flyctl-failed-r2", old: "vercel-preview-r1", bad: "vercel-preview-r1" };
const file = FILE[state] ?? "vercel-preview-r1";
const at = (name: string) => `/test/fixtures/web-deploy-release-lab/${name}.json`;
const PROVIDER: Record<string, [string, string, string]> = {
  "vercel-preview-r1": ["vercel", "pill-site", "pill-site"],
  "vercel-prod-r2": ["vercel", "pill-site", "pill-site"],
  "vercel-rolled-r3": ["vercel", "pill-site", "pill-site"],
  "netlify-building-r1": ["netlify", "docs-site", "docs-site"],
  "flyctl-failed-r2": ["flyctl", "pill-api", "pill-api"],
};
const SEQ: Record<string, number> = { "vercel-preview-r1": 1, "vercel-prod-r2": 2, "vercel-rolled-r3": 3, "netlify-building-r1": 1, "flyctl-failed-r2": 2 };
const [provider, external, name] = PROVIDER[file] ?? ["vercel", "pill-site", "pill-site"];
const PROJECT = "prj_01ARZ3NDEKTSV4RRFFQ69G5FAW";
const AGENT = { kind: "thread" as const, thread: "thr_01ARZ3NDEKTSV4RRFFQ69G5FAV" };
const ME = { kind: "member" as const, member: "mem_1" };
const seq = SEQ[file] ?? 1;
// `old`: the thread's card on Deploy #1 while the head moved on to Deploy #3.
const headSeq = state === "old" ? 3 : seq;
const deliverable = {
  id: "del_01MAFW00000000000000000001",
  name,
  media_type: RELEASE_MEDIA_TYPE,
  source: { kind: "provider" as const, provider, external_id: external, url: "https://pill.dev" },
  scope: "work" as const,
  project: PROJECT,
  thread: AGENT.thread,
  revision_count: headSeq,
  head_revision: `rev_${headSeq}`,
  archived: false,
  created_at: 1797700000000,
  updated_at: 1797760000000,
  created_by: AGENT,
  rev: 1,
  created_rev: 1,
};
const revision = (n: number, summary: string) => ({
  id: `rev_${n}`,
  deliverable: deliverable.id,
  seq: n,
  parents: n > 1 ? [`rev_${n - 1}`] : [],
  state: "committed" as const,
  content_ref: { kind: "attachment" as const, attachment: `att_${n}` },
  sha256: `${n}`.repeat(64).slice(0, 64),
  byte_size: 1200,
  actor: AGENT,
  summary,
  created_at: 1797700000000 + n * 60_000,
  rev: n,
  created_rev: n,
});
const shown = revision(seq, `Deploy #${seq}`);

/** The snapshot's bytes held on this device (a `blob:`), as a relay's read leaves them; `bad` poisons its address. */
async function held(name: string, poison = false): Promise<string> {
  const json = await (await fetch(at(name))).json();
  if (poison) json.url = "https://169.254.169.254/latest/meta-data/";
  return holdLocalFile(new Blob([JSON.stringify(json)], { type: RELEASE_MEDIA_TYPE }), { name: `${name}.json`, type: RELEASE_MEDIA_TYPE });
}

/** Compare's earlier side: the deploy before this one. */
async function earlier(): Promise<{ revision: ReturnType<typeof revision>; fileUrl: string } | null> {
  const before = state === "rolled" ? "vercel-prod-r2" : state === "prod" ? "vercel-preview-r1" : state === "failed" ? "netlify-building-r1" : null;
  if (!before) return null;
  return { revision: revision(SEQ[before]!, `Deploy #${SEQ[before]}`), fileUrl: await held(before) };
}

bootDeliverables();
const root = document.getElementById("root")!;

function Surface(p: { url: string; placement: "inline" | "panel" | "fullpage" | "mobile" | "compare"; compare?: { revision: ReturnType<typeof revision>; fileUrl: string } | null; notice?: boolean }) {
  return (
    <DeliverableSurface
      deliverable={deliverable as never}
      revision={shown as never}
      fileUrl={p.url}
      placement={p.placement}
      theme={theme}
      me={ME}
      notes={[]}
      latestSeq={headSeq}
      thread={AGENT.thread}
      compare={(p.compare ?? null) as never}
      canCompare={headSeq > 1}
      context={p.notice ? "notice" : "thread"}
      delivered={!!p.notice}
      sendCommand={async () => ({})}
      onDownload={() => {}}
      onUploadRevision={async () => {}}
      onPlacementChange={() => {}}
      onClose={() => {}}
      authorName={(a: { kind: string }) => (a.kind === "member" ? "You" : "Agent")}
    />
  );
}

/**
 * The card alone, moved on in place (`surface=card`): `window.__wdMove({ revision, ...fields })` gives the same mounted
 * card another revision, and the shown snapshot with those fields.
 */
function Moving(p: { release: WebDeployReleaseV1 }) {
  const [on, setOn] = createSignal({ release: p.release, revision: "rev_1" }, { ownedWrite: true });
  (window as unknown as Record<string, unknown>).__wdMove = ({ revision: to, ...fields }: { revision: string } & Partial<WebDeployReleaseV1>) => {
    setOn((was) => ({ release: { ...was.release, ...fields }, revision: to }));
    return true;
  };
  return (
    <div class="rba" data-placement="inline">
      <WebDeployCard release={on().release} revision={on().revision} deliverable={deliverable.id} project={PROJECT} placement="inline" surface="desk" />
    </div>
  );
}

/** The agent's words above the card, as a turn ends with them. */
const said = <p style="margin:0 0 12px;font:var(--u-t-read);color:var(--u-text)">Deployed pill-site.</p>;

/** A thread's card, as `thread/DeliverableCard.tsx` draws a release's: its head says what it is, its crop is live. */
function Card(p: { url: string }) {
  return (
    <article class="ue-card dlc" data-release="true" style="background:var(--u-panel);border-radius:var(--u-r-panel)">
      <header class="dlc-head">
        <span class="dlc-name">Web deploy</span>
        <button type="button" class="btn dlc-act">
          Open
        </button>
      </header>
      <div class="dlc-crop dlc-live">
        <div class="dlc-crop-in">
          <Surface url={p.url} placement="inline" />
        </div>
      </div>
    </article>
  );
}

async function draw() {
  const url = await held(file, state === "bad");
  const compare = surface === "compare" ? await earlier() : null;
  const alone = surface === "card" ? (parseReleasePayload(await (await fetch(at(file))).json()) as WebDeployReleaseV1) : null;
  render(
    () => (
      <div class="bd">
        <div class={["scr pd app r27", { phn: phone }]} data-mode={mode} style="display:block;height:auto;min-height:100vh;overflow:visible;background:var(--u-ground);color:var(--u-text)">
          {screen()}
        </div>
      </div>
    ),
    root,
  );
  function screen() {
    if (alone) return <Moving release={alone} />;
    if (surface === "thread")
      return (
        <main class="lab-thread" style={`box-sizing:border-box;max-width:${phone ? "none" : "760px"};margin:0 auto;padding:${phone ? "16px" : "32px 16px"}`}>
          {said}
          <div class="dlc-list">
            <Card url={url} />
          </div>
        </main>
      );
    if (surface === "panel")
      return (
        <div style="position:fixed;inset:0;display:flex;background:var(--u-ground)">
          <main style="flex:1;min-width:0;padding:32px 24px;box-sizing:border-box">{said}</main>
          <aside class="dlp" style="flex:none;width:480px;height:100%;display:grid;background:var(--u-panel)">
            <Surface url={url} placement="panel" />
          </aside>
        </div>
      );
    if (surface === "notice")
      return (
        <div class="main nar akv akn-focus" style="box-sizing:border-box;grid-area:auto;padding-top:24px;padding-bottom:24px">
          <article class="akv-a" aria-labelledby="akn-h">
            <header class="akv-h akn-h">
              <h1 id="akn-h" class="akv-t">
                pill-site deployed
              </h1>
              <span class="akn-chip">Delivered</span>
            </header>
            <section class="akpin" aria-label="Delivered file">
              <div class="akp-file" data-placement="panel">
                <Surface url={url} placement="panel" notice />
              </div>
            </section>
          </article>
        </div>
      );
    const placement = surface === "compare" ? "compare" : surface === "mobile" ? "mobile" : "fullpage";
    return (
      <div style="position:fixed;inset:0;display:grid;background:var(--u-ground)">
        <Show when={placement === "compare"} fallback={<Surface url={url} placement={placement as "fullpage" | "mobile"} />}>
          <Surface url={url} placement="compare" compare={compare} />
        </Show>
      </div>
    );
  }
}

void draw();

const t0 = Date.now();
const until = setInterval(() => {
  const card = document.querySelector(".wdc");
  const refused = document.querySelector(".rba .dla-notice");
  const wantsDelta = surface === "compare";
  const delta = document.querySelector(".wdc-delta");
  if ((card && (!wantsDelta || delta)) || refused || Date.now() - t0 > 20_000) {
    clearInterval(until);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        (window as unknown as Record<string, unknown>).__rlLab = { surface, state, mode, card: !!card, refused: !!refused, delta: !!delta };
      }),
    );
  }
}, 50);
