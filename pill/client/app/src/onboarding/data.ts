// What the setup guide shows: its steps, the five ideas of the tour and the sample workspace they play out in, the
// harnesses and connection ways Pill ships, and the prompt a person hands to an agent they already run. Pure, so the
// tests read it with no page. The tour's workspace is a sample and says so on screen; nothing in it is sent anywhere.

export { BEAT_COUNT, ONBOARDING_STEPS } from "./address";
export type { OnboardingStep } from "./address";
import { harnessId } from "../settings/harnessAuth";
import type { OnboardingStep } from "./address";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/onboarding";

// The words in these tables are read as they are drawn, in the language the app speaks then: a getter, or a key `t` takes.
// The workspace's own names (Harbor, Hive, a role's, a harness's) are the same in every language.

/** The steps the top bar lists, in order. The tour's welcome and its ideas are one step; the agent mode has none. */
export type NavStep = "how" | "assistant" | "harnesses" | "devices" | "ready";
export const STEPS: ReadonlyArray<{ id: NavStep; label: string }> = [
  {
    id: "how",
    get label() {
      return t("onboarding.step.how");
    },
  },
  {
    id: "assistant",
    get label() {
      return t("common.assistant");
    },
  },
  {
    id: "harnesses",
    get label() {
      return t("common.harnesses");
    },
  },
  {
    id: "devices",
    get label() {
      return t("onboarding.step.devices");
    },
  },
  {
    id: "ready",
    get label() {
      return t("onboarding.step.ready");
    },
  },
];

/** The five ideas of the tour. */
export const BEATS: ReadonlyArray<{ h: string; lede: string }> = [
  {
    get h() {
      return t("onboarding.beat.mind");
    },
    get lede() {
      return t("onboarding.beat.mindLede");
    },
  },
  {
    get h() {
      return t("onboarding.beat.places");
    },
    get lede() {
      return t("onboarding.beat.placesLede");
    },
  },
  {
    get h() {
      return t("onboarding.beat.homes");
    },
    get lede() {
      return t("onboarding.beat.homesLede");
    },
  },
  {
    get h() {
      return t("onboarding.beat.roles");
    },
    get lede() {
      return t("onboarding.beat.rolesLede");
    },
  },
  {
    get h() {
      return t("onboarding.beat.plug");
    },
    get lede() {
      return t("onboarding.beat.plugLede");
    },
  },
];

export const FACTS = ["onboarding.fact.ship", "onboarding.fact.tax", "onboarding.fact.copy"] as const;
/** A fact as it is told, by its place in {@link FACTS}. */
export const factWords = (i: number): string => (FACTS[i] ? t(FACTS[i]) : "");

/** The app's own dial (Settings, Approvals), in its own words. */
export const DIAL = [
  ["nothing", "onboarding.dial.nothing"],
  ["escalated", "onboarding.dial.escalated"],
  ["commands", "onboarding.dial.commands"],
  ["everything", "onboarding.dial.everything"],
] as const;

/** The sample asks: `lv` 0 always asks (the gates every project has); higher levels join as the dial turns up. */
export const ASKS: ReadonlyArray<{ id: string; t: string; by: string; why: string; lv: number }> = [
  {
    id: "ship",
    get t() {
      return t("onboarding.ask.ship");
    },
    by: "Workhorse",
    get why() {
      return t("onboarding.why.undone");
    },
    lv: 0,
  },
  {
    id: "mail",
    get t() {
      return t("onboarding.ask.mail");
    },
    by: "Pill-E",
    get why() {
      return t("onboarding.why.outside");
    },
    lv: 0,
  },
  {
    id: "buy",
    get t() {
      return t("onboarding.ask.buy");
    },
    by: "Hive",
    get why() {
      return t("onboarding.why.money");
    },
    lv: 0,
  },
  {
    id: "pkg",
    get t() {
      return t("onboarding.ask.package");
    },
    by: "Workhorse",
    get why() {
      return t("onboarding.why.escalated");
    },
    lv: 1,
  },
  {
    id: "db",
    get t() {
      return t("onboarding.ask.database");
    },
    by: "Workhorse",
    get why() {
      return t("onboarding.why.command");
    },
    lv: 2,
  },
  {
    id: "edit",
    get t() {
      return t("onboarding.ask.edit");
    },
    by: "Workhorse",
    get why() {
      return t("onboarding.why.edit");
    },
    lv: 3,
  },
];

