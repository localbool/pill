// What ask-options-split.test.mjs (headless Chrome) and ask-options-webkit.mjs (Playwright's WebKit) share
// (itm_01MAADSR3VMQVW4WFWB29MN8QV): the hub's rows and commands, the ask raised, and the probes run in the page that
// measure an ask's options and the reading page's foot. Each probe is an expression string, run as the page's own.

import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const HUB = resolve(HERE, "../../../target/release/pill-hub");
const J = JSON.stringify;

export const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
export const cmd = (hub, name, args, thread) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), ...(thread ? ["--as-thread-id", thread] : []), "--data", hub], { stdio: ["ignore", "pipe", "pipe"] }).toString());
  } catch (e) {
    return { ok: false, said: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
};

export const card = (title) => `document.querySelector(${J(`.th article.ask[aria-label="${title}"]`)})`;
export const click = (scope, sel, text) => `(() => { const all = [...${scope}.querySelectorAll(${J(sel)})]; const b = all.find((b) => b.textContent.trim() === ${J(text)}); if (!b) throw new Error('no ' + ${J(text)} + ' in ' + ${J(sel)} + ': ' + JSON.stringify(all.map((x) => x.textContent.trim().slice(0, 40)))); b.click(); return true; })()`;
export const settle = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`;

// Long enough to wrap to three lines and more on the phone and in a narrowed thread: the case that spilled.
export const CHOICES = [
  { id: "hall", label: "The old hall downtown, with the terrace", consequence: "Holds 180 seated and 240 standing; the deposit is refundable until the 30th, and the caterer we used last spring already knows the kitchen and the loading bay." },
  { id: "loft", label: "The loft by the river", consequence: "Cheaper by a third, but it seats 90 and the lift is out until January, so every crate goes up four flights by hand." },
  { id: "wait", label: "Wait a week", consequence: "Both dates may go to another booking." },
];

/**
 * Every option of each `.aop` in `scope`: what its row holds (the mark, the words' box and their lines) inside the row,
 * the question above the first row, each row above the next, the last above the buttons. Faults said in words.
 */
export const OPTIONS = (scope) => `(() => {
  const s = ${scope}; const out = { faults: [], rows: 0, widths: [], sets: 0, questions: 0 };
  if (!s) { out.faults.push('no scope'); return out; }
  const b = (e) => e.getBoundingClientRect();
  const shown = (e) => !!e && e.getClientRects().length > 0 && b(e).height > 0;
  const say = (m) => out.faults.push(m);
  const within = (what, c, r, label) => { if (c.top < r.top - 0.5 || c.bottom > r.bottom + 0.5) say(label + ': ' + what + ' ' + c.top.toFixed(1) + '..' + c.bottom.toFixed(1) + ' outside its row ' + r.top.toFixed(1) + '..' + r.bottom.toFixed(1)); };
  for (const fs of s.querySelectorAll('fieldset.aop')) {
    if (!shown(fs)) continue;
    const display = getComputedStyle(fs).display;
    if (display !== 'block') say('the fieldset is display:' + display);
    const opts = [...fs.querySelectorAll('.aop-o')].filter(shown);
    out.rows += opts.length;
    out.widths.push(Math.round(b(fs).width));
    opts.forEach((o, i) => {
      const r = b(o); const label = (o.querySelector('.aop-l>b')?.textContent ?? '?').slice(0, 24);
      const m = o.querySelector('.aop-m'), t = o.querySelector('.aop-t');
      if (m) within('its mark', b(m), r, label);
      if (t) {
        within('its words box', b(t), r, label);
        const rg = document.createRange(); rg.selectNodeContents(t);
        const lines = [...rg.getClientRects()].filter((x) => x.width > 0 && x.height > 0);
        if (lines.length) within('its words', { top: Math.min(...lines.map((x) => x.top)), bottom: Math.max(...lines.map((x) => x.bottom)) }, r, label);
      }
      const next = opts[i + 1];
      if (next && r.bottom > b(next).top + 0.5) say(label + ': its row runs ' + (r.bottom - b(next).top).toFixed(1) + 'px over the next option');
    });
    // The question above: the part's element before the fieldset, if any is shown.
    let q = fs.previousElementSibling; while (q && !shown(q)) q = q.previousElementSibling;
    out.sets += 1;
    if (q) out.questions += 1;
    if (q && opts[0] && b(q).bottom > b(opts[0]).top + 0.5) say('the question runs ' + (b(q).bottom - b(opts[0]).top).toFixed(1) + 'px over the first option');
    // The buttons under: the first shown .acts after the fieldset in its part.
    let a = fs.nextElementSibling; while (a && !(a.classList.contains('acts') && shown(a))) a = a.nextElementSibling;
    const last = opts.at(-1);
    if (a && last && b(last).bottom > b(a).top + 0.5) say('the last option runs ' + (b(last).bottom - b(a).top).toFixed(1) + 'px over the buttons');
  }
  return out;
})()`;

/** The thread held to 480px (`on`), as what opens beside it narrows it, or let go to its own width. */
export const NARROWED = (on) => `(() => {
  document.getElementById('narrowed')?.remove();
  if (!${on}) return true;
  const s = document.createElement('style');
  s.id = 'narrowed';
  s.textContent = '.bd .app.r27>.th.th{max-width:480px}';
  document.head.append(s);
  return true;
})()`;

/** The ask every cell raises: a choice with long options (one recommended) and an approval, so Read it all is offered. */
export const askParts = () => [
  { id: "where", kind: "choice", question: "Which venue do we book for the launch evening?", options: CHOICES, recommended: "hall" },
  { id: "go", kind: "approve", action: "Pay the deposit", does: "Pays the venue's deposit on the company card.", where: "The venue's invoice", undo: "Refundable until the 30th." },
];
export const CONTEXT = "The venue wrote back this morning and needs our answers before Friday, or both dates go to another booking.";

