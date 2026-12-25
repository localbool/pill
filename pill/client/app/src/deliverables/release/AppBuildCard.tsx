// AppDrop's Native App Build Card (NI-P2): one build of an app, as a release deliverable draws it in every placement
// (a thread's card, the Deliverables panel, Expanded, Full screen, Compare, a Notice). Who it is (its icon, name,
// platform, version, size, which build of the link), then how to get it where the person is:
//   - at a desk (a mouse, no touch): the link as a QR code on a light plate, so a phone's camera scans it in Dark and
//     Light alike, with Copy share link and Open link beside it; a Mac build downloads instead (Download for Mac), its
//     code one tap away;
//   - on a phone or tablet (the iOS or Android app, a phone's window, a finger): Install on this device, which opens
//     the link in the system browser, and Copy share link; a tablet can still show the code for another phone.
// An Apple Vision Pro build (AppDrop's `platform: "ios"`, `build: "visionos"`) says visionOS, is never offered to a
// phone (no code to scan, no Install on this device) and stands under its own hint, never iPhone's setup or relay.
// Then the first-time setup an iPhone needs (collapsed), the Tailscale relay for an iPhone that keeps Tailscale on
// (only then), and AppDrop's warnings. The link copied and opened is only ever `https://appdrop.app/d/<id>`.

import { For, Show, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { copyText } from "../../clipboard";
import { qrSvg } from "../../qr";
import { Ic } from "../../ui";
import type { DeliverablePlacement } from "../adapterContract";
import {
  IOS_SETUP_STEPS,
  IOS_SETUP_TITLE,
  RELAY_COMMAND,
  RELAY_REASON,
  RELAY_RELINK_AFTER,
  RELAY_RELINK_BEFORE,
  RELAY_RELINK_COMMAND,
  RELAY_STEPS,
  RELAY_TITLE,
  artifactLabel,
  formatBuildSize,
  installsHere,
  isVisionBuild,
  releaseDeltas,
  releaseHint,
  releasePlatformLabel,
  updateBadgeLabel,
  versionSummary,
  type AppBuildReleaseV1,
} from "./releaseTypes";

/** How long "Copied" stands in a button's place. */
const COPIED_MS = 1600;

export interface AppBuildCardProps {
  release: AppBuildReleaseV1;
  placement: DeliverablePlacement;
  /** Where the install is offered (`installSurfaceOf`). */
  surface: "mobile" | "desktop";
  /** This device's app (`getPlatform().kind`): `web`, `desktop`, `ios` or `android`. */
  platformKind: string;
  /** In a browser, its own mobile system when known (`webOsOf`): a build for the other one is not offered here. */
  webOs?: "ios" | "android" | null;
  /** A phone's window: never a code to scan (the phone in hand is the one that installs). */
  phone: boolean;
  /** Tailscale connected (`useTailscaleConnected`): an iOS build then offers the relay. */
  tailscale: boolean;
  /** A build no longer the file's head (a thread's card on its own): its share link installs the newest build. */
  supersededByHead?: boolean;
  /** That newest build's revision, when it is a later one; else the cue names no number. */
  latestRevision?: number | null;
}

/** A button that copies `text`, saying Copied (or that it could not) for a moment in its own place. */
function CopyButton(props: { text: string; label: string; class?: string; icon?: boolean; name?: string }): JSX.Element {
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
    <button type="button" class={["u-btn", props.class ?? ""]} data-copy={props.text} aria-label={said() ? undefined : props.name} onClick={() => void copy()}>
      <Show when={props.icon !== false}>
        <Ic i={said() === "ok" ? "i-check" : "i-copy"} class="u-ic" />
      </Show>
      <span aria-live="polite">{said() === "ok" ? "Copied" : said() === "no" ? "Copy failed" : props.label}</span>
    </button>
  );
}

/** The link as a QR code on its light plate. */
function QrPlate(props: { url: string; name: string }): JSX.Element {
  return <div class="rlc-qr" innerHTML={qrSvg(props.url, { ecc: "M", quiet: 3, label: `QR code for ${props.name}` })} />;
}

/** The app's icon (its PNG, checked by the parser) or the card's own glyph. */
function AppIcon(props: { release: AppBuildReleaseV1 }): JSX.Element {
  const [broken, setBroken] = createSignal(false, { ownedWrite: true });
  return (
    <span class="rlc-icon" data-fallback={!props.release.icon_png_base64 || broken() ? "true" : undefined}>
      <Show when={props.release.icon_png_base64 && !broken()} fallback={<Ic i="i-box" class="u-ic rlc-glyph" />}>
        <img src={`data:image/png;base64,${props.release.icon_png_base64}`} alt="" draggable="false" decoding="async" onError={() => setBroken(true)} />
      </Show>
    </span>
  );
}

/**
 * Who the build is: icon, then the name with which build of the link it is (`Build #1`, `Update #2`) as the one pill,
 * then the facts as a typographic row (platform, version, size, label) split by hairlines, and (outside a thread's card)
 * its bundle id and file kind.
 */
