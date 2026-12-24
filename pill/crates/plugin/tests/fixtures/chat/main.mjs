// A spec 2 bot channel for tests only: self_only, 1:1, with buttons, edit
// and delete. Each send, edit and delete is written to its folder's
// calls.jsonl; an edit to the words "fail" and a delete of the id "fail"
// are refused. pair_start shows what the test wrote to its folder's
// pairing.json (else a link with a code beside it); pair_finish answers
// what the test wrote to its folder's paired.json ({paired: true} when
// there is none).
import { createInterface } from "node:readline";
import { appendFileSync, readFileSync } from "node:fs";

let config = null;
let sent = 0;
const write = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const log = (method, params) => appendFileSync(`${config.data_dir}/calls.jsonl`, JSON.stringify({ method, params }) + "\n");
const written = (name, otherwise) => {
  try {
    return JSON.parse(readFileSync(`${config.data_dir}/${name}`, "utf8"));
  } catch {
    return otherwise;
  }
};
const refuse = (words) => {
  throw new Error(words);
};
const handlers = {
  configure: async (params) => ((config = params), {}),
  health: async () => ({ state: "ok" }),
  resolve: async () => ({ reachable: true }),
  send: async (params) => (log("send", params), { id: `m-${++sent}`, state: "accepted" }),
  edit: async (params) => (params.text === "fail" ? refuse("the provider would not edit it") : (log("edit", params), {})),
  delete: async (params) => (params.id === "fail" ? refuse("the provider would not delete it") : (log("delete", params), {})),
  pair_start: async () => written("pairing.json", { show: { kind: "link", value: "https://bot.invalid/start?token=t-1", code: "/start t-1" } }),
  pair_finish: async () => written("paired.json", { paired: true }),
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
