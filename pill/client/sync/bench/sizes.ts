// What a first catch-up is made of: for the workspace of the measurements,
// the bytes of each kind of row as JSON and as the feed would deflate it
// (frames of about 256 KiB, each deflated alone), and the same for thread
// rows cut to what a list draws (`SLIM_THREAD`).
//
//   node dist/bench/sizes.js

import { deflateRawSync } from "node:zlib";

import { cut } from "../src/frames.js";
import type { Row } from "../src/frames.js";
import { StandIn } from "../test/hub.js";

/** Bytes on the line of `rows` sent as catch-up frames of about 256 KiB. */
function onLine(rows: Array<{ kind: string; row: Row }>): { json: number; wire: number; frames: number } {
  let json = 0;
  let wire = 0;
  let frames = 0;
  let chunk: string[] = [];
  let size = 0;
  const flush = () => {
    if (!chunk.length) return;
    const text = `{"t":"rows","changes":[${chunk.join(",")}]}`;
    json += text.length;
    wire += deflateRawSync(Buffer.from(text)).length + 2;
    frames++;
    chunk = [];
    size = 0;
  };
  for (const r of rows) {
    const one = JSON.stringify({ change: "put", row: r });
    if (size + one.length > 256 * 1024) flush();
    chunk.push(one);
    size += one.length + 1;
  }
  flush();
  return { json, wire, frames };
}

async function main() {
  const hub = await StandIn.start([]);
  try {
    const world = await hub.ask("world", { threads: 10_000, items: 5_000, outcomes: 200, asks: 500 });
    const copy = await hub.ask("copy");
    const byKind = new Map<string, Array<{ kind: string; row: Row }>>();
    for (const c of ["core", "open", "threads"]) {
      for (const r of copy.rows[c] as Array<{ kind: string; row: Row }>) {
        if (!byKind.has(r.kind)) byKind.set(r.kind, []);
        byKind.get(r.kind)!.push(r);
      }
    }
    const out: Record<string, unknown> = {};
    for (const [kind, rows] of [...byKind].sort((a, b) => b[1].length - a[1].length)) out[kind] = { rows: rows.length, ...onLine(rows) };
    const threads = byKind.get("thread") ?? [];
    const slim = threads.map(({ kind, row }) => ({ kind, row: cut(row) }));
    out["thread (slim)"] = { rows: slim.length, ...onLine(slim) };
    const project = world.projects[0] as string;
    out["thread (slim, one project)"] = { ...onLine(slim.filter((r) => r.row.project === project)) };
    const core = [...byKind].filter(([k]) => !["item", "thing", "item_thing", "ask", "wake", "notice", "thread", "seen"].includes(k)).flatMap(([, r]) => r);
    out["core"] = { rows: core.length, ...onLine(core) };
    out["example thread row"] = threads[100]?.row;
    console.log(JSON.stringify(out, null, 1));
  } finally {
    await hub.stop();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
