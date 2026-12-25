// NI-W1 in a real headless Chrome (waves/active #51886): the lab (test/fixtures/web-deploy-release-lab: the real
// Deliverable Surface and release adapter with its Web Deploy Release Card under the app's stylesheets, the hub stood
// in) pressed as the member presses it. Pinned here:
// - at a desk a ready Preview shows its address as a scannable QR code on its light plate (>=15:1 in Dark and Light),
//   Open preview opens it with no opener or referrer, Copy URL copies exactly it;
// - Promote to Prod sends `integration.web_deploy_promote_ask` for this deliverable and revision, then says Pre-flight
//   in Inbox with Open in Inbox; a refusal is one chip of a few words, the hub's own reason its title;
// - one solid button a card, whatever is open on it: Promote to Prod, Open in Inbox, Confirm rollback, else Open; none
//   in Compare, nor on a deploy no longer the head;
// - Expanded and Full screen end on the spec sheet, in place of the tokens;
// - on Prod, Roll back opens the inline confirm (Revert to <short commit>, Confirm rollback, Cancel) before anything is
//   sent; Confirm sends `integration.web_deploy_rollback`, then says Rolled back; Cancel closes it; a rollback that may
//   have run, one whose card was not kept and a dropped line are each told apart from one that failed;
// - a deploy no longer the head, a building one and a rolled-back one offer neither; Compare's ledger is a table;
// - a tablet offers the code one tap away (Show QR code), a phone none, its actions stacked the card's width;
// - an address on the metadata service draws no card;
// - every frame passes the anti-boxy audit (web-deploy-live-shots.mjs `WD_AUDIT`): no box outline, ring or rest
//   shadow, pill controls, no status dot, no mid-dot, no orange, no overflow, 44px targets under a finger.
//
//   CHROME=/path/to/chrome node --test test/web-deploy-release-browser.test.mjs

import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { FRAMES, browser } from "./appdrop-release-shots.mjs";
import { WD_AUDIT, serveWebDeployLab } from "./web-deploy-live-shots.mjs";

const chrome = process.env.CHROME;
if (!chrome) throw new Error("CHROME is not set: the path to a headless Chrome");