function Identity(props: { release: AppBuildReleaseV1; placement: DeliverablePlacement }): JSX.Element {
  const r = () => props.release;
  const size = () => formatBuildSize(r().size_bytes);
  return (
    <header class="rlc-id">
      <AppIcon release={r()} />
      <div class="rlc-idt">
        <div class="rlc-id-top">
          <p class="rlc-name" dir="auto">{r().name}</p>
          <span class="rlc-chip is-badge">{updateBadgeLabel(r().revision)}</span>
        </div>
        <ul class="rlc-chips" aria-label="Build">
          <li class="rlc-chip is-platform">{releasePlatformLabel(r())}</li>
          <li class="rlc-chip num">
            <bdi>{versionSummary(r())}</bdi>
          </li>
          <Show when={size()}>
            <li class="rlc-chip num">
              <bdi>{size()}</bdi>
            </li>
          </Show>
          <Show when={r().label}>
            <li class="rlc-chip is-label">
              <span dir="auto">{r().label}</span>
            </li>
          </Show>
        </ul>
        <Show when={props.placement !== "inline" && (r().bundle_id || r().artifact_type)}>
          <p class="rlc-bundle">
            <Show when={r().bundle_id}>
              <span class="rlc-bid">{r().bundle_id}</span>
            </Show>
            <Show when={r().artifact_type}>
              <span class="rlc-art">
                <bdi>{artifactLabel(r().artifact_type)}</bdi>
              </span>
            </Show>
          </p>
        </Show>
      </div>
    </header>
  );
}

/** An outbound link drawn as a button: opened in the system browser, telling it nothing of where it came from. */
function LinkButton(props: { href: string; label: string; icon: string; pri?: boolean; class?: string }): JSX.Element {
  return (
    <a class={["u-btn", props.class ?? "", { pri: !!props.pri }]} href={props.href} target="_blank" rel="noopener noreferrer" draggable="false">
      <Ic i={props.icon} class="u-ic" />
      <span>{props.label}</span>
    </a>
  );
}

/**
 * How to get the build where the person is: scan at a desk, install in hand. What to do (the cue, the hint) heads the
 * link: one bar holding the address and the buttons where there is room, the address over the buttons where there is not.
 */
