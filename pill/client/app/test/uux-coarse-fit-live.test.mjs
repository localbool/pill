// Settings under a finger, measured in a headless Chrome (itm_01M9VXB5VK9KKNC2EHD39WDHQS; the measures are
// `uux-coarse-fit.mjs`'s FIT). On Models, Naming threads and Pair a device, at desktop (1440, a mouse), a touch laptop
// (1440, a mouse first and a finger too), tablet (834, a finger) and phone (390, a finger), in Dark and Light:
// - a section's head action (Add provider) stands inside its head: never past the hairline under it, and on its words'
//   centre, wherever it sits at the head's end (the phone puts it under the rows instead);
// - a model chip (Choose a model, Auto (…), Add fallback) is a 44px box to a finger, and a press anywhere in that box
//   lands on it: the pill it paints may be smaller, its transparent border is what reaches the 44. Every chip and head
//   action is scrolled to the middle of its column first, so each is pressed (at every size, a mouse's too) where it
//   can be reached, clear of the phone's dock, and none is skipped for opening below the fold;
// - the pairing link wraps in its column at every width, never scrolling sideways, and nothing makes the page wider
//   than the window;
// - the pairing link's bare block has its Copy (#17330, #17345, #17374), named "Copy pairing link": wholly inside its
//   block and its column, a --u-tap square (44 to a finger, 32 to a mouse) on the link's first line, pressed where it
//   is drawn, and pressing it puts the link on the clipboard and answers in the button;
// - the code to scan has an edge in Paper (a --u-line ring, its paper the page's own ground), and in Ink none is needed
//   (paper on ink).

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { FIT, HYBRID_FLAGS, ROUTES, at } from "./uux-coarse-fit.mjs";

const VIEWS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "touch laptop", width: 1440, height: 900, hybrid: true },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];

