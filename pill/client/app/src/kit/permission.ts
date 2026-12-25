// The permission row's words (rulings 17 and 18; the Settings chapter's "The permission row"): one table keyed by
// `permission_kind`, owned by the shared row and read by Files, Settings and the computer use card. Files gets the
// full form (a sentence that names the machine and the program holding the grant, and the steps); Settings gets the
// short line. Pure, so the node tests read it with no page (test/kit-words.test.mjs).
//
// Never red: needing a permission is not a fault, so no word here carries the fault colour except "Can't be read" in
// Files, the one place it uses it (spec 7.6). A Linux or Windows machine never reads a macOS word.

export type PermissionKind = "macos_removable_volumes" | "macos_full_disk_access" | "macos_files_and_folders" | "os_denied" | "tccd_interrupted";
export type PlaceStatus = "ready" | "needs_permission" | "unreadable" | "unmounted";
export type PlaceKind = "home" | "internal" | "external" | "removable" | "network" | "folder";

/** What a row says, whatever it is named after. */
export interface PermissionSays {
  /** The state word, alone (ruling 18). */
  word: string;
  /** The word stands in the way: name weight in the text colour. Otherwise it is quiet (ruling 37). */
  stands: boolean;
  /** The row's one icon (a sprite id). Never in the fault colour. */
  icon: string;
  /** The short line under the name (Settings), one sentence, no full stop. */
  line: string;
  /** The full sentence (Files), with its full stop. "" where the row has none. */
  text: string;
  /** "How to allow it", in order. Empty off macOS and where there is nothing to turn on. */
  steps: string[];
  /** Only Files' "Can't be read": the word in the fault colour. */
  fault?: boolean;
  /** The pill at the row's end, when the member can act. */
  press?: Press;
}

/** A pill that answers a press (ruling 31): its label, its name for a screen reader, and what it says once pressed. */
export interface Press {
  label: string;
  name: string;
  /** Said for two seconds at the same width, then the label returns ("Opened", "Asked"). */
  after?: string;
  /** Said while the answer is out, disabled and busy, for at most 15 seconds ("Checking"). */
  busy?: string;
}

/** A machine as the row needs it: its name, its system, and whether it is the one this screen runs on. */
export interface Machine {
  name: string;
  os: string;
  here?: boolean;
  /** Its macOS, by number (`27.3`), and the app its permissions are listed under, as it reports them. */
  macos?: string;
  app?: string;
  /** Its Accessibility is allowed for some apps alone. */
  some?: boolean;
}

const isMac = (os: string) => /^mac/i.test(os.trim()) || os.trim().toLowerCase() === "darwin";
const isWindows = (os: string) => /^win/i.test(os.trim());
const leaf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
const listed = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** The words of a place's state (ruling 18). */
export const PLACE_WORDS = { ready: "Allowed", needs_permission: "Needs access", unreadable: "Can't be read", unmounted: "Not connected", checking: "Checking", unasked: "Not asked yet" } as const;
/** The words of a computer use permission (ruling 18). */
export const CUA_WORDS = { granted: "Granted", needed: "Needed", not_granted: "Not granted", checking: "Checking", restart: "Restart required", signed_in: "Signed in", not_found: "Not found" } as const;

/** A drive's or a folder's kind, as its row's second line says it while it can be read. */
export function placeKindWords(kind: PlaceKind | string | undefined, os: string): string {
  if (kind === "home") return "Home folder";
  if (kind === "internal") return isMac(os) ? "This Mac's disk" : isWindows(os) ? "System drive" : "System disk";
  if (kind === "removable") return "USB drive";
  if (kind === "network") return "Network drive";
  if (kind === "folder") return "Pill can read this folder";
  return "External drive";
}

/** The icon of a place by its kind: the house, a drive, a USB drive, a network drive, a folder. */
export function placeIcon(kind: PlaceKind | string | undefined): string {
  if (kind === "home") return "i-home";
  if (kind === "removable") return "i-usb";
  if (kind === "network") return "i-netdrive";
  if (kind === "folder") return "i-folder";
  return "i-drive";
}

/** A drive or a folder as the wire gives it (`files.volumes`, a `PathJump`, a `ReadFailure`). */
export interface Place {
  name: string;
  status: PlaceStatus | string;
  kind?: PlaceKind | string;
  path?: string;
  permission_kind?: PermissionKind | string | null;
  permission_subject?: string | null;
  hint?: string | null;
  denied?: ReadonlyArray<{ path: string; permission_kind?: string | null }> | null;
  /** "Check again" is out: the row reads "Checking". */
  busy?: boolean;
}

/**
 * What a drive's or a folder's row says (ruling 17): the word, the short line for Settings, the full sentence and
 * the steps for Files. `subject`: the program holding the grant, as the machine reports it; "pill-node" when none is.
 */
