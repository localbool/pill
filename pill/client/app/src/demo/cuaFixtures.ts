// Realistic fixtures for computer use setup (CUA Slice 6B): a Mac's row in every state its computer use can be in, a
// `computer_use` ask for it open and answered, and the thread's recovery card's failed steps. Read by the component lab
// that draws the Layer 3 contact sheet (test/cua-ask-shots.mjs) and by the tests (test/cua-ask-ui.test.mjs). Never
// imported by the app. The machine and its words are made up; no id here names a real one.

type Rec = Record<string, unknown>;

export const CUA_NODE = "nod_01M9CUA6BFIXTURE0000000001";
export const CUA_THREAD = "thr_01M9CUA6BFIXTURE0000000001";
export const CUA_ASK = "ask_01M9CUA6BFIXTURE0000000001";
export const CUA_MACHINE = "Mac Studio";

/** Every state a machine's computer use can be drawn in, as the lab and the tests name them. */
export const CUA_STATES = ["off", "needs", "asked", "override", "some_apps", "needs_extra", "restart", "driver_error", "checking", "ready", "offline", "unknown", "no_driver", "wayland"] as const;
export type CuaState = (typeof CUA_STATES)[number];

const perm = (name: string, state: string, more: Rec = {}): Rec => ({ name, state, ...more });
// As a Mac's node says them (`node/src/cua/os_permissions/mod.rs` `shape_macos`): a required row can be opened, and
// asked for while it is not granted, and says whether macOS was asked for it (`asked`); Automation before macOS has
// asked is `denied`, `asked: false`, and can only be asked for (no switch exists yet); after it asked, only its settings
// remain.
const required = (name: string, state: string, more: Rec = {}): Rec => perm(name, state, { required: true, can_open_settings: true, asked: state === "granted", ...(state === "granted" ? {} : { can_request: true }), ...more });
const ASKED = { asked: true };
const AUTOMATION_NOT_ASKED: Rec = perm("automation", "denied", { asked: false, can_request: true });
const AUTOMATION_GRANTED: Rec = perm("automation", "granted", { asked: true, can_open_settings: true });
const FULL_DISK_OFF: Rec = perm("full_disk_access", "denied", { can_open_settings: true });

/** The machine's permissions as a Mac reports them, by state. */
function items(state: CuaState): Rec[] {
  switch (state) {
    case "wayland":
      // A Linux machine on Wayland (`shape` for Linux): the session found, and the portal's grant not given yet.
      return [perm("desktop_session", "granted", { required: true, found: "wayland" }), perm("screen_and_input", "denied", { required: true, can_request: true })];
    case "needs":
      return [required("accessibility", "denied"), required("screen_recording", "denied"), AUTOMATION_NOT_ASKED, FULL_DISK_OFF];
    // macOS was asked for both, and neither is on yet.
    case "asked":
    // The same on macOS 27.3, which has no switch for Accessibility.
    case "override":
      return [required("accessibility", "denied", ASKED), required("screen_recording", "denied", ASKED), AUTOMATION_NOT_ASKED, FULL_DISK_OFF];
    // macOS 27.3: Accessibility for a few apps alone.
    case "some_apps":
      return [required("accessibility", "denied", { ...ASKED, detail: "Allowed for some apps only" }), required("screen_recording", "granted"), AUTOMATION_GRANTED, FULL_DISK_OFF];
    case "needs_extra":
      return [required("accessibility", "granted"), required("screen_recording", "granted"), AUTOMATION_NOT_ASKED, FULL_DISK_OFF];
    case "restart":
      return [required("accessibility", "granted"), required("screen_recording", "restart_required"), AUTOMATION_GRANTED, FULL_DISK_OFF];
    case "checking":
      return [required("accessibility", "unknown"), required("screen_recording", "unknown")];
    default:
      return [required("accessibility", "granted"), required("screen_recording", "granted"), AUTOMATION_GRANTED, FULL_DISK_OFF];
  }
}

