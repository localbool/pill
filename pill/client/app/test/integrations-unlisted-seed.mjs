// A real demo hub with a connection made before its built-in was held back (Sentry), a shipped one (GitHub) and a
// retired one (Docusign), and routines Sentry's and GitHub's own triggers set off: for integrations-unlisted-row-e2e.test.mjs
// and integrations-unlisted-row-shots.mjs.
//
// The hub refuses a held-back built-in a new connection, so this one is told to offer Sentry
// (`PILL_HUB_REVIEW_INTEGRATIONS`, for a review hub kept apart). The app holds it back all the same, as it does for a
// member who connected it before.

import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { signInSeeded } from "./integrations-signed-in.mjs";

export const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;

/** The demo's hub offers Sentry: set before `openApp`, whose demo reads it. */
export const offerSentry = () => (process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_REVIEW_INTEGRATIONS: "sentry" }));

export const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

export const cmd = (hub, name, args) => {
  let o;
  try {
    o = JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub], { stdio: ["ignore", "pipe", "pipe"] }).toString());
  } catch (e) {
    throw new Error(`${name}: ${String(e.stderr || e.stdout || e.message).slice(0, 400)}`);
  }
  if (o?.ok === false || o?.result?.ok === false) throw new Error(`${name}: ${J(o).slice(0, 400)}`);
  return o;
};

/** The routines each trigger sets off, by the integration. */
export const WOKEN = { sentry: ["Triage new errors"], github: ["Review pull requests", "Sort new issues"] };

export function seedUnlisted(hub) {
  const node = rows(hub, "node").find((n) => n.name === "Studio server" && !n.revoked);
  const project = rows(hub, "project").find((p) => !p.archived);
  for (const [id, name, slug] of [["github", "Work", "work"], ["sentry", "Product", "product"], ["docusign", "Legal", "legal"]]) {
    cmd(hub, "integration.connect", { integration_id: id, default_node: node.id });
    cmd(hub, "integration.profile_add", { integration_id: id, name, slug, capability_tier: "read_only" });
    cmd(hub, "integration.set_access", { place: { kind: "project", project: project.id }, integration_id: id, all_profiles: true, max_capability_tier: "read_only" });
  }
  const { refused } = signInSeeded(HUB, hub);
  if (refused.length) throw new Error(refused.join("\n"));
  for (const [name, integration_id, profile_id, trigger_id] of [
    [WOKEN.sentry[0], "sentry", "product", "errors.new"],
    [WOKEN.github[0], "github", "work", "prs.opened"],
    [WOKEN.github[1], "github", "work", "issues.created"],
  ])
    cmd(hub, "routine.create", { scope: { kind: "project", project: project.id }, name, when: { kind: "integration_trigger", integration_id, profile_id, trigger_id }, does: { kind: "turn", text: "Look at what is new and sort it." }, settings: { ends: { kind: "never" } } });
  return { node, project };
}
