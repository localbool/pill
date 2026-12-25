// Everything the hub tells a paired device as it happens, a frame of JSON a line, until stopped. With `input`, each
// line of it is a frame sent back on the same line, so what lives as long as a line does (a terminal, a thread on
// screen, a board) works here as it does in the app.

import type { Client } from "./client.js";
import type { Frame, Obj } from "./codec.js";
import { NotPaired, Unreached, wordsOf } from "./errors.js";
import { Line } from "./line.js";
import { linesOf } from "./lines.js";
import { jsonOf } from "./mcp.js";

export interface WatchOptions {
  project?: string;
  thread?: string;
  /** Only frames of these kinds. */
  only?: string[];
  input?: NodeJS.ReadableStream;
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function watch(client: Client, opts: WatchOptions, say: (line: string) => void): Promise<never> {
  const paired = client.store.paired();
  // Where the record is now, so only what changes from here on is told.
  let rev = Number((await client.open()).welcome.rev) || 0;
  client.close();
  const now: { line: Line | null } = { line: null };
  if (opts.input) {
    void (async () => {
      for await (const text of linesOf(opts.input!)) {
        if (!text.trim()) continue;
        try {
          if (!now.line || now.line.closed) throw new Error("the line is down");
          now.line.send(JSON.parse(text) as Obj);
        } catch (e) {
          say(jsonOf({ t: "not_sent", reason: wordsOf(e), frame: text }));
        }
      }
    })();
  }
  const onFrame = (frame: Frame) => {
    if (frame.t === "rows" && typeof frame.to === "number") rev = Math.max(rev, frame.to);
    if (frame.t === "caught_up" && typeof frame.rev === "number") rev = Math.max(rev, frame.rev);
    if (!opts.only || opts.only.includes(frame.t)) say(jsonOf(frame));
  };
  for (let wait = 1_000; ; wait = Math.min(wait * 2, 30_000)) {
    try {
      const line = await Line.open({ connection: paired.connection, hubKey: paired.hub_key, token: paired.token, have: rev, live: true, ...(opts.project ? { project: opts.project } : {}), onFrame });
      now.line = line;
      wait = 1_000;
      if (opts.thread) line.send({ t: "open", thread: opts.thread, have: 0 });
      if (opts.project) line.send({ t: "board", project: opts.project });
      throw await new Promise<Error>((ended) => line.onEnd(ended));
    } catch (e) {
      if (e instanceof NotPaired) client.gone(e, paired.token);
      if (!(e instanceof Unreached) || !e.again) throw e;
      say(jsonOf({ t: "line_down", reason: e.message, again_in_ms: wait }));
      await pause(wait);
    }
  }
}
