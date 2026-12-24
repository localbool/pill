// Tags in the composer, against a real hub: @ in a project's discussion lists the project's roles, @ in a thread
// outside any project lists the models, and either lists the projects it can see under a group of their own; the keyboard moves through the list and takes a tag without sending, the
// tag shows above the field and takes itself out, and what is sent carries the tags as data, drawn in the message
// as chips with no id. At the phone's width the list fits the screen with rows a thumb can take.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { chipName, chipOf, closePicker, openPicker, pickRow } from "./model-picker-ui.mjs";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
/** Types the field's words as a keyboard does: the field emptied, then each word inserted at the caret. */
async function typed(app, value) {
  await app.run(`(() => {
    const t = document.querySelector('#msg');
    t.focus();
    (t instanceof HTMLTextAreaElement ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, '') : (t.value = ''));
    t.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    return true;
  })()`);
  await app.send("Input.insertText", { text: value });
  return true;
}
/** What the field and the list are, when a step does not come. */
const state = `(() => {
  const t = document.querySelector('#msg');
  const c = document.querySelector('[data-slot=trigger-menu-content]');
  return JSON.stringify({ value: t?.value, slot: t?.getAttribute('data-slot'), controls: t?.getAttribute('aria-controls'), focused: document.activeElement === t, caret: t?.selectionStart,
    content: c ? [...c.attributes].map((a) => a.name + '=' + a.value).join(' ') : null, options: c?.querySelectorAll('[role=option]').length ?? 0 });
})()`;
const options = `[...document.querySelectorAll('[data-slot=trigger-menu-content] [role=option]:not([hidden])')].map((o) => o.querySelector('.pkn')?.textContent ?? '')`;
/** The options listed under the group headed `label` (Roles, Models, Projects), as they read. */
const optionsIn = (label) =>
  `[...document.querySelectorAll('[data-slot=trigger-menu-content] .mng:not([hidden])')].filter((g) => g.querySelector('.mng-lbl')?.textContent === ${JSON.stringify(label)}).flatMap((g) => [...g.querySelectorAll('[role=option]:not([hidden])')])`;
const namesIn = (label) => `(${optionsIn(label)}).map((o) => o.querySelector('.pkn')?.textContent ?? '')`;
const groups = `[...document.querySelectorAll('[data-slot=trigger-menu-content] .mng:not([hidden]) .mng-lbl')].map((l) => l.textContent)`;
const listOpen = `!!document.querySelector('[data-slot=trigger-menu-content][data-open]')`;
const spy = `(() => { const p = __pill.the(); if (p.__spy) return true; const o = p.send.bind(p); p.__spy = true; window.__sent = []; p.send = (n, a, x) => { window.__sent.push([n, a]); return o(n, a, x); }; return true; })()`;

async function key(app, key, code = key) {
  const keyCode = { Enter: 13, Tab: 9, Escape: 27, ArrowDown: 40, ArrowUp: 38 }[key] ?? 0;
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
}