for (const view of VIEWS) {
  test(`${view.name} ${view.width}x${view.height}: head actions inside their heads, model chips 44 to a finger, the pairing link wraps`, async (t) => {
    const app = await openApp({ width: view.width, height: view.height, ...(view.hybrid ? { chrome: HYBRID_FLAGS } : { hover: !view.finger }), signal: t.signal });
    try {
      const bad = [];
      const seen = { heads: 0, chips: 0, codes: 0, copies: 0, qrs: 0, pressed: 0, read: 0 };
      for (const mode of ["ink", "paper"]) {
        for (const r of ROUTES) {
          await at(app, { ...view, mode, hash: r.hash, ready: r.ready });
          const m = await app.run(FIT);
          const where = `${r.hash} [${view.name} ${mode}]`;
          assert.equal(m.coarse, !!view.finger, `${where}: the primary pointer took`);
          assert.equal(m.fine, !view.finger, `${where}: the mouse took`);
          assert.equal(m.hover, !view.finger, `${where}: the mouse hovers`);
          assert.equal(m.anyCoarse, !!(view.finger || view.hybrid), `${where}: a finger is there too (or not)`);
          if (m.overflow > 0) bad.push(`${where}: the page is ${m.overflow}px wider than the window`);
          // Only each element's own pane scrolls while measuring: never the document or the app's frame.
          if (m.frame.doc !== 0 || m.frame.app !== 0) bad.push(`${where}: measuring scrolled the frame (document ${m.frame.doc}px, .scr.app ${m.frame.app}px)`);
          for (const h of m.heads) {
            for (const a of h.acts) {
              seen.heads++;
              if (!a.hit) bad.push(`${where}: a press on "${a.words}"'s centre misses it`);
              if (h.static) continue;
              if (a.below > 0) bad.push(`${where}: "${a.words}" (${a.h}px) hangs ${a.below}px under ${h.title}'s hairline (head ${h.head.h}px)`);
              if (a.above > 0) bad.push(`${where}: "${a.words}" rises ${a.above}px over ${h.title}'s head`);
              if (Math.abs(a.off) > 1) bad.push(`${where}: "${a.words}" sits ${a.off}px off ${h.title}'s centre`);
            }
          }
          for (const c of m.chips) {
            seen.chips++;
            // Scrolled to its column's middle, the whole box is where a press reaches (between the column's top and
            // the dock), and a press one px in from its top and bottom edges lands on the chip: every chip, none skipped.
            if (!c.inView) bad.push(`${where}: chip "${c.words}" (${c.top}..${c.bottom}) is not wholly in reach (${c.port.top}..${c.port.bottom}) once scrolled to`);
            if (!c.hitTop) bad.push(`${where}: chip "${c.words}": a press at its box's top edge misses it`);
            if (!c.hitBottom) bad.push(`${where}: chip "${c.words}": a press at its box's bottom edge misses it`);
            if (view.finger && c.h < 44) bad.push(`${where}: chip "${c.words}" is a ${c.h}px box to a finger (paints ${c.painted}px)`);
          }
          // Only the pairing link (FIT's codes): a Tailscale command's block may scroll sideways.
          for (const c of m.codes) {
            seen.codes++;
            if (c.scroll > 0) bad.push(`${where}: the code "${c.words}" scrolls ${c.scroll}px sideways (${c.wraps})`);
          }
          // A bare block's Copy: named, a --u-tap square, inside its block and its column, on its first line, pressed where drawn.
          const tap = view.finger ? 44 : 32;
          for (const c of m.copies) {
            seen.copies++;
            if (!c.name || !/^Copy /.test(c.name)) bad.push(`${where}: a bare block's Copy has no name ("${c.name}")`);
            if (c.w !== tap || c.h !== tap) bad.push(`${where}: "${c.name}" is ${c.w}x${c.h}, not ${tap}x${tap}`);
            if (c.past > 0) bad.push(`${where}: "${c.name}" or its block reaches ${c.past}px past its block or column`);
            if (!c.hit) bad.push(`${where}: a press on "${c.name}"'s centre misses it`);
            if (c.off !== null && Math.abs(c.off) > 2) bad.push(`${where}: "${c.name}" sits ${c.off}px off its first line's centre`);
            if (c.wrap && c.scroll > 0) bad.push(`${where}: "${c.name}"'s link scrolls ${c.scroll}px sideways beside it`);
          }
          if (r.name === "devices-pair") {
            if (!m.copies.some((c) => c.name === "Copy pairing link")) bad.push(`${where}: no "Copy pairing link" on the pairing link`);
            for (const q of m.qrs) {
              seen.qrs++;
              if (q.w !== 168 || q.h !== 168 || q.padding !== "12px") bad.push(`${where}: the code to scan is ${q.w}x${q.h} with ${q.padding} quiet zone`);
              if (q.border !== "0px") bad.push(`${where}: the code to scan has a ${q.border} border in its quiet zone`);
              if (mode === "paper") {
                if (q.paper !== q.ground) bad.push(`${where}: expected Paper's code (${q.paper}) on its own ground (${q.ground})`);
                if (!/rgb\(214, 214, 208\) 0px 0px 0px 1px/.test(q.ring)) bad.push(`${where}: the code to scan has no hairline ring on Paper's ground ("${q.ring}", --u-line ${q.line})`);
              } else {
                if (q.paper === q.ground) bad.push(`${where}: the code to scan (${q.paper}) melts into Ink's ground`);
                if (q.ring !== "none") bad.push(`${where}: Ink's code to scan has a ring ("${q.ring}")`);
              }
            }
            // Pressing it: the link on the clipboard, a check in the button, no toast.
            await app.cdp("Browser.grantPermissions", { origin: `http://127.0.0.1:${app.port}`, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] }).catch(() => {});
            await app.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
            const link = await app.run(`document.querySelector('.u-set-link .u-code').textContent.trim()`);
            await app.run(`(document.querySelector('.u-set-link .u-code[data-copy] > .u-copy').click(), true)`);
            const answer = await app.until(`(() => { const b = document.querySelector('.u-set-link .u-code[data-copy] > .u-copy'); const t = document.querySelector('.u-toasts')?.textContent ?? ''; return b?.hasAttribute('data-done') ? 'done' : t.includes('Copying did not work') ? 'failed' : null; })()`, 5_000).catch(() => "none");
            if (answer !== "done") bad.push(`${where}: pressing "Copy pairing link" answered "${answer}"`);
            else {
              seen.pressed++;
              // Chrome is granted clipboard read above, so the clipboard is always read: null is a failure, never a skip.
              const on = await app.run(`navigator.clipboard.readText().catch(() => null)`);
              if (on === null) bad.push(`${where}: the clipboard could not be read after "Copy pairing link"`);
              else if (on !== link) bad.push(`${where}: the clipboard holds "${String(on).slice(0, 48)}", not the link`);
              else seen.read++;
              if (await app.run(`/(^|\\s)Copied(\\s|$)/.test(document.querySelector('.u-toasts')?.textContent ?? '')`)) bad.push(`${where}: Copy answered with a toast`);
            }
          }
        }
      }
      assert.ok(seen.heads > 0, "a head action measured (Providers' Add provider)");
      assert.ok(seen.chips >= 6, `the model chips measured (${seen.chips})`);
      assert.ok(seen.codes >= 2, `the pairing link measured (${seen.codes})`);
      assert.ok(seen.copies >= 2, `the pairing link's Copy measured in both modes (${seen.copies})`);
      assert.ok(seen.qrs >= 2, `the code to scan measured in both modes (${seen.qrs})`);
      assert.ok(seen.pressed >= 2, `Copy pairing link pressed in both modes (${seen.pressed})`);
      assert.ok(seen.read >= 2, `the clipboard read back as the link in both modes (${seen.read})`);
      assert.deepEqual(bad, [], bad.join("\n"));
    } finally {
      await app.close();
    }
  });
}
