// A spec 2 channel for tests only. A webhook body {"emit": [{method, params}]}
// is sent back as those notifications, so a test says exactly what comes
// in. Each send's params are written to its folder's sent.jsonl.
// fetch_media writes `bytes:<n>` as n bytes of "x", `png` as a PNG, `huge:<tag>`
// as a PNG past the most pixels, or `svg` as an SVG with a script in it (said
// to be a PNG), and logs each call to fetched.jsonl.
// backfill answers what the setting `backfill` holds.
// set_profile_photo logs each call (and the bytes it was given, in hex) to
// photos.jsonl; an assistant named `Skip` is skipped and `Fail` fails.
import { createInterface } from "node:readline";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

let config = null;
const write = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000020000000308060000009a9c18", "hex");
const handlers = {
  configure: async (params) => ((config = params), {}),
  health: async () => ({ state: "ok" }),
  resolve: async () => ({ reachable: true }),
  send: async (params) => {
    appendFileSync(`${config.data_dir}/sent.jsonl`, JSON.stringify(params) + "\n");
    return { id: `out-${params.idempotency_key ?? Date.now()}`, state: params.parts.some((p) => p.text === "unsure") ? "uncertain" : "accepted" };
  },
  fetch_media: async ({ media_ref, dest, max_bytes }) => {
    appendFileSync(`${config.data_dir}/fetched.jsonl`, JSON.stringify({ media_ref, dest, max_bytes }) + "\n");
    if (media_ref === "png") {
      writeFileSync(dest, PNG);
      return { size: PNG.length, mime: "image/png" };
    }
    if (media_ref.startsWith("huge:")) {
      // A PNG said to be 20000×20000, past the most pixels, made its own by
      // what follows `huge:`.
      const huge = Buffer.concat([PNG.subarray(0, 16), Buffer.from("00004e2000004e20", "hex"), PNG.subarray(24), Buffer.from(media_ref)]);
      writeFileSync(dest, huge);
      return { size: huge.length, mime: "image/png" };
    }
    if (media_ref === "svg") {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
      writeFileSync(dest, svg);
      return { size: svg.length, mime: "image/png" };
    }
    const n = Number(media_ref.split(":")[1] ?? 0);
    // A plugin that ignores the cap: the host still refuses what it wrote.
    writeFileSync(dest, "x".repeat(n));
    return { size: Math.min(n, max_bytes), mime: "text/plain" };
  },
  set_profile_photo: async (params) => {
    const bytes = params.path ? readFileSync(params.path).toString("hex") : null;
    appendFileSync(`${config.data_dir}/photos.jsonl`, JSON.stringify({ ...params, bytes }) + "\n");
    if (params.assistant_name === "Skip") return { applied: false, skipped_reason: "a shared line\u0007 can't" };
    if (params.assistant_name === "Fail") throw new Error("the provider is down");
    return { applied: true, skipped_reason: "ignored when applied" };
  },
  backfill: async ({ since }) => ({ received: (config.settings?.backfill ?? []).filter((one) => one.at >= since) }),
  webhook: async ({ headers, body }) => {
    appendFileSync(`${config.data_dir}/hooks.jsonl`, JSON.stringify({ headers }) + "\n");
    const posted = JSON.parse(Buffer.from(body, "base64").toString("utf8"));
    for (const note of posted.emit ?? []) write({ jsonrpc: "2.0", method: note.method, params: note.params });
    return { status: 200 };
  },
  stop: async () => (setImmediate(() => process.exit(0)), {}),
};
createInterface({ input: process.stdin }).on("line", async (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.id === undefined) return;
  const handler = handlers[message.method];
  if (!handler) return write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `no ${message.method}` } });
  try {
    write({ jsonrpc: "2.0", id: message.id, result: await handler(message.params ?? {}) });
  } catch (error) {
    write({ jsonrpc: "2.0", id: message.id, error: { code: 1004, message: String(error.message ?? error) } });
  }
});
