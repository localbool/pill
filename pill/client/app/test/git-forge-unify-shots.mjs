// Pictures of the Git runtime on its forge integrations (waves/active #32111), for the UI quality gate's screenshot
// pack (engineering/ui-quality-gate, Layer 3): Settings → Integrations with no Git account row left beside its forge,
// GitHub's and Forgejo's profiles with their Git section, and a project's Integrations with no duplicate Git row. At
// desktop (1440x900, a mouse), tablet (834x1194, a finger) and phone (390x844, a finger), in Ink and Paper. Not a
// test: it says what it could not reach and goes on.
//
//   CHROME=… node test/git-forge-unify-shots.mjs <folder>
//
// Seeded the way a member makes it, through the hub's own commands: GitHub with a Personal profile signed in as
// `octo`, Forgejo with a Codeberg profile of no account yet, then two Git accounts from Git settings of the same
// logins, which move onto those profiles (no profile beside them), and a project given both whose repositories are
// reached through them.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "git-forge-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const missed = [];
const taken = [];
const facts = [];

const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    try {
      return JSON.parse(String(e.stdout || "{}") || "{}");
    } catch {
      return { ok: false, error: String(e.stderr || e.message).slice(0, 300) };
    }
  }
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const said = (o) => (o?.ok === false || o?.result?.ok === false ? `refused: ${J(o).slice(0, 300)}` : "ok");

function seed(app) {
  const hub = app.hub;
  const own = rows(hub, "node").filter((n) => !n.revoked && !n.sandbox);
  const studio = own.find((n) => /studio/i.test(String(n.name))) ?? own[0];
  const project = app.world.projects[0];
  const log = (what, o) => console.log(`seed: ${what}: ${said(o)}`);
  log("connect github", cmd(hub, "integration.connect", { integration_id: "github", default_node: studio?.id }));
  log("github Personal", cmd(hub, "integration.profile_add", { integration_id: "github", name: "Personal", account_label: "octo", node: studio?.id, capability_tier: "standard" }));
  log("connect forgejo", cmd(hub, "integration.connect", { integration_id: "forgejo", default_node: studio?.id }));
  log("forgejo Codeberg", cmd(hub, "integration.profile_add", { integration_id: "forgejo", name: "Codeberg", capability_tier: "standard", fields: { server: "https://codeberg.org" } }));
  // From Git settings, as before Wave B: each moves onto the member's own profile of the same account.
  log("git account github", cmd(hub, "git_account.add", { forge: "github", host: "github.com", login: "octo", sign_in: { kind: "app", secret_ref: "git:octo@github.com" } }));
  log("git account forgejo", cmd(hub, "git_account.add", { forge: "forgejo", host: "codeberg.org", login: "ada", sign_in: { kind: "app", secret_ref: "git:ada@codeberg.org" } }));
  log("signed in", signInSeeded(HUB, hub));
  const profiles = rows(hub, "integration_profile");
  const personal = profiles.find((p) => p.integration_id === "github" && p.name === "Personal");
  const codeberg = profiles.find((p) => p.integration_id === "forgejo" && p.name === "Codeberg");
  for (const [integration, p] of [["github", personal], ["forgejo", codeberg]]) {
    if (project && p) log(`access ${integration}`, cmd(hub, "integration.set_access", { place: { kind: "project", project }, integration_id: integration, all_profiles: false, max_capability_tier: "standard", profiles: [{ profile: p.id, max_capability_tier: "standard" }] }));
  }
  if (project && personal && codeberg) log("repos", cmd(hub, "project.set_repos", { project, repos: [{ repo: "octo/site", profile: personal.id }, { repo: "ada/notes", profile: codeberg.id }] }));
  const after = rows(hub, "integration_profile");
  const accounts = rows(hub, "git_account");
  const moved = new Set(after.map((p) => p.git_config?.legacy_git_account).filter(Boolean));
  facts.push({
    profiles: after.map((p) => ({ integration: p.integration_id, name: p.name, label: p.account_label, moved_from: p.git_config?.legacy_git_account ?? null })),
    git_accounts: accounts.map((g) => ({ forge: g.forge, login: g.login, moved_onto: g.moved_onto ?? null })),
    git_rows_left: accounts.filter((g) => !moved.has(g.id)).length,
  });
  console.log(`seed: facts: ${J(facts[0])}`);
  return { project, personal, codeberg };
}

