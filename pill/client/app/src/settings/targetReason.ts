// Why a target takes no run now, in the app's language. The hub says it in English beside the target (`places.targets`
// `reason`: `proto/src/targets.rs` `node_blocked`, `hub/src/targets.rs`, `hub/src/sandboxes.rs` `program_of`), and a
// machine why it runs no Isolated VM (`node/src/vm`, `platform/src/vm.rs`), so each is known by its words there, which
// `test/i18n-wave-i8a.test.mjs` holds to the source. In English, and for one it does not know (a plugin's own), it is as
// the hub wrote it.

import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/settingsInline";

/**
 * A name, never past the `; ` that parts one provider's reason from the next's nor the `: ` after a provider's own name, so
 * no list is read as one reason; and the shortest that reads: an operator's own words may hold the same ones again.
 */
const reason = (words: string, stops = "; |: "): RegExp => new RegExp(`^${words.replace("NAME", `((?:(?!${stops}).)+?)`)}$`, "s");
/** One that opens with its own words, where a list opens with a provider's name: a `: ` in it is the name's own (`Office: Mac mini`). */
const opens = (words: string): RegExp => reason(words, "; ");
const REASONS: ReadonlyArray<readonly [RegExp, (m: RegExpExecArray) => string]> = [
  [reason("the hub is paused"), () => t("settingsInline.target.hubPaused")],
  [opens("this thread runs on NAME and stays there"), (m) => t("settingsInline.target.stays", { name: m[1]! })],
  [/^a thread inside an Isolated VM cannot move out\b/, () => t("settingsInline.target.vmOnly")],
  [reason("none of its sandbox providers runs threads"), () => t("settingsInline.target.noneRuns")],
  [opens("no NAME sandbox is connected yet"), (m) => t("settingsInline.target.noSandbox", { name: m[1]! })],
  [opens("no NAME sandbox is connected for threads yet; jobs run in one made on demand"), (m) => t("settingsInline.target.jobsOnly", { name: m[1]! })],
  [reason("NAME is paused by its operator \\(.*\\)"), (m) => t("settingsInline.target.byOperator", { name: m[1]! })],
  [reason("its plugin cannot be run on the hub's machine \\(.*\\)"), () => t("settingsInline.target.pluginStuck")],
  [reason("NAME is not installed on the hub's machine \\(.*\\)"), (m) => t("settingsInline.target.notInstalled", { name: m[1]! })],
  [reason("NAME is offline"), (m) => t("settingsInline.target.offline", { name: m[1]! })],
  [reason("NAME is paused"), (m) => t("settingsInline.target.paused", { name: m[1]! })],
  [reason("NAME is off"), (m) => t("settingsInline.target.off", { name: m[1]! })],
];
/** Why a machine runs no Isolated VM: whole sentences of the node's, each as it stands there. */
const MACHINE: Readonly<Record<string, () => string>> = {
  "This machine does not offer hardware virtualization": () => t("settingsInline.vmWhy.noHardware"),
  "pill is not allowed to use hardware virtualization on this machine yet": () => t("settingsInline.vmWhy.notAllowed"),
  "Folder sharing for VMs is not installed on this machine": () => t("settingsInline.vmWhy.noSharing"),
  "Virtualization runtime is not installed on this machine": () => t("settingsInline.vmWhy.noRuntime"),
  "The Windows Hypervisor Platform is turned off on this machine": () => t("settingsInline.vmWhy.noWhp"),
  "This machine cannot seal an Isolated VM off, so it runs none": () => t("settingsInline.vmWhy.noConfinement"),
  "The virtualization runtime on this machine is not responding": () => t("settingsInline.vmWhy.notAnswering"),
  "This machine cannot run an Isolated VM right now": () => t("settingsInline.vmWhy.notNow"),
  "This Mac cannot run an Isolated VM right now": () => t("settingsInline.vmWhy.notNowMac"),
  "Guest image is not installed on this machine yet": () => t("settingsInline.vmWhy.noImage"),
  "The guest image on this machine is built for another kind of processor": () => t("settingsInline.vmWhy.otherArch"),
  "The guest image on this machine is incomplete": () => t("settingsInline.vmWhy.incomplete"),
  "The guest image on this machine has no kernel an Intel Mac can boot: install a newer one": () => t("settingsInline.vmWhy.noIntelKernel"),
  "Downloading guest image…": () => t("settingsInline.vmWhy.gettingImage"),
  "The guest image could not be downloaded. It will be tried again later": () => t("settingsInline.vmWhy.imageNotGot"),
  "Downloading the agents that run in an Isolated VM…": () => t("settingsInline.vmWhy.gettingAgents"),
  "The agents that run in an Isolated VM could not be downloaded. It will be tried again later": () => t("settingsInline.vmWhy.agentsNotGot"),
  "The guest image on this machine carries no agent, and an isolated thread's agent runs only in its VM": () => t("settingsInline.vmWhy.noAgent"),
  "The guest image on this machine carries an agent that Pill is still setting up. If this stays, restart Pill on this machine": () => t("settingsInline.vmWhy.agentNotSetUp"),
  "pill's folder on this machine is too deep for an Isolated VM": () => t("settingsInline.vmWhy.tooDeep"),
  "Isolated VMs are not available on this system": () => t("settingsInline.vmWhy.notHere"),
  "Isolated VMs on Windows are built for x86_64 only": () => t("settingsInline.vmWhy.x64Only"),
};

const one = (reason: string): string | undefined => {
  if (Object.hasOwn(MACHINE, reason)) return MACHINE[reason]!();
  for (const [says, said] of REASONS) {
    const m = says.exec(reason);
    if (m) return said(m);
  }
  return undefined;
};

/** Providers tried in order each say their own, by name (`Lab: …; Cloud: …`): each said, or none where one is not known. */
function each(reason: string): string | undefined {
  const out: string[] = [];
  // A `; ` may be an operator's own, within its brackets: a part goes on until it reads.
  let held = "";
  let last = "";
  for (const part of reason.split("; ")) {
    held = held ? `${held}; ${part}` : part;
    // Nor is a `: ` within them the end of a name, and no name goes past a `; `: what is left of an operator's words is none.
    const m = /^((?:(?! is paused by its operator \(|; )[^:])+): (.+)$/s.exec(held);
    const why = m ? one(m[2]!) : undefined;
    if (why === undefined) continue;
    out.push(t("settingsInline.target.of", { name: m![1]!, why }));
    last = m![2]!;
    held = "";
  }
  // What is left with no name before it is no provider's: the end of the last one's brackets, if that still reads with it.
  if (held && (!last || held.includes(": ") || one(`${last}; ${held}`) === undefined)) return undefined;
  return out.join("；");
}

/** The hub's reason, or a machine's, as the app says it. */
export const reasonSaid = (reason: string): string => (localeNow() === "en" ? reason : (each(reason) ?? one(reason) ?? reason));