export interface Disc {
  t: string;
  say: ReadonlyArray<readonly [who: string, text: string]>;
  steer: string;
  back: readonly [who: string, text: string];
}
export const DISCS: Readonly<Record<string, Disc>> = {
  booking: {
    get t() {
      return t("onboarding.booking.title");
    },
    get say() {
      return [["Hive", t("onboarding.booking.plan")] as const, ["Workhorse", t("onboarding.booking.started")] as const];
    },
    get steer() {
      return t("onboarding.booking.steer");
    },
    get back() {
      return ["Workhorse", t("onboarding.booking.back")] as const;
    },
  },
  signup: {
    get t() {
      return t("onboarding.signup.title");
    },
    get say() {
      return [["Hive", t("onboarding.signup.plan")] as const, ["Workhorse", t("onboarding.signup.started")] as const];
    },
    get steer() {
      return t("onboarding.signup.steer");
    },
    get back() {
      return ["Workhorse", t("onboarding.signup.back")] as const;
    },
  },
};

export const HOME_THREADS = [
  ["onboarding.sample.lisbon", "Claude"],
  ["onboarding.sample.lease", "GPT"],
  ["onboarding.sample.slow", "Gemini"],
] as const;
/** The models the tour's @ menu offers, each with its maker: a harness may share its model's name (Claude). */
export const MODELS: ReadonlyArray<readonly [model: string, maker: string]> = [
  ["Claude", "Anthropic"],
  ["GPT", "OpenAI"],
  ["Gemini", "Google"],
];
export const OUTCOMES = [
  ["onboarding.lane.doing", ["onboarding.outcome.booking", "onboarding.outcome.signup"]],
  ["onboarding.lane.queued", ["onboarding.outcome.email"]],
  ["onboarding.lane.waiting", ["onboarding.outcome.images"]],
  ["onboarding.lane.closed", ["onboarding.outcome.calendar"]],
] as const;

/** What Hive and Workhorse may run on in the tour. */
export const RUNS_ON: ReadonlyArray<readonly [harness: string, label: string]> = [
  ["claude-code", "Claude"],
  ["codex", "ChatGPT"],
  ["antigravity", "Antigravity"],
];

export interface SampleRole {
  id: string;
  name: string;
  does: string;
  /** Hive and Workhorse: there from the start, their harness chosen in the tour. */
  core?: boolean;
  hue?: number;
  /** The harness a role added later runs on, by its canonical id. */
  on?: string;
}
/**
 * The tour's roles, each on the harness that does its job best. The owner's ruling (13 Dec 2026): Computer use runs on
 * ChatGPT, and Reviewer on Claude.
 */
export const ROLES: readonly SampleRole[] = [
  {
    id: "hive",
    name: "Hive",
    get does() {
      return t("onboarding.does.hive");
    },
    core: true,
  },
  {
    id: "workhorse",
    name: "Workhorse",
    get does() {
      return t("onboarding.does.workhorse");
    },
    core: true,
  },
  {
    id: "reviewer",
    name: "Reviewer",
    get does() {
      return t("onboarding.does.reviewer");
    },
    hue: 4,
    on: "claude-code",
  },
  {
    id: "computer-use",
    name: "Computer use",
    get does() {
      return t("onboarding.does.computer");
    },
    hue: 7,
    on: "codex",
  },
  {
    id: "creative",
    name: "Creative",
    get does() {
      return t("onboarding.does.creative");
    },
    hue: 9,
    on: "antigravity",
  },
];