async function discussionOf(app) {
  const project = app.world.projects[0];
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "new" } })`);
  await app.until(`!!document.querySelector('.comp #msg')`);
  return project;
}

test("@ tags a project's roles in its discussion, and a model in a thread outside any project", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await app.run(spy);
    step("a discussion lists its project's roles");
    await discussionOf(app);
    // Typing @ is the way in: the toolbar has no @ button.
    assert.equal(await app.run(`document.querySelectorAll('.comp-t .tools :is([aria-label^="Tag a"],:has(use[href="#i-at"]))').length`), 0);
    await typed(app, "Have @");
    await app.until(listOpen).catch(async (e) => { throw new Error(`${e.message}: ${await app.run(state)}`); });
    const roles = await app.run(namesIn("Roles"));
    for (const name of ["Hive", "Workhorse", "Review", "Deploy"]) assert.ok(roles.includes(name), J(roles));
    assert.ok(!roles.includes("Opus 5.5"), "no model in a project's list: " + J(roles));
    const aria = await app.run(`(() => { const t = document.querySelector('#msg'), l = document.querySelector('[data-slot=trigger-menu-content] [role=listbox]'); return { controls: t.getAttribute('aria-controls'), list: l?.id, options: l?.querySelectorAll('[role=option]').length }; })()`);
    assert.ok(aria.list && aria.controls === aria.list && aria.options >= 4, J(aria));
    // Each role leads with its harness's mark (a Pill Pal on a hub without capsules): never a bare dot, never an id.
    const text = await app.run(`document.querySelector('[data-slot=trigger-menu-content]').textContent`);
    assert.ok(!/rol_|·/.test(text), text);
    assert.ok(await app.run(`(${optionsIn("Roles")}).every((o) => { const a = o.querySelector('.mnm > .ab-av'); return a && a.classList.contains('cft-mark') && a.offsetHeight === 24; })`), "each role's harness mark: the demo's hub offers capsules, so no Pill Pals");

    step("typing narrows the list; the arrows move and Enter takes the tag without sending");
    await typed(app, "Have @Revi");
    await app.until(`(${options}).length === 1 && (${options})[0] === 'Review'`);
    // The others are out of sight, not only out of the count.
    assert.equal(await app.run(`[...document.querySelectorAll('[data-slot=trigger-menu-content] [role=option]')].filter((o) => o.getBoundingClientRect().height > 0).length`), 1);
    await typed(app, "Have @");
    await app.until(`(${options}).length > 3`);
    await key(app, "ArrowDown");
    await app.until(`!!document.querySelector('#msg').getAttribute('aria-activedescendant')`);
    const highlighted = await app.run(`document.getElementById(document.querySelector('#msg').getAttribute('aria-activedescendant'))?.querySelector('.pkn')?.textContent`);
    assert.ok(highlighted, "the arrow highlights an option");
    await typed(app, "Have @Rev");
    await app.until(`(${options})[0] === 'Review'`);
    const before = await app.run(`window.__sent.length`);
    await key(app, "Enter");
    await app.until(`document.querySelector('#msg').value === 'Have @Review '`);
    await app.until(`!(${listOpen})`);
    assert.equal(await app.run(`window.__sent.length`), before, "taking a tag sends nothing");
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.mns .mnl')].map((e) => e.textContent)`), ["@Review"]);

    step("Escape closes the list and keeps the words; a name nobody has closes it");
    await typed(app, "Have @Review and @");
    await app.until(listOpen).catch(async (e) => { throw new Error(`${e.message}: ${await app.run(state)}`); });
    await key(app, "Escape");
    await app.until(`!(${listOpen})`);
    assert.equal(await app.run(`document.querySelector('#msg').value`), "Have @Review and @");
    await typed(app, "Have @Review and @zzzz");
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await app.run(listOpen), false);

    step("sent, the discussion's message carries the role as data and draws it as a chip");
    await typed(app, "Have @Review check the press kit");
    await app.until(`[...document.querySelectorAll('.mns .mnl')].map((e) => e.textContent).join() === '@Review'`);
    await key(app, "Enter");
    await app.until(`window.__sent.some(([n, a]) => n === 'thread.send' && a.mentions?.length)`, 15_000);
    const sent = await app.run(`window.__sent.find(([n, a]) => n === 'thread.send' && a.mentions?.length)[1]`);
    assert.equal(sent.text, "Have @Review check the press kit");
    assert.equal(sent.mentions.length, 1);
    assert.equal(sent.mentions[0].kind, "role");
    assert.equal(sent.mentions[0].name, "Review");
    assert.match(sent.mentions[0].role, /^rol_/);
    await app.until(`[...document.querySelectorAll('.me .mnt')].some((t) => t.lastElementChild.textContent.trim() === '@Review')`, 20_000).catch(async (e) => {
      const seen = await app.run(`JSON.stringify({ hash: location.hash, me: [...document.querySelectorAll('.me')].map((m) => m.innerHTML.slice(0, 300)), queued: document.querySelectorAll('.qs .qr').length })`);
      throw new Error(`${e.message}: ${seen}`);
    });
    const bubble = await app.run(`[...document.querySelectorAll('.me')].find((m) => m.querySelector('.mnt'))?.textContent ?? ''`);
    assert.ok(bubble.includes("check the press kit") && !/rol_|"kind"|·/.test(bubble), bubble);

    step("outside any project the list is the models, each with its harness");
    await app.run(`__pill.go({ project: null, screen: { kind: "new" } })`);
    await app.until(`!!document.querySelector('.comp #msg')`);
    await typed(app, "@");
    await app.until(listOpen).catch(async (e) => { throw new Error(`${e.message}: ${await app.run(state)}`); });
    assert.equal(await app.run(`document.querySelector('#msg').value`), "@");
    const models = await app.run(namesIn("Models"));
    for (const name of ["Haiku 5.5", "Sonnet 5.5"]) assert.ok(models.includes(name), J(models));
    assert.ok(!models.includes("Review"), J(models));
    // Off ones are not offered: Opus 5.5 (no account serves it), and Codex's models, Codex being on OpenRouter, which is off.
    assert.ok(!models.includes("Opus 5.5") && !models.some((n) => n.startsWith("GPT")), J(models));
    step("OpenRouter on, Codex runs on it: its models are offered");
    await app.run(`__pill.the().send('account.turn_on', { account: 'OpenRouter' }).answer.then(() => true)`);
    await typed(app, "@");
    await app.until(`(${options}).includes('GPT-6 Sol')`, 15_000).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(options))}`); });
    assert.ok(!(await app.run(options)).includes("Opus 5.5"));
    assert.ok(await app.run(`(${optionsIn("Models")}).every((o) => o.querySelector('.pg') && o.querySelector('.pka')?.textContent)`), "each model shows its harness's mark and name");
    // Matched by harness too.
    await typed(app, "@codex");
    await app.until(`(${options}).length >= 2 && (${options}).every((n) => n.startsWith('GPT'))`);
    await typed(app, "Compare @GPT-6 S");
    await app.until(`(${options})[0] === 'GPT-6 Sol'`);
    await key(app, "Tab");
    await app.until(`document.querySelector('#msg').value === 'Compare @GPT-6 Sol '`);

    step("the chip's x takes the tag out, words and all; editing the words away does too");
    await app.until(`[...document.querySelectorAll('.mns .mnl')].map((e) => e.textContent).join() === '@GPT-6 Sol'`);
    await app.run(`document.querySelector('.mns .mnx').click()`);
    await app.until(`!document.querySelector('.mns')`);
    assert.equal(await app.run(`document.querySelector('#msg').value`), "Compare ");
    await typed(app, "Ask @Haiku 5.5 and @Sonnet 5.5 to compare");
    await app.until(`document.querySelectorAll('.mns .mnc').length === 2`);
    await typed(app, "Ask @Haiku 5. and @Sonnet 5.5 to compare");
    await app.until(`[...document.querySelectorAll('.mns .mnl')].map((e) => e.textContent).join() === '@Sonnet 5.5'`);

    step("sent, the thread's message carries the model with its harness");
    // The thread runs on a model an account serves, picked as a member picks it, so its turn starts.
    await openPicker(app, chipOf(".comp"));
    await pickRow(app, "Sonnet 5.5");
    await app.until(`${chipName(chipOf(".comp"))} === 'Sonnet 5.5'`);
    // A model with efforts keeps the picker open on its dock: Escape closes it.
    await closePicker(app);
    await typed(app, "Ask @Haiku 5.5 and @Sonnet 5.5 to compare");
    await app.run(`document.querySelector('.comp .snd').click()`);
    await app.until(`window.__sent.some(([n, a]) => n === 'thread.send' && a.mentions?.some((m) => m.kind === 'model'))`, 15_000);
    const asks = await app.run(`window.__sent.filter(([n, a]) => n === 'thread.send' && a.mentions?.some((m) => m.kind === 'model')).at(-1)[1]`);
    assert.deepEqual(asks.mentions, [
      { kind: "model", model: "Haiku 5.5", harness: "claude-code" },
      { kind: "model", model: "Sonnet 5.5", harness: "claude-code" },
    ]);
    await app.until(`[...document.querySelectorAll('.me .mnt')].map((t) => t.lastElementChild.textContent.trim()).join() === '@Haiku 5.5,@Sonnet 5.5'`, 20_000).catch(async (e) => {
      const seen = await app.run(`JSON.stringify({ hash: location.hash, me: [...document.querySelectorAll('.me')].map((m) => m.innerHTML.slice(0, 400)), queued: [...document.querySelectorAll('.qs .qt')].map((q) => q.textContent), head: document.querySelector('.thh')?.textContent?.slice(0, 200) })`);
      throw new Error(`${e.message}: ${seen}`);
    });
    assert.ok(await app.run(`[...document.querySelectorAll('.me .mnt')].every((t) => t.querySelector('.pg'))`), "a model's tag leads with its harness's mark");
  } finally {
    await app.close();
  }
});

test("@ lists the projects under their own group, in a discussion and outside any project; a sent tag opens its project", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await app.run(spy);
    step("a discussion lists Roles, then Projects, each project under its own icon");
    const here = await discussionOf(app);
    await typed(app, "Ask @");
    await app.until(listOpen).catch(async (e) => { throw new Error(`${e.message}: ${await app.run(state)}`); });
    await app.until(`(${groups}).join() === 'Roles,Projects'`).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(groups))}`); });
    const projects = await app.run(namesIn("Projects"));
    for (const name of ["Harbor launch", "Security report", "Field notes"]) assert.ok(projects.includes(name), J(projects));
    assert.ok(await app.run(`(${optionsIn("Projects")}).every((o) => o.querySelector('.mnm > .mnp-ic'))`), "each project leads with its own icon");
    assert.equal(await app.run(`document.querySelector('[data-slot=trigger-menu-content] [role=listbox]').getAttribute('aria-label')`), "Roles and projects");
    const text = await app.run(`document.querySelector('[data-slot=trigger-menu-content]').textContent`);
    assert.ok(!/prj_|rol_/.test(text), text);

    step("typing narrows the groups: one with nothing left is hidden, heading and all");
    await typed(app, "Ask @Security");
    await app.until(`(${groups}).join() === 'Projects' && (${options}).join() === 'Security report'`).catch(async (e) => {
      throw new Error(`${e.message}: ${J({ groups: await app.run(groups), options: await app.run(options) })}`);
    });
    assert.equal(await app.run(`[...document.querySelectorAll('[data-slot=trigger-menu-content] .mng')].filter((g) => g.getBoundingClientRect().height > 0).length`), 1);
    await key(app, "Enter");
    await app.until(`document.querySelector('#msg').value === 'Ask @Security report '`);
    await app.until(`[...document.querySelectorAll('.mns .mnl')].map((e) => e.textContent).join() === '@Security report'`);
    assert.ok(await app.run(`!!document.querySelector('.mns .mnc > .mnp-ic')`), "the chip leads with the project's icon");

    step("sent, the message carries the project as data and draws it as a pill that opens it");
    await typed(app, "Ask @Security report about the audit");
    await key(app, "Enter");
    await app.until(`window.__sent.some(([n, a]) => n === 'thread.send' && a.mentions?.some((m) => m.kind === 'project'))`, 15_000);
    const sent = await app.run(`window.__sent.find(([n, a]) => n === 'thread.send' && a.mentions?.some((m) => m.kind === 'project'))[1]`);
    assert.equal(sent.mentions.length, 1);
    assert.equal(sent.mentions[0].kind, "project");
    assert.equal(sent.mentions[0].name, "Security report");
    assert.match(sent.mentions[0].project, /^prj_/);
    const target = sent.mentions[0].project;
    assert.notEqual(target, here);
    await app.until(`!!document.querySelector('.me button.mnt-btn[data-kind=project]')`, 20_000).catch(async (e) => {
      throw new Error(`${e.message}: ${await app.run(`JSON.stringify([...document.querySelectorAll('.me')].map((m) => m.innerHTML.slice(0, 300)))`)}`);
    });
    assert.equal(await app.run(`document.querySelector('.me .mnt-btn').lastElementChild.textContent.trim()`), "@Security report");
    assert.ok(await app.run(`!!document.querySelector('.me .mnt-btn > .mnp-ic')`));
    // The pill's name sits on the line of the words around it (within two pixels), not lifted by its icon.
    // Each line's baseline is marked by an empty inline-block (one sits on the baseline): one in the name, one after.
    const lift = await app.run(`(() => {
      const pill = document.querySelector('.me .mnt-btn'), name = pill.lastElementChild;
      const mark = () => Object.assign(document.createElement('span'), { style: 'display:inline-block;width:0;height:0' });
      const inName = mark(), after = mark();
      name.append(inName);
      pill.after(after);
      const off = Math.abs(inName.getBoundingClientRect().top - after.getBoundingClientRect().top);
      inName.remove();
      after.remove();
      return off;
    })()`);
    assert.ok(lift <= 2, `the pill's name is ${lift}px off the line`);

    step("a project removed since (or no longer seen here) reads as words alone: no button, nowhere to open");
    // The copy is told the row is gone as the worker tells it of any row removed: `null` for the row watched.
    const gone = (value) => `(() => {
      const p = __pill.the(), w = p.watched.get(${J(`r:project:${target}`)});
      if (!w) return false;
      window.__projectRow ??= w.value;
      p.take({ sub: w.sub, value: ${value} });
      return true;
    })()`;
    assert.ok(await app.run(gone("null")), "the tagged project's row is watched");
    await app.until(`!document.querySelector('.me button.mnt-btn[data-kind=project]') && !!document.querySelector('.me span.mnt[data-kind=project]')`, 10_000).catch(async (e) => {
      throw new Error(`${e.message}: ${await app.run(`JSON.stringify([...document.querySelectorAll('.me')].map((m) => m.innerHTML.slice(0, 300)))`)}`);
    });
    const plain = await app.run(`(() => { const t = document.querySelector('.me span.mnt[data-kind=project]'); return { tag: t.tagName, cls: t.className, name: t.lastElementChild.textContent.trim(), inButton: !!t.closest('button'), title: t.getAttribute('title') }; })()`);
    assert.deepEqual(plain, { tag: "SPAN", cls: "mnt", name: "@Security report", inButton: false, title: null }, J(plain));
    const before = await app.run(`location.hash`);
    await app.run(`document.querySelector('.me span.mnt[data-kind=project]').click()`);
    await new Promise((r) => setTimeout(r, 500));
    const after = await app.run(`location.hash`);
    assert.equal(after, before, "a removed project's pill opens nothing");
    assert.ok(!after.startsWith(`#/p/${target}`), after);
    // Seen again, it opens again.
    assert.ok(await app.run(gone("window.__projectRow")));
    await app.until(`!!document.querySelector('.me button.mnt-btn[data-kind=project]')`, 10_000);
    await app.run(`document.querySelector('.me .mnt-btn').click()`);
    await app.until(`location.hash.startsWith(${J(`#/p/${target}`)})`, 10_000).catch(async (e) => {
      throw new Error(`${e.message}: ${await app.run(`location.hash`)}`);
    });

    step("outside any project: Models, then Projects");
    await app.run(`__pill.go({ project: null, screen: { kind: "new" } })`);
    await app.until(`!!document.querySelector('.comp #msg')`);
    await typed(app, "@");
    await app.until(listOpen).catch(async (e) => { throw new Error(`${e.message}: ${await app.run(state)}`); });
    await app.until(`(${groups}).join() === 'Models,Projects'`).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.run(groups))}`); });
    assert.equal(await app.run(`document.querySelector('[data-slot=trigger-menu-content] [role=listbox]').getAttribute('aria-label')`), "Models and projects");
    assert.ok((await app.run(namesIn("Projects"))).includes("Harbor launch"));
    await key(app, "Escape");
  } finally {
    await app.close();
  }
});

test("at the phone's width the @ list fits the screen, its rows a thumb can take, in both modes", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await discussionOf(app);
    for (const mode of ["ink", "paper"]) {
      await app.run(`document.querySelector('.scr')?.setAttribute('data-mode', ${J(mode)})`);
      await typed(app, "Ask @");
      await app.until(listOpen).catch(async (e) => { throw new Error(`${e.message}: ${await app.run(state)}`); });
      // Measured once it has opened: it rises into place from a step below.
      await app.until(`!document.querySelector('[data-slot=trigger-menu-content][data-starting-style]')`);
      await new Promise((r) => setTimeout(r, 250));
      const box = await app.run(`(() => {
        const c = document.querySelector('[data-slot=trigger-menu-content]').getBoundingClientRect();
        const rows = [...document.querySelectorAll('[data-slot=trigger-menu-content] [role=option]')].map((o) => o.offsetHeight);
        const bg = getComputedStyle(document.querySelector('[data-slot=trigger-menu-content]')).backgroundColor;
        return { left: c.left, right: c.right, top: c.top, bottom: c.bottom, vw: innerWidth, vh: innerHeight, rows, bg };
      })()`);
      assert.ok(box.left >= 0 && box.right <= box.vw && box.top >= 0 && box.bottom <= box.vh, J(box));
      assert.ok(box.rows.length > 0 && box.rows.every((h) => h >= 44), J(box));
      assert.ok(!/rgba\(0, 0, 0, 0\)/.test(box.bg), `the list has its own ground in ${mode}: ${box.bg}`);
      await key(app, "Enter");
      await app.until(`document.querySelectorAll('.mns .mnc').length === 1`);
      // The chip stands clear of the screen's edge (never pulled out to it as a phone's other chips are).
      const left = await app.run(`document.querySelector('.mns .mnc').getBoundingClientRect().left`);
      assert.ok(left >= 8, `the chip is ${left}px from the edge`);
      // The chip's x is a full target on the phone.
      const x = await app.run(`(() => { const r = document.querySelector('.mns .mnx').getBoundingClientRect(); return [r.width, r.height]; })()`);
      assert.ok(x[0] >= 44 && x[1] >= 44, J(x));
      await app.run(`document.querySelector('.mns .mnx').click()`);
      await app.until(`!document.querySelector('.mns')`);
    }
  } finally {
    await app.close();
  }
});

/** The tag strip's boxes, rounded to a tenth: the strip, each tag, and each tag's x, with the rows they make. */
const stripBoxes = `(() => {
  const box = (e) => { const r = e.getBoundingClientRect(); return { l: Math.round(r.left * 10) / 10, r: Math.round(r.right * 10) / 10, t: Math.round(r.top * 10) / 10, b: Math.round(r.bottom * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }; };
  const s = document.querySelector('.mns');
  const chips = [...s.querySelectorAll('.mnc')].map((c) => ({ chip: box(c), x: box(c.querySelector('.mnx')) }));
  return { strip: box(s), scroll: [s.scrollLeft, s.scrollTop, s.scrollWidth - s.clientWidth, s.scrollHeight - s.clientHeight], phn: !!document.querySelector('.app.phn'), chips };
})()`;
const overlaps = (a, b) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
/** Asserts the strip of four wrapped tags: each inside the strip, 6 apart in a row, its x a `min` square inside its
 * own tag and the strip, and no x over another tag or another x (waves/active #29183). */
function assertStrip(m, min, where) {
  const say = `${where}: ${J(m)}`;
  assert.equal(m.chips.length, 4, say);
  assert.deepEqual(m.scroll.slice(0, 2), [0, 0], say);
  const rows = [];
  for (const c of m.chips) {
    const row = rows.find((r) => Math.abs(r[0].chip.t - c.chip.t) < 1);
    row ? row.push(c) : rows.push([c]);
    assert.ok(c.chip.l >= m.strip.l - 0.5 && c.chip.r <= m.strip.r + 0.5, `a tag inside the strip, ${say}`);
    assert.ok(c.x.w >= min && c.x.h >= min, `a ${min} x, ${say}`);
    assert.ok(c.x.l >= c.chip.l - 0.5 && c.x.r <= c.chip.r + 0.5, `the x inside its own tag's width, ${say}`);
    assert.ok(c.x.l >= m.strip.l - 0.5 && c.x.r <= m.strip.r + 0.5 && c.x.t >= m.strip.t - 0.5 && c.x.b <= m.strip.b + 0.5, `the x inside the strip, ${say}`);
  }
  for (const row of rows) for (let i = 1; i < row.length; i++) assert.ok(row[i].chip.l - row[i - 1].chip.r >= 5.5, `6 between tags, ${say}`);
  for (const [i, a] of m.chips.entries()) for (const [j, b] of m.chips.entries()) {
    if (i === j) continue;
    assert.ok(!overlaps(a.x, b.chip), `tag ${i}'s x over tag ${j}, ${say}`);
    assert.ok(!overlaps(a.x, b.x), `tag ${i}'s x over tag ${j}'s x, ${say}`);
  }
  return rows.length;
}

