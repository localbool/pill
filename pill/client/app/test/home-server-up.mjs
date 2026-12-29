// The demo's Home server, which came and went as it started (demo/run.mjs), back on the line: Health then has no fault to
// say first, on the real hub. Paused, so no turn waiting for a place is handed to it. It stays until the returned `stop`.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cmd } from "./deliverables-seed.mjs";

const NODE = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/examples/stand_in_node");

export async function homeServerUp(app) {
  const { node, key } = JSON.parse(readFileSync(join(dirname(app.hub), "home-node.json"), "utf8"));
  cmd(app.hub, "node.pause", { node });
  // stdin stays an open pipe: the stand-in node leaves the hub when its stdin closes.
  const child = spawn(NODE, ["--hub", readFileSync(join(app.hub, "nodes.addr"), "utf8").trim(), "--node", node, "--key", key, "--carries", JSON.stringify({ harnesses: [{ name: "claude-code", installed: true, version: "1" }] })], { stdio: ["pipe", "ignore", "ignore"] });
  const stop = () => child.kill("SIGTERM");
  process.once("exit", stop);
  return () => (process.off("exit", stop), stop());
}
/** Whether Health has no fault, in the page: the foot's mark, or on a phone More's, is not in a fault's colour. */
export const HEALTH_WELL = `(() => { const m = document.querySelector('.sft .hm'); return m ? !m.classList.contains('bad') : !document.querySelector('.u-dock-b[data-tab=more] .u-dock-dot'); })()`;
