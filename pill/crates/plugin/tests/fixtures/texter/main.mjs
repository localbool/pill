// A texting channel for tests only: each send is written, in order, to its
// folder's sent.jsonl; a text that says "fail" is refused, as a provider
// that is down refuses, and one that says "degrade" makes it say it is
// degraded. With `slow_typing_ms`, typing answers only after that long.
import { createInterface } from "node:readline";
import { appendFileSync, writeFileSync } from "node:fs";

let config = null;
// Health asks so far, those in flight, and the most ever in flight at once
// (kept in its folder's health-most). With the setting `slow_health_ms`,
// every ask after the first takes that long.
let asks = 0, asking = 0, most = 0;
const write = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const handlers = {
  configure: async (params) => ((config = params), {}),
  health: async () => {
    asks += 1;
    asking += 1;
    most = Math.max(most, asking);
    writeFileSync(`${config.data_dir}/health-most`, String(most));
    const slow = config.settings?.slow_health_ms;
    if (slow && asks > 1) await new Promise((done) => setTimeout(done, slow));
    asking -= 1;
    return { state: "ok" };
  },
  send: async ({ to, parts }) => {
    if (parts.some((part) => part.text === "fail")) throw new Error("the provider would not take it");
    // Told to, it says by itself that it is degraded.
    if (parts.some((part) => part.text === "degrade")) write({ jsonrpc: "2.0", method: "health_changed", params: { state: "degraded", reason: "told to" } });
    for (const part of parts) appendFileSync(`${config.data_dir}/sent.jsonl`, JSON.stringify({ to: to.address, kind: part.kind, text: part.text ?? null }) + "\n");
    // With the setting `slow_typing_ms`, typing is written at once and
    // answered only that long after, as a provider that stalls.
    const slowTyping = config.settings?.slow_typing_ms;
    if (slowTyping && parts.some((part) => part.kind === "typing")) await new Promise((done) => setTimeout(done, slowTyping));
    return { id: `sent-${Date.now()}` };
  },
  resolve: async () => ({ reachable: true }),
  stop: async () => (setImmediate(() => process.exit(0)), {}),
};
createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const handler = handlers[message.method];
  if (!handler) return write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not supported" } });
  try {
    write({ jsonrpc: "2.0", id: message.id, result: await handler(message.params ?? {}) });
  } catch (err) {
    write({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: String(err.message ?? err) } });
  }
}).on("close", () => process.exit(0));
