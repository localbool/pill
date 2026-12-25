// The briefs Settings opens a discussion with Hive on: a new role or a change to one, an integration, a channel
// plugin and a cloud sandbox plugin. None is sent until the member presses Start. Each says what Hive is asked to
// do and what the thing is now; the member's own words go with it from the composer. A brief is shown to the member
// as well as sent to Hive, so it names things by their names and says what to do in words: never a row's id or a
// command's name. Hive knows its tools, and finds a role by its name in the project.

import type { Row } from "@pill/sync";
import type { Brief } from "../route";
import { cap, harnessName, str } from "../ui";
import channelSpec from "../../../../docs/plugins/channel.md?raw";
import manifestSchema from "../../../../docs/plugins/pill-plugin.schema.json?raw";

const CONFIRM = "Before you change anything, say what you will do and ask me to confirm.";
/** Roles run on the best models the member can reach: suggested from the harnesses and providers they have connected. */
const FRONTIER = "Always suggest frontier models from the harnesses and providers I have connected.";
/**
 * How a new integration is sourced, said once for every brief that adds one: a tool almost always has a mature
 * open-source way in already, so that is found and audited first, a command-line tool over an MCP server, and nothing
 * is installed without the member's yes. It reads on from a lead-in ending in a comma ("If it is not already installed, ").
 */
const OPEN_SOURCE_POLICY =
  "first search for mature open-source options (almost everything already has one) and audit them, preferring command-line tools over MCP servers, and ask me before installing one; only adapt one, or build a custom integration, if no good open-source option fits.";

/**
 * Home, from New project's "Set up with an agent": a project set up with an agent, in any kind of work (accounting,
 * marketing, operations, personal, creative, legal, engineering). The agent in Home learns what the member works on and
 * proposes the project in one ask (`project_propose`): a name, an icon, and Hive and Workhorse on frontier models, with
 * all it learned handed over (`metadata`). The member edits it in Inbox and creates it with one press, which opens its
 * Project setup discussion, where its Hive settles the rest; nothing is made before. A name typed in the sheet goes with
 * it, as a fact and in the instruction; with none, the agent picks one. Never sent until the member presses Start.
 */
export function newProject(name?: string): Brief {
  const called = name?.trim() ?? "";
  return {
    project: null,
    kind: "New project",
    title: "Set up a new project",
    facts: called ? [["Name", called]] : [],
    instruction:
      `Help me set up a new project from what I describe. ${called ? `It is called ${called}.` : "Pick a clear name for it."} It can be any kind of work: accounting, marketing, operations, personal, creative, legal or engineering. ` +
      `First ask a few brief clarifying questions if anything is unclear. Then propose the project in one project proposal ask (project_propose), never as several asks: its name, an icon, and Hive and Workhorse on frontier models from the harnesses and providers I have connected, keeping Hive at no limit, each with why. ` +
      `Hand over everything you learned in its metadata, never a secret: what it covers, its goals, where its work lives and how I like to work. Its Hive settles the rest with me in its Project setup discussion, so propose no rules, outcomes or places here. ` +
      `Note there any integrations that would help: for any not already installed, ${OPEN_SOURCE_POLICY} I can edit the proposal in Inbox before I create it; nothing is made until I do.`,
    prompt: "What are you working on, and what should this project hold?",
  };
}

/** Settings' search, handed on: what the member typed, for an agent to find, explain and change once they say yes. */
export function changeSetting(words: string): Brief {
  return {
    project: null,
    kind: "Settings",
    // What was typed is the title: it is what the member reads back on the card, a phone's narrow one too.
    title: cap(words),
    facts: [["Searched for", words]],
    instruction: `I searched Pill's settings for "${words}". Find the setting that does what I describe, say in a line what it is set to now and what you would change, and ask me to confirm before you change it. If Pill has no setting for it, say so and tell me the nearest thing it can do.`,
    prompt: "What should be different?",
  };
}

