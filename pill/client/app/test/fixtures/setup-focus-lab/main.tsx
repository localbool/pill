// The page of integrations-setup-focus-browser.test.mjs: the integrations' own setup sheets (`SetupHost`, launch.ts),
// drawn by the integration health lab (test/integration-health-lab.mjs) with the hub stood in by `globalThis.__ih`.
// `__focusLab.run(what, on, busy)` opens a sheet, puts the focus where `on` says, has the hub answer from a timer, never a
// press (a press hides the fault: Chrome draws a frame before ui-sdk's own timer), and says where the focus ended.

import { render } from "@solidjs/web";
import { createSignal } from "solid-js";
import "virtual:ih-lab-css";
import sprite from "../../../src/design/sprite.svg?raw";
import { SetupHost } from "../../../src/settings/integrations/SetupSheet";
import { closeSetup, openSetup } from "../../../src/settings/integrations/launch";

const STUDIO = { id: "nod_studio", name: "Studio", os: "linux" };
const MINI = { id: "nod_mini", name: "Mini", os: "linux" };
const NONE = { kind: "pair_status", helper_installed: true, daemon_running: true, extension_connected: false, paired: false, browsers: [], detected_browsers: ["Chrome"] };
const ADDED = { ...NONE, extension_connected: true, browsers: [{ name: "Chrome", app: "Google Chrome", browser_id: "chrome-lab", paired: false, online: true }] };

const [nodes, setNodes] = createSignal([STUDIO, MINI]);
const [connections, setConnections] = createSignal<Record<string, unknown>[]>([]);
let browsers: unknown = NONE;
/** The install the hub was asked for and has not answered yet. */
let install: ((a: unknown) => void) | null = null;
let hold = false;
/** The pairing link the hub was asked for and has not answered yet. */
let link: ((a: unknown) => void) | null = null;
let made = 0;
const world = {
  rows: {},
  get list() {
    return { node: nodes(), integration_connection: connections(), integration_profile: [], integration_access: [], project: [], rule: [], workspace: [{ id: "wsp_lab", local_node: STUDIO.id }] };
  },
  health: { places: [STUDIO, MINI].map((n) => ({ kind: "node", id: n.id, name: n.name, up: true, beat_at: Date.now() })) },
  sent: [],
  went: [],
  answer(name: string, args?: { step?: string }) {
    if (name === "integration.install" && hold) return new Promise((r) => (install = r));
    if (name === "integration.extension_pair" && args?.step === "start") return new Promise((r) => (link = r));
    if (name === "integration.connect" || name === "integration.profile_add") return Promise.resolve({ ok: true, output: { row: { id: `lab_${++made}` } } });
    return undefined;
  },
  read: (name: string) => (name === "integration.extension_pair" ? Promise.resolve(browsers) : undefined),
};
Object.assign(globalThis, { __ih: world, __pillHere: () => STUDIO.id, __pillHostProof: async () => "lab-proof" });

document.documentElement.dataset.mode = "ink";
const holder = document.createElement("div");
holder.style.display = "none";
holder.innerHTML = sprite;
document.body.prepend(holder);
/** Something that moves all the while, so frames come one after another, or a page at rest. */
const spin = document.createElement("div");
spin.style.cssText = "position:fixed;inset:0 auto auto 0;width:8px;height:8px";
document.body.append(spin);

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, ok: () => T | null | undefined | false, ms = 15_000): Promise<T> {
  for (const end = performance.now() + ms; ; await sleep(20)) {
    const got = ok();
    if (got) return got;
    if (performance.now() > end) throw new Error(`never ${what}: ${$(".um-int-sheet")?.innerText ?? "no sheet"}`);
  }
}
const BOX = ".um-int-sheet";
const PRIMARY = `${BOX} .u-sheet-f .u-btn.pri:not(:disabled)`;
const ROW = `${BOX} .um-int-pairrows button:not(:disabled)`;
const button = (words: string) => [...document.querySelectorAll<HTMLButtonElement>(`${BOX} button:not(:disabled)`)].find((b) => b.textContent?.trim() === words);
function where(): string {
  const at = document.activeElement;
  const box = $(BOX);
  if (!at || at === document.body) return "page";
  if (at === box) return "box";
  if (at === button("Copy link")) return "copy link";
  if (at === $(ROW)) return "first row";
  if (at === $(PRIMARY)) return "primary";
  if (at === $(`${BOX} .u-sheet-x`)) return "close";
  return `${box?.contains(at) ? "" : "outside: "}${at.getAttribute("aria-label") ?? at.textContent?.trim().slice(0, 60)}`;
}

