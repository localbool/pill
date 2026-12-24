// The secret ask in a real page against a real hub (Secret ask T5, Review 1 P2-5): the covered field's attributes;
// copy and cut stopped while it is covered and let through when shown; covered again when the page is hidden; a name
// saved meanwhile (a list read before it) refused by the hub as `secret_exists`, the question Replace opening with the
// value kept and the way of answering left as it was; "Keep the saved one" keeping the value; Replace sending it with
// `replace: true`, the record holding how it was kept and never the value; after the save no string on the page or in
// the page's storage holding the value (Build order 9); and the field empty when the page is left and opened again.
// A sealed project's ask (itm_01M9X40MC31XC15EBZ6F7QMV1V, the hub's `secrets.list { ask, part }`): its own ask-saved
// secret offered under "Use a saved one", picked and used, nothing kept outside its wall offered; and a name kept outside
// its wall said blocked as the part is drawn, with no field and no primary.
// A saved one gone and back (Minor 4, backlog M3): picked, dropped on the hub meanwhile and refused as no longer saved
// (no longer offered, the part back on a paste); saved again on the hub and listed again by a read the hub answers since
// (a paste refused as `secret_exists`), so offered again under "Use a saved one", picked and used.
// Sample values are put together when the test runs, so no file here holds a string a scanner would match.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const keep = (hub, name, value) => execFileSync(HUB, ["secret", name, "--data", hub], { input: value, stdio: ["pipe", "ignore", "pipe"] });
const drop = (hub, name) => execFileSync(HUB, ["secret", name, "--drop", "--data", hub], { stdio: ["ignore", "ignore", "pipe"] });
const step = (what) => console.log(`step: ${what}`);