export function newRole(project: string | null, where: string): Brief {
  return {
    project,
    kind: "New role",
    title: "Design a new role",
    facts: [["Scope", where]],
    // A role is a project's own: it is made in the project it was asked from.
    instruction: `Design a new role for this project from what I describe: its name, what it is responsible for, when to use it (when other agents should hand work to it), the harness, model and effort it runs on, and how many of its threads run at once. ${FRONTIER} ${CONFIRM} Then make the role.`,
    prompt: "What kind of work should this role handle?",
  };
}

export function refineRole(project: string | null, role: Row, responsibility: string): Brief {
  const name = cap(str(role.name));
  return {
    project,
    kind: "Refine role",
    subject: name,
    title: `Refine the ${name} role`,
    facts: [
      // A role's words (`role.text`) say what it handles and when other agents hand it work.
      ["Responsibility", responsibility || "None yet"],
      ["Harness", str(role.harness) ? harnessName(str(role.harness)) : "Not set"],
      ["Model", str(role.model) || "Not set"],
      ["Effort", str(role.effort) || "Not set"],
      ["At once", typeof role.at_once === "number" ? String(role.at_once) : "No limit"],
    ],
    instruction: `Refine the role ${name} in this project as I describe: its instructions, when to use it (when other agents should hand work to it), and if it helps, the harness, model and effort it runs on and how many run at once. ${FRONTIER} ${CONFIRM} Then make the change.`,
    prompt: `What should change about ${name}?`,
  };
}

// ------------------------------------------------------------ building plugins with an agent
// Opened unsent from Settings (Integrations, Assistant, Places): nothing reaches an agent until the member presses
// Start. What the agent needs to know (the spec, the checks to run) is in the instruction it is sent, never on
// the screen as a step for the member.

const ASK_SECRETS = "Ask me before it is given any secret or anything that costs money.";

/**
 * Integrations: a tool or service agents use. A CLI already installed on a machine or an MCP server already set up
 * is added as it is and checked live; a reader is built only when routines need to read the service on a schedule.
 * From a project's settings it is that project's (`project`), named by the project's name.
 */
export function newIntegration(project?: { id: string; name: string } | null): Brief {
  return {
    project: project?.id ?? null,
    kind: "New integration",
    title: "Add an integration",
    facts: project ? [["Scope", project.name]] : [],
    instruction:
      "Connect agents to the tool or service I describe. If it is a command-line tool already installed on one of my machines, or a server already set up there for agents to call, add it as it is: say in one line what it is for, how it runs and is checked, and who may use it, then run a live check so it is ready to use. " +
      "If it is not already installed, " +
      OPEN_SOURCE_POLICY +
      " " +
      "Only when routines need to read it on a schedule, build a reader for it that declares what it reads, keeps its position and never returns the same item twice. " +
      "Whether you add it or build it, also propose in one plain line when agents should use it and when they should pick another tool instead, the deciding words first, so I see both together. " +
      ASK_SECRETS,
    prompt: "Which tool or service should agents connect to, and what should they use it for?",
  };
}

/**
 * The steps an agent takes to check and attach a plugin it built. The hub's own validate read is not open to a
 * thread, so the agent checks it with the conformance harness on its side, then attaches it; the hub runs the same
 * checks again on attach.
 */
