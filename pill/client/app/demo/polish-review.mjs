// The sample workspace for looking at the second wave of motion (N9e) in the real app: a small project whose Inbox can be
// cleared (four asks, each answered in its own way), a poster in two revisions and a brief in two, in one thread, and a
// thread that is at work. Made up, all of it.
//
//   node demo/run.mjs --port 8790 --dir /tmp/n9e                 (in one shell; wait for "app: http…")
//   CHROME=… node demo/polish-review.mjs --dir /tmp/n9e          (in another: seeds it)
//
// --asks: raises the four asks again (a cleared Inbox filled for the next look), and nothing else.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cmd, hubRead, registerKept, rows, uploadKept } from "../test/deliverables-seed.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const hub = join(resolve(arg("dir", "/tmp/n9e")), "hub");
export const PROJECT = "Northwind";
export const FILES_THREAD = "Spring launch poster";
const made = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;
const find = (kind, title) => rows(hub, kind).find((r) => (r.title ?? r.name) === title)?.id ?? null;

const project = find("project", PROJECT) ?? made(cmd(hub, "project.create", { name: PROJECT }));
const thread = (title, text) => {
  const had = find("thread", title);
  if (had) return had;
  const id = made(cmd(hub, "thread.create", { project, title, harness: "claude-code" }));
  if (text) cmd(hub, "thread.send", { thread: id, text });
  return id;
};
const poster = thread(FILES_THREAD, "Set the spring launch poster in our own type. One idea, printed large.");
const plan = thread("Launch plan", "Plan the spring launch: date, order of announcements, who signs what.");

const ASKS = [
  [poster, { title: "Print the poster on uncoated stock?", parts: [{ kind: "approve", action: "Send the poster to print", does: "Prints 400 copies at A2 on 120 gsm uncoated paper, ready on Thursday", where: "Harbour Press, order 2214", undo: "Free to cancel until 17:00 today" }] }],
  [plan, { title: "Which day do we announce?", context: "Both days are clear for the team and for the two partners who announce with us.", parts: [{ kind: "choice", question: "Which day do we announce?", options: [{ id: "tue", label: "Tuesday 9 March", consequence: "Press has a full week with it" }, { id: "thu", label: "Thursday 11 March", consequence: "Two more days to test the store" }], recommended: "tue" }] }],
  [plan, { title: "Invite the early list first?", parts: [{ kind: "approve", action: "Send the early invitations", does: "Emails 1,240 people on the early list a day before everyone else", where: "Northwind newsletter", undo: "The send can be stopped for 10 minutes" }] }],
  [plan, { title: "What should the first line say?", parts: [{ kind: "choice", question: "What should the first line say?", options: [{ id: "a", label: "Carried by the wind", consequence: "The poster's own words" }, { id: "b", label: "Spring, delivered", consequence: "Says what it is at once" }], recommended: "a" }] }],
];
const openNow = new Set(rows(hub, "ask").filter((a) => a.state === "open").map((a) => a.title));
for (const [t, spec] of [...ASKS].reverse()) if (!openNow.has(spec.title)) cmd(hub, "ask.raise", { thread: t, ...spec });

if (!process.argv.includes("--asks")) {
  // The poster, drawn by the browser: three sails of flat colour over a low sun, and the second print of it at night.
  const sheet = ({ ground, ink, sun, a, b, c }) => `<!doctype html><meta charset="utf-8"><style>*{margin:0}body{width:1600px;height:2000px;background:${ground};font-family:Inter,"Helvetica Neue",Arial,sans-serif;color:${ink};overflow:hidden}svg{position:absolute;inset:0}p{position:absolute}</style>
<svg viewBox="0 0 1600 2000"><circle cx="1130" cy="640" r="250" fill="${sun}"/><path d="M160 1440C420 1300 640 900 700 250C980 620 1080 1080 1000 1440Z" fill="${a}"/><path d="M620 1440C860 1330 1090 1010 1180 520C1420 860 1470 1180 1400 1440Z" fill="${b}"/><path d="M160 1440C360 1400 560 1250 660 960C760 1140 800 1300 780 1440Z" fill="${c}"/><rect x="160" y="1470" width="1280" height="6" fill="${ink}"/></svg>
<p style="left:154px;top:1530px;font-size:150px;line-height:146px;font-weight:600;letter-spacing:-7px">Carried by<br>the wind</p><p style="right:160px;top:1552px;font-size:34px;line-height:46px;font-weight:500;text-align:right">Northwind<br>Spring 2027</p>`;
  const dir = mkdtempSync(join(tmpdir(), "n9e-poster-"));
  const png = (name, palette) => {
    writeFileSync(join(dir, `${name}.html`), sheet(palette));
    execFileSync(process.env.CHROME, ["--headless", "--no-sandbox", "--hide-scrollbars", "--window-size=1600,2000", `--screenshot=${join(dir, `${name}.png`)}`, `file://${join(dir, `${name}.html`)}`], { stdio: "ignore", timeout: 60_000 });
    return readFileSync(join(dir, `${name}.png`));
  };
  const headOf = (deliverable) => {
    const d = hubRead(hub, "deliverables.get", { deliverable });
    return d.head?.id ?? d.deliverable?.head_revision;
  };
  const commit = (deliverable, name, mime, bytes, summary, t) => {
    const attachment = uploadKept(hub, name, mime, bytes);
    cmd(hub, "deliverable.commit_revision", { deliverable, content_ref: { kind: "attachment", attachment }, sha256: createHash("sha256").update(bytes).digest("hex"), byte_size: bytes.length, summary, expect_head: headOf(deliverable) }, t);
  };
  const night = png("night", { ground: "#16202B", ink: "#EDE8DC", sun: "#E9C46A", a: "#3F6C74", b: "#C8553D", c: "#EDE8DC" });
  const day = png("day", { ground: "#EFEAE0", ink: "#1B2A33", sun: "#E3B04B", a: "#2F6470", b: "#C4513A", c: "#1B2A33" });
  const pic = registerKept(hub, { project, thread: poster, name: "Northwind poster.png", mime: "image/png", bytes: night });
  commit(pic, "Northwind poster.png", "image/png", day, "By day, on paper white", poster);
  const brief = (day, line) => `# Spring launch\n\n${line}\n\n## The day\n\n${day}, 09:00 in Lisbon. The store opens as the poster goes up in the first four cities.\n\n## In order\n\n1. The early list, the evening before\n2. The poster, the site and the store together\n3. The two partners, an hour later\n\n## Who signs what\n\n| Piece | Who | By |\n|---|---|---|\n| Poster | Ines | Thursday |\n| Site | Tomas | Friday |\n| Store | Maya | Monday |\n`;
  const doc = registerKept(hub, { project, thread: poster, name: "Launch brief.md", mime: "text/markdown", bytes: Buffer.from(brief("Thursday 11 March", "One poster, one line, one day.")) });
  commit(doc, "Launch brief.md", "text/markdown", Buffer.from(brief("Tuesday 9 March", "One poster, one line, one day. Everything else follows from those.")), "Moved to Tuesday", poster);
}
console.log(JSON.stringify({ project, poster, plan, asks: rows(hub, "ask").filter((a) => a.state === "open" && a.project === project).length }));