test("a secret ask, end to end: covered, Replace after the hub's secret_exists, and no value left anywhere", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const thread = rows(app.hub, "thread").find((t) => t.title === "Weekend plans" && !t.project)?.id;
    assert.ok(thread, "the seeded thread");
    const NAME = "browser-test-token";
    const VALUE = ["ghp", "BROWSER", "not", "a", "real", "token", "42"].join("_");
    const OLD = ["old", "value", "kept", "before"].join("-");
    const raise = (title, name) => {
      const out = cmd(app.hub, "ask.raise", { thread, title, context: "The release pipeline needs it to push the tagged build.", parts: [{ id: "s", kind: "secret", name, what: "A token to push the release with", service: "GitHub" }] });
      assert.ok(out.ok !== false, J(out).slice(0, 400));
      return rows(app.hub, "ask").find((a) => a.title === title && a.state === "open")?.id;
    };
    const ask = raise("Add a token for the browser test", NAME);
    const page = `.main.akv[data-ask="${ask}"]`;
    const field = `${page} .um-secret-in`;
    const open = async (id) => {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/inbox/${id}` });
      await app.until(`!!document.querySelector('.main.akv[data-ask="${id}"] .um-secret-in')`, 30_000);
    };
    const value = () => app.run(`document.querySelector(${J(field)})?.value ?? null`);
    const press = (sel) => app.run(`(() => { const b = document.querySelector(${J(sel)}); if (!b) return false; b.click(); return true; })()`);
    const leaks = () =>
      app.run(`(() => {
        const v = ${J(VALUE)};
        const inPage = document.documentElement.outerHTML.includes(v);
        const inFields = [...document.querySelectorAll('textarea, input')].some((el) => String(el.value).includes(v));
        const store = (s) => { try { return JSON.stringify(Object.entries(s)).includes(v); } catch { return false; } };
        return { inPage, inFields, local: store(localStorage), session: store(sessionStorage) };
      })()`);

    step("the field: a covered textarea, out of every password manager's way");
    await open(ask);
    const attrs = await app.run(`(() => { const el = document.querySelector(${J(field)}); return { tag: el.tagName, type: el.getAttribute('type'), form: !!el.closest('form'), ac: el.getAttribute('autocomplete'), sc: el.getAttribute('spellcheck'), op: el.hasAttribute('data-1p-ignore'), lp: el.getAttribute('data-lpignore'), bw: el.hasAttribute('data-bwignore'), ft: el.getAttribute('data-form-type'), sec: getComputedStyle(el).webkitTextSecurity }; })()`);
    assert.deepEqual(attrs, { tag: "TEXTAREA", type: null, form: false, ac: "off", sc: "false", op: true, lp: "true", bw: true, ft: "other", sec: "disc" });

    step("typed: counted, never said");
    await app.run(`document.querySelector(${J(field)}).focus(); true`);
    await app.send("Input.insertText", { text: VALUE });
    await app.until(`(document.querySelector(${J(`${page} .um-secret-n`)})?.textContent ?? '').includes('characters')`, 5_000);
    assert.equal(await value(), VALUE);
    assert.deepEqual(await leaks(), { inPage: false, inFields: true, local: false, session: false }, "only in the field itself");

    step("covered: copy and cut are stopped; shown, they go");
    const stopped = (kind) => app.run(`(() => { const e = new ClipboardEvent(${J(kind)}, { bubbles: true, cancelable: true }); document.querySelector(${J(field)}).dispatchEvent(e); return e.defaultPrevented; })()`);
    assert.equal(await stopped("copy"), true);
    assert.equal(await stopped("cut"), true);
    await press(`${page} .um-secret-b[aria-label="Show secret"]`);
    await app.until(`document.querySelector(${J(`${page} .um-secret-box`)}).hasAttribute('data-shown')`, 5_000);
    assert.equal(await stopped("copy"), false, "shown, the member may copy it");

    step("the page hidden: covered again");
    await app.run(`(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
    await app.until(`!document.querySelector(${J(`${page} .um-secret-box`)}).hasAttribute('data-shown')`, 5_000);
    await app.run(`(() => { delete document.hidden; return true; })()`);
    assert.equal(await stopped("copy"), true);

    step("a name saved meanwhile: the hub refuses with secret_exists, the question Replace opens with the value kept");
    keep(app.hub, NAME, OLD);
    await press(`${page} .um-secret-bar .u-btn.pri`);
    await app.until(`!!document.querySelector('.um-secret-rs')`, 15_000);
    assert.equal(await value(), VALUE, "the value is still in the field");
    assert.equal(await app.run(`document.querySelector(${J(`${page} .um-secret`)}).dataset.mode`), "paste", "not switched to a saved one under the member's hand");

    step("Keep the saved one: nothing sent, the value stays, the way of answering stays");
    await press(".um-secret-rs .um-secret-keep");
    await app.until(`!document.querySelector('.um-secret-rs')`, 5_000);
    // The hub's answer read again after the refusal, now listing the name saved meanwhile, taken by the page: never a
    // fixed wait.
    await app.until(`!!__pillSecretNames.partSecretsNow(${J(ask)}, "s")?.secrets.some((x) => x.name === ${J(NAME)})`, 15_000);
    assert.equal(await value(), VALUE);
    assert.equal(await app.run(`document.querySelector(${J(`${page} .um-secret`)}).dataset.mode`), "paste");
    assert.equal(rows(app.hub, "ask").find((a) => a.id === ask)?.state, "open", "nothing was answered");

    step("Replace: sent with replace, kept as replaced, the record never holding the value");
    await app.until(`/Replace/.test(document.querySelector(${J(`${page} .um-secret-bar .u-btn.pri`)}).textContent)`, 10_000);
    await press(`${page} .um-secret-bar .u-btn.pri`);
    await app.until(`!!document.querySelector('.um-secret-rs')`, 10_000);
    await press(".um-secret-rs .u-btn.danger");
    await app.until(`!!document.querySelector(${J(`${page} .um-secret[data-mode=sealed]`)})`, 20_000);
    const row = rows(app.hub, "ask").find((a) => a.id === ask);
    assert.equal(row.parts[0].answer.value.kept, NAME);
    assert.equal(row.parts[0].answer.value.how_kept, "replaced");
    assert.doesNotMatch(J(row), new RegExp(VALUE), "the record holds the name alone");
    assert.match(await app.run(`document.querySelector(${J(`${page} .um-secret-done`)}).textContent`), new RegExp(`Replaced ${NAME}`));

    step("after the save no string on the page, in its fields or in its storage holds the value");
    assert.deepEqual(await leaks(), { inPage: false, inFields: false, local: false, session: false });

    step("left and opened again: the field is empty");
    const other = raise("Another token for the browser test", "browser-test-other");
    await open(other);
    const otherField = `.main.akv[data-ask="${other}"] .um-secret-in`;
    await app.run(`document.querySelector(${J(otherField)}).focus(); true`);
    await app.send("Input.insertText", { text: VALUE });
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/inbox` });
    await app.until(`!document.querySelector(${J(otherField)})`, 10_000);
    await open(other);
    assert.equal(await app.run(`document.querySelector(${J(otherField)}).value`), "", "nothing restored: the value lived in the field alone");
    assert.deepEqual(await leaks(), { inPage: false, inFields: false, local: false, session: false });
  } finally {
    await app.close();
  }
});

test("a sealed project's secret ask: its own saved one offered and used, one kept outside its wall blocked at once", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const ok = (out) => {
      assert.ok(out.ok !== false, J(out).slice(0, 400));
      return out;
    };
    const OUTSIDE = "workspace-outside-token";
    const OWN = "sealed-own-token";
    const OWN_VALUE = ["sealed", "own", "value", "not", "real", "7"].join("_");

    step("a project in a sealed compartment, its thread, and a secret kept for the workspace outside its wall");
    ok(cmd(app.hub, "compartment.create", { name: "Secret vault", sealed: true }));
    const compartment = rows(app.hub, "compartment").find((c) => c.name === "Secret vault")?.id;
    ok(cmd(app.hub, "project.create", { name: "Vault work" }));
    const project = rows(app.hub, "project").find((p) => p.name === "Vault work")?.id;
    assert.ok(compartment && project, "made");
    ok(cmd(app.hub, "project.set_compartment", { project, compartment }));
    ok(cmd(app.hub, "thread.create", { project, title: "Vault deploy", harness: "claude-code" }));
    const thread = rows(app.hub, "thread").find((t) => t.project === project && t.title === "Vault deploy")?.id;
    assert.ok(thread, "the sealed project's thread");
    keep(app.hub, OUTSIDE, ["outside", "value", "not", "real", "9"].join("_"));

    const raise = (title, name) => {
      ok(cmd(app.hub, "ask.raise", { thread, title, context: "The vault's deploy needs it to push the tagged build.", parts: [{ id: "s", kind: "secret", name, what: "A token for the vault's deploy" }] }));
      const id = rows(app.hub, "ask").find((a) => a.title === title && a.state === "open")?.id;
      assert.ok(id, `${title} raised`);
      return id;
    };
    const at = (id) => `.main.akv[data-ask="${id}"]`;
    const open = async (id) => {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/inbox/${id}` });
      await app.until(`!!document.querySelector(${J(`${at(id)} .um-secret[data-mode]`)})`, 30_000);
    };
    const fact = (id, k) => app.run(`(() => { for (const d of document.querySelectorAll(${J(`${at(id)} .um-secret-facts > div`)})) if (d.querySelector('dt')?.textContent === ${J(k)}) return d.querySelector('dd')?.textContent ?? ''; return null; })()`);
    const press = (sel) => app.run(`(() => { const b = document.querySelector(${J(sel)}); if (!b) return false; b.click(); return true; })()`);
    const answerOf = (id) => rows(app.hub, "ask").find((a) => a.id === id)?.parts[0].answer?.value;

    step("the sealed project's first ask: nothing outside its wall offered, a value pasted is kept for the project alone");
    const first = raise("Add the vault's own token", OWN);
    await open(first);
    // The hub's own answer for this part (`secrets.list { ask, part }`, its `target` naming the asked name) taken by the
    // page, never a fixed wait: what is drawn next is drawn from it, not from the copy's reading before it.
    await app.until(`__pillSecretNames.partSecretsNow(${J(first)}, "s")?.target?.name === ${J(OWN)}`, 15_000);
    await app.until(`[...document.querySelectorAll(${J(`${at(first)} .um-secret-facts dd`)})].some((d) => d.textContent === 'Vault work only')`, 15_000);
    assert.deepEqual(await app.run(`__pillSecretNames.partSecretsNow(${J(first)}, "s").secrets.filter((x) => x.reachable).map((x) => x.name)`), [], "the hub offers nothing outside the wall");
    assert.equal(await fact(first, "Who can use it"), "Vault work only");
    assert.equal(await app.run(`!!document.querySelector(${J(`${at(first)} .um-secret-seg`)})`), false, "no saved one to pick: the workspace's is outside the wall");
    assert.equal(await app.run(`document.querySelector(${J(`${at(first)} .um-secret`)}).dataset.mode`), "paste");
    await app.run(`document.querySelector(${J(`${at(first)} .um-secret-in`)}).focus(); true`);
    await app.send("Input.insertText", { text: OWN_VALUE });
    await app.until(`(document.querySelector(${J(`${at(first)} .um-secret-n`)})?.textContent ?? '').includes('characters')`, 5_000);
    await press(`${at(first)} .um-secret-bar .u-btn.pri`);
    await app.until(`!!document.querySelector(${J(`${at(first)} .um-secret[data-mode=sealed]`)})`, 20_000);
    assert.equal(answerOf(first).kept, OWN);
    assert.equal(answerOf(first).how_kept, "saved");

    step("a second ask for it: offered under Use a saved one, alone, picked, and used");
    const second = raise("Use the vault's own token", OWN);
    await open(second);
    await app.until(`document.querySelector(${J(`${at(second)} .um-secret`)})?.dataset.mode === 'saved'`, 15_000);
    const offered = await app.run(`[...document.querySelectorAll(${J(`${at(second)} .um-secret-pick input`)})].map((i) => [i.value, i.checked])`);
    assert.deepEqual(offered, [[OWN, true]], "its own alone, picked; never the workspace's");
    assert.equal(await app.run(`document.querySelector(${J(`${at(second)}`)}).textContent.includes(${J(OUTSIDE)})`), false, "the workspace's is never named");
    assert.match(await app.run(`document.querySelector(${J(`${at(second)} .um-secret-bar .u-btn.pri`)}).textContent`), new RegExp(`Use ${OWN}`));
    assert.match((await fact(second, "Who can use it")) ?? "", /^Vault work is added\./);
    await press(`${at(second)} .um-secret-bar .u-btn.pri`);
    await app.until(`!!document.querySelector(${J(`${at(second)} .um-secret[data-mode=sealed]`)})`, 20_000);
    assert.equal(answerOf(second).kept, OWN);
    assert.equal(answerOf(second).how_kept, "used_saved");
    assert.match(await app.run(`document.querySelector(${J(`${at(second)} .um-secret-done`)}).textContent`), new RegExp(`Using saved ${OWN}`));

    step("an ask for the name kept outside its wall: blocked as it is drawn, no field, no primary");
    const outside = raise("Use the workspace's token from the vault", OUTSIDE);
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/inbox/${outside}` });
    await app.until(`!!document.querySelector(${J(`${at(outside)} .um-secret-blocked`)})`, 15_000);
    const drawn = await app.run(`(() => { const p = document.querySelector(${J(at(outside))}); return { field: !!p.querySelector('.um-secret-in'), primary: !!p.querySelector('.um-secret-bar .u-btn.pri'), seg: !!p.querySelector('.um-secret-seg'), who: [...p.querySelectorAll('.um-secret-facts dt')].some((d) => d.textContent === 'Who can use it'), line: p.querySelector('.um-secret-blocked').textContent }; })()`);
    assert.deepEqual({ ...drawn, line: undefined }, { field: false, primary: false, seg: false, who: false, line: undefined });
    assert.match(drawn.line, new RegExp(`Your hub keeps ${OUTSIDE} for other work`));
    assert.equal(rows(app.hub, "ask").find((a) => a.id === outside)?.state, "open", "nothing was answered");
    assert.equal(await app.run(`document.documentElement.outerHTML.includes(${J(OWN_VALUE)})`), false, "no value on the page");
  } finally {
    await app.close();
  }
});

test("a saved one refused as no longer saved, listed again by the hub, and offered again", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const thread = rows(app.hub, "thread").find((t) => t.title === "Weekend plans" && !t.project)?.id;
    assert.ok(thread, "the seeded thread");
    const NAME = "browser-test-again";
    const VALUE = ["again", "BROWSER", "not", "a", "real", "token", "5"].join("_");
    keep(app.hub, NAME, ["first", "value", "kept"].join("-"));
    const out = cmd(app.hub, "ask.raise", { thread, title: "Use the token kept before", context: "The release pipeline needs it to push the tagged build.", parts: [{ id: "s", kind: "secret", name: NAME, what: "A token to push the release with" }] });
    assert.ok(out.ok !== false, J(out).slice(0, 400));
    const ask = rows(app.hub, "ask").find((a) => a.title === "Use the token kept before" && a.state === "open")?.id;
    assert.ok(ask, "raised");
    const page = `.main.akv[data-ask="${ask}"]`;
    const sec = `${page} .um-secret`;
    const primary = `${page} .um-secret-bar .u-btn.pri`;
    const press = (sel) => app.run(`(() => { const b = document.querySelector(${J(sel)}); if (!b) return false; b.click(); return true; })()`);
    const mode = () => app.run(`document.querySelector(${J(sec)})?.dataset.mode ?? null`);
    const offered = () => app.run(`[...document.querySelectorAll(${J(`${page} .um-secret-pick input`)})].map((i) => i.value)`);
    const seg = (name) => app.run(`(() => { const b = [...document.querySelectorAll(${J(`${page} .um-secret-seg [data-slot=segmented-control-item]`)})].find((x) => x.textContent.trim() === ${J(name)}); b?.click(); return !!b; })()`);
    const said = (cond) => `(() => { const g = __pillSecretNames.partSecretsNow(${J(ask)}, "s"); return !!g && (${cond}); })()`;

    step("kept already: opened on Use a saved one, the asked name picked");
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/inbox/${ask}` });
    await app.until(`document.querySelector(${J(sec)})?.dataset.mode === 'saved'`, 30_000);
    // The asked name first; the workspace's other saved ones (the demo's) after it.
    assert.equal((await offered())[0], NAME);
    assert.equal(await app.run(`document.querySelector(${J(`${page} .um-secret-pick input:checked`)})?.value ?? null`), NAME);
    assert.match(await app.run(`document.querySelector(${J(primary)}).textContent`), new RegExp(`Use ${NAME}`));

    step("dropped on the hub meanwhile: Use is refused as no longer saved, and the name is no longer offered");
    drop(app.hub, NAME);
    await press(primary);
    await app.until(`(document.querySelector(${J(`${page} .um-secret-err`)})?.textContent ?? '').includes(${J(`${NAME} is no longer saved`)})`, 15_000);
    await app.until(`![...document.querySelectorAll(${J(`${page} .um-secret-pick input`)})].some((i) => i.value === ${J(NAME)})`, 10_000);
    assert.equal((await offered()).includes(NAME), false, "not offered while it is not saved");
    assert.equal(await app.run(`!!document.querySelector(${J(`${page} .um-secret-pick input:checked`)})`), false, "nothing left picked");
    // The read the refusal forced is in, and lists nothing under the name.
    await app.until(said(`!g.secrets.some((x) => x.name === ${J(NAME)})`), 15_000);
    // A new one pasted instead: "Save secret", never Replace, for a name the hub has not got.
    if ((await mode()) !== "paste") assert.ok(await seg("Paste a new one"), "the way to paste");
    await app.until(`document.querySelector(${J(sec)})?.dataset.mode === 'paste'`, 5_000);
    assert.match(await app.run(`document.querySelector(${J(primary)}).textContent`), /Save secret/);
    assert.equal(rows(app.hub, "ask").find((a) => a.id === ask)?.state, "open", "nothing was answered");

    step("saved again on the hub; a paste refused as secret_exists reads the hub afresh, which lists it again");
    keep(app.hub, NAME, ["second", "value", "kept"].join("-"));
    await app.run(`document.querySelector(${J(`${page} .um-secret-in`)}).focus(); true`);
    await app.send("Input.insertText", { text: VALUE });
    await app.until(`(document.querySelector(${J(`${page} .um-secret-n`)})?.textContent ?? '').includes('characters')`, 5_000);
    await press(primary);
    await app.until(`!!document.querySelector('.um-secret-rs')`, 15_000);
    await press(".um-secret-rs .um-secret-keep");
    await app.until(`!document.querySelector('.um-secret-rs')`, 5_000);
    await app.until(said(`g.secrets.some((x) => x.name === ${J(NAME)} && x.reachable === true)`), 15_000);

    step("offered again: back under Use a saved one, the value under the member's hand untouched");
    await app.until(`[...document.querySelectorAll(${J(`${page} .um-secret-pick input`)})].some((i) => i.value === ${J(NAME)})`, 10_000);
    assert.equal((await offered())[0], NAME, "the asked name, first again");
    assert.equal(await mode(), "paste", "never switched away from a value under the member's hand");
    assert.equal(await app.run(`document.querySelector(${J(`${page} .um-secret-in`)}).value`), VALUE);
    assert.match(await app.run(`document.querySelector(${J(primary)}).textContent`), new RegExp(`Replace ${NAME}`), "saved again: a paste would replace it");

    step("picked and used");
    assert.ok(await seg("Use a saved one"));
    await app.until(`document.querySelector(${J(sec)})?.dataset.mode === 'saved'`, 5_000);
    await app.run(`(() => { const i = [...document.querySelectorAll(${J(`${page} .um-secret-pick input`)})].find((x) => x.value === ${J(NAME)}); i?.click(); return !!i; })()`);
    await app.until(`new RegExp(${J(`Use ${NAME}`)}).test(document.querySelector(${J(primary)}).textContent)`, 5_000);
    await press(primary);
    await app.until(`!!document.querySelector(${J(`${page} .um-secret[data-mode=sealed]`)})`, 20_000);
    const answer = rows(app.hub, "ask").find((a) => a.id === ask)?.parts[0].answer?.value;
    assert.equal(answer?.kept, NAME);
    assert.equal(answer?.how_kept, "used_saved");
    assert.match(await app.run(`document.querySelector(${J(`${page} .um-secret-done`)}).textContent`), new RegExp(`Using saved ${NAME}`));
    assert.equal(await app.run(`document.documentElement.outerHTML.includes(${J(VALUE)}) || [...document.querySelectorAll('textarea, input')].some((el) => String(el.value).includes(${J(VALUE)}))`), false, "the pasted value left nowhere");
  } finally {
    await app.close();
  }
});
