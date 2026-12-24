// Seeded integration profiles, signed in as a passing check would sign them in (itm_01MA7KBN3MNKNZXSTJW38FBPSA).
//
// A new profile whose way in signs in to anything starts `unchecked` at the hub's way in, whatever its caller sent, and
// nothing uses it (routing, access requests, "Connected") until a check of it passes. A test or a demo seed that adds
// a profile by `integration.profile_add` and means one that is already signed in (no real vendor to sign in to) says
// so the one way the hub allows besides a real check: what a check found, `hub.integration_profile_checked`, sent on the
// hub's own demo seat (`pill-hub cmd … --as-hub`), which the hub takes only while `PILL_HUB_DEMO_SEATS=1` (the demo
// harness, demo/run.mjs, outside a review container). The production way in is never changed.

import { execFileSync } from "node:child_process";

const J = JSON.stringify;

/**
 * Every seeded profile still `unchecked` that `pick` keeps, found signed in: `{ signed, refused }`, the ids marked and
 * why any one was not. `hubBin` is the release `pill-hub`, `hubDir` the demo hub's data folder (`app.hub`).
 */
export function signInSeeded(hubBin, hubDir, pick = () => true) {
  const rows = JSON.parse(execFileSync(hubBin, ["get", "rows", J({ kind: "integration_profile" }), "--data", hubDir]).toString()).result.map((r) => r.row);
  const signed = [];
  const refused = [];
  for (const p of rows.filter((r) => r.auth_state === "unchecked" && pick(r))) {
    let out;
    try {
      out = JSON.parse(execFileSync(hubBin, ["cmd", "hub.integration_profile_checked", J({ profile: p.id, auth_state: "ok" }), "--as-hub", "--data", hubDir], { stdio: ["ignore", "pipe", "pipe"] }).toString());
    } catch (e) {
      out = { ok: false, error: String(e.stderr || e.stdout || e.message).slice(0, 300) };
    }
    if (out?.ok === false || out?.result?.ok === false) refused.push(`${p.integration_id}/${p.slug}: ${J(out).slice(0, 300)}`);
    else signed.push(p.id);
  }
  return { signed, refused };
}