/** Each tag's x as a finger meets it: what `elementFromPoint` finds 1px inside each of its four corners and at its
 * middle is that x (inside it), never the next tag, the wrapped row, the strip's edge or the Desk under the composer.
 * Returns the points that missed, with what they hit. `only` takes the first n tags; `corners` false (a mouse's round
 * 24px x, its corners not its own) tries the middle alone. */
const xHits = (only = 99, corners = true) => `(() => {
  const missed = [];
  [...document.querySelectorAll('.mns .mnx')].slice(0, ${only}).forEach((x, i) => {
    const r = x.getBoundingClientRect();
    const mid = [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
    const pts = ${corners} ? [[r.left + 1, r.top + 1], [r.right - 1, r.top + 1], [r.left + 1, r.bottom - 1], [r.right - 1, r.bottom - 1], mid] : [mid];
    for (const [px, py] of pts) {
      const e = document.elementFromPoint(px, py);
      if (e?.closest('.mnx') !== x) missed.push({ tag: i, at: [Math.round(px), Math.round(py)], hit: e ? e.tagName.toLowerCase() + '.' + [...e.classList].join('.') : null, desk: !!e?.closest('.desk') });
    }
  });
  return missed;
})()`;

test("four tags wrap in the strip under a finger: each whole, 6 apart, its x a 44 square over no other tag or row", async (t) => {
  for (const [width, height, phone] of [[375, 667, true], [390, 844, true], [834, 1194, false], [1440, 900, false]]) {
    const touch = width < 1440;
    const app = await openApp({ width, height, hover: !touch, signal: t.signal });
    try {
      if (touch) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
      }
      await discussionOf(app);
      for (const mode of ["ink", "paper"]) {
        await app.run(`document.querySelector('.scr')?.setAttribute('data-mode', ${J(mode)})`);
        await typed(app, "Have @Hive @Workhorse @Review @Deploy look");
        await app.until(`document.querySelectorAll('.mns .mnc').length === 4`);
        await new Promise((r) => setTimeout(r, 150));
        const m = await app.run(stripBoxes);
        const where = `${width}x${height} ${touch ? "coarse" : "mouse"} ${mode}`;
        assert.equal(m.phn, phone, where);
        const rows = assertStrip(m, touch ? 44 : 24, where);
        if (phone) assert.ok(rows >= 2, `four tags wrap on a phone, ${where}: ${J(m)}`);
        // Under a finger every x is hit at all four corners and its middle (hit-tested, not only measured); a mouse's
        // round 24px x at its middle.
        assert.deepEqual(await app.run(xHits(99, touch)), [], `each x hit at its ${touch ? "corners" : "middle"}, ${where}`);
        // What a finger finds at the first x's bottom-right corner (a mouse: its middle) takes that tag out.
        if (mode === "paper") {
          await app.run(`(() => { const r = document.querySelector('.mns .mnx').getBoundingClientRect(); document.elementFromPoint(${touch} ? r.right - 1 : (r.left + r.right) / 2, ${touch} ? r.bottom - 1 : (r.top + r.bottom) / 2).closest('.mnx').click(); return true; })()`);
          await app.until(`document.querySelectorAll('.mns .mnc').length === 3`);
        }
      }
    } finally {
      await app.close();
    }
  }
});

