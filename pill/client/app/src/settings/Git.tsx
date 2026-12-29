// Git's pages under Integrations (whose first page lists the accounts): a
// guided wizard for GitHub (github.com only), GitLab (cloud or self-hosted)
// and Forgejo (self-hosted),
// that signs in by a CLI on a machine or through Pill (a token, OAuth or
// single sign-on token pasted here, sent once as `token` and kept by the
// hub: never in the record or on the device) and checks the account live
// before it is saved (`git.verify`); and the accounts added, each with its
// state, who uses it, and Remove.

import { For, Show, createEffect, createMemo, createSignal, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { isMachine } from "@pill/sync";
import { read, useRows, useRowsLoaded } from "../sync";
import { Ic, str } from "../ui";
import { plainWords } from "../shell/refusals";
import { FormRow, Help, SelectIn, TextIn, Why, uid, useAct } from "./Form";
import { AccessSection, LActs, LDanger, LEmpty, LPage, LRow, LRows, LSection, SaveBar } from "./DetailParts";
import { Confirm } from "./Overlay";
import { LOST_TARGET } from "../thread/lostTarget";
import { shared, titleOf, notFound } from "./shared";
import type { GoTo } from "./areaPage";
import { STATUS_WORD } from "./integrations/types";
import "../design/memory.css";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";
import { factComma } from "./commas";

type ForgeKey = "github" | "gitlab" | "forgejo";
const FORGE: Record<string, string> = { github: "GitHub", gitlab: "GitLab", forgejo: "Forgejo", get other() { return t("settingsInline.git.anotherForge"); } };
const CLOUD: Record<string, string> = { github: "github.com", gitlab: "gitlab.com" };
const CLI: Record<string, string> = { github: "gh", gitlab: "glab", forgejo: "fj" };
const WHERE: Record<ForgeKey, string> = { github: "github.com", get gitlab() { return t("settingsInline.git.cloudSelfHosted"); }, get forgejo() { return t("settingsInline.git.selfHosted"); } };
const HOW = (): Record<string, string> => ({ cli: t("settingsInline.git.cli"), token: t("settingsInline.auth.token"), oauth: t("settingsInline.git.oauth"), sso: t("settingsInline.git.sso") });

const hostOf = (g: Row) => str(g.host) || CLOUD[str(g.forge)] || str(g.base_url);
/** A Git account by name: its login on its host (`octo on github.com`). */
export const gitLabel = (g: Row) => t("settingsInline.git.on", { login: str(g.login), hostOf: hostOf(g) });

/** What is wrong with a self-hosted forge's address, as the hub would refuse it; "" when it is right. */
export function addressProblem(url: string): string {
  const one = url.trim();
  if (!one) return "";
  if (!one.startsWith("https://")) return t("settingsInline.git.startHttps");
  const rest = one.slice("https://".length);
  const host = rest.split("/")[0] ?? "";
  if (!host) return t("settingsInline.git.addHostAfterHttps");
  if (host.includes("@")) return t("settingsInline.git.leaveOutSign");
  if (/[?#]/.test(rest)) return t("settingsInline.git.leaveOutParts");
  if (/\s/.test(rest)) return t("settingsInline.git.leaveOutSpaces");
  return "";
}
const urlHost = (url: string) => (url.trim().slice("https://".length).split("/")[0] ?? "").toLowerCase();

const SAID = (): ReadonlyArray<readonly [RegExp, string | ((m: RegExpMatchArray) => string)]> => [
  [/name the account's login/i, t("settingsInline.git.addLogin")],
  [/reached at its address|names its host, or its address/i, t("settingsInline.git.addForgesAddress")],
  [/address starts with https/i, t("settingsInline.git.addressStartsHttps")],
  [/with no login, query or spaces/i, t("settingsInline.git.useHttpsHostNoSign")],
  [/is not the address's/i, t("settingsInline.git.hostDoesntMatchAddress")],
  [/a host is a name such as/i, t("settingsInline.git.useHostNameLikeGit")],
  [/name the CLI/i, t("settingsInline.git.nameCli")],
  [/name the secret|paste the token|no token/i, t("settingsInline.git.pasteToken")],
  [/is not a Git secret|is kept for (\S+) on ([^\s,:]+)|nothing is kept under the name/i, t("settingsInline.git.pasteTokenAgain")],
  [/(?:the|that) token (?:kept as `[^`]+` )?is ([^\s']+)'s, not ([^\s']+)'s/i, (m) => t("settingsInline.git.tokenSignsNot", { m: m[1]!, m2: m[2]! })],
  [/did not say who the token is/i, t("settingsInline.git.forgeDidntSayWhoToken")],
  [/^(\S+) on (.+?) is signed in to (\S+) as (\S+), not (\S+)$/, (m) => t("settingsInline.git.signedNot", { m: m[1]!, m2: m[2]!, m3: m[4]!, m4: m[5]! })],
  [/^(\S+) on (.+?) is not signed in to (\S+)$/, (m) => t("settingsInline.git.isntSigned", { m: m[1]!, m2: m[2]!, m3: m[3]! })],
  [/^(\S+) is not on (.+)$/, (m) => t("settingsInline.git.isnt", { m: m[1]!, m2: m[2]! })],
  [/^(\S+) on ([^:]+): /, (m) => t("settingsInline.git.didntAnswer", { m: m[1]!, m2: m[2]! })],
  [/is not a paired machine/i, t("settingsInline.git.machineIsntPaired")],
  [/^(.+?) is not connected/i, (m) => t("settingsInline.git.offline", { m: m[1]! })],
  [/no forge shape|API shape/i, t("settingsInline.git.hubCantCheckForgeYet")],
  [/\b(401|403)\b|unauthori[sz]ed|forbidden|bad credentials/i, t("settingsInline.git.forgeRefusedToken")],
  [/timed? ?out|connect|dns|resolve|unreachable|error sending request/i, t("settingsInline.git.couldntReachForge")],
];

/** The hub's words on a Git account, said plainly. */
export function gitWords(reason: unknown, fallback = t("settingsInline.git.couldntSign")): string {
  const r = str(reason).trim();
  if (!r) return fallback;
  for (const [re, words] of SAID()) {
    const m = r.match(re);
    if (m) return typeof words === "string" ? words : words(m);
  }
  return plainWords(r, fallback);
}

/** Why a Git account fails, beside its state: the hub's words with no full stop, the same in a list and on its page. */
export const gitReason = (reason: unknown): string => gitWords(reason, t("settingsInline.git.notSigning")).replace(/\.$/, "");

/** One choice of the wizard's: a flat row with its radio on the start edge, its name and an optional second line. */
function GitOpt(props: { name: string; value: string; current: string; title: string; sub?: string; onPick: (v: string) => void }): JSX.Element {
  return (
    <li>
      <label class={{ "us-row gw-opt": true, on: props.current === props.value }}>
        <input type="radio" name={props.name} value={props.value} checked={props.current === props.value} onChange={() => props.onPick(props.value)} />
        <span class="us-row-t">
          <span class="us-row-n">{props.title}</span>
          <Show when={props.sub}>
            <span class="us-row-s">{props.sub}</span>
          </Show>
        </span>
      </label>
    </li>
  );
}

/** A set of the wizard's choices: flat rows under the section's name, a hairline between each. */
function GitOpts(props: { legend: string; children: JSX.Element }): JSX.Element {
  return (
    <fieldset class="gw-opts">
      <legend class="sr">{props.legend}</legend>
      <ul class="us-rows">{props.children}</ul>
    </fieldset>
  );
}

type Verified = { ok?: boolean; state?: string; reason?: string | null; checked?: string };

/** A token's field: "Personal access token" for a token, "Token" for OAuth or SSO. */
const tokenLabel = (how: string) => (how === "token" ? t("settingsInline.git.personalAccessToken") : t("settingsInline.auth.token"));

/** The guided add: forge and where, how it signs in (a CLI, or a token pasted), then a live check before Save. */
/** The wizard's steps as their addresses say them: `#/settings/integrations/git/add/<step>`. */
export const GIT_STEPS = ["forge", "sign-in", "check"] as const;

function GitWizard(props: { close: () => void; step: () => number; onStep: (step: number) => void }): JSX.Element {
  const nodes = useRows("node", () => ({ kind: "node", order: [{ field: "name" }] }));
  const live = createMemo(() => nodes().filter(isMachine));
  // The step is the address's (P1-4): Continue, Back and the browser's Back move it, and the wizard is never made
  // again for it. An address past the furthest step reached (a link straight to "check") is put back to that step.
  const [reached, setReached] = createSignal(0);
  const step = () => Math.min(props.step(), reached());
  const setStep = (n: number) => {
    if (n > reached()) setReached(n);
    props.onStep(n);
  };
  createEffect(
    () => props.step() > reached(),
    (over) => void (over && props.onStep(reached())),
  );
  const [forge, setForge] = createSignal<ForgeKey>("github");
  const [where, setWhere] = createSignal<"cloud" | "self">("cloud");
  const [base, setBase] = createSignal("");
  const [how, setHow] = createSignal("cli");
  const [login, setLogin] = createSignal("");
  const [node, setNode] = createSignal("");
  const [program, setProgram] = createSignal("");
  const [token, setToken] = createSignal("");
  const [checking, setChecking] = createSignal(false);
  const [verified, setVerified] = createSignal<Verified | null>(null);
  const [unchecked, setUnchecked] = createSignal(false);
  const { why, busy, act, setWhy } = useAct(() => t("settingsInline.desktopIntegrationSection.notAdded"), (r) => gitWords(r, ""));
  const id = uid("gw");
  // GitHub is github.com only; GitLab is in the cloud or self-hosted; Forgejo is always self-hosted.
  const selfHosted = () => forge() === "forgejo" || (forge() === "gitlab" && where() === "self");
  const host = () => (selfHosted() ? urlHost(base()) : CLOUD[forge()]!);
  const chosenNode = () => node() || str(live()[0]?.id);
  // A token is sent as `token`, beside a sign-in that names nothing: the hub keeps it under a name it picks.
  const signIn = () => (how() === "cli" ? { kind: "cli", node: chosenNode(), program: program().trim() || CLI[forge()]! } : { kind: "app", secret_ref: "", how: how() });
  const args = () => ({
    forge: forge(),
    ...(selfHosted() ? { host: host(), base_url: base().trim().replace(/\/+$/, "") } : {}),
    login: login().trim(),
    sign_in: signIn(),
    ...(how() === "cli" ? {} : { token: token().trim() }),
  });
  // The wizard closes after this: its address moves to Integrations, never back through the steps.
  const reset = () => {
    setReached(0);
    setForge("github");
    setWhere("cloud");
    setBase("");
    setHow("cli");
    setLogin("");
    setNode("");
    setProgram("");
    setToken("");
    setVerified(null);
    setUnchecked(false);
    setWhy("");
  };
  const close = () => {
    reset();
    props.close();
  };
  const addrWhy = () => (selfHosted() ? addressProblem(base()) : "");
  const can0 = () => !selfHosted() || (!!base().trim() && !addrWhy());
  const can1 = () => !!login().trim() && (how() === "cli" ? !!chosenNode() : !!token().trim());
  let asked = 0;
  const verify = async () => {
    const mine = ++asked;
    setVerified(null);
    setUnchecked(false);
    setChecking(true);
    try {
      const a = await read<Verified>("git.verify", args());
      if (mine === asked) setVerified(a);
    } catch (e) {
      if (mine === asked) setVerified({ ok: false, state: "failing", reason: e instanceof Error ? e.message : str(e), checked: "nothing" });
    } finally {
      if (mine === asked) setChecking(false);
    }
  };
  // Continue and Back move the keyboard into the step they open, at its first section's name: the button pressed turns
  // into Save, or waits disabled, and would otherwise drop the focus to the page.
  let wiz: HTMLDivElement | undefined;
  let moved = false;
  const go = (n: number) => {
    moved = true;
    setStep(n);
  };
  createEffect(step, () => {
    if (!moved) return;
    moved = false;
    queueMicrotask(() => {
      const h = wiz?.querySelector<HTMLElement>(".us-sec h2");
      if (!h) return;
      h.tabIndex = -1;
      h.focus();
    });
  });
  const next = () => {
    if (step() === 0 && can0()) go(1);
    else if (step() === 1 && can1()) {
      go(2);
      void verify();
    }
  };
  const back = () => {
    asked++;
    setChecking(false);
    setVerified(null);
    setWhy("");
    go(step() - 1);
  };
  const canSave = () => !busy() && !checking() && (!!verified()?.ok || (verified()?.checked === "nothing" && unchecked()));
  const save = async () => {
    if (!canSave()) return;
    if (await act("git_account.add", args())) close();
  };
  const where2 = () => (selfHosted() ? host() || t("settingsInline.git.forge") : CLOUD[forge()]);
  const steps = () => [t("settingsInline.git.forge2"), t("settingsInline.harnesses.sign2"), t("settingsInline.git.check")];
  return (
    <>
      <div class="gwz" ref={wiz} data-unsaved={step() > 0 ? "" : undefined}>
        <ol class="gw-steps" aria-label={t("settingsInline.updates.steps")}>
          <For each={steps()}>
            {(s, i) => (
              <li class={i() < step() ? "done" : i() === step() ? "cur" : ""} aria-current={i() === step() ? "step" : undefined}>
                <Show when={i() < step()}>
                  <Ic i="i-check" class="ic s" />
                </Show>
                <span>{s}</span>
                <Show when={i() < step()}>
                  <span class="sr">{t("settingsInline.git.done")}</span>
                </Show>
              </li>
            )}
          </For>
        </ol>
        <Show when={step() === 0}>
          <LSection find="Forge" name={t("settingsInline.git.forge2")} id={`${id}-fh`}>
            <GitOpts legend={t("settingsInline.git.forge2")}>
              <For each={["github", "gitlab", "forgejo"] as ForgeKey[]}>{(f) => <GitOpt name={`${id}-f`} value={f} current={forge()} title={FORGE[f]!} sub={WHERE[f]} onPick={(v) => (setForge(v as ForgeKey), setWhere("cloud"))} />}</For>
            </GitOpts>
          </LSection>
          <Show when={forge() === "gitlab"}>
            <LSection find="Host" name={t("settingsInline.git.host")} id={`${id}-wh`}>
              <GitOpts legend={t("settingsInline.git.host")}>
                <GitOpt name={`${id}-w`} value="cloud" current={where()} title={CLOUD[forge()]!} onPick={() => setWhere("cloud")} />
                <GitOpt name={`${id}-w`} value="self" current={where()} title={t("settingsInline.git.selfHosted")} onPick={() => setWhere("self")} />
              </GitOpts>
            </LSection>
          </Show>
          <Show when={selfHosted()}>
            <LSection find="Server" name={t("settingsInline.git.server")} id={`${id}-uh`}>
              <div class="stf dsf">
                <div class="stfb">
                  <FormRow label={t("settingsInline.devices.address")} id={`${id}-u`}>
                    <TextIn id={`${id}-u`} type="url" inputMode="url" value={base()} onInput={setBase} placeholder={forge() === "gitlab" ? "https://gitlab.example.com" : "https://git.example.com"} required code why={addrWhy() ? `${id}-ue` : undefined} />
                  </FormRow>
                </div>
              </div>
              <Show when={addrWhy()}>
                <p class="why gwwhy" id={`${id}-ue`} role="alert">
                  {addrWhy()}
                </p>
              </Show>
            </LSection>
          </Show>
        </Show>
        <Show when={step() === 1}>
          <LSection find="Signs in with" name={t("settingsInline.git.signs")} id={`${id}-sh`}>
            <GitOpts legend={t("settingsInline.git.signs")}>
              <GitOpt name={`${id}-s`} value="cli" current={how()} title={t("settingsInline.git.cliMachine")} sub={t("settingsInline.git.alreadySigned", { cli: CLI[forge()]! })} onPick={(v) => setHow(v)} />
              <GitOpt name={`${id}-s`} value="token" current={how()} title={t("settingsInline.auth.token")} onPick={(v) => setHow(v)} />
              <GitOpt name={`${id}-s`} value="oauth" current={how()} title={t("settingsInline.git.oauth")} onPick={(v) => setHow(v)} />
              <GitOpt name={`${id}-s`} value="sso" current={how()} title={t("settingsInline.git.sso")} onPick={(v) => setHow(v)} />
            </GitOpts>
          </LSection>
          <LSection find="Account" name={t("settingsInline.harnesses.account")} id={`${id}-ah`}>
            <div class="stf dsf">
              <div class="stfb">
                <FormRow label={t("settingsInline.git.login")} id={`${id}-l`}>
                  <TextIn id={`${id}-l`} value={login()} onInput={setLogin} placeholder={t("settingsInline.git.login2")} required code />
                </FormRow>
                <Show when={how() === "cli"}>
                  <Show when={live().length} fallback={<p class="us-none">{t("settingsInline.git.pairMachineFirst")}</p>}>
                    <FormRow label={t("settingsInline.projectPage.machine")} id={`${id}-n`}>
                      <SelectIn id={`${id}-n`} value={chosenNode()} options={live().map((n) => ({ value: str(n.id), name: str(n.name) }))} onChange={setNode} />
                    </FormRow>
                  </Show>
                  <FormRow label={t("settingsInline.git.cli")} id={`${id}-c`}>
                    <TextIn id={`${id}-c`} value={program()} onInput={setProgram} placeholder={CLI[forge()]} code />
                  </FormRow>
                </Show>
                <Show when={how() !== "cli"}>
                  <FormRow label={tokenLabel(how())} id={`${id}-k`}>
                    <TextIn id={`${id}-k`} type="password" value={token()} onInput={setToken} required />
                  </FormRow>
                </Show>
              </div>
            </div>
          </LSection>
        </Show>
        <Show when={step() === 2}>
          <LSection find="Check" name={t("settingsInline.git.check")} id={`${id}-ch`}>
            {/* What the live check says, flat on the column's start edge: no card around it. */}
            <div class={{ "gw-status": true, ok: !!verified()?.ok, bad: !!verified() && !verified()!.ok }} role="status" aria-live="polite">
              <Show when={!checking()} fallback={<span class="gw-wait">{t("settingsInline.updates.checking")}</span>}>
                <Show when={verified()}>
                  {(v) => (
                    <>
                      <Ic i={v().ok ? "i-check" : "i-warn"} class="ic s" />
                      <span>{v().ok ? t("settingsInline.git.signed", { login: login().trim(), where2: where2()! }) : gitWords(v().reason)}</span>
                    </>
                  )}
                </Show>
              </Show>
            </div>
            <LRows label={t("settingsInline.git.accountSummary")}>
              <LRow find="Forge" name={t("settingsInline.git.forge2")} value={`${FORGE[forge()]}${factComma()}${where2()}`} />
              <LRow find="Login" name={t("settingsInline.git.login")} value={login().trim()} />
              <LRow find="Signs in" name={t("settingsInline.git.signs2")} value={how() === "cli" ? t("settingsInline.git.on2", { program: (program().trim() || CLI[forge()])!, name: str(live().find((n) => n.id === chosenNode())?.name) }) : HOW()[how()]} />
            </LRows>
            <Show when={verified() && verified()!.checked === "nothing"}>
              <label class="gwun">
                <input type="checkbox" checked={unchecked()} onChange={(e) => setUnchecked(e.currentTarget.checked)} />
                <span>{t("settingsInline.git.saveWithoutCheck")}</span>
              </label>
            </Show>
            <Show when={verified() && !verified()!.ok && !checking()}>
              <LActs>
                <button type="button" class="u-btn" onClick={() => void verify()}>
                  {t("settingsInline.places.checkAgain")}
                </button>
              </LActs>
            </Show>
          </LSection>
        </Show>
        <Why why={why()} />
      </div>
      <div class="us-acts gw-acts">
        <button type="button" class="u-btn" onClick={() => (step() ? back() : close())}>
          {step() ? t("settingsInline.places.back") : t("settingsInline.form.cancel")}
        </button>
        <Show
          when={step() === 2}
          fallback={
            <button type="button" class="u-btn pri" disabled={step() === 0 ? !can0() : !can1()} onClick={next}>
              {t("settingsInline.places.continue")}
            </button>
          }
        >
          <button type="button" class="u-btn pri" disabled={!canSave()} onClick={() => void save()}>
            {t("settingsInline.settings.save")}
          </button>
        </Show>
      </div>
    </>
  );
}

/**
 * A CLI account's machine the machines no longer list (a provider's sandbox, an Agent-Managed server, one revoked):
 * kept as the select's option so the page says it, never the first machine in its place. Its name while the node
 * stands, else "No longer available". Undefined for one still listed.
 */
export function missingMachine(chosen: string, live: readonly Row[], nodes: readonly Row[]): { value: string; name: string } | undefined {
  if (!chosen || live.some((n) => str(n.id) === chosen)) return undefined;
  const saved = nodes.find((n) => str(n.id) === chosen);
  return { value: chosen, name: (saved && !saved.revoked && str(saved.name)) || LOST_TARGET };
}

/**
 * How an account signs in, edited right on its page: its login and how it signs in. A token kept already shows
 * empty: left empty it stays, pasted it is replaced (sent once as `token`). Moving from a CLI to a token needs one
 * pasted. Save and Reset show once something changed.
 */
function Connection(props: { account: Row }): JSX.Element {
  const g = () => props.account;
  const nodes = useRows("node", () => ({ kind: "node", order: [{ field: "name" }] }));
  const live = createMemo(() => nodes().filter(isMachine));
  const si = () => (g().sign_in ?? {}) as Row;
  const was = {
    login: () => str(g().login),
    how: () => (si().kind === "cli" ? "cli" : str(si().how) || "token"),
    node: () => str(si().node),
    program: () => str(si().program),
  };
  // What the member changed, null where untouched: the page shows the record's value until then.
  const [login, setLogin] = createSignal<string | null>(null);
  const [how, setHow] = createSignal<string | null>(null);
  const [node, setNode] = createSignal<string | null>(null);
  const [program, setProgram] = createSignal<string | null>(null);
  const [token, setToken] = createSignal("");
  const v = {
    login: () => login() ?? was.login(),
    how: () => how() ?? was.how(),
    node: () => node() ?? was.node(),
    program: () => program() ?? was.program(),
  };
  const { why, busy, act, setWhy } = useAct(() => t("settingsInline.form.notChanged"), (r) => gitWords(r, ""));
  const id = uid("ge");
  const chosenNode = () => v.node() || str(live()[0]?.id);
  // The machine it signs in on as the page first shows it: a CLI account with none recorded shows the first machine,
  // and that alone is no change.
  const wasNode = () => was.node() || str(live()[0]?.id);
  // The token the account signs in with now, kept by the hub (its name is the hub's, never shown).
  const keptRef = () => (si().kind === "app" || si().kind === "token" ? str(si().secret_ref) : "");
  const pasted = () => token().trim();
  const dirty = () => v.login() !== was.login() || v.how() !== was.how() || (v.how() === "cli" && (chosenNode() !== wasNode() || v.program() !== was.program())) || !!pasted();
  const signIn = () => (v.how() === "cli" ? { kind: "cli", node: chosenNode(), program: v.program().trim() } : { kind: "app", secret_ref: pasted() ? "" : keptRef(), how: v.how() });
  const can = () => !!v.login().trim() && (v.how() === "cli" ? !!chosenNode() : !!pasted() || !!keptRef());
  const reset = () => {
    setLogin(null);
    setHow(null);
    setNode(null);
    setProgram(null);
    setToken("");
    setWhy("");
  };
  const save = async () => {
    if (!dirty() || !can() || busy()) return;
    if (await act("git_account.update", { git_account: str(g().id), login: v.login().trim(), sign_in: signIn(), ...(v.how() !== "cli" && pasted() ? { token: pasted() } : {}) })) reset();
  };
  return (
    <LSection
      find="Connection" name={t("settingsInline.devices.connection")}
      id={`${id}-h`}
      note={
        <Help id={`${id}-t`} label={t("settingsInline.devices.connection")}>
          {t("settingsInline.git.loginActsHowPillSigns")}
        </Help>
      }
    >
      <form
        class="stf dsf"
        aria-label={t("settingsInline.git.change", { login: str(g().login) })}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div class="stfb">
          <FormRow label={t("settingsInline.git.login")} id={`${id}-l`}>
            <TextIn id={`${id}-l`} value={v.login()} onInput={setLogin} required code />
          </FormRow>
          <FormRow label={t("settingsInline.git.signs2")} id={`${id}-s`}>
            <SelectIn id={`${id}-s`} value={v.how()} options={Object.entries(HOW()).map(([value, name]) => ({ value, name: value === "cli" ? t("settingsInline.git.cliMachine") : name }))} onChange={setHow} />
          </FormRow>
          <Show when={v.how() === "cli"}>
            <FormRow label={t("settingsInline.projectPage.machine")} id={`${id}-n`}>
              <SelectIn id={`${id}-n`} value={chosenNode()} options={live().map((n) => ({ value: str(n.id), name: str(n.name) }))} missing={missingMachine(chosenNode(), live(), nodes())} onChange={setNode} />
            </FormRow>
            <FormRow label={t("settingsInline.git.cli")} id={`${id}-c`}>
              <TextIn id={`${id}-c`} value={v.program()} onInput={setProgram} placeholder={CLI[str(g().forge)] ?? "gh"} code />
            </FormRow>
          </Show>
          <Show when={v.how() !== "cli"}>
            <FormRow label={tokenLabel(v.how())} id={`${id}-k`}>
              <TextIn id={`${id}-k`} type="password" value={token()} onInput={setToken} placeholder={keptRef() ? t("settingsInline.sandboxes.savedPasteReplace") : ""} />
            </FormRow>
          </Show>
        </div>
        <SaveBar label={t("settingsInline.devices.connection")} dirty={dirty()} busy={busy()} can={can()} why={why()} onReset={reset} onSave={() => void save()} />
      </form>
    </LSection>
  );
}

/** What every Git account's page and row read: who it is, how it signs in, how it stands. */
function useGitAccounts() {
  const { rows: accounts, loaded } = useRowsLoaded("git_account", () => ({ kind: "git_account", order: [{ field: "created_rev" }] }));
  const nodes = useRows("node", () => ({ kind: "node" }));
  const nodeName = (id: string) => str(nodes().find((n) => n.id === id)?.name) || t("settingsInline.git.machine");
  const signInWords = (s: Row | undefined) =>
    s?.kind === "cli" ? t("settingsInline.git.on3", { program: str(s.program) || t("settingsInline.git.cli2"), nodeName: nodeName(str(s.node)) }) : s?.kind === "app" || s?.kind === "token" ? HOW()[str(s.how) || "token"] ?? t("settingsInline.auth.token") : "";
  const of = (id: string) => accounts().find((g) => str(g.id) === id);
  const stateOf = (g: Row) => (g.state === "ok" ? { word: STATUS_WORD.connected } : g.state === "failing" ? { word: STATUS_WORD.attention, line: gitReason(g.reason) } : { word: STATUS_WORD.disconnected, line: t("settingsInline.harnesses.notCheckedYet") });
  return { accounts, loaded, signInWords, of, stateOf };
}

/** The Git accounts the shell titles pages by and counts on the list, read whether or not the area is open (P1-1). */
export const gitRows = shared(() => {
  const g = useRowsLoaded("git_account", () => ({ kind: "git_account", order: [{ field: "created_rev" }] }));
  return { accounts: g.rows, loaded: g.loaded };
});

/** The Git pages' names: `add` and its steps, an account, its sign-in (`[]` is Integrations' own page). */
export function gitTitle(path: string[]): string {
  const [a, b, ...rest] = path;
  if (!a) return t("settingsInline.projectParts.integrations");
  if (a === "add") return rest.length || (b && !(GIT_STEPS as readonly string[]).includes(b)) ? notFound() : t("settingsInline.git.addGitAccount");
  if (rest.length || (b && b !== "connection")) return notFound();
  if (b === "connection") return t("settingsInline.devices.connection");
  return titleOf(gitRows().accounts(), gitRows().loaded(), a, t("settingsInline.git.gitAccount"), (g) => gitLabel(g as Row));
}
/** No Git page is a table. */
export const gitWide = (_path: string[]): boolean => false;

/**
 * The Git pages under `#/settings/integrations/git`: the area's own page again (`/git`, as the spec allows), `add` and
 * its steps, an account's page (who it is and whether it signs in, its sign-in as a row to `/connection`, who may use
 * it, and "Remove {account}"), and `/connection` itself. Drawn again only when the first part of the address changes.
 */
export function GitArea(props: { path: string[]; go: GoTo; root: () => JSX.Element }): JSX.Element {
  const g0 = useGitAccounts();
  const labelOf = gitLabel;
  const account = (g: () => Row) => {
    const [asking, setAsking] = createSignal(false);
    const { why, busy, act } = useAct(() => t("settingsInline.places.notRemoved"), (r) => (/uses it|open pull request|repositor/i.test(r) ? t("settingsInline.git.projectOpenPullRequestStill") : ""));
    const failing = () => g().state === "failing";
    return (
      <LPage>
        <LSection find="Account" name={t("settingsInline.harnesses.account")} id="gita-h">
          <LRows>
            <LRow find="Status" name={t("settingsInline.updates.status")} line={g0.stateOf(g()).line} value={g0.stateOf(g()).word} fault={failing()} />
            <LRow find="Forge" name={t("settingsInline.git.forge2")} value={FORGE[str(g().forge)] ?? str(g().forge)} />
            <LRow find="Host" name={t("settingsInline.git.host")} value={hostOf(g())} />
            <LRow find="Signs in" name={t("settingsInline.git.signs2")} value={g0.signInWords(g().sign_in as Row | undefined)} onOpen={() => props.go("integrations", ["git", str(g().id), "connection"])} />
          </LRows>
        </LSection>
        <AccessSection target={{ kind: "git_account", git_account: str(g().id) }} row={g()} name={labelOf(g())} />
        <LDanger label={t("settingsInline.git.remove", { labelOf: labelOf(g()) })} disabled={busy()} why={why()} onPress={() => setAsking(true)} />
        <Confirm
          open={asking()}
          title={t("settingsInline.git.remove2", { labelOf: labelOf(g()) })}
          lead={t("settingsInline.git.projectsUsingLoseAccessRepositories")}
          ok={t("settingsInline.settings.remove3")}
          strong
          busy={busy()}
          why={why()}
          onOk={() => void act("git_account.remove", { git_account: str(g().id) }).then((ok) => ok && (setAsking(false), props.go("integrations")))}
          onCancel={() => setAsking(false)}
        />
      </LPage>
    );
  };
  const gone = () => (g0.loaded() ? <LEmpty text={t("settingsInline.git.gitAccountNoLongerHere")} /> : null);
  const first = createMemo(() => props.path[0] ?? "");
  const stepAt = () => Math.max(0, (GIT_STEPS as readonly string[]).indexOf(props.path[1] ?? "forge"));
  return (
    <>
      {(() => {
        const a = first();
        return untrack(() => {
          if (!a) return props.root();
          if (a === "add")
            return (
              <LPage>
                <GitWizard close={() => props.go("integrations")} step={stepAt} onStep={(n) => props.go("integrations", ["git", "add", GIT_STEPS[n] ?? "forge"])} />
              </LPage>
            );
          return (
            <Show when={g0.of(a)} fallback={gone()}>
              {(g) => (
                <Show when={props.path[1] === "connection"} fallback={account(g)}>
                  <LPage>
                    <Connection account={g()} />
                  </LPage>
                </Show>
              )}
            </Show>
          );
        });
      })()}
    </>
  );
}

/**
 * The window's Integrations tab drew this before `IntegrationsPart`. Integrations is one area now, its Git accounts
 * drawn by `IntegrationsArea` (Integrations.tsx): this stays empty until Settings 1 removes the window's mount.
 */
export function GitPart(): JSX.Element {
  return <></>;
}
