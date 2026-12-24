#!/usr/bin/env node
// A secret lease as the workspace's owner and as a member who is not (NI-P3-C; UI Quality Gate, layer 3), on the real
// app and a real hub: the ask on its own page in Inbox and its card in a thread, the vault locked and unlocked. The
// owner reads the credential's field, then Approve and Lock, beside Deny; anyone else the same lease with who approves it
// (`Approver`, the owner by name) and Deny alone, which is then pressed and taken by the hub. The vault is the stand-in
// node's (`PILL_STAND_IN_VAULTS=1`), opened by the hub's own unlock. Desktop (1440x900, mouse), Tablet (834x1194, finger)
// and Phone (390x844, finger), in Dark (ink) and Light (paper), a hub for each. No command makes a second member yet, so one is written into the demo's own record
// (`demote`): the page's member becomes a plain one, and another holds the vault. Each picture is measured: the part's
// actions by role, no sideways scroll, every one of them at least 44px tall under a finger.
//
//   CHROME=/path/to/chrome node test/secret-lease-owner-shots.mjs --out /tmp/lease-owner [--only tablet-light]

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { HOVER_FLAGS, openApp } from "./browser.mjs";
import { J, cmd, part, partOf, press, rows, sleep, view, waitFor } from "./conditional-own-world.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

// Read by the stand-in node, which inherits this environment through the demo; and the hub told to offer the unlock
// per lease, hidden in its table until it has been lived with (as ni-w4-vault-lease-shots.mjs has both).
process.env.PILL_STAND_IN_VAULTS = "1";
process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ ...JSON.parse(process.env.PILL_DEMO_HUB_ENV || "{}"), PILL_HUB_FEATURES: "vault_lease" });

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const argv = process.argv.slice(2);
const arg = (name, or) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : or);
const OUT = arg("--out", "/tmp/lease-owner");
const ONLY = arg("--only", "");
mkdirSync(OUT, { recursive: true });
const FINGER = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];
const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
]
  .flatMap((s) => [
    { ...s, mode: "ink", tag: `${s.name}-dark` },
    { ...s, mode: "paper", tag: `${s.name}-light` },
  ])
  .filter((f) => !ONLY || f.tag === ONLY);
if (!FRAMES.length) throw new Error(`no frame named ${ONLY}`);

const TITLE = "Use the Cloudflare token for DNS";
const LEASE = {
  id: "p1",
  kind: "secret_lease",
  vault_integration: "bitwarden",
  vault_profile: "Work",
  item_name: "Cloudflare API token",
  item_ref: "Infra/Cloudflare/DNS",
  target_host: "api.cloudflare.com",
  env: "CLOUDFLARE_API_TOKEN",
  ttl_secs: 900,
  why: "Rotate the DNS records for the new release host",
};
const SECOND = "mem_01JD00000000000000000000BE";
/** What the stand-in vault is opened with: made up. */
const CREDENTIAL = ["orbit", "Lantern", "42"].join("-");
/**
 * The part's own actions by role, whether the credential's field (its Unlock inside it) is drawn, who the facts say
 * approves (the owner is not told), and whether the head says the vault locks again after the yes (the owner's to read).
 */
const WANT = {
  owner: { locked: { acts: ["Deny"], field: true, approver: "", auto: true }, unlocked: { acts: ["Approve lease", "Deny", "Lock"], field: false, approver: "", auto: true } },
  member: { locked: { acts: ["Deny"], field: false, approver: "Bea", auto: false }, unlocked: { acts: ["Deny"], field: false, approver: "Bea", auto: false } },
};

/** The page's member made a plain one, in the demo's own record; another, Bea, owns the workspace. */
function demote(hub, me) {
  const db = new DatabaseSync(join(hub, "record.db"));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare("INSERT INTO r_member (id, rev, created_rev, gone, body, revoked) SELECT ?1, rev, created_rev, 0, json_set(body, '$.id', ?1, '$.name', 'New member'), revoked FROM r_member WHERE id = ?2").run(SECOND, me);
    db.prepare("UPDATE r_member SET body = json_set(body, '$.role', 'member') WHERE id = ?").run(me);
  } finally {
    db.close();
  }
  // Both named by a command, so both rows move on: a screen that comes back is sent only what is newer than its copy, and
  // the one written above still has the revision it was copied at.
  as(hub, SECOND, "member.rename", { member: SECOND, name: "Bea" });
  as(hub, SECOND, "member.rename", { member: me, name: "Sam" });
}
/** A command as `member`, never quietly refused. */
function as(hub, member, name, args) {
  const out = JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub, "--as-member", member], { stdio: ["ignore", "pipe", "pipe"] }).toString());
  if (out.ok === false) throw new Error(`${name}: ${J(out).slice(0, 400)}`);
}