function Install(props: AppBuildCardProps): JSX.Element {
  const r = () => props.release;
  const url = () => r().share_url;
  const mac = () => r().platform === "macos";
  const vision = () => isVisionBuild(r());
  const here = () => installsHere(r().platform, { platformKind: props.platformKind, surface: props.surface, webOs: props.webOs ?? null, build: r().build });
  const [qrOpen, setQrOpen] = createSignal(false, { ownedWrite: true });
  /**
   * A code shown at once: at a desk for a phone or tablet build. Otherwise one tap away, never on a phone, and never
   * for an Apple Vision Pro build (a phone's camera would only take it to the wrong device).
   */
  const qrAtOnce = () => props.surface === "desktop" && !mac() && !vision();
  const qrToggle = () => !qrAtOnce() && !props.phone && !vision();
  const hint = () => releaseHint(r());
  return (
    <section class="rlc-get" data-surface={props.surface} aria-label="Install">
      <Show when={qrAtOnce()}>
        <QrPlate url={url()} name={r().name} />
      </Show>
      <div class="rlc-acts">
        <Show when={qrAtOnce() || hint() || props.supersededByHead}>
          <div class="rlc-say">
            <Show when={qrAtOnce()}>
              <p class="rlc-cue">Scan with phone camera</p>
            </Show>
            <Show when={hint()}>
              <p class="rlc-hint">{hint()}</p>
            </Show>
            {/* This build is no longer the head: its link installs the newest. Two facts split by the card's hairline. */}
            <Show when={props.supersededByHead}>
              <ul
                class="rlc-chips"
                data-superseded="true"
                aria-label={`Live link installs ${props.latestRevision ? updateBadgeLabel(props.latestRevision) : "a newer build"}`}
              >
                <li class="rlc-chip">Live link</li>
                <li class="rlc-chip">{props.latestRevision ? updateBadgeLabel(props.latestRevision) : "Newer build"}</li>
              </ul>
            </Show>
          </div>
        </Show>
        <div class="rlc-link">
          <p class="rlc-url">
            <Ic i="i-link" class="u-ic" />
            <span dir="ltr">{url().replace(/^https:\/\//, "")}</span>
          </p>
          <div class="rlc-btns">
            <Show
              when={here()}
              fallback={
                <Show
                  when={mac() && props.surface === "desktop"}
                  fallback={
                    <>
                      <CopyButton text={url()} label="Copy share link" class="pri" />
                      <LinkButton href={url()} label="Open link" icon="i-open" pri={false} />
                    </>
                  }
                >
                  <LinkButton href={url()} label="Download for Mac" icon="i-dl" pri />
                  <CopyButton text={url()} label="Copy share link" />
                </Show>
              }
            >
              <LinkButton href={url()} label="Install on this device" icon="i-dl" pri class="rlc-install" />
              <CopyButton text={url()} label="Copy share link" />
            </Show>
          </div>
        </div>
        <Show when={qrToggle()}>
          <button type="button" class="u-btn quiet rlc-qr-t" aria-expanded={qrOpen() ? "true" : "false"} onClick={() => setQrOpen((v) => !v)}>
            <Ic i="i-qr" class="u-ic" />
            <span>{qrOpen() ? "Hide QR code" : "Show QR code"}</span>
          </button>
        </Show>
      </div>
      <Show when={qrToggle() && qrOpen()}>
        <div class="rlc-qr-more">
          <QrPlate url={url()} name={r().name} />
        </div>
      </Show>
    </section>
  );
}

/** A disclosure whose body is an inner wrapper (never a gap on `<details>` itself). */
function More(props: { title: string; kind: string; open?: boolean; children: JSX.Element }): JSX.Element {
  return (
    <details class="rlc-more" data-more={props.kind} open={props.open}>
      <summary class="rlc-sum">
        <span>
          <bdi>{props.title}</bdi>
        </span>
        <Ic i="i-chev" class="u-ic rlc-chev" />
      </summary>
      <div class="rlc-more-in">{props.children}</div>
    </details>
  );
}

/** iPhone's one-time setup: three steps, collapsed until asked for. */
function IosSetup(): JSX.Element {
  return (
    <More title={IOS_SETUP_TITLE} kind="ios-setup">
      <ol class="rlc-steps">
        <For each={IOS_SETUP_STEPS}>
          {(s) => (
            <li>
              <span dir="auto">
                {s.text}
                <Show when={s.strong}>
                  <strong>{s.strong}</strong>
                </Show>
                {s.after ?? ""}
              </span>
              <Show when={s.note}>
                <span class="rlc-note">
                  <bdi>{s.note}</bdi>
                </span>
              </Show>
            </li>
          )}
        </For>
      </ol>
    </More>
  );
}

/** The Tailscale relay: why, the command to copy, and three steps. Never run from here. */
function Relay(): JSX.Element {
  return (
    <More title={RELAY_TITLE} kind="relay">
      <p class="rlc-why">
        <bdi>{RELAY_REASON}</bdi>
      </p>
      <div class="rlc-cmd">
        <code>{RELAY_COMMAND}</code>
        <CopyButton text={RELAY_COMMAND} label="Copy" name="Copy command" />
      </div>
      <ol class="rlc-steps">
        <For each={RELAY_STEPS}>{(s) => <li><bdi>{s}</bdi></li>}</For>
      </ol>
      <p class="rlc-note">
        <bdi>
          {RELAY_RELINK_BEFORE}
          <code>{RELAY_RELINK_COMMAND}</code>
          {RELAY_RELINK_AFTER}
        </bdi>
      </p>
    </More>
  );
}

export function AppBuildCard(props: AppBuildCardProps): JSX.Element {
  const r = () => props.release;
  return (
    <div class="rbc" data-kind="release" data-platform={r().platform} data-build={r().build ?? undefined} data-surface={props.surface} data-placement={props.placement} data-phone={props.phone ? "true" : undefined}>
      <div class="rlc-in">
        <Identity release={r()} placement={props.placement} />
        <Install {...props} />
        <Show when={r().platform === "ios" && !isVisionBuild(r())}>
          <IosSetup />
          <Show when={props.tailscale}>
            <Relay />
          </Show>
        </Show>
        <Show when={r().warnings.length > 0}>
          <section class="rlc-warn" aria-label="Warnings">
            <p class="rlc-warn-h">Warnings</p>
            <ul>
              <For each={r().warnings}>
                {(w) => (
                  <li>
                    <Ic i="i-warn" class="u-ic" />
                    <span>
                      <bdi>{w}</bdi>
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </section>
        </Show>
      </div>
    </div>
  );
}

/** Compare's ledger: the earlier build and this one, field by field, what moved marked. Never raw JSON. */
export function ReleaseDeltaLedger(props: { before: AppBuildReleaseV1; after: AppBuildReleaseV1 }): JSX.Element {
  const rows = () => releaseDeltas(props.before, props.after);
  return (
    <section class="rlc-delta" data-kind="release" aria-label="What changed">
      <div class="rlc-delta-in" role="table" aria-label="What changed">
        <div class="rlc-dr rlc-dh" role="row">
          <span role="columnheader">
            <span class="rlc-sr">Field</span>
          </span>
          <span role="columnheader">{updateBadgeLabel(props.before.revision)}</span>
          <span role="columnheader">{updateBadgeLabel(props.after.revision)}</span>
        </div>
        <For each={rows()}>
          {(d) => (
            <div class="rlc-dr" role="row" data-key={d.key} data-changed={d.changed ? "true" : "false"}>
              <span class="rlc-dk" role="rowheader">{d.label}</span>
              <span class="rlc-db num" role="cell">
                <bdi>{d.before}</bdi>
              </span>
              <span class="rlc-da num" role="cell">
                <bdi>{d.after}</bdi>
                <Show when={d.delta && d.changed}>
                  {" "}
                  <span class="rlc-dd">
                    <bdi>{d.delta}</bdi>
                  </span>
                </Show>
              </span>
            </div>
          )}
        </For>
      </div>
    </section>
  );
}