const ATTACH_STEPS = (kind: "sandbox" | "channel") =>
  [
    "How to check and attach it:",
    kind === "sandbox"
      ? "1. Check it with the conformance harness: `pill-hub plugin test <the plugin's folder>/<its run.command> [--live --yes]`. It runs its program's describe, read, error and secrets checks and says each one; its manifest is checked when it is attached. Add `--live --yes` only once I have given its key, with that key in the environment: `--live` makes a sandbox on the real account and asks first, and `--yes` answers that for you, since there is no terminal to ask at. Without `--yes` it does not run the live lifecycle, exits failing and ends `conforms; live lifecycle not run`."
      : "1. Check it with the conformance harness: `pill plugin test <the plugin's folder>`. It runs the manifest check and every conformance probe against a stand-in hub. Point it at a stand-in of the service with `--allow <host>` and `--setting base_url=...`, never at real keys; secrets it is not given are made-up values.",
    `2. Fix every failure and run it again until every ${kind === "sandbox" ? "check" : "probe"} passes.${kind === "sandbox" ? "" : " A failed manifest stops there: its program is never run."}`,
    `3. Last, attach it with the \`plugin_attach\` tool: \`{"kind": "${kind}", "path": "<the plugin's folder${kind === "sandbox" ? " or program" : ""}, a full path on the hub's machine>", "name": "<optional>"${kind === "sandbox" ? ', "use_for_heavy_jobs": <true if I want heavy jobs to run there>' : ""}}\`. The hub validates it again before it attaches it and asks me first; if it refuses, it lists each failed check with its detail: fix those and run the harness again.`,
    kind === "sandbox"
      ? "Never paste a key into the plugin, a file or a message: I give the key when it is attached, and the hub keeps it."
      : "Never write a sign-in into the plugin or a file: I paste each one when I add a channel with it, and the hub keeps it.",
  ].join("\n");

/** Assistant: a channel plugin that carries messages for a service people write on. */
export function newChannelPlugin(): BriefWith {
  return {
    project: null,
    kind: "New channel plugin",
    title: "Build a channel plugin",
    facts: [],
    instruction:
      "Build and verify a pill.dev channel plugin for the service I describe: receive messages, send replies and report delivery, declare each sign-in and setting it needs with a plain label, and declare how it waits for a burst of messages (its debounce). " +
      "Give its manifest a `setup_url`: the service's dashboard page where I get the keys it asks for. Have its health report its plan as `tier` (`id`, `label`, `source`, the features the plan has in `available`, and each one it lacks in `unavailable` with a plain-English `reason`), so pill.dev shows what the plan can do and never offers what it can't. " +
      `Attach it when every check passes. ${ASK_SECRETS}`,
    prompt: "Which service do people write to you on?",
    context:
      "Build it as a channel plugin folder holding `pill-plugin.json` (kind `channel`) and its program, on the channel plugin protocol below, and keep it conformant: every probe of the conformance check must pass.\n\n" +
      ATTACH_STEPS("channel") +
      "\n\n" +
      OUTBOUND_ONLY +
      "\n\n# Channel plugin protocol\n\n" +
      channelSpec +
      "\n\n# Manifest schema (pill-plugin.json, the channel kind)\n\n```json\n" +
      channelSchema() +
      "\n```",
  };
}

/** How a new channel gets its messages: it reaches out, and Pill takes no webhooks. */
const OUTBOUND_ONLY =
  "It reaches out for messages: its manifest's `capabilities.inbound` is `poll` or `socket`, it answers `backfill`, and it declares no `webhook_secret` sign-in and no `public_webhook` permission. Pill takes no webhooks; the protocol's webhook section is legacy, for plugins that already use it.";

/**
 * The channel kind's slice of the manifest schema: the whole schema covers every kind, and a channel's agent needs only
 * its own part. The shared fields say only what they are for a channel, `kind` is `channel`, the legacy webhook fields
 * are refused, and only the `$defs` it reaches are kept. Keep it alike with `pill_plugin::brief::channel_slice`
 * (`crates/plugin/src/brief.rs`), which makes it for the hub's own brief: `tests/schema_validation.rs` checks each
 * string and list set here against it word for word.
 */