export interface Plug {
  label: string;
  icon: string;
  draft: string;
  back: string;
  row: string;
}
export const PLUGS: Readonly<Record<string, Plug>> = {
  imessage: {
    label: "iMessage",
    icon: "i-bubble",
    get draft() {
      return t("onboarding.plug.imessageDraft");
    },
    get back() {
      return t("onboarding.plug.imessageBack");
    },
    get row() {
      return t("onboarding.plug.imessageRow");
    },
  },
  github: {
    label: "GitHub",
    icon: "i-code",
    get draft() {
      return t("onboarding.plug.githubDraft");
    },
    get back() {
      return t("onboarding.plug.githubBack");
    },
    get row() {
      return t("onboarding.plug.githubRow");
    },
  },
  sandbox: {
    get label() {
      return t("onboarding.plug.sandbox");
    },
    icon: "i-box",
    get draft() {
      return t("onboarding.plug.sandboxDraft");
    },
    get back() {
      return t("onboarding.plug.sandboxBack");
    },
    get row() {
      return t("onboarding.plug.sandboxRow");
    },
  },
};

/**
 * The harnesses Pill ships, by their canonical ids (`harness.add`'s names). `account`: the subscription its sign-in
 * signs in with, once at the hub; none for one that runs on an API provider alone (Pi).
 */
export interface ShippedHarness {
  id: string;
  label: string;
  model: string;
  account?: string;
}
export const HARNESSES: readonly ShippedHarness[] = [
  { id: "claude-code", label: "Claude", model: "Claude", account: "Claude" },
  { id: "codex", label: "ChatGPT", model: "GPT", account: "ChatGPT" },
  { id: "antigravity", label: "Antigravity", model: "Gemini", account: "Google" },
  { id: "opencode", label: "OpenCode", model: "OpenCode", account: "OpenCode" },
  { id: "pi", label: "Pi", model: "Pi" },
  { id: "muse", label: "Muse", model: "Muse", account: "Meta" },
];
export const HARNESS_IDS: readonly string[] = HARNESSES.map((h) => h.id);
/** The shipped harness a name is, however it is written (`Claude`, `Claude Code`, `claude-code`, `claudecode`). */
export function shippedHarness(name: string): ShippedHarness | undefined {
  const id = harnessId(name);
  return HARNESSES.find((h) => h.id === id);
}

/** The shipped ways a device reaches Pill, pill.link first (the owner's ruling: the default everywhere). */
export type Way = "relay" | "tailscale" | "custom" | "local";
export const WAYS = [
  ["relay", "onboarding.via.relay", "onboarding.via.relaySub"],
  ["tailscale", "onboarding.via.tailscale", "onboarding.via.tailscaleSub"],
  ["custom", "onboarding.via.custom", "onboarding.via.customSub"],
  ["local", "onboarding.via.local", "onboarding.via.localSub"],
] as const satisfies ReadonlyArray<readonly [id: Way, label: string, sub: string]>;
export const wayLabel = (id: string): string => t((WAYS.find((w) => w[0] === id) ?? WAYS[0])[1]);

/** What the agent does, in the order it does it, each with the step a person does it at by hand. */
export const CHECKS: ReadonlyArray<{ id: "name" | "harness" | "relay" | "pair"; t: string; step: OnboardingStep }> = [
  {
    id: "name",
    get t() {
      return t("onboarding.check.name");
    },
    step: "assistant",
  },
  {
    id: "harness",
    get t() {
      return t("onboarding.check.harness");
    },
    step: "harnesses",
  },
  {
    id: "relay",
    get t() {
      return t("onboarding.check.relay");
    },
    step: "devices",
  },
  {
    id: "pair",
    get t() {
      return t("onboarding.check.pair");
    },
    step: "devices",
  },
];

