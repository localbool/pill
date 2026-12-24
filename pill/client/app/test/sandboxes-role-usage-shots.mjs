// Pictures of a cloud sandbox provider used only by a role (itm_01M9XH4NMVBA1SRHFH7X6WNK0T, Slice A's `Role.target`)
// for looking at by eye, as the UI Quality Gate asks: Settings, Places, Cloud sandboxes with the provider's row saying
// what runs there now and never who uses it (itm_01MA4WR7899877CGHXGD59H3AK), the provider's page with its "Used by" row, and "Remove {name}?" listing the role under Roles with what
// becomes of it, at the desktop (1440x900, a mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger),
// each in Ink and Paper. Then (itm_01M9Y9Q9PVQWZF477T1GSJ26X6) the project's runs and its new discussions are pinned to
// it too, and "Remove {name}?" is pictured again with Projects, Discussions and Roles, each
// with what the hub does to it, under the lead for a provider nothing runs on. Against a real hub, each picture's words
// are checked too: it exits 1 when they are wrong.
// CHROME=… node test/sandboxes-role-usage-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    return JSON.parse(String(e.stdout || "{}") || "{}");
  }
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const PLUGIN = `#!/bin/sh
case "$1" in
  describe) printf '%s\\n' '{"api":1,"name":"Role Pool","secrets":[],"fields":{"active_count":true}}' ;;
  count) printf '%s\\n' '{"active":0}' ;;
  *) printf '%s\\n' '{"error":{"code":"unsupported"}}'; exit 3 ;;
esac
`;

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];

let failed = 0;
const check = (what, got, want) => {
  const ok = want instanceof RegExp ? want.test(got) : got === want;
  console.log(`${ok ? "ok" : "FAIL"} ${what}: ${J(got)}${ok ? "" : ` (want ${want})`}`);
  if (!ok) failed++;
};

async function shoot(app, name) {
  await wait(400);
  const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`shot ${name}`);
}

async function mode(app, m) {
  await app.run(`(() => { document.documentElement.dataset.mode = ${J(m)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(m)})); return true; })()`);
  await wait(250);
}