/** Each change: the sheet brought to where it can come, the control it takes away, and the hub's answer that makes it. */
const CHANGES: Record<string, { ready: () => Promise<HTMLElement>; answer: () => void; over: () => unknown }> = {
  // A sign-in on its way fails: `to("failed")`.
  fails: {
    ready: async () => {
      hold = true;
      openSetup({ integration: "github" });
      // Pressed as a member's press leaves it: with the focus, which the wait then takes off it.
      const begin = await until("offered", () => $(PRIMARY));
      begin.focus();
      begin.click();
      await until("installing", () => install);
      // The wait has put the focus on the sheet's own box by then, as it does.
      await until("on the box", () => where() === "box");
      return until("a button in the foot", () => $(`${BOX} .u-sheet-f button:not(:disabled)`));
    },
    answer: () => install!({ ok: false, reason: "The download did not finish." }),
    over: () => $(PRIMARY),
  },
  // The machine that keeps it goes, and the form with it: `handOn()`.
  goes: {
    ready: async () => {
      setConnections([{ id: "icn_lab", integration_id: "github", default_node_id: STUDIO.id }]);
      openSetup({ integration: "github" });
      await until("offered", () => $(PRIMARY));
      return until("a control in the form", () => $(`${BOX} .um-int-setup-held :is(button, input, select, [tabindex="0"]):not(:disabled)`));
    },
    answer: () => void setNodes([MINI]),
    over: () => !$(`${BOX} .um-int-setup-held :is(input, select, [role=radio])`) && $(PRIMARY),
  },
  // The machine's checklist says the extension is in the browser: its row turns over, `step()`.
  row: {
    ready: async () => {
      openSetup({ integration: "your-browser" });
      (await until("Continue", () => button("Continue"))).click();
      return until("the store's button", () => $(ROW));
    },
    answer: () => void (browsers = ADDED),
    over: () => button("Copy link"),
  },
  // The store's page opened, so its button and the link's are both there, and the link comes: `step()`, nothing gone.
  link: {
    ready: async () => {
      openSetup({ integration: "your-browser" });
      (await until("Continue", () => button("Continue"))).click();
      (await until("the store's button", () => $<HTMLButtonElement>(ROW))).click();
      const copy = await until("the link's button", () => button("Copy link"));
      if ($(ROW) === copy) throw new Error("the store's button went as its page opened");
      copy.click();
      await until("the link asked for", () => link);
      return copy;
    },
    answer: () => link!({ ok: true, output: {} }),
    over: () => button("Copy link")?.getAttribute("aria-busy") === null,
  },
};

async function run(what: string, on: "goes" | "stays" | "box" | "close", busy: boolean): Promise<string> {
  const c = CHANGES[what]!;
  const moving = busy ? spin.animate([{ transform: "rotate(0)" }, { transform: "rotate(1turn)" }], { duration: 700, iterations: Infinity }) : null;
  try {
    const control = await c.ready();
    await sleep(80);
    const to = on === "goes" || on === "stays" ? control : on === "close" ? $(`${BOX} .u-sheet-x`)! : $(BOX)!;
    to.focus({ preventScroll: true });
    if (document.activeElement !== to) throw new Error(`${what}: the focus did not take to ${on}`);
    // From a timer: the hub's own answer, on nobody's press.
    setTimeout(c.answer, 40);
    if (on === "goes") await until("gone", () => !control.isConnected);
    await until("over", c.over);
    // Every frame and timer after it: the sheet's, ui-sdk's.
    await sleep(250);
    return where();
  } finally {
    moving?.cancel();
    $(`${BOX} .u-sheet-x`)?.click();
    await until("shut", () => !$(BOX));
    closeSetup();
    install = null;
    hold = false;
    link = null;
    browsers = NONE;
    setConnections([]);
    setNodes([STUDIO, MINI]);
    await sleep(60);
  }
}

render(
  () => (
    <div class="bd">
      <button type="button">Page</button>
      <SetupHost />
    </div>
  ),
  document.getElementById("root")!,
);
Object.assign(globalThis, { __focusLab: { run } });