test("squeezed on a phone SE (a 15-line draft, the thread cut to 236px): the tag strip scrolls at its 44 floor, its x a finger's", async (t) => {
  const app = await openApp({ width: 375, height: 667, signal: t.signal });
  try {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
    await discussionOf(app);
    const lines = ["Have @Hive @Workhorse @Review @Deploy look over the launch notes"];
    for (let i = 2; i <= 15; i++) lines.push(`line ${i} of the draft`);
    await typed(app, lines.join("\n"));
    await app.until(`document.querySelectorAll('.mns .mnc').length === 4`);
    // The thread made too short for all of it (as native-sheets-keyboard-shots.mjs does at the floor): the strips over
    // the box give up height first, so the two rows of tags scroll inside a strip at its 44 floor.
    await app.run(`(() => { const th = document.querySelector('.app.r27>.th'); th.style.height = '236px'; th.style.maxHeight = '236px'; return true; })()`);
    await new Promise((r) => setTimeout(r, 250));
    const m = await app.run(stripBoxes);
    const say = J(m);
    assert.ok(m.phn, say);
    assert.ok(m.scroll[3] > 0, `squeezed: the strip scrolls its second row: ${say}`);
    assert.ok(m.strip.h >= 43.5 && m.strip.h < 50, `squeezed to its floor, a 44 row: ${say}`);
    const top = Math.min(...m.chips.map((c) => c.chip.t));
    for (const c of m.chips.filter((c) => Math.abs(c.chip.t - top) < 1)) {
      assert.ok(c.x.w >= 44 && c.x.h >= 44, `a 44 x: ${say}`);
      assert.ok(c.x.l >= m.strip.l - 0.5 && c.x.r <= m.strip.r + 0.5 && c.x.t >= m.strip.t - 0.5 && c.x.b <= m.strip.b + 0.5, `row 1's x inside the strip's box: ${say}`);
    }
    const row1 = m.chips.filter((c) => Math.abs(c.chip.t - top) < 1).length;
    const missed = await app.run(xHits(row1));
    assert.deepEqual(missed, [], `row 1's x is the finger's, never the Desk's: ${J(missed)} ${say}`);
    await app.run(`(() => { const th = document.querySelector('.app.r27>.th'); th.style.height = ''; th.style.maxHeight = ''; return true; })()`);
  } finally {
    await app.close();
  }
});