async function openSettings(app, ...path) {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "places", path: ${J(path)} } })`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 15_000);
}

const row = (name) => `[...document.querySelectorAll('.us-page .us-rows > li')].find((li) => li.querySelector('.us-row-n')?.textContent.trim() === ${J(name)})`;
const text = (el) => `((${el})?.textContent ?? '').replace(/\\s+/g, ' ').trim()`;

const dir = mkdtempSync(join(tmpdir(), "pill-sbx-role-"));
const plugin = join(dir, "pill-sandbox-rolepool");
writeFileSync(plugin, PLUGIN);
chmodSync(plugin, 0o755);

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, scale: 1 });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const added = cmd(app.hub, "sandbox_provider.add", { kind: "custom", name: "Role Pool", plugin });
    if (added.ok !== true) throw new Error(`Role Pool not added: ${J(added)}`);
    const provider = rows(app.hub, "workspace")[0].sandbox_providers.find((p) => p.name === "Role Pool");
    const project = app.world.projects[0];
    const projectName = rows(app.hub, "project").find((p) => p.id === project).name;
    const tester = rows(app.hub, "role").find((r) => r.scope?.project === project && r.name === "Tester");
    // Only the role names it: where new runs start and every project run elsewhere.
    const set = cmd(app.hub, "role.update", { role: tester.id, target: `sandbox:${provider.id}` });
    if (set.ok !== true) throw new Error(`Tester not pinned: ${J(set)}`);
    const used = `Tester role in ${projectName}`;
    const rolesRow = `RolesFail until you choose another place: ${used}1`;
    const lead = "Nothing runs there now, but these use it.";

    await openSettings(app, "sandboxes");
    await app.until(`!!${row("Role Pool")}`, 20_000);
    await app.until(`${text(`${row("Role Pool")}?.querySelector('.us-row-s')`)} === 'Nothing running'`, 20_000);
    // What runs there, never who uses it (itm_01MA4WR7899877CGHXGD59H3AK): the role is said on its page alone.
    check(`${view} list row`, await app.run(text(`${row("Role Pool")}?.querySelector('.us-row-s')`)), "Nothing running");
    check(`${view} list row never the role`, await app.run(text(`${row("Role Pool")}`)), /^(?![\s\S]*Tester)/);
    for (const m of ["ink", "paper"]) {
      await mode(app, m);
      await app.run(`${row("Role Pool")}.scrollIntoView({ block: 'center' }); true`);
      await shoot(app, `${view}-${m}-list`);
    }

    await openSettings(app, "sandboxes", provider.id);
    await app.until(`document.querySelector('.us-page #us-t')?.textContent === 'Role Pool' && !!${row("Used by")}`, 20_000);
    check(`${view} used by`, await app.run(text(`${row("Used by")}?.querySelector('.us-row-v')`)), used);
    for (const m of ["ink", "paper"]) {
      await mode(app, m);
      await app.run(`${row("Used by")}.scrollIntoView({ block: 'center' }); true`);
      await shoot(app, `${view}-${m}-page`);
      await app.run(`document.querySelector('.us-page .us-danger button').click()`);
      await app.until(`!!document.querySelector('.pcf .us-stops, .pcf .us-none')`, 10_000);
      if (m === "ink") {
        check(`${view} confirm lead`, await app.run(text(`document.querySelector('.pcf p.q')`)), lead);
        const stops = await app.run(`[...document.querySelectorAll('.pcf .us-stops > li')].map((li) => ${text("li")})`);
        check(`${view} confirm roles`, stops.join(" | "), rolesRow);
        check(`${view} no node word`, await app.run(text(`document.querySelector('.pcf')`)), /^(?![\s\S]*\bnodes?\b)/i);
      }
      await shoot(app, `${view}-${m}-remove`);
      await app.run(`document.querySelector('.pcf [data-cancel]').click()`);
      await app.until(`!document.querySelector('.pcf')`, 10_000);
    }

    // The project's runs and its new discussions start on it alone (a list takes only providers that run threads; the
    // list's words are checked in test/uux-wave5-c/sandboxes.mjs).
    const runs = cmd(app.hub, "project.set_target", { project, target: `sandbox:${provider.id}` });
    if (runs.ok !== true) throw new Error(`project not pinned: ${J(runs)}`);
    const talks = cmd(app.hub, "project.set_discussion_target", { project, target: `sandbox:${provider.id}` });
    if (talks.ok !== true) throw new Error(`discussions not pinned: ${J(talks)}`);
    const all = `${projectName}, ${projectName} discussions, ${used}`;
    await app.until(`${text(`${row("Used by")}?.querySelector('.us-row-v')`)}.includes('discussions')`, 20_000);
    check(`${view} used by all`, await app.run(text(`${row("Used by")}?.querySelector('.us-row-v')`)), all);
    for (const m of ["ink", "paper"]) {
      await mode(app, m);
      await app.run(`document.querySelector('.us-page .us-danger button').click()`);
      await app.until(`document.querySelectorAll('.pcf .us-stops > li').length === 3`, 10_000);
      if (m === "ink") {
        check(`${view} confirm lead all`, await app.run(text(`document.querySelector('.pcf p.q')`)), lead);
        const stops = await app.run(`[...document.querySelectorAll('.pcf .us-stops > li')].map((li) => ${text("li")})`);
        check(
          `${view} confirm all`,
          stops.join(" | "),
          `ProjectsFail until you choose another place: ${projectName}1 | DiscussionsFail until you choose another place: ${projectName}1 | ${rolesRow}`,
        );
        check(`${view} no node word all`, await app.run(text(`document.querySelector('.pcf')`)), /^(?![\s\S]*\bnodes?\b)/i);
      }
      await shoot(app, `${view}-${m}-remove-all`);
      await app.run(`document.querySelector('.pcf [data-cancel]').click()`);
      await app.until(`!document.querySelector('.pcf')`, 10_000);
    }
  } catch (e) {
    failed++;
    console.log(`FAIL ${view}: ${String(e.message).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}
console.log(failed ? `${failed} failed` : "all ok");
process.exit(failed ? 1 : 0);