/** What a Mac says beside its rows (`mac_extra`): its macOS by number, and Accessibility given for some apps alone. */
function extra(state: CuaState): Rec {
  if (state === "wayland") return { extra: { desktop: "wayland" } };
  if (state === "override") return { extra: { macos: "27.3" } };
  if (state === "some_apps") return { extra: { macos: "27.3", accessibility: "some_apps" } };
  return { extra: { macos: "26.2" } };
}

/** The machine's row in a state: its settings (`cua`) and its report (`computer_use`). Null: not known here. */
export function cuaNode(state: CuaState): Rec | null {
  if (state === "unknown") return null;
  const enabled = state !== "off";
  const report: Rec = {
    available: state !== "no_driver",
    running: state === "ready" || state === "needs" || state === "needs_extra" || state === "wayland",
    driver_version: "0.73.7",
    host_app_name: state === "wayland" ? undefined : "Pill",
    generation: 3,
    permissions: state === "checking" ? { items: items(state), source: "native" } : { items: items(state), source: "native", checked_at: 1797400000000, ...extra(state) },
    settings: { enabled, pip_enabled: true, pip_fps: 2, cursor_highlight: true, remote_enabled: true },
    lease: {},
  };
  if (state === "driver_error") report.last_error = "Computer use quit while it was starting";
  return { id: CUA_NODE, name: CUA_MACHINE, os: state === "wayland" ? "Ubuntu 24.04" : "macOS 26.2", cua: { enabled, pip_enabled: true, pip_fps: 2, cursor_highlight: true, remote_enabled: true }, computer_use: report };
}

/** The hub's health: the machine connected, or not. */
export function cuaHealth(online: boolean): Rec {
  return { places: [{ kind: "node", id: CUA_NODE, up: online }] };
}

/** How a `computer_use` ask's part stands: open, answered yes by the machine (ready), or Not now. */
export type CuaAnswer = "open" | "ready" | "not_now";

/** A `computer_use` ask, raised by Workhorse in the thread, asking for Automation on top of what computer use needs. */
export function cuaAsk(answer: CuaAnswer = "open", extra: string[] = ["automation"]): Rec {
  const part: Rec = {
    id: "cu",
    required: true,
    spec: { kind: "computer_use", node: CUA_NODE, what: "Open Safari, sign in to the billing portal and download the November invoice as a PDF", permissions: extra },
  };
  if (answer === "ready") part.answer = { value: { kind: "yes" }, at: 1797400100000, through: "computer_use_ready" };
  if (answer === "not_now") part.answer = { value: { kind: "no" }, at: 1797400100000, through: "web" };
  return {
    id: CUA_ASK,
    rev: 7,
    title: "Turn on computer use on Mac Studio",
    state: answer === "open" ? "open" : "answered",
    thread: CUA_THREAD,
    project: null,
    raised: { at: 1797400000000 },
    brief: { context: "Workhorse is downloading the November invoice from the billing portal, which has no API, so it needs to use the screen on Mac Studio." },
    parts: [part],
  };
}

/** What a failed step says, by its kind, as the node records it (Slice 6C's `CuaErrorKind`). */
const STEP_ERROR: Readonly<Record<string, string>> = {
  missing_permission: "Screen Recording is not granted",
  disabled: "Computer use is turned off on this machine.",
  unavailable: "Computer use didn't start on this machine.",
};

/** A thread's failed computer step, as the recovery card reads it, by why it failed. */
export function cuaFailedStep(errorKind: "missing_permission" | "disabled" | "unavailable"): Rec {
  return { id: "act_1", summary: "Looked at the screen", app: "Safari", status: "failed", at: 1797400000000, end: 1797400000400, thumb: null, error: STEP_ERROR[errorKind] ?? "", errorKind, seq: 4, node: CUA_NODE, machine: CUA_MACHINE };
}
