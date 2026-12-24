// A speaker in a room, for tests only: it speaks to the member alone, in
// one of two voices. What it said is written to its folder's spoken.jsonl.
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";

const voices = [
  { id: "warm", name: "Warm", language: "en" },
  { id: "bright", name: "Bright", language: "en" },
];
let config = null;
const write = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const fail = (code, message) => Object.assign(new Error(message), { code });

const handlers = {
  configure: async (params) => ((config = params), {}),
  health: async () => ({ state: "ok" }),
  list_voices: async () => ({ voices }),
  send: async ({ to, parts, voice }) => {
    if (voice && !voices.some((known) => known.id === voice)) throw fail(-32602, `no voice ${voice}`);
    for (const part of parts) {
      if (part.kind !== "speech") throw fail(-32601, `a speaker does not send ${part.kind}`);
      appendFileSync(`${config.data_dir}/spoken.jsonl`, JSON.stringify({ room: to.address, voice: voice ?? voices[0].id, text: part.text }) + "\n");
    }
    return { id: `said-${Date.now()}` };
  },
  resolve: async ({ address }) => ({ reachable: address.address === config.own_address?.address }),
  stop: async () => (setImmediate(() => process.exit(0)), {}),
};

createInterface({ input: process.stdin }).on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const handler = handlers[message.method];
  if (!handler) return write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not supported" } });
  try {
    write({ jsonrpc: "2.0", id: message.id, result: await handler(message.params ?? {}) });
  } catch (error) {
    write({ jsonrpc: "2.0", id: message.id, error: { code: error.code ?? 1004, message: error.message } });
  }
}).on("close", () => process.exit(0));
