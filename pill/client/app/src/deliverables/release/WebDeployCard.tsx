// The Web Deploy Release Card (NI-W1): one deploy of a web app on Vercel, Cloudflare, Netlify, Railway or Fly.io, as a
// release deliverable draws it in every placement (a thread's card, the Deliverables panel, Expanded, Full screen,
// Compare, a Notice). Who it is (the provider's mark, the app's name, Prod or Preview, its build status, which deploy of
// the app it is, then its facts as tokens split by hairlines), then where it lives:
//   - at a desk (a mouse): the address as a QR code on its light plate, beside the address and Open and Copy URL;
//   - on a tablet (a finger, room to spare): the address and its actions, the code one tap away (Show QR code);
//   - on a phone: the address, then its actions stacked the card's width, a thumb's height each, no code.
// Then what the owner does with it, on the head deploy only: Promote to Prod raises the hub's pre-flight ask in Inbox (the
// promotion runs on the yes there), and Roll back opens an inline confirm and rolls production back to the previous
// healthy deploy. Expanded and Full screen end on the spec sheet: every fact, a name and its value, in place of the
// tokens. No sentence anywhere: chips, tokens, figures.
//
// One solid button at a time: the promotion while it is offered, the rollback while it is confirmed, else Open. The rest
// are a tone step up from what they sit on, and in Compare none is solid: the ledger is what is read there.

