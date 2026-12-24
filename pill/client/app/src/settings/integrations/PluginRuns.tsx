// Settings → Integrations: what one of the member's own plugins runs (INTEGRATIONS_UNIFIED_SPEC 5.3, 7.3), read from
// the manifest the hub checked or keeps. In full under Add custom plugin's check and on the plugin's page: its command
// line, variables, install, triggers, its sign-in and check steps (run outside the limits agents are held to), what
// each profile adds, the variables its secrets reach it in (names alone), whether other machines may call it and the
// hosts they reach, and its manifest's hash. Approve's confirm keeps what decides it.
//
// The words are pure (`runLine`, `installSays`, `everySays`, `setupSays`, `otherMachinesSays`, `runsFacts`) so the
// tests read them without a page; `PluginRunsSection` lays them out as Facts, each value that is code on a line of its
// own. Every code string is drawn through `visible`, so a control, bidi, zero-width, line-separator or blank-looking
// filler character is shown as an escape, never hidden or reordering what is around it.

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Facts } from "../../kit";
import type { Fact } from "../../kit";
import { LSection } from "../DetailParts";
import type { PluginRuns } from "./types";

/**
 * Text with every C0 or C1 control, every format character (bidi marks, zero-width ones), the line and paragraph
 * separators, and the fillers that draw as blank (Hangul's, Braille's) shown as `\u{…}`.
 */
export function visible(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\p{Cf}\u2028\u2029\u115f\u1160\u3164\uffa0\u2800]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
}