const PREVIEW_URL = "https://pill-site-git-main-pill-tech.vercel.app";
const CLIP = `(() => { window.__copied = []; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { window.__copied.push(t); } } }); return true; })()`;
const text = (sel) => `(document.querySelector(${JSON.stringify(sel)})?.textContent ?? "").replace(/\\s+/g, " ").trim()`;
const texts = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].map((x) => x.textContent.replace(/\\s+/g, " ").trim())`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const press = (label) =>
  `(() => { const b = [...document.querySelectorAll(".wdc button")].find((x) => x.textContent.replace(/\\s+/g, " ").trim() === ${JSON.stringify(label)} || x.getAttribute("aria-label") === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`;
const buttons = `[...document.querySelectorAll(".wdc button, .wdc a.u-btn")].map((x) => x.textContent.replace(/\\s+/g, " ").trim())`;
const solid = `[...document.querySelectorAll(".wdc .u-btn.pri")].map((x) => x.textContent.replace(/\\s+/g, " ").trim())`;
const facts = `[...document.querySelectorAll(".wdc-fact")].map((x) => [...x.children].map((c) => c.textContent.trim()).join(": "))`;
const answer = (name, said) => `(() => { (window.__wdAnswers ??= {})[${JSON.stringify(name)}] = ${JSON.stringify(said)}; window.__wdSent = []; return true; })()`;

let lab;
let desk;
let finger;

before(async () => {
  lab = await serveWebDeployLab();
  desk = await browser(chrome, false);
  await desk.frame(FRAMES.desk);
  finger = await browser(chrome, true);
});
after(async () => {
  desk?.close();
  finger?.close();
  await lab?.close();
});

describe("at a desk", () => {
  test("a ready Preview: its identity as tokens, the QR plate, Open preview and Copy URL", async () => {
    const drew = await desk.open(lab.base, { surface: "thread", state: "preview" });
    assert.ok(drew.card, "the card is drawn");
    assert.equal(await desk.run(text(".wdc-name")), "pill-site");
    assert.equal(await desk.run(text(".wdc-pill.is-badge")), "Deploy #1");
    assert.deepEqual(await desk.run(texts(".wdc-tags .wdc-pill")), ["Preview", "Ready"]);
    assert.deepEqual(await desk.run(texts(".wdc-meta .wdc-tok")), ["Vercel", "main", "6386e62", "42s"]);
    assert.equal(await desk.run(`!!document.querySelector(".wdc-mark svg path")`), true, "the provider's mark");
    assert.equal(await desk.run(`document.querySelector(".wdc-qr svg rect")?.getAttribute("fill")`), "#F4F4F1");
    assert.equal(await desk.run(`document.querySelector(".wdc-qr svg path")?.getAttribute("fill")`), "#121311");
    assert.equal(await desk.run(text(".wdc-url")), "pill-site-git-main-pill-tech.vercel.app");
    assert.deepEqual(await desk.run(buttons), ["Open preview", "Copy URL", "Promote to Prod"]);
    assert.deepEqual(await desk.run(solid), ["Promote to Prod"]);
    const open = await desk.run(`(() => { const a = document.querySelector(".wdc a.u-btn"); return a && { href: a.getAttribute("href"), target: a.target, rel: a.rel, drag: a.getAttribute("draggable") }; })()`);
    assert.deepEqual(open, { href: PREVIEW_URL, target: "_blank", rel: "noopener noreferrer", drag: "false" });
    await desk.run(CLIP);
    assert.equal(await desk.run(press("Copy URL")), true);
    await sleep(100);
    assert.deepEqual(await desk.run("window.__copied"), [PREVIEW_URL]);
    assert.deepEqual(await desk.run(WD_AUDIT), []);
  });

  test("Promote to Prod raises the hub's pre-flight, then says Pre-flight in Inbox with Open in Inbox", async () => {
    await desk.open(lab.base, { surface: "thread", state: "preview" });
    await desk.run(answer("integration.web_deploy_promote_ask", { ok: true, output: { kind: "raised", ask: { id: "ask_01MAFA48M40DVG5MNW0KQVKYTF" } } }));
    assert.equal(await desk.run(press("Promote to Prod")), true);
    await sleep(150);
    assert.deepEqual(await desk.run("window.__wdSent"), [{ name: "integration.web_deploy_promote_ask", args: { deliverable: "del_01MAFW00000000000000000001", revision: "rev_1" } }]);
    assert.equal(await desk.run(text('.wdc-op[data-op="promote"] .wdc-pill')), "Pre-flight in Inbox");
    assert.equal(await desk.run(`[...document.querySelectorAll('.wdc-op[data-op="promote"] button')].map((b) => b.textContent.trim()).join("|")`), "Open in Inbox");
    assert.deepEqual(await desk.run(solid), ["Open in Inbox"]);
    assert.deepEqual(await desk.run(WD_AUDIT), []);
  });

  test("a refused promotion is one chip of a few words, the hub's reason its title; Promote stays to try again", async () => {
    await desk.open(lab.base, { surface: "thread", state: "preview" });
    await desk.run(answer("integration.web_deploy_promote_ask", { ok: false, reason: "Vercel is not connected" }));
    await desk.run(press("Promote to Prod"));
    await sleep(150);
    assert.equal(await desk.run(text(".wdc-pill.is-fault")), "Vercel not connected");
    assert.equal(await desk.run(`document.querySelector(".wdc-pill.is-fault").title`), "Vercel is not connected");
    assert.ok((await desk.run(buttons)).includes("Promote to Prod"));
    assert.deepEqual(await desk.run(WD_AUDIT), []);
  });

  test("a rollback that did not come through says what became of Production, in a few words", async () => {
    for (const [reason, word] of [
      ["Vercel refused the rollback: Error: Deployment not found (404)", "Rollback failed"],
      ["Vercel refused the rollback: Error: the project is not connected", "Rollback failed"],
      ["the rollback did not go through: studio-mac is away", "Machine away"],
      ["the rollback may have run, check Vercel: the line dropped", "Unconfirmed, check Vercel"],
      ["Production rolled back, but the card was not updated: the deliverable's head kept moving", "Rolled back, card not updated"],
      ["that deploy is no longer the newest: roll back from the newest one", "Newer deploy exists"],
      ["only a ready Production deploy rolls back: one that failed or is building never replaced the last", "Not ready"],
      ["an integration's setup is the owner's alone", "Owner only"],
      ["", "No answer"],
    ]) {
      await desk.open(lab.base, { surface: "thread", state: "prod" });
      await desk.run(answer("integration.web_deploy_rollback", { ok: false, reason }));
      await desk.run(press("Roll back"));
      await sleep(50);
      await desk.run(press("Confirm rollback"));
      await sleep(120);
      assert.equal(await desk.run(text(".wdc-confirm .wdc-pill.is-fault")), word, reason);
      assert.equal(await desk.run(`document.querySelector(".wdc-pill.is-fault").title`), reason);
      assert.deepEqual(await desk.run(solid), ["Confirm rollback"], "it stays to try again");
    }
    assert.deepEqual(await desk.run(WD_AUDIT), []);
  });

  test("a mounted card that moves on to another deploy starts over: no ask, confirm or answer of the last one stays", async () => {
    // The very card: marked, so a remount would show.
    const mark = `(() => { document.querySelector(".wdc").__same = true; return true; })()`;
    const same = `document.querySelector(".wdc").__same === true`;
    const advance = async (n, id) => {
      await desk.run(`window.__wdMove(${JSON.stringify({ revision: `rev_${n}`, deploy_id: id })})`);
      await sleep(80);
      assert.equal(await desk.run(same), true, "the same card, moved on");
    };
    const raised = { ok: true, output: { kind: "raised", ask: { id: "ask_01ARZ3NDEKTSV4RRFFQ69G5FAV" } } };

    // Preview to Preview: asked, then refused.
    await desk.open(lab.base, { surface: "card", state: "preview" });
    await desk.run(mark);
    await desk.run(answer("integration.web_deploy_promote_ask", raised));
    await desk.run(press("Promote to Prod"));
    await sleep(120);
    assert.deepEqual(await desk.run(solid), ["Open in Inbox"]);
    await advance(2, "dpl_preview2");
    assert.deepEqual(await desk.run(solid), ["Promote to Prod"], "the last deploy's ask is not this one's");
    await desk.run(answer("integration.web_deploy_promote_ask", { ok: false, reason: "Vercel is not connected" }));
    await desk.run(press("Promote to Prod"));
    await sleep(120);
    assert.equal(await desk.run(text(".wdc-pill.is-fault")), "Vercel not connected");
    await advance(3, "dpl_preview3");
    assert.equal(await desk.run(`!!document.querySelector(".wdc-pill.is-fault")`), false);

    // Prod to Prod: the confirm open, then an answer that comes once the card has moved on.
    await desk.open(lab.base, { surface: "card", state: "prod" });
    await desk.run(mark);
    await desk.run(press("Roll back"));
    await sleep(50);
    assert.deepEqual(await desk.run(solid), ["Confirm rollback"]);
    await advance(2, "dpl_prod3");
    assert.equal(await desk.run(`!!document.querySelector(".wdc-confirm")`), false, "never confirmed for a deploy nobody was shown");
    assert.ok((await desk.run(buttons)).includes("Roll back"));
    await desk.run(`(() => { window.__wdAnswers = { "integration.web_deploy_rollback": new Promise((done) => { window.__late = () => done({ ok: true, output: {} }); }) }; return true; })()`);
    await desk.run(press("Roll back"));
    await sleep(50);
    await desk.run(press("Confirm rollback"));
    await sleep(50);
    await advance(3, "dpl_prod4");
    await desk.run(`(() => { window.__late(); return true; })()`);
    await sleep(120);
    assert.equal(await desk.run(`!!document.querySelector(".wdc-pill.is-raised")`), false, "the last deploy's rollback is not said of this one");
    assert.ok((await desk.run(buttons)).includes("Roll back"));
  });

  test("Prod: Roll back confirms inline first, then sends the rollback and says Rolled back", async () => {
    await desk.open(lab.base, { surface: "thread", state: "prod" });
    assert.deepEqual(await desk.run(texts(".wdc-tags .wdc-pill")), ["Prod", "Ready"]);
    assert.deepEqual(await desk.run(buttons), ["Open live", "Copy URL", "Roll back"]);
    assert.deepEqual(await desk.run(solid), ["Open live"]);
    assert.deepEqual(await desk.run(texts(".wdc-meta .wdc-tok")), ["Vercel", "pill.dev", "main", "6386e62", "42s"]);
    await desk.run(answer("integration.web_deploy_rollback", { ok: true, output: { kind: "deliverable", deliverable: { op: "revision", revision: "rev_3" } } }));
    assert.equal(await desk.run(press("Roll back")), true);
    await sleep(80);
    assert.deepEqual(await desk.run("window.__wdSent"), [], "nothing sent before the confirm");
    assert.deepEqual(await desk.run(texts(".wdc-target > span")), ["Revert to", "1f0e9d8"]);
    assert.deepEqual(await desk.run(`[...document.querySelectorAll(".wdc-confirm button")].map((b) => b.textContent.trim())`), ["Confirm rollback", "Cancel"]);
    assert.deepEqual(await desk.run(solid), ["Confirm rollback"], "Open live steps back while it is asked");
    assert.deepEqual(await desk.run(WD_AUDIT), [], "the confirm bar is flat and tone-stepped");
    assert.equal(await desk.run(press("Cancel")), true);
    await sleep(50);
    assert.equal(await desk.run(`!!document.querySelector(".wdc-confirm")`), false);
    assert.deepEqual(await desk.run(solid), ["Open live"]);
    await desk.run(press("Roll back"));
    await sleep(50);
    assert.equal(await desk.run(press("Confirm rollback")), true);
    await sleep(150);
    assert.deepEqual(await desk.run("window.__wdSent"), [{ name: "integration.web_deploy_rollback", args: { deliverable: "del_01MAFW00000000000000000001", revision: "rev_2" } }]);
    assert.equal(await desk.run(text('.wdc-op[data-op="rollback"] .wdc-pill')), "Rolled back");
  });

  test("building, rolled back and superseded deploys offer neither action, nor a failed Fly.io Prod, which Pill cannot roll back", async () => {
    await desk.open(lab.base, { surface: "thread", state: "building" });
    assert.deepEqual(await desk.run(texts(".wdc-tags .wdc-pill")), ["Preview", "Building"]);
    assert.deepEqual(await desk.run(buttons), ["Copy URL"], "no QR code, no Open, no Promote while it builds");
    assert.equal(await desk.run(`!!document.querySelector(".wdc-qr")`), false);
    assert.deepEqual(await desk.run(texts(".wdc-meta .wdc-tok")), ["Netlify", "docs.pill.dev", "docs/navigation-refresh", "a1b2c3d", "work"]);
    await desk.open(lab.base, { surface: "thread", state: "rolled" });
    assert.deepEqual(await desk.run(texts(".wdc-tags .wdc-pill")), ["Prod", "Rolled back"]);
    assert.equal(await desk.run(`!!document.querySelector(".wdc-ops")`), false);
    await desk.open(lab.base, { surface: "thread", state: "old" });
    assert.deepEqual(await desk.run(texts(".wdc-tags .wdc-pill")), ["Preview", "Ready", "Superseded"]);
    assert.deepEqual(await desk.run(solid), [], "nothing leads on a deploy that is no longer the head");
    assert.equal(await desk.run(`!!document.querySelector(".wdc-ops")`), false);
    await desk.open(lab.base, { surface: "thread", state: "failed" });
    assert.deepEqual(await desk.run(texts(".wdc-tags .wdc-pill")), ["Prod", "Failed"]);
    // The fault's one word in the fault's colour, never a fill or a dot.
    assert.equal(await desk.run(`(() => { const p = document.querySelector('.wdc-pill.is-status[data-status="failed"]'); const probe = document.createElement("span"); probe.style.color = "var(--u-fault)"; p.parentElement.append(probe); const same = getComputedStyle(probe).color === getComputedStyle(p).color; probe.remove(); return same; })()`), true);
    assert.deepEqual(await desk.run(texts(".wdc-warn li")), ["Health check on port 8080 did not pass within 60s", "Machine 148ed193b95389 exited with code 1"]);
    assert.deepEqual(await desk.run(buttons), ["Copy URL"], "the hub plans no Fly.io rollback, so the card offers none");
    assert.deepEqual(await desk.run(WD_AUDIT), []);
  });

  for (const [hub, says] of [["old", "that does not say it takes the actions"], ["hidden", "that takes the actions but keeps the feature hidden"]]) test(`a hub ${says}: the card is read alone, nothing is sent`, async () => {
    await desk.open(lab.base, { surface: "thread", state: "preview", hub });
    assert.deepEqual(await desk.run(buttons), ["Open preview", "Copy URL"], "no Promote to Prod");
    assert.deepEqual(await desk.run(solid), ["Open preview"], "Open leads where there is nothing to promote");
    assert.equal(await desk.run(`!!document.querySelector(".wdc-ops")`), false);
    assert.equal(await desk.run(`!!document.querySelector(".wdc-qr svg")`), true, "its QR code stays");
    assert.deepEqual(await desk.run(texts(".wdc-tags .wdc-pill")), ["Preview", "Ready"]);
    await desk.open(lab.base, { surface: "thread", state: "prod", hub });
    assert.deepEqual(await desk.run(buttons), ["Open live", "Copy URL"], "no Roll back");
    assert.deepEqual(await desk.run(`(window.__wdSent ?? []).map((x) => x.name).filter((n) => n.startsWith("integration.web_deploy_"))`), []);
    assert.deepEqual(await desk.run(WD_AUDIT), []);
    assert.ok((await desk.open(lab.base, { surface: "compare", state: "prod", hub })).delta, "Compare's ledger stays");
  });

  test("Compare: Deploy #1 against #2, and #2 against the rollback, as a ledger; no actions in Compare", async () => {
    const drew = await desk.open(lab.base, { surface: "compare", state: "prod" });
    assert.ok(drew.delta);
    assert.equal(await desk.run(`document.querySelector(".wdc-delta-in")?.getAttribute("role")`), "table");
    assert.deepEqual(await desk.run(texts(".wdc-dr:not(.wdc-dh) .wdc-dk")), ["Environment", "Status", "Domain", "URL", "Branch", "Commit", "Revision"], "no Warnings row when neither deploy has one");
    assert.deepEqual(await desk.run(`[...document.querySelectorAll('.wdc-dr[data-changed="true"]')].map((r) => r.dataset.key)`), ["environment", "domain", "url", "revision"]);
    assert.equal(await desk.run(`!!document.querySelector(".wdc-ops, .wdc-qr")`), false);
    assert.deepEqual(await desk.run(solid), [], "the ledger leads");
    // What moved stands on a tone of its own; what did not stands on the well's.
    const tones = await desk.run(`Object.fromEntries([...document.querySelectorAll(".wdc-dr[data-key]")].map((r) => [r.dataset.key, getComputedStyle(r).backgroundColor]))`);
    assert.equal(tones.commit, "rgba(0, 0, 0, 0)");
    assert.notEqual(tones.environment, tones.commit);
    assert.deepEqual(await desk.run(WD_AUDIT), []);
    await desk.open(lab.base, { surface: "compare", state: "rolled" });
    assert.equal(await desk.run(`document.querySelector('.wdc-dr[data-key="status"] .wdc-da')?.textContent.trim()`), "Rolled back");
    await desk.open(lab.base, { surface: "compare", state: "failed" });
    assert.deepEqual(await desk.run(`[...document.querySelectorAll('.wdc-dr[data-key="warnings"] > span')].map((x) => x.textContent.trim())`), ["Warnings", "None", "2 warnings"]);
  });

  test("Expanded: the spec sheet, every fact known, in place of the tokens; the panel has the tokens and no sheet", async () => {
    await desk.open(lab.base, { surface: "fullpage", state: "prod" });
    assert.deepEqual(await desk.run(facts), ["Provider: Vercel", "Environment: Prod", "Status: Ready", "Revision: Deploy #2", "Build time: 42s", "Domain: pill.dev", "URL: https://pill.dev", "Branch: main", "Commit: 6386e62", "Deploy ID: dpl_7hY2kQ9vR4mN8pL3"]);
    assert.equal(await desk.run(`!!document.querySelector(".wdc-meta")`), false);
    assert.deepEqual(await desk.run(WD_AUDIT), []);
    // A fact not known is left out, and the account is named when it is not the default one.
    await desk.open(lab.base, { surface: "fullpage", state: "building" });
    assert.deepEqual((await desk.run(facts)).map((f) => f.split(":")[0]), ["Provider", "Account", "Environment", "Status", "Revision", "Domain", "URL", "Branch", "Commit", "Deploy ID"]);
    await desk.open(lab.base, { surface: "panel", state: "prod" });
    assert.equal(await desk.run(`!!document.querySelector(".wdc-meta") && !document.querySelector(".wdc-sheet")`), true);
  });

  test("the panel, Expanded and a Notice draw the same card", async () => {
    for (const surface of ["panel", "fullpage", "notice"]) {
      const drew = await desk.open(lab.base, { surface, state: "preview" });
      assert.ok(drew.card, surface);
      assert.deepEqual(await desk.run(WD_AUDIT), [], surface);
    }
  });

  test("an address on the metadata service draws no card", async () => {
    const drew = await desk.open(lab.base, { surface: "thread", state: "bad" });
    assert.equal(drew.card, false);
    assert.equal(drew.refused, true);
    assert.ok(!(await desk.run("document.body.innerHTML")).includes("169.254.169.254"));
  });
});

describe("under a finger", () => {
  test("a tablet: the code one tap away, every control 44px", async () => {
    await finger.frame(FRAMES.tablet);
    await finger.open(lab.base, { surface: "thread", state: "preview" });
    assert.equal(await finger.run(`!!document.querySelector(".wdc-qr")`), false);
    assert.equal(await finger.run(`!!document.querySelector(".wdc-btns > .wdc-qr-t")`), true, "a pill with the other buttons");
    assert.equal(await finger.run(press("Show QR code")), true);
    await sleep(50);
    assert.equal(await finger.run(`!!document.querySelector(".wdc-qr-more .wdc-qr svg")`), true);
    assert.deepEqual(await finger.run(WD_AUDIT), []);
  });

  test("a phone: no code, its actions stacked the card's width, the confirm bar too; nothing past 390px", async () => {
    await finger.frame(FRAMES.phone);
    for (const mode of ["ink", "paper"]) {
      await finger.open(lab.base, { surface: "thread", state: "preview", mode });
      assert.equal(await finger.run(`!!document.querySelector(".wdc-qr, .wdc-qr-t")`), false);
      const widths = await finger.run(`(() => { const c = document.querySelector(".wdc-btns").getBoundingClientRect().width; return [...document.querySelectorAll(".wdc-btns .u-btn")].map((b) => Math.round(b.getBoundingClientRect().width - c)); })()`);
      assert.ok(widths.every((d) => d === 0), `full width: ${widths}`);
      assert.deepEqual(await finger.run(WD_AUDIT), [], mode);
      await finger.open(lab.base, { surface: "thread", state: "prod", mode });
      assert.deepEqual(await finger.run(texts(".wdc-meta .wdc-tok")), ["Vercel", "main", "6386e62", "42s"], "a domain that is the whole address is said once, in the address");
      await finger.run(press("Roll back"));
      await sleep(50);
      assert.deepEqual(await finger.run(WD_AUDIT), [], `${mode} confirm`);
      // Facts too many for one line wrap whole: none is cut short.
      await finger.open(lab.base, { surface: "thread", state: "building", mode });
      assert.deepEqual(await finger.run(texts(".wdc-meta .wdc-tok")), ["Netlify", "docs.pill.dev", "docs/navigation-refresh", "a1b2c3d", "work"]);
      assert.deepEqual(await finger.run(`[...document.querySelectorAll(".wdc-tok > span")].filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.textContent.trim())`), [], mode);
      await finger.open(lab.base, { surface: "mobile", state: "failed", mode });
      assert.equal(await finger.run(`!!document.querySelector(".wdc-sheet")`), true);
      assert.deepEqual(await finger.run(WD_AUDIT), [], `${mode} full screen`);
    }
  });
});