import { For, Show, createEffect, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { copyText } from "../../clipboard";
import { qrSvg } from "../../qr";
import { Ic } from "../../ui";
import { INTEGRATION_ICONS } from "../../settings/integrations/icons.gen";
import type { DeliverablePlacement } from "../adapterContract";
import {
  deployBadgeLabel,
  formatDeployDuration,
  offersPromote,
  offersRollback,
  rollbackTargetLabel,
  shortCommit,
  urlLabel,
  webDeployDeltas,
  webDeployEnvLabel,
  webDeployStatusLabel,
  type WebDeployReleaseV1,
} from "./releaseTypes";
import { faultOf, hubSupportsWebDeployActions, promoteWebDeploy, raisedAskId, rollbackWebDeploy, type Fault } from "./webDeployApi";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

/** How long "Copied" stands in a button's place. */
const COPIED_MS = 1600;

/** Where the card stands: a desk (a mouse), a tablet (a finger with room) or a phone. */
export type WebDeploySurface = "desk" | "tablet" | "phone";

/** The surface a device reads as: a phone's window first, then a finger, else a desk. */
export function webDeploySurfaceOf(d: { phone: boolean; coarse: boolean }): WebDeploySurface {
  return d.phone ? "phone" : d.coarse ? "tablet" : "desk";
}

export interface WebDeployCardProps {
  release: WebDeployReleaseV1;
  placement: DeliverablePlacement;
  surface: WebDeploySurface;
  /** The deliverable it is a revision of. */
  deliverable: string;
  /** The revision drawn, when known. */
  revision?: string | null;
  /** The project the deliverable is in: its Inbox is where a promotion's ask opens. */
  project?: string | null;
  /** A deploy no longer the head: shown as it was, nothing offered to do with it. */
  superseded?: boolean;
  /** Whether the hub takes Promote to Prod and Roll back. Left out: what the connected hub says. */
  actions?: boolean;
}

/** Which deploy a mounted card is on: what is asked or confirmed on it is said of this one, never of the next. */
const deployOf = (props: WebDeployCardProps): string => `${props.deliverable ?? ""}:${props.revision ?? props.release.deploy_id}`;

/** What the owner may do with this deploy from here, as things stand. */
function offersOf(props: WebDeployCardProps): { promote: () => boolean; rollback: () => boolean } {
  // Never in Compare (two deploys read side by side) nor on a deploy that is no longer the head, nor on a hub that does
  // not take the two commands: there the card is read alone, and neither is sent.
  const acts = () => !props.superseded && props.placement !== "compare" && (props.actions ?? hubSupportsWebDeployActions());
  return { promote: () => acts() && offersPromote(props.release), rollback: () => acts() && offersRollback(props.release) };
}

/** A fault as one chip: its few words in the fault's colour, the hub's reason on hover. */
function FaultChip(props: { fault: Fault }): JSX.Element {
  return (
    <span class="wdc-pill is-fault" role="status" title={props.fault.reason || undefined}>
      {props.fault.word}
    </span>
  );
}

/** A button that copies `text`, saying Copied (or that it could not) for a moment in its own place. */
function CopyButton(props: { text: string; label: string; class?: string }): JSX.Element {
  const [said, setSaid] = createSignal<"" | "ok" | "no">("", { ownedWrite: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const copy = async () => {
    const ok = await copyText(props.text);
    setSaid(ok ? "ok" : "no");
    clearTimeout(timer);
    timer = setTimeout(() => setSaid(""), COPIED_MS);
  };
  return (
    <button type="button" class={["u-btn wdc-btn", props.class ?? ""]} data-copy={props.text} onClick={() => void copy()}>
      <Ic i={said() === "ok" ? "i-check" : "i-copy"} class="u-ic" />
      <span aria-live="polite">{said() === "ok" ? t("deliverables.copied") : said() === "no" ? t("deliverables.build.copyFailed") : props.label}</span>
    </button>
  );
}

/** An outbound link drawn as a button: opened in the system browser, telling it nothing of where it came from. */
function LinkButton(props: { href: string; label: string; icon: string; pri?: boolean }): JSX.Element {
  return (
    <a class={["u-btn wdc-btn", { pri: !!props.pri }]} href={props.href} target="_blank" rel="noopener noreferrer" draggable="false">
      <Ic i={props.icon} class="u-ic" />
      <span>{props.label}</span>
    </a>
  );
}

/**
 * The provider's mark, in the text's own colour (one tone in Dark and Light, never a brand's hue on the card), drawn
 * from the build's icon data node by node: nothing is ever set as HTML.
 */
function ProviderMark(props: { provider: string }): JSX.Element {
  const def = () => (Object.hasOwn(INTEGRATION_ICONS, props.provider) ? INTEGRATION_ICONS[props.provider] : undefined);
  const NS = "http://www.w3.org/2000/svg";
  const draw = (svg: SVGSVGElement) => {
    const d = def();
    if (!d) return;
    for (const [shape, attrs] of d.nodes) {
      const el = document.createElementNS(NS, shape);
      for (const [k, v] of Object.entries(attrs)) {
        if (/^on/i.test(k) || /href/i.test(k) || k === "style") continue;
        el.setAttribute(k, k === "fill" || k === "stroke" ? (v === "none" ? "none" : "currentColor") : v);
      }
      svg.appendChild(el);
    }
  };
  return (
    <span class="wdc-mark" aria-hidden="true">
      <Show when={def()} fallback={<Ic i="i-globe" class="u-ic" />}>
        <svg viewBox="0 0 24 24" fill="currentColor" ref={draw} />
      </Show>
    </span>
  );
}

/** An address's QR code, or none when it holds more than a code does: the card is never lost to its code. */
function qrOrNone(url: string, label: string): string {
  try {
    return qrSvg(url, { ecc: "M", quiet: 3, label });
  } catch {
    return "";
  }
}

/** The address as a QR code on its light plate (the code's own light ground, Dark and Light alike). */
function QrPlate(props: { url: string; name: string }): JSX.Element {
  return <div class="wdc-qr" innerHTML={qrOrNone(props.url, t("deliverables.build.qrFor", { name: props.name }))} />;
}

/** The account it ran as, when it is not the default one. */
const accountOf = (r: WebDeployReleaseV1): string | null => (r.profile && r.profile !== "default" ? r.profile : null);
/** Whether a placement has the whole screen: the spec sheet stands there, in place of the tokens. */
const isWhole = (p: DeliverablePlacement): boolean => p === "fullpage" || p === "mobile";

/** Who the deploy is: the mark, the name with its state and its one badge, then its facts as tokens. */
function Identity(props: WebDeployCardProps): JSX.Element {
  const r = () => props.release;
  // A phone has no room to say one thing twice: a domain that is the whole address is read in the address alone.
  const domain = () => (props.surface === "phone" && r().target_domain === urlLabel(r().url) ? null : r().target_domain);
  return (
    <header class="wdc-id">
      <ProviderMark provider={r().provider} />
      <div class="wdc-idt">
        <div class="wdc-top">
          <div class="wdc-who">
            <p class="wdc-name">{r().name}</p>
            <ul class="wdc-tags" aria-label={t("deliverables.deploy.state")}>
              <li class="wdc-pill is-env" data-env={r().environment}>
                {webDeployEnvLabel(r().environment)}
              </li>
              <li class="wdc-pill is-status" data-status={r().status}>
                {webDeployStatusLabel(r().status)}
              </li>
              <Show when={props.superseded}>
                <li class="wdc-pill is-old">{t("deliverables.deploy.superseded")}</li>
              </Show>
            </ul>
          </div>
          <span class="wdc-pill is-badge num">{deployBadgeLabel(r().revision)}</span>
        </div>
        <Show when={!isWhole(props.placement)}>
          <ul class="wdc-meta" aria-label={t("deliverables.deploy.deploy")}>
            <li class="wdc-tok is-provider">
              <span>{r().provider_name}</span>
            </li>
            <Show when={domain()}>
              <li class="wdc-tok is-domain">
                <span>{domain()}</span>
              </li>
            </Show>
            <Show when={r().branch}>
              <li class="wdc-tok is-branch">
                <Ic i="i-fork" class="u-ic" />
                <span>{r().branch}</span>
              </li>
            </Show>
            <Show when={r().commit}>
              <li class="wdc-tok is-commit num">
                <span>{shortCommit(r().commit)}</span>
              </li>
            </Show>
            <Show when={formatDeployDuration(r().build_duration_ms)}>
              <li class="wdc-tok is-time num">
                <span>{formatDeployDuration(r().build_duration_ms)}</span>
              </li>
            </Show>
            <Show when={accountOf(r())}>
              <li class="wdc-tok is-profile">
                <span>{accountOf(r())}</span>
              </li>
            </Show>
          </ul>
        </Show>
      </div>
    </header>
  );
}

/** Where it lives: the address, its Open (solid when it `leads`) and Copy URL, and the code where a phone would scan it. */
function Live(props: WebDeployCardProps & { leads: boolean }): JSX.Element {
  const r = () => props.release;
  const live = () => r().status === "ready" || r().status === "rolled_back";
  const open = () => (r().environment === "production" ? t("deliverables.deploy.openLive") : r().environment === "staging" ? t("deliverables.deploy.openStaging") : t("deliverables.deploy.openPreview"));
  const [qrOpen, setQrOpen] = createSignal(false, { ownedWrite: true });
  // Compare is read, not scanned: no code there, so nothing outweighs the ledger.
  const scans = () => live() && props.placement !== "compare";
  const qrAtOnce = () => scans() && props.surface === "desk";
  const qrToggle = () => scans() && props.surface === "tablet";
  return (
    <section class="wdc-get" data-surface={props.surface} data-qr={qrAtOnce() ? "true" : undefined} aria-label={t("deliverables.deploy.address")}>
      <Show when={qrAtOnce()}>
        <QrPlate url={r().url} name={r().name} />
      </Show>
      <div class="wdc-acts">
        <div class="wdc-link">
          <p class="wdc-url">
            <Ic i="i-link" class="u-ic" />
            <span>{urlLabel(r().url)}</span>
          </p>
          <div class="wdc-btns">
            <Show when={live()}>
              <LinkButton href={r().url} label={open()} icon="i-open" pri={props.leads} />
            </Show>
            <CopyButton text={r().url} label={t("deliverables.deploy.copyUrl")} />
            <Show when={qrToggle()}>
              <button type="button" class="u-btn wdc-btn wdc-qr-t" aria-expanded={qrOpen() ? "true" : "false"} onClick={() => setQrOpen((v) => !v)}>
                <Ic i="i-qr" class="u-ic" />
                <span>{qrOpen() ? t("deliverables.build.hideQrCode") : t("deliverables.build.showQrCode")}</span>
              </button>
            </Show>
          </div>
        </div>
      </div>
      <Show when={qrToggle() && qrOpen()}>
        <div class="wdc-qr-more">
          <QrPlate url={r().url} name={r().name} />
        </div>
      </Show>
    </section>
  );
}

type PromoteState = { s: "idle" } | { s: "busy" } | { s: "raised"; ask: string | null; project: string | null } | { s: "no"; fault: Fault };
type RollbackState = { s: "idle" } | { s: "confirm" } | { s: "busy" } | { s: "done" } | { s: "no"; fault: Fault };
/** Whether the inline confirm stands open: asked, running, or refused and there to try again. */
const confirming = (r: RollbackState): boolean => r.s === "confirm" || r.s === "busy" || r.s === "no";

/** Opens an ask in Inbox, as a thread's card opens one (a jump, Back returns here). Loaded when pressed. */
function openInInbox(ask: string, project: string | null): void {
  void import("../../asks/openAsk").then((m) => m.openAsk(ask, { project }));
}

/** The owner's two actions on the head deploy: Promote to Prod (a pre-flight in Inbox), and Roll back (confirmed here). */
function Ops(props: WebDeployCardProps & { rollback: RollbackState; onRollback: (next: RollbackState) => void }): JSX.Element {
  const r = () => props.release;
  const [promote, setPromote] = createSignal<PromoteState>({ s: "idle" }, { ownedWrite: true });
  const rollback = () => props.rollback;
  const setRollback = (next: RollbackState) => props.onRollback(next);
  const { promote: canPromote, rollback: canRollback } = offersOf(props);
  // The card stays mounted as its deliverable moves on to another deploy: both start over there.
  createEffect(
    () => deployOf(props),
    (_, was) => {
      if (was === undefined) return;
      setPromote({ s: "idle" });
      setRollback({ s: "idle" });
    },
  );
  // An answer that comes once the card has moved on is the last deploy's: never told on this one.
  const ask = async () => {
    const on = deployOf(props);
    setPromote({ s: "busy" });
    const said = await promoteWebDeploy({ deliverable: props.deliverable, revision: props.revision ?? null });
    if (deployOf(props) !== on) return;
    if (!said.ok) return setPromote({ s: "no", fault: faultOf(said.reason, r().provider_name, t("deliverables.deploy.notRaised")) });
    setPromote({ s: "raised", ask: raisedAskId(said.output), project: said.output.ask?.project ?? props.project ?? null });
  };
  const roll = async () => {
    const on = deployOf(props);
    setRollback({ s: "busy" });
    const said = await rollbackWebDeploy({ deliverable: props.deliverable, revision: props.revision ?? null });
    if (deployOf(props) !== on) return;
    setRollback(said.ok ? { s: "done" } : { s: "no", fault: faultOf(said.reason, r().provider_name, t("deliverables.deploy.rollbackFailed")) });
  };
  return (
    <Show when={canPromote() || canRollback()}>
      <section class="wdc-ops" aria-label={t("deliverables.deploy.release")}>
        <Show when={canPromote()}>
          <div class="wdc-op" data-op="promote" data-state={promote().s}>
            <Show
              when={promote().s === "raised" ? (promote() as { ask: string | null; project: string | null }) : null}
              fallback={
                <>
                  <button type="button" class="u-btn pri wdc-btn" disabled={promote().s === "busy"} onClick={() => void ask()}>
                    <Ic i="i-up" class="u-ic" />
                    <span>{promote().s === "busy" ? t("deliverables.deploy.raising") : t("deliverables.deploy.promoteToProd")}</span>
                  </button>
                  <Show when={promote().s === "no" ? (promote() as { fault: Fault }).fault : null}>{(fault) => <FaultChip fault={fault()} />}</Show>
                </>
              }
            >
              {(raised) => (
                <>
                  <span class="wdc-pill is-raised" role="status">
                    {t("deliverables.deploy.preFlightInInbox")}
                  </span>
                  <Show when={raised().ask}>
                    {(id) => (
                      <button type="button" class="u-btn pri wdc-btn" onClick={() => openInInbox(id(), raised().project)}>
                        <Ic i="i-ask" class="u-ic" />
                        <span>{t("deliverables.deploy.openInInbox")}</span>
                      </button>
                    )}
                  </Show>
                </>
              )}
            </Show>
          </div>
        </Show>
        <Show when={canRollback()}>
          <div class="wdc-op" data-op="rollback" data-state={rollback().s}>
            <Show when={rollback().s === "idle"}>
              <button type="button" class="u-btn wdc-btn" onClick={() => setRollback({ s: "confirm" })}>
                <Ic i="i-undo" class="u-ic" />
                <span>{t("deliverables.deploy.rollBack")}</span>
              </button>
            </Show>
            <Show when={confirming(rollback())}>
              <div class="wdc-confirm" role="group" aria-label={t("deliverables.deploy.confirmRollback")}>
                <p class="wdc-target">
                  <span class="wdc-k">{t("deliverables.deploy.revertTo")}</span>
                  <span class="wdc-v num">{rollbackTargetLabel(r())}</span>
                </p>
                <Show when={rollback().s === "no" ? (rollback() as { fault: Fault }).fault : null}>{(fault) => <FaultChip fault={fault()} />}</Show>
                <div class="wdc-confirm-btns">
                  <button type="button" class="u-btn pri wdc-btn" disabled={rollback().s === "busy"} onClick={() => void roll()}>
                    <span>{rollback().s === "busy" ? t("deliverables.deploy.rollingBack") : t("deliverables.deploy.confirmRollback")}</span>
                  </button>
                  <button type="button" class="u-btn wdc-btn" disabled={rollback().s === "busy"} onClick={() => setRollback({ s: "idle" })}>
                    <span>{t("deliverables.cancel")}</span>
                  </button>
                </div>
              </div>
            </Show>
            <Show when={rollback().s === "done"}>
              <span class="wdc-pill is-raised" role="status">
                {t("deliverables.deploy.rolledBack")}
              </span>
            </Show>
          </div>
        </Show>
      </section>
    </Show>
  );
}

/** One fact of the spec sheet: its name, its value, and `code` when the value is an identifier. */
type Fact = { key: string; label: string; value: string | null; code?: boolean };

/** Expanded's spec sheet: what ran, then where it lives and what it was built from. A fact not known is left out. */
function SpecSheet(props: { release: WebDeployReleaseV1 }): JSX.Element {
  const r = () => props.release;
  const known = (facts: Fact[]) => facts.filter((f) => !!f.value);
  const ran = () =>
    known([
      { key: "provider", label: t("deliverables.deploy.provider"), value: r().provider_name },
      { key: "account", label: t("deliverables.deploy.account"), value: accountOf(r()) },
      { key: "environment", label: t("deliverables.deploy.environment"), value: webDeployEnvLabel(r().environment) },
      { key: "status", label: t("deliverables.deploy.status"), value: webDeployStatusLabel(r().status) },
      { key: "revision", label: t("deliverables.deploy.revision"), value: deployBadgeLabel(r().revision) },
      { key: "time", label: t("deliverables.deploy.buildTime"), value: formatDeployDuration(r().build_duration_ms) },
    ]);
  const from = () =>
    known([
      { key: "domain", label: t("deliverables.deploy.domain"), value: r().target_domain },
      { key: "url", label: t("deliverables.deploy.url"), value: r().url, code: true },
      { key: "branch", label: t("deliverables.deploy.branch"), value: r().branch },
      { key: "commit", label: t("deliverables.deploy.commit"), value: shortCommit(r().commit), code: true },
      { key: "deploy", label: t("deliverables.deploy.deployId"), value: r().deploy_id, code: true },
    ]);
  return (
    <section class="wdc-sheet" aria-label={t("deliverables.deploy.deployDetails")}>
      <div class="wdc-sheet-in">
        <For each={[ran(), from()]}>
          {(facts) => (
            <dl class="wdc-facts">
              <For each={facts}>
                {(f) => (
                  <div class="wdc-fact" data-key={f.key} data-status={f.key === "status" ? r().status : undefined}>
                    <dt>{f.label}</dt>
                    <dd class={["num", { "is-code": !!f.code }]}>{f.value}</dd>
                  </div>
                )}
              </For>
            </dl>
          )}
        </For>
      </div>
    </section>
  );
}

export function WebDeployCard(props: WebDeployCardProps): JSX.Element {
  const r = () => props.release;
  const [rollback, setRollback] = createSignal<RollbackState>({ s: "idle" }, { ownedWrite: true });
  const offers = offersOf(props);
  const openLeads = () => !props.superseded && props.placement !== "compare" && !offers.promote() && !confirming(rollback());
  return (
    <div
      class="rbc wdc"
      data-kind="web_deploy"
      data-provider={r().provider}
      data-env={r().environment}
      data-status={r().status}
      data-surface={props.surface}
      data-placement={props.placement}
      data-phone={props.surface === "phone" ? "true" : undefined}
    >
      <div class="wdc-in">
        <Identity {...props} />
        <Live {...props} leads={openLeads()} />
        <Ops {...props} rollback={rollback()} onRollback={setRollback} />
        <Show when={r().warnings.length > 0}>
          <section class="wdc-warn" aria-label={t("deliverables.build.warnings")}>
            <p class="wdc-warn-h">{t("deliverables.build.warnings")}</p>
            <ul>
              <For each={r().warnings}>
                {(w) => (
                  <li>
                    <Ic i="i-warn" class="u-ic" />
                    <span>{w}</span>
                  </li>
                )}
              </For>
            </ul>
          </section>
        </Show>
        <Show when={isWhole(props.placement)}>
          <SpecSheet release={r()} />
        </Show>
      </div>
    </div>
  );
}

/**
 * Compare's ledger: the earlier deploy and this one, field by field, what moved a tone step up from what did not.
 * Warnings are a row only when either deploy has one. Never raw JSON.
 */
export function WebDeployDeltaLedger(props: { before: WebDeployReleaseV1; after: WebDeployReleaseV1 }): JSX.Element {
  const warned = () => props.before.warnings.length + props.after.warnings.length > 0;
  const rows = () => webDeployDeltas(props.before, props.after).filter((d) => d.key !== "warnings" || warned());
  return (
    <section class="wdc-delta" data-kind="web_deploy" aria-label={t("deliverables.pr.whatChanged")}>
      <div class="wdc-delta-in" role="table" aria-label={t("deliverables.pr.whatChanged")}>
        <div class="wdc-dr wdc-dh" role="row">
          <span role="columnheader">
            <span class="wdc-sr">{t("deliverables.build.field")}</span>
          </span>
          <span role="columnheader">{deployBadgeLabel(props.before.revision)}</span>
          <span role="columnheader">{deployBadgeLabel(props.after.revision)}</span>
        </div>
        <For each={rows()}>
          {(d) => (
            <div class="wdc-dr" role="row" data-key={d.key} data-changed={d.changed ? "true" : "false"}>
              <span class="wdc-dk" role="rowheader">
                {d.label}
              </span>
              <span class="wdc-db num" role="cell">
                {d.before}
              </span>
              <span class="wdc-da num" role="cell">
                {d.after}
              </span>
            </div>
          )}
        </For>
      </div>
    </section>
  );
}