let bad = 0;
for (const f of FRAMES) {
  const audit = [];
  const app = await openApp({ width: f.width, height: f.height, webgl: true, chrome: f.finger ? FINGER : HOVER_FLAGS, room: 64 });
  try {
    await app.listen();
    const me = readFileSync(join(app.hub, "owner"), "utf8").trim();
    cmd(app.hub, "thread.create", { title: "DNS rotation", harness: "claude-code" });
    const thread = rows(app.hub, "thread").find((t) => t.title === "DNS rotation" && !t.project).id;
    // The vault: Bitwarden connected on the Studio server, its profile found signed in on the hub's demo seat.
    const studio = rows(app.hub, "node").find((n) => !n.revoked && !n.sandbox && /studio/i.test(String(n.name)));
    if (!studio) throw new Error("no Studio server to keep the vault");
    for (const [name, args] of [
      ["integration.connect", { integration_id: "bitwarden", default_node: studio.id }],
      ["integration.profile_add", { integration_id: "bitwarden", name: "Work", account_label: "sam@northfield.example", fields: { server: "https://vault.bitwarden.eu", client_id: "user.6f1c2a9e-4b7d-4e0a-9c3f-2d8b5e7a1f04" } }],
    ]) {
      const out = cmd(app.hub, name, args);
      if (out.ok === false) throw new Error(`${name}: ${J(out).slice(0, 600)}`);
    }
    const signed = signInSeeded(HUB, app.hub, (p) => p.integration_id === "bitwarden");
    if (signed.refused.length) throw new Error(signed.refused.join(" | "));
    const vault = rows(app.hub, "integration_profile").find((p) => p.integration_id === "bitwarden" && p.name === "Work").id;
    const raised = cmd(app.hub, "ask.raise", { thread, title: TITLE, context: "The DNS rotation needs the Cloudflare token for one run.", parts: [{ ...LEASE, vault_profile_id: vault }] });
    if (raised.ok === false) throw new Error(J(raised).slice(0, 600));
    const ask = rows(app.hub, "ask").find((a) => a.title === TITLE).id;
    await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.finger });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: f.finger, maxTouchPoints: f.finger ? 5 : 1 });

    /** The app loaded afresh, its line to the hub open. */
    const load = async () => {
      await app.send("Page.navigate", { url: "about:blank" });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${f.mode === "paper" ? "?mode=paper" : ""}#/inbox` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(f.mode)}`, 30_000);
      await sleep(900);
    };
    const page = part(ask, "p1");
    const card = `document.querySelector(${J(`.th article.ask[aria-label="${TITLE}"]`)})`;
    const drawnIn = (root) => `({ acts: [...(${root}?.querySelectorAll('.nip-acts > button') ?? [])].filter((b) => b.getClientRects().length).map((b) => b.textContent.trim()), field: !!${root}?.querySelector('.nip-cred'), approver: [...(${root}?.querySelectorAll('.nip-kv dt') ?? [])].find((t) => t.textContent.trim() === 'Approver')?.nextElementSibling?.textContent.trim() ?? '', auto: !!${root}?.querySelector('.nip-auto') })`;

    const shot = async (role, state, where, root) => {
      const want = WANT[role][state];
      await app.until(`${root}?.querySelector('.nip-sl')?.dataset.phase === ${J(state)} && ${root}.querySelector('.nip-sl').dataset.verifier === 'session'`, 30_000);
      // What the role should read, given a moment to come; what is there then is what is judged.
      await app.until(`JSON.stringify(${drawnIn(root)}) === ${J(J(want))}`, 10_000).catch(() => {});
      const see = `(() => { document.activeElement?.blur?.(); for (const b of document.querySelectorAll('button.u-toast-x')) b.click(); ${root}.querySelector('.nip-acts').scrollIntoView({ block: 'center' }); return true; })()`;
      await app.run(see);
      await sleep(600);
      await app.run(see);
      await sleep(250);
      const file = `${f.tag}-${role}-${where}-${state}.png`;
      await app.shot(join(OUT, file));
      const found = await app.run(`(() => {
        const all = [...${root}.querySelectorAll('.nip-acts button, .nip-acts a, .nip-cred button')].filter((b) => b.getClientRects().length);
        return {
          drawn: ${drawnIn(root)},
          sideways: document.documentElement.scrollWidth > innerWidth + 1,
          small: all.filter((b) => b.getBoundingClientRect().height < 44).map((b) => b.textContent.trim() + ' ' + Math.round(b.getBoundingClientRect().height)),
          row: all.map((b) => { const r = b.getBoundingClientRect(); return [b.textContent.trim(), Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }),
        };
      })()`);
      audit.push({ file, ...found, small: f.finger ? found.small : [], wrong: J(found.drawn) !== J(want) });
      console.log(`shot: ${file} ${J(found.drawn)}`);
    };
    const both = async (role, state) => {
      await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(ask)} } }); true`);
      await app.until(`${view(ask)}?.getAttribute('aria-busy') !== 'true' && !!${page}`, 30_000);
      await shot(role, state, "inbox", page);
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } }); true`);
      await app.until(`!!${card}?.querySelector('.nip-acts')`, 30_000);
      await shot(role, state, "card", card);
    };

    await load();
    for (const [role, holder] of [["owner", me], ["member", SECOND]]) {
      if (role === "member") {
        demote(app.hub, me);
        await load();
      }
      await both(role, "locked");
      as(app.hub, holder, "integration.secret_lease_unlock", { ask, part: "p1", credential: CREDENTIAL });
      await both(role, "unlocked");
      as(app.hub, holder, "integration.secret_lease_lock", { ask, part: "p1" });
    }

    // The member's Deny, pressed on the page: the hub takes it as theirs.
    await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(ask)} } }); true`);
    await app.until(`!!${page}?.querySelector('.nip-acts > button')`, 30_000);
    await sleep(700);
    await press(app, `[...${page}.querySelectorAll('.nip-acts > button')].find((b) => b.textContent.trim() === 'Deny')`);
    const answer = await waitFor("denied", () => partOf(app.hub, ask, "p1")?.answer);
    console.log(`denied: ${f.tag} ${J(answer.value)}`);
    if (answer.value?.kind !== "no") throw new Error(`not a no: ${J(answer)}`);
  } finally {
    await app.close();
  }
  writeFileSync(join(OUT, `audit-${f.tag}.json`), JSON.stringify(audit, null, 2));
  for (const a of audit.filter((x) => x.sideways || x.small.length || x.wrong)) {
    bad++;
    console.log(`✖ ${JSON.stringify(a)}`);
  }
}
process.exit(bad ? 1 : 0);