/** A name as it may stand inside the prompt's single-quoted JSON: no quote, backslash, backtick or line break. */
export function promptName(name: string): string {
  const n = name.replace(/['"`\\\r\n\t]/g, "").trim().slice(0, 40);
  return n || "Pill-E";
}

/** A word as a POSIX shell reads it back unchanged: bare when it is plain, else single-quoted (`'` as `'\''`). */
export function shQuote(word: string): string {
  return /^[A-Za-z0-9._\/:=@%+,-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;
}

/** How a shell on the hub's machine reaches it: the CLI it runs as and its folder (`hub.status`'s `cli`), when known. */
export interface HubCli {
  bin?: string | null;
  data?: string | null;
}

/** The command line every step runs: `<pill-hub> --data <folder>`, quoted for a shell; bare `pill-hub` until known. */
export function hubCommand(cli: HubCli | null | undefined): string {
  const bin = cli?.bin ? shQuote(cli.bin) : "pill-hub";
  return cli?.data ? `${bin} --data ${shQuote(cli.data)}` : bin;
}

/**
 * The prompt a person pastes into an agent they already run (Claude Code, Codex, Cursor) on the hub's machine. Every
 * command in it is one `pill-hub` ships today (`read <read>`, `cmd <command> '<json>'`), with the hub's own folder
 * (`--data`), so it runs as written in a shell that was never told where the hub keeps its data. `memory`: the hub
 * offers the guide's Memory step, so past sessions are a step of it too, one that holds nothing else up.
 */
export function agentPrompt(name: string, cli?: HubCli | null, { memory = false }: { memory?: boolean } = {}): string {
  const hub = hubCommand(cli);
  const args = (o: Record<string, unknown>) => `'${JSON.stringify(o)}'`;
  /** A command, a flag or a field as it is typed: the same in every language, and never the words' own to spell. */
  const code = (typed: string) => `\`${typed}\``;
  const usage = '"usage_only"';
  const flag = code("--data <folder>");
  const own = code("pill-hub");
  // What the hub could not say is left to the agent to find: its own `pill-hub` (when it is not on the PATH), its folder.
  const hint = cli?.bin ? (cli?.data ? [] : [t("onboarding.prompt.noData", { flag })]) : [cli?.data ? t("onboarding.prompt.noBin", { cli: own }) : t("onboarding.prompt.noCli", { cli: own, flag })];
  const past = [
    t("onboarding.prompt.past", { cmd: code(`${hub} read memory.detect`), sessions: code("sessions"), extra: code("sessions_extra"), usage }),
    `   ${t("onboarding.prompt.each", { cmd: code(`${hub} cmd source.add ${args({ node: "<node>", path: "<folder>", name: "<harness>", format: { kind: "harness", harness: "<harness>" } })}`) })}`,
    `   ${t("onboarding.prompt.background")}`,
  ];
  return [
    t("onboarding.prompt.intro"),
    ...hint,
    "",
    t("onboarding.prompt.see", { cmd: code(`${hub} read hub.status`) }),
    t("onboarding.prompt.name", { cmd: code(`${hub} cmd workspace.name_assistant ${args({ name: promptName(name) })}`) }),
    t("onboarding.prompt.find", { cmd: code(`${hub} read memory.detect`) }),
    `   ${t("onboarding.prompt.add", { installed: '"installed": true', usage, cmd: code(`${hub} cmd harness.add ${args({ name: "<harness>", version: "latest" })}`) })}`,
    `   ${t("onboarding.prompt.how")}`,
    `   ${t("onboarding.prompt.router", { cmd: code(`${hub} cmd pill_router.connect ${args({ url: "<url>" })}`) })}`,
    `   ${t("onboarding.prompt.route", { cmd: code(`${hub} cmd harness.set_auth ${args({ harness: "<harness>", mode: "pill_router" })}`) })}`,
    `   ${t("onboarding.prompt.needsMe")}`,
    ...(memory ? past : []),
    t("onboarding.prompt.before", { n: memory ? "5" : "4" }),
    "",
    t("onboarding.prompt.end"),
  ].join("\n");
}