test("on a tablet with a finger the @ list's rows and a chip's x are a thumb's size", async (t) => {
  const app = await openApp({ width: 834, height: 1194, signal: t.signal });
  try {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
    await app.until(`matchMedia('(pointer: coarse)').matches`);
    await discussionOf(app);
    await typed(app, "Ask @");
    await app.until(listOpen).catch(async (e) => { throw new Error(`${e.message}: ${await app.run(state)}`); });
    await app.until(`(${groups}).join() === 'Roles,Projects'`);
    // Measured once it has opened (it rises into place, scaled a little), and by layout, not by its drawn box.
    await app.until(`!document.querySelector('[data-slot=trigger-menu-content][data-starting-style]')`);
    await new Promise((r) => setTimeout(r, 250));
    const rows = await app.run(`[...document.querySelectorAll('[data-slot=trigger-menu-content] [role=option]:not([hidden])')].map((o) => o.offsetHeight)`);
    assert.ok(rows.length > 0 && rows.every((h) => h >= 44), J(rows));
    await key(app, "Enter");
    await app.until(`document.querySelectorAll('.mns .mnc').length === 1`);
    const x = await app.run(`(() => { const b = document.querySelector('.mns .mnx'); return [b.offsetWidth, b.offsetHeight]; })()`);
    assert.ok(x[0] >= 44 && x[1] >= 44, J(x));
  } finally {
    await app.close();
  }
});

