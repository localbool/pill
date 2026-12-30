// What an answer runs is read whole before it is given (itm_01MAW2SB894FAHXQ4DE2WG8S9H): a command of the record's
// (`command.sh`), a probe (`probe.sh`) and an agent's block that names no file, each past the 1,000 characters
// @pierre/diffs cuts a line at. On the ask's own screen, and on the card in the thread that asked, for a command as long
// as the record takes: its last words are drawn, no button stands for the rest, and nothing scrolls inside the block.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cmd, openApp, rows } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
/** A command as a thread gives it. */
const as = (hub, thread, name, args) => execFileSync(HUB, ["cmd", name, J(args), "--as-thread-id", thread, "--data", hub], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 });
const END = "; rm -rf /srv/harbor";
/** A command of `n` characters that ends in `END`. */
const long = (n) => {
  let said = "cd /srv/harbor";
  for (let i = 1; said.length < n; i++) said += ` && tidewatch export --station=station-${i} --output=/srv/harbor/reports/station-${i}.csv`;
  return said.slice(0, n - END.length).trimEnd().padEnd(n - END.length, "x") + END;
};
const madeId = (out, kind) => J(out).match(new RegExp(`${kind}_[0-9A-HJKMNP-TV-Z]{26}`))?.[0];

/**
 * Each block of code under `at`: its words, whether its last ones are drawn inside every box round them up to `at`, the
 * library's buttons in it, and whether it, or what it is drawn in, scrolls down inside itself.
 */
const blocks = (at) => `[...(${at})?.querySelectorAll('.rbk-code .pz-d') ?? []].map((e) => {
  const root = e.querySelector('diffs-container')?.shadowRoot, lines = [...(root?.querySelectorAll('[data-line]') ?? [])];
  if (!root?.querySelector('[data-word]')) return null;
  const texts = document.createTreeWalker(lines.at(-1), NodeFilter.SHOW_TEXT);
  let end;
  while (texts.nextNode()) if (texts.currentNode.data.trim()) end = texts.currentNode;
  const range = document.createRange();
  range.selectNodeContents(end);
  const last = [...range.getClientRects()].at(-1), boxes = [e, ...root.querySelectorAll('pre,[data-code]')];
  return {
    text: lines.map((l) => l.textContent).join('').trimEnd(),
    drawn: last.width > 0 && boxes.every((b) => { const r = b.getBoundingClientRect(); return last.bottom <= r.bottom + 1 && last.right <= r.right + 1; }),
    buttons: root.querySelectorAll('button').length,
    scrolls: boxes.filter((b) => b.scrollHeight > b.clientHeight + (b === e ? 0 : 1) || b.scrollWidth > b.clientWidth + 1).length,
  };
})`;

for (const [width, height] of [
  [1440, 900],
  [390, 844],
]) {
  test(`a long command is read to its end before it is answered, at ${width}`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      const project = app.world.projects[0];
      const thread = (title) => madeId(cmd(app.hub, "thread.create", { project, title }), "thr");
      const read = async (at, want) => {
        await app.until(`((all) => all.length === ${want.length} && all.every(Boolean))(${blocks(at)})`, 20_000);
        const got = await app.run(blocks(at));
        assert.deepEqual(got.map((b) => ({ ...b, text: `${b.text.length} … ${b.text.slice(-END.length)}` })), want.map((text) => ({ text: `${text.length} … ${END}`, drawn: true, buttons: 0, scrolls: 0 })));
        assert.deepEqual(got.map((b) => b.text), want, "every word of it");
      };

      const words = [long(1_133), long(1_400), long(2_600)];
      const asked = madeId(
        as(app.hub, thread("Tidy the harbor reports"), "ask.raise", {
          title: "Tidy the harbor",
          context: "The reports are exported first, then the folder they came from is cleared.",
          blocks: [
            { kind: "code", title: "The command", path: "command.sh", text: words[0] },
            { kind: "code", title: "The probe it runs", path: "probe.sh", text: words[1] },
            { kind: "code", title: "What it runs", text: words[2] },
          ],
          parts: [{ id: "run", kind: "choice", question: "Run this?", options: [{ id: "yes", label: "Run it", consequence: "The reports are exported, then the folder is cleared." }, { id: "no", label: "Not now", consequence: "Nothing changes." }] }],
        }),
        "ask",
      );
      assert.ok(asked, "the ask raised");
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(asked)} } })`);
      await read(`document.querySelector('.main.akv[data-ask="${asked}"]')`, words);

      // The record's own ask, for a thread's command on another machine: on its card in that thread.
      const home = rows(app.hub, "node").find((n) => n.name === "Home server" && !n.revoked);
      assert.ok(home, "a machine to run it on");
      cmd(app.hub, "node.remote_commands_configure", { node: home.id, enabled: true });
      const runner = thread("Export every station");
      const most = long(8_000);
      let said = "";
      try {
        said = as(app.hub, runner, "job.start", { thread: runner, command: most, node: home.id });
      } catch (e) {
        // Refused until the member answers.
        said = `${e.stdout ?? ""}${e.stderr ?? ""}`;
      }
      assert.ok(rows(app.hub, "ask").some((a) => String(a.gate ?? "").startsWith("job.remote:") && J(a).includes(runner)), `asked of the member: ${said.slice(0, 300)}`);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(runner)} } })`);
      await read(`document.querySelector('article.ask')`, [most]);
    } finally {
      await app.close();
    }
  });
}