export function channelSchema(full: string = manifestSchema): string {
  type Json = Record<string, unknown>;
  const whole = JSON.parse(full) as Json;
  const properties = structuredClone(whole.properties) as Json;
  const at = (path: string[]): Json | undefined =>
    path.reduce<Json | undefined>((node, key) => node?.[key] as Json | undefined, properties);
  const set = (path: string[], value: unknown) => {
    const parent = at(path.slice(0, -1));
    const last = path[path.length - 1];
    if (parent && last && last in parent) parent[last] = value;
  };
  set(["kind"], { const: "channel" });
  set(["spec", "description"], "The newest protocol version the plugin speaks (2 today; 1 still spoken). A plugin that says only this speaks only it.");
  set(["run", "description"], "The program the channel runs.");
  set(["capabilities", "description"], "What the channel does, declared, never guessed.");
  set(["capabilities", "properties", "inbound"], {
    enum: ["poll", "socket"],
    description: "How messages reach it: it polls the provider or keeps a socket open to it, outbound only. Pill takes no webhooks.",
  });
  set(["auth", "type"], "array");
  set(["auth", "description"], "What the channel needs to sign in: named fields, each a `secret` the member pastes, an `oauth` sign-in, or a `pairing` (a QR or a code shown to the member).");
  set(["auth", "items", "properties", "kind"], { enum: ["secret", "oauth", "pairing"] });
  set(["auth", "items", "properties", "verify"], false);
  set(["permissions", "properties", "public_webhook"], false);

  const slice: Json = {
    $schema: whole.$schema,
    $id: String(whole.$id).replace(".schema.json", ".channel.schema.json"),
    title: "Pill channel plugin manifest (pill-plugin.json, kind channel)",
    description: "The channel kind's slice of pill-plugin.schema.json (docs/plugins/channel.md). A new channel reaches out (poll or socket) and takes no webhooks.",
    type: whole.type,
    required: whole.required,
    properties,
    allOf: [{ $ref: "#/$defs/channel" }],
  };
  const defs = (whole.$defs ?? {}) as Json;
  const refs = (node: unknown): string[] =>
    JSON.stringify(node)
      .match(/"\$ref":"#\/\$defs\/[^"/]+/g)
      ?.map((ref) => ref.slice('"$ref":"#/$defs/'.length)) ?? [];
  const reached = new Set<string>();
  const pending = refs(slice);
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    if (reached.has(name)) continue;
    reached.add(name);
    if (name in defs) pending.push(...refs(defs[name]));
  }
  slice.$defs = Object.fromEntries(Object.entries(defs).filter(([name]) => reached.has(name)));
  return JSON.stringify(slice, null, 2);
}

/**
 * A brief with what goes with it on Start and is never drawn: the technical part an agent needs (an API's text, the
 * check it runs) and the member never has to read. `briefText` sends it after the instruction.
 */
export type BriefWith = Brief & { context?: string };

/**
 * Places, Cloud sandboxes: a sandbox plugin on the Pill Sandbox Plugin API. The instruction on screen says what is
 * asked in words; the spec and the check the agent runs go in `context`, sent only on Start.
 */
export function newSandboxPlugin(spec: string): BriefWith {
  return {
    project: null,
    kind: "New sandbox plugin",
    title: "Build a sandbox plugin",
    facts: [],
    instruction: `Build a sandbox plugin for the cloud I describe, declaring only what it really reports, and attach it as a cloud sandbox once every check passes. Give its manifest a \`setup_url\` (the cloud's dashboard page where I make its key), and have its health report its plan as \`tier\` (what the plan can run in \`available\`, and what it can't in \`unavailable\` with a plain-English reason). ${ASK_SECRETS}`,
    prompt: "Which cloud or service should run your sandboxes?",
    context:
      "Build it on the Pill Sandbox Plugin API below: a folder holding `pill-plugin.json` and its program, or a program alone named `pill-sandbox-<service>`.\n\n" +
      "The folder's manifest, `pill-plugin.json`:\n```json\n" +
      '{ "id": "dev.example.lab", "name": "Lab Boxes", "version": "1.0.0", "kind": "sandbox",\n  "run": { "command": "./bin/provider" }, "secrets": ["LAB_KEY"] }\n' +
      "```\n" +
      "Its rules: `kind` is `sandbox`; `id` is reverse-DNS; `name` is not empty; `version` is `x.y.z`; `run.command` stays inside the folder (no `..`, not absolute, no symlink leading out) and can be run; each name in `secrets` is an environment variable name. " +
      "The program must answer `describe` (API 1) within its time, exit non-zero with a JSON `error` on stdout for an unknown command, and never print its secret. If it reports `active_count`, `count` must answer with the key.\n\n" +
      ATTACH_STEPS("sandbox") +
      "\n\n# Pill Sandbox Plugin API\n\n" +
      spec,
  };
}