export function placeSays(p: Place, m: Machine): PermissionSays {
  const os = m.os ?? "";
  const mac = isMac(os);
  const app = (p.permission_subject ?? "").trim() || "pill-node";
  const icon = placeIcon(p.kind);
  const again: Press = { label: "Check again", name: `Check ${p.name} again`, busy: PLACE_WORDS.checking };
  if (p.busy) return { word: PLACE_WORDS.checking, stands: false, icon, line: placeKindWords(p.kind, os), text: "", steps: [], press: again };
  if (p.status === "ready") return { word: PLACE_WORDS.ready, stands: false, icon, line: placeKindWords(p.kind, os), text: "", steps: [] };
  if (p.status === "unmounted")
    return { word: PLACE_WORDS.unmounted, stands: true, icon: "i-plug", line: `${p.name} is not connected`, text: `Plug it into ${m.name}, then check again.`, steps: [], press: again };
  if (p.status === "unreadable") {
    const net = p.kind === "network";
    return {
      word: PLACE_WORDS.unreadable,
      stands: true,
      icon,
      line: net ? `${p.name} did not answer` : `${p.name} could not be read`,
      text: net ? `${p.name} did not answer. Check the network on ${m.name}, then check again.` : `${p.name} could not be read. Check that the drive is connected and working, then check again.`,
      steps: [],
      fault: true,
      press: again,
    };
  }
  // Needs access: a lock, never red.
  const first = `Open System Settings on ${m.name}.`;
  const base = { word: PLACE_WORDS.needs_permission, stands: true, icon: "i-lock", press: again };
  const kind = p.permission_kind ?? "";
  if (mac && kind === "macos_removable_volumes")
    return { ...base, line: "Turn on Removable Volumes under Files and Folders to let Pill read this drive", text: `Allow ${app} to read removable drives on ${m.name}.`, steps: [first, "Go to Privacy & Security, then Files and Folders.", `Under ${app}, turn on Removable Volumes.`] };
  if (mac && kind === "macos_files_and_folders") {
    const what = p.denied?.length ? listed(p.denied.map((d) => leaf(d.path))) : leaf(p.path || p.name);
    return { ...base, line: `Turn on ${what} under Files and Folders to let Pill read it`, text: `Allow ${app} to read ${what} on ${m.name}.`, steps: [first, "Go to Privacy & Security, then Files and Folders.", `Under ${app}, turn on ${what}.`] };
  }
  if (mac && kind === "macos_full_disk_access") return { ...base, line: "Turn on Full Disk Access to let Pill read it", text: `Give ${app} Full Disk Access on ${m.name}.`, steps: [first, "Go to Privacy & Security, then Full Disk Access.", `Turn on ${app}.`] };
  // Ruling 17: "Needs access" in both places, though macOS has not answered.
  if (mac && kind === "tccd_interrupted") return { ...base, line: "macOS has not answered yet", text: `macOS did not say whether this can be read. Check again. If it keeps happening, restart ${m.name}.`, steps: [] };
  if (isWindows(os)) return { ...base, line: "The account Pill runs under is not allowed to read this", text: `Windows did not let Pill read ${p.name} on ${m.name}. Give this account access to the drive, or sign in to the share, then check again.`, steps: [] };
  // `os_denied`, a macOS kind on another system, or no kind at all: the account's own permissions.
  return { ...base, line: "The account Pill runs under is not allowed to read this", text: `The account Pill runs under on ${m.name} is not allowed to read ${p.path || p.name}. Change the folder's permissions or the drive's mount options, then check again.`, steps: [] };
}

/** A computer use permission, as the machine reports it. */
export interface CuaPermission {
  id: string;
  state: "granted" | "denied" | "unknown" | "restart" | string;
}

/** The computer use permissions: their names, what each is for, and what the member does about one on a Mac. */
export const CUA_PERMISSIONS: Readonly<Record<string, { name: string; what: string; need?: boolean; press?: "open" | "allow"; how?: string }>> = {
  accessibility: { name: "Accessibility", what: "For clicking, typing and reading windows", need: true, press: "open" },
  screen_recording: { name: "Screen Recording", what: "For seeing the screen", need: true, press: "open" },
  automation: { name: "Automation", what: "For faster app actions, like switching apps", press: "allow" },
  full_disk_access: { name: "Full Disk Access", what: "For files macOS protects, like Documents", press: "open" },
  desktop_session: { name: "Desktop session", what: "For reaching the screen, mouse and keyboard", need: true, how: "Run Pill in a signed-in Windows desktop" },
  administrator_apps: { name: "Administrator apps", what: "For controlling apps that run as administrator", how: "Run Pill as administrator to control them" },
};

/**
 * What a computer use permission's row says (ruling 18): "Granted", "Needed", "Not granted", "Checking", "Restart
 * required"; on Windows "Signed in" and "Not found" for the desktop session. `on`: computer use is switched on.
 */