/** A word a shell would read as one: left as it is, else in single quotes; anything unseen shown as an escape. */
export function shellWord(w: string): string {
  const v = visible(w);
  return /^[\w@%+=:,./{}-]+$/.test(v) ? v : `'${v.replaceAll("'", `'\\''`)}'`;
}

/** What it runs, as one command line: its program and the arguments always passed first, or a hosted server's address. */
export function runLine(r: Pick<PluginRuns, "mode" | "command" | "args" | "remote_mcp_url">): string {
  if (r.mode === "remote_mcp") return visible(r.remote_mcp_url ?? "");
  return [r.command ?? "", ...r.args].filter(Boolean).map(shellWord).join(" ");
}

/** A setup step, as a member reads it. */
export const STEP_WORDS: Record<string, string> = {
  login: "Sign in",
  test: "Check",
  test_cleanup: "Clean up after the check",
  logout: "Sign out",
  vault_unlock: "Unlock its vault",
  extension_daemon: "Start the extension's helper",
  extension_stop: "Stop the helper",
  extension_pair: "Pair the extension",
  extension_pair_replace: "Pair it again",
  extension_verify: "Check the pairing",
  extension_browsers: "List browsers",
  extension_smoke_test: "Try the extension",
  extension_smoke_cleanup: "Clean up after trying it",
  extension_revoke: "Unpair every browser",
  extension_revoke_one: "Unpair one browser",
};

/** A setup step's name, with its way in where there are several. */
export function setupSays(s: PluginRuns["setup"][number]): string {
  const word = STEP_WORDS[s.step] ?? s.step;
  return s.provider ? `${word}, ${visible(s.provider)}` : word;
}

/** What a setup step runs: the program with its own arguments and the step's, or the MCP tool it calls. */
export function setupLine(r: Pick<PluginRuns, "mode" | "command" | "args">, s: PluginRuns["setup"][number]): string {
  if (s.mcp_tool) return [visible(s.mcp_tool), ...s.args.map(visible)].join(" ");
  return runLine({ mode: "cli", command: r.command, args: [...r.args, ...s.args] });
}

/** How many setup steps, in words. */
export const stepsSays = (n: number): string => (n === 1 ? "1 step" : `${n} steps`);

/** A platform as a member reads it. */
export const PLATFORM_WORDS: Record<string, string> = {
  darwin_arm64: "macOS, Apple silicon",
  darwin_x86_64: "macOS, Intel",
  linux_x86_64: "Linux, x86-64",
  linux_arm64: "Linux, Arm",
  windows_x86_64: "Windows",
};

/** What installing it does, in one sentence. */
export function installSays(i: PluginRuns["install"], command = ""): string {
  if (!i) return "Nothing";
  const pkg = i.package ?? command;
  const v = i.version ?? "";
  switch (i.strategy) {
    case "github_release":
      return v ? `Downloads version ${v}, checked by SHA-256` : "Downloads it, checked by SHA-256";
    case "npm":
      return `npm package ${pkg}${v ? `@${v}` : ""}, scripts off`;
    case "uv":
      return `Python package ${pkg}${v ? `==${v}` : ""}, with uv`;
    case "cargo":
      return `Rust crate ${pkg}${v ? ` ${v}` : ""}, with cargo`;
    case "brew_fallback":
      return `Homebrew package ${pkg}${v ? `, version ${v}` : ""}`;
    case "system_binary":
      return pkg ? `Nothing: uses ${pkg} already on the machine` : "Nothing: uses a program already on the machine";
    case "remote_mcp":
      return "Nothing: the server is hosted";
    default:
      return [i.strategy, pkg, v].filter(Boolean).join(" ");
  }
}

/** How often a poll runs, or that a stream listens. */
export function everySays(t: PluginRuns["triggers"][number]): string {
  if (t.kind === "stream") return "Listens";
  const s = t.every_secs;
  if (!s) return "Polls";
  if (s % 3600 === 0) return `Polls every ${s / 3600} h`;
  if (s % 60 === 0) return `Polls every ${s / 60} min`;
  return `Polls every ${s} s`;
}

/** What a hosted server's Other machines fact says: the hub calls it itself, for every machine (r1). */
export const HOSTED_EVERYWHERE = "Hosted server, all machines";

/**
 * Whether other machines may call it, as a fact: a hosted server's is the hub's own call for every machine (r1); one
 * kept to its own machine (`local_host_only`) as an MCP server runs there unconfined, and says so.
 */
export function otherMachinesSays(allowed: boolean, machine: string, r?: Pick<PluginRuns, "mode" | "local_host_only">): string {
  if (r?.mode === "remote_mcp") return HOSTED_EVERYWHERE;
  if (!allowed) return "Cannot call it";
  return r?.local_host_only && r.mode === "stdio_mcp" ? `Can call it through ${machine}, not sandboxed` : `Can call it through ${machine}`;
}

/** A value of code, a line each. */
function Lines(props: { lines: readonly (JSX.Element | string)[] }): JSX.Element {
  return (
    <span class="um-int-runs">
      <For each={props.lines}>{(l) => <span class="um-int-runs-l">{l}</span>}</For>
    </span>
  );
}

/** What the setup steps' fact says under them. */
export const SETUP_HELP = "Run when you set it up, outside the limits agents are held to.";

/** What the secret variables' fact says under them. */
export const SECRETS_HELP = "Names only. Values stay in the keystore.";

/** What the hosts' fact says under them. */
export const NETWORK_HELP = "What a call from another machine may reach, plus the site or server a profile names.";

/**
 * The facts: Runs, Variables, Installs, Triggers, Sign-in and checks, Profile files, More variables, Secret variables,
 * Other machines, Network and Manifest. `brief` (Approve's confirm) keeps what decides it: Runs, Installs, how many setup steps, Other
 * machines and the hash's first 12 characters; the page and the check show it all. `proxyAllowed`: what holds on its
 * page (the owner's switch, where its machine lets a call in), over the hub's default on.
 */
export function runsFacts(r: PluginRuns, opts: { machine: string; hash?: string; brief?: boolean; hashHelp?: string; proxyAllowed?: boolean }): Fact[] {
  const code = (s: string) => <code>{visible(s)}</code>;
  const env = Object.entries(r.env_overrides);
  const i = r.install;
  const others = opts.proxyAllowed ?? r.proxy_allowed;
  const facts: Fact[] = [{ k: r.mode === "remote_mcp" ? "Server" : "Runs", v: code(runLine(r)), long: true }];
  if (env.length && !opts.brief) facts.push({ k: "Variables", v: <Lines lines={env.map(([k, v]) => code(`${k}=${v}`))} />, long: true });
  const downloads = opts.brief ? [] : (i?.downloads ?? []).map((d) => <>{`${PLATFORM_WORDS[d.platform] ?? visible(d.platform)}: `}{code(d.url)}</>);
  const bounds = opts.brief ? [] : (i?.constraints ?? []).map(code);
  facts.push({ k: "Installs", v: downloads.length || bounds.length ? <Lines lines={[installSays(i, r.command), ...downloads, ...bounds]} /> : installSays(i, r.command), long: downloads.length > 0 || bounds.length > 0 });
  if (r.triggers.length && !opts.brief) {
    facts.push({
      k: "Triggers",
      v: <Lines lines={r.triggers.flatMap((t) => [`${visible(t.name)}. ${everySays(t)}`, <code>{runLine({ mode: "cli", command: r.command, args: [...r.args, ...t.args] })}</code>])} />,
      long: true,
    });
  }
  if (r.setup.length && opts.brief) facts.push({ k: "Sign-in and checks", v: stepsSays(r.setup.length) });
  if (r.setup.length && !opts.brief) {
    facts.push({ k: "Sign-in and checks", v: <Lines lines={r.setup.flatMap((x) => [setupSays(x), <code>{setupLine(r, x)}</code>])} />, long: true, help: SETUP_HELP });
  }
  if (r.seed_files.length && !opts.brief) facts.push({ k: "Profile files", v: <Lines lines={r.seed_files.map(code)} />, long: true });
  if (r.extra_envs.length && !opts.brief) facts.push({ k: "More variables", v: <Lines lines={r.extra_envs.map(code)} />, long: true });
  if (r.secret_envs.length && !opts.brief) facts.push({ k: "Secret variables", v: <Lines lines={r.secret_envs.map(code)} />, long: true, help: SECRETS_HELP });
  facts.push({ k: "Other machines", v: otherMachinesSays(others, opts.machine, r) });
  if (others && r.mode !== "remote_mcp" && !opts.brief) {
    facts.push(r.network_hosts.length ? { k: "Network", v: <Lines lines={r.network_hosts.map(code)} />, long: true, help: NETWORK_HELP } : { k: "Network", v: "None", help: NETWORK_HELP });
  }
  if (opts.hash) facts.push({ k: "Manifest", v: code(opts.brief ? `${opts.hash.slice(0, 19)}…` : opts.hash), long: !opts.brief, ...(opts.hashHelp ? { help: opts.hashHelp } : {}) });
  return facts;
}

/** The section, where the hub said what it runs. */
export function PluginRunsSection(props: { runs?: PluginRuns; machine: string; hash?: string; hashHelp?: string; proxyAllowed?: boolean; id?: string }): JSX.Element {
  return (
    <Show when={props.runs}>
      {(r) => (
        <LSection name="What it runs" id={props.id} class="um-int-runs-sec">
          <Facts label="What it runs" facts={runsFacts(r(), { machine: props.machine, hash: props.hash, hashHelp: props.hashHelp, proxyAllowed: props.proxyAllowed })} />
        </LSection>
      )}
    </Show>
  );
}