/**
 * Where the tags, the @ list and the composer's box are: the composer's host (`.cmp`, its ground and padding), its box
 * (`.comp`), the first tag, the open @ list and, on the project page, its header (`.mh`), rounded to a tenth.
 */
const lineUp = `(() => {
  const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { l: Math.round(r.left * 10) / 10, t: Math.round(r.top * 10) / 10, b: Math.round(r.bottom * 10) / 10 }; };
  const t = document.querySelector('#msg'), cmp = t.closest('.cmp'), comp = t.closest('.comp'), c = getComputedStyle(cmp);
  const dk = cmp.parentElement.matches('.main.dk');
  return { host: cmp.parentElement.className, dk, cmp: box(cmp), comp: box(comp), chip: box(cmp.querySelector(':scope > .mns .mnc')), mnp: box(document.querySelector('.mnp[data-open]')),
    mh: dk ? box(cmp.parentElement.querySelector(':scope > .mh')) : null, bg: c.backgroundColor, pad: parseFloat(c.paddingLeft), phn: !!document.querySelector('.app.phn') };
})()`;

test("the @ list and a tag line up with the composer's box on every screen it is on, the box 6 under the tags, on a desktop, an iPad either way up and a phone", async (t) => {
  const devices = [["desktop", 1440, 900, false], ["ipad-portrait", 834, 1194, true], ["ipad-landscape", 1194, 834, true], ["phone", 390, 844, true]];
  const seen = [];
  const wrong = [];
  try {
    for (const [device, width, height, finger] of devices) {
      const app = await openApp({ width, height, hover: !finger, signal: t.signal });
      try {
        if (finger) {
          await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
          await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
        }
        const project = app.world.projects[0];
        // The project page and Home's threads are not drawn on a phone: a thread and a new discussion are its composers.
        const screens = [
          ["thread", { project, screen: { kind: "thread", id: app.world.threads[0] } }, ".th>.cmp"],
          ["new discussion", { project, screen: { kind: "new" } }, ".cmp"],
          ...(width <= 600 ? [] : [["project overview", { project, screen: { kind: "none" } }, ".main.dk>.cmp"], ["home threads", { project: null, screen: { kind: "none" } }, ".cmp"]]),
        ];
        for (const mode of ["ink", "paper"]) {
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
          assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), finger, `${device}: a ${finger ? "finger" : "mouse"}`);
          for (const [where, place, host] of screens) {
            const at = `${device} ${mode} ${where}`;
            step(at);
            await app.run(`__pill.go(${J(place)})`);
            await app.until(`!!document.querySelector(${J(`${host} #msg`)})`, 15_000);
            await typed(app, "Ask @Field");
            await app.until(`${listOpen} && (${options}).includes('Field notes')`).catch(async (e) => { throw new Error(`${at}: ${e.message}: ${await app.run(state)}`); });
            await key(app, "Enter");
            await app.until(`document.querySelectorAll('.mns .mnc').length === 1`);
            // A second @ after the tag: the list open over the tag, both measured against the box.
            await app.send("Input.insertText", { text: "and @" });
            await app.until(`${listOpen} && !document.querySelector('[data-slot=trigger-menu-content][data-starting-style]')`).catch(async (e) => { throw new Error(`${at}: ${e.message}: ${await app.run(state)}`); });
            await new Promise((r) => setTimeout(r, 250));
            const m = { where: at, ...(await app.run(lineUp)) };
            seen.push(m);
            const no = (what) => wrong.push(`${at}: ${what}`);
            if (!m.chip || !m.mnp) no(`no ${m.chip ? "@ list" : "tag"}`);
            else {
              if (Math.abs(m.chip.l - m.comp.l) > 0.5) no(`the tag ${m.chip.l} off the box's edge ${m.comp.l}`);
              if (Math.abs(m.mnp.l - m.comp.l) > 0.5) no(`the @ list ${m.mnp.l} off the box's edge ${m.comp.l}`);
              const gap = m.comp.t - m.chip.b;
              if (gap < 5 || gap > 7) no(`the box ${gap} under the tag, not 6`);
            }
            if (where === "project overview") {
              if (!m.dk) no(`the composer is not the project page's (${m.host})`);
              // One box: the host has no ground or padding of its own, the box on the header's edge.
              if (m.bg !== "rgba(0, 0, 0, 0)") no(`the composer's host has a ground of its own: ${m.bg}`);
              if (m.pad !== 0) no(`the composer's host is padded ${m.pad}`);
              if (!m.mh || Math.abs(m.comp.l - m.mh.l) > 0.5) no(`the box ${m.comp.l} off the header's edge ${m.mh?.l}`);
            }
            await key(app, "Escape");
            await app.run(`document.querySelector('.mns .mnx')?.click()`);
            await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); t.value = ''; t.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' })); return true; })()`);
            await app.until(`!document.querySelector('.mns') && document.querySelector('#msg').value === ''`);
          }
        }
      } finally {
        await app.close();
      }
    }
  } finally {
    console.log(`geometry: ${J(seen)}`);
  }
  assert.deepEqual(wrong, [], J(seen));
});