export function cuaSays(p: CuaPermission, m: Machine, on = true): PermissionSays | null {
  const k = CUA_PERMISSIONS[p.id];
  if (!k) return null;
  const win = isWindows(m.os ?? "");
  const mac = isMac(m.os ?? "");
  // Linux lists none of these; Windows has no macOS permission.
  if (!mac && !win) return null;
  if (win && k.press) return null;
  if (mac && !k.press) return null;
  const base = { line: k.what, text: "", steps: [] as string[] };
  if (p.state === "granted") return { ...base, word: win && p.id === "desktop_session" ? CUA_WORDS.signed_in : CUA_WORDS.granted, stands: false, icon: "i-check" };
  if (p.state === "restart") return { ...base, word: CUA_WORDS.restart, stands: true, icon: "i-lock" };
  const stands = !!k.need && on;
  if (win) return { ...base, line: k.how ?? k.what, word: p.id === "desktop_session" ? CUA_WORDS.not_found : k.need ? CUA_WORDS.needed : CUA_WORDS.not_granted, stands, icon: stands ? "i-lock" : "i-minus" };
  if (p.state === "unknown" && k.need) return { ...base, word: CUA_WORDS.checking, stands: false, icon: "i-minus" };
  const open = k.press === "open" || p.state !== "unknown";
  const press: Press = open ? { label: "Open System Settings", name: `Open System Settings for ${k.name}`, after: "Opened" } : { label: "Allow", name: `Allow ${k.name}`, after: "Asked" };
  return { ...base, word: k.need ? CUA_WORDS.needed : CUA_WORDS.not_granted, stands, icon: stands ? "i-lock" : "i-minus", press };
}

/**
 * The line under a permission list's title while a row can be fixed in System Settings (macOS only): the program to
 * turn on, as the machine reports it, else where System Settings opens. "" off macOS.
 */
export function leadLine(m: Machine, subject?: string | null): string {
  if (!isMac(m.os ?? "")) return "";
  const name = (subject ?? "").trim();
  if (!name) return `System Settings opens on ${m.name}.`;
  return m.here ? `In System Settings, turn on ${name}.` : `In System Settings on ${m.name}, turn on ${name}.`;
}

// ── What is pressed in System Settings, by macOS version ──

/** The permissions the setup guide's Permissions step lists, easiest first, broadest last. */
export type MacPermission = "notifications" | "screen_recording" | "accessibility" | "full_disk_access";

/** Each by what it lets Pill do: macOS has renamed Accessibility twice in a year, and what it does has not changed. */
export const MAC_PERMISSIONS: Readonly<Record<MacPermission, { name: string; line: string; icon: string }>> = {
  notifications: { name: "Send notifications", line: "To tell you when an agent is waiting on you", icon: "i-bubble" },
  screen_recording: { name: "See the screen", line: "To read what your apps show", icon: "i-eye" },
  accessibility: { name: "Click and type", line: "To use your apps for you", icon: "i-pick" },
  full_disk_access: { name: "Open protected files", line: "To reach Documents, Messages and Mail", icon: "i-folder" },
};

/**
 * Whether this macOS (`27.3`) gives Accessibility and Full Disk Access by adding the app with +, with no switch to turn
 * on (the node's `mac_rules::MacVersion::overrides`). By number, so 27.10 is after 27.3; one not known has the switch.
 */
export function addedByHand(macos: string | null | undefined): boolean {
  const m = /^(\d+)(?:\.(\d+))?(?:\.\d+)*$/.exec((macos ?? "").trim());
  if (!m) return false;
  const [major, minor] = [Number(m[1]), Number(m[2] ?? 0)];
  return major > 27 || (major === 27 && minor >= 3);
}

/** The steps in System Settings where there is no switch (macOS 27.3 and later), in order; none where there is one. */
export function overrideSteps(id: string, macos: string | null | undefined, app: string): string[] {
  if (!addedByHand(macos)) return [];
  const it = app.trim() || "Pill";
  if (id === "accessibility") return [`Click +, then ${it}.`, "Click Override System Protections.", "Click OK beside each item, then Allow."];
  if (id === "full_disk_access") return ["Click Full Disk Access.", `Click +, then choose ${it} in Applications.`, "Click Bypass System Protections.", "Click OK beside each item, then Turn On."];
  return [];
}

/** What is left where Accessibility is allowed for some apps alone: the app is in macOS's list by then, so it is not added. */
export const allAppsLine = (app: string): string => `In System Settings, let ${app.trim() || "Pill"} use all apps.`;

/** What is left to do once a permission was asked for: one sentence, or the steps in order. `as`: macOS was answered no
 *  (`refused`), or allowed it for some apps alone (`some`). */
export function macHow(id: MacPermission, macos: string | null | undefined, app: string, as?: "refused" | "some"): string[] {
  const it = app.trim() || "Pill";
  if (as === "some") return [allAppsLine(app)];
  if (id === "notifications") return [as === "refused" ? `In System Settings, under Notifications, turn on ${it}.` : "Answer macOS at the top right of your screen."];
  const steps = overrideSteps(id, macos, app);
  return steps.length ? steps : [`In System Settings, turn on ${it}.`];
}

/** Every word a permission row can say on a machine that is not a Mac must not name macOS: a check for the tests. */
export const MAC_WORDS = /\b(macOS|System Settings|Privacy & Security|Full Disk Access|Removable Volumes|Files and Folders|Device Control and Data Access|System & App Protection Override|Override System Protections|Bypass System Protections|Choose Apps)\b/;