const go = (app, screen, project = null) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
const settings = (app, area, ...path) => go(app, { kind: "settings-page", area, ...(path.length ? { path } : {}) });
const PAGE = `!!document.querySelector('.us-page #us-t')?.textContent`;

async function shot(app, name, ready, tag) {
  try {
    if (ready) await app.until(ready, 12_000);
    await wait(450);
    const file = join(out, `${name}-${tag}.png`);
    await app.shot(file);
    taken.push(file);
  } catch (e) {
    missed.push(`${name}-${tag}: ${String(e.message ?? e).slice(0, 200)}`);
  }
}

const toSection = (app, name) => app.run(`(() => { const h = [...document.querySelectorAll('h2')].find((h) => h.textContent.trim() === ${J(name)}); h?.scrollIntoView({ block: 'start' }); return !!h; })()`);

async function walk(app, tag, w) {
  // 1. Settings → Integrations, Connected: no "Git account" row left once moved.
  await settings(app, "integrations");
  await shot(app, "1-integrations-connected", `${PAGE} && !!document.getElementById('um-int-tab-connected')`, tag);
  const dup = await app.run(`[...document.querySelectorAll('#um-int-shelf tr, #um-int-shelf .us-rows > li')].filter((r) => /Git account/.test(r.textContent)).length`);
  facts.push({ tag, connected_git_account_rows: dup });
  // 2. GitHub → Personal: its Git section, and where it came from.
  await settings(app, "integrations", "github", w.personal?.slug ?? "personal");
  await shot(app, "2-github-personal", PAGE, tag);
  await toSection(app, "Git");
  await shot(app, "2-github-personal-git", PAGE, tag);
  // 3. Forgejo → Codeberg: its Git section too.
  await settings(app, "integrations", "forgejo", w.codeberg?.slug ?? "codeberg");
  await shot(app, "3-forgejo-codeberg", PAGE, tag);
  await toSection(app, "Git");
  await shot(app, "3-forgejo-codeberg-git", PAGE, tag);
  // 4. The project's Integrations: GitHub and Forgejo once each, no Git account row beside them.
  if (w.project) {
    await settings(app, "projects", w.project);
    await app.until(`[...document.querySelectorAll('h2')].some((h) => h.textContent.trim() === 'Integrations')`, 12_000).catch(() => {});
    await toSection(app, "Integrations");
    await shot(app, "4-project-integrations", null, tag);
    const rowsSaid = await app.run(`(() => { const s = document.querySelector('section[aria-labelledby=ps-int]'); return s ? [...s.querySelectorAll('.us-rows > li, li')].map((li) => li.textContent.trim().replace(/\\s+/g, ' ')).slice(0, 12) : null; })()`);
    facts.push({ tag, project_integrations_rows: rowsSaid });
  } else missed.push(`4-project-integrations-${tag}: no project`);
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, plugins: true });
  try {
    const seeded = seed(app);
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: "about:blank" });
      await wait(300);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      await wait(400);
      await walk(app, `${view}-${mode === "ink" ? "dark" : "light"}`, seeded);
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "manifest.json"), J({ taken: taken.map((f) => f.slice(out.length + 1)), missed, facts }, null, 1));
console.log(`shots: ${taken.length} taken in ${out}`);
console.log(`facts: ${J(facts)}`);
if (missed.length) console.log(`shots: not taken:\n  ${missed.join("\n  ")}`);
