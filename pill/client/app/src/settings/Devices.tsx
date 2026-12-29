// Settings, Devices (docs/places.md): the screens signed in to the hub, and
// pairing another one. A screen runs no agent code; it views and steers the
// hub. Pairing is a one-time link with the hub's key after the `#`, drawn
// here as a QR code (src/qr.ts, no fetch) and as the link itself. A screen
// that opens it waits here, named, until a member approves or denies it.

import { REVIEW, plays, samplePaired } from "../kit/pieces";
import { Seal } from "../kit/Seal";
import { For, Show, createEffect, createMemo, createRoot, runWithOwner, createSignal, onCleanup, onSettled, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/solid/segmented-control";
import { Switch as Toggle } from "@ui-sdk/solid/switch";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/solid/collapsible";
import { deviceNodeOffered, hasFeature } from "../features";
import { useModel } from "../model";
import { qrSvg } from "../qr";
import { isMobileDevice } from "../home/pair";
import { asked, read, send, status, useRow, useRows, useRowsLoaded } from "../sync";
import { Ic, str } from "../ui";
import { LWords, Why, uid, useAct } from "./Form";
import { Cmd, clock, useSecond } from "./Overlay";
import { agoWithin } from "./since";
import { makerOf } from "./pairing";
import { hubWords } from "./AttachPlugin";
import { DeviceConnections, connectionWord } from "./DeviceConnections";
import { Btn } from "../kit/Button";
import { Code } from "../kit/Code";
import { Field } from "../kit/Field";
import { appearanceListed } from "../appearance/store";
import { Row as LRow, Sec } from "../kit/Row";
import { Confirm, Sheet } from "../kit/Sheet";
import { phone } from "../kit/frame";
import { LDanger, LMore } from "./DetailParts";
import type { LMoreProps } from "./DetailParts";
import { toast } from "../kit/Toast";
import { Select } from "../Select";
import { Making } from "../kit/Making";
import { getPlatform, isConnectOnly } from "../platform";
import { offersSignOutHere } from "../shell/link";
import { signOutThisDevice } from "../shell/leave";
import { desktopMode } from "../shell/workspace";
import { DisconnectOther } from "../shell/DisconnectOther";
import { ConnectedTo } from "./ConnectedTo";
import { connectionOf, defaultVia, deviceActivityOf, deviceLineOf, deviceSaidAsDate, linkableMachines, mayBeMachine, runsOf, selfDevice, sortDevices } from "./deviceState";
import type { Via } from "./deviceState";
import "../design/r5b-ops.css";
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";
import { said } from "./findWords";
import { factComma } from "./commas";

export { connectionOf, defaultVia, selfDevice };
export type { Via };

/** The button's words: what it does, for this device alone. */
export const SIGN_OUT_HERE = "Disconnect & sign out this device";

/**
 * "Disconnect & sign out this device", behind a confirm: the hub asked to revoke this device (best effort), its push
 * registration and its kept hub and token let go of (`signOutHere`), and the page loaded again onto the sign-in page.
 * `us`: Settings' own row grammar (General's last thing, `LDanger`); else a device page's danger button. None in the
 * desktop app while Pill runs on its computer, which signs its window in again before each load; connected to another
 * device, on this device's own page alone, as Settings' Disconnect.
 */
export function SignOutHere(props: { us?: boolean }): JSX.Element {
  const [asking, setAsking] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const run = () => {
    if (busy()) return;
    setBusy(true);
    void signOutThisDevice();
  };
  return (
    <Show when={offersSignOutHere(isConnectOnly(), location.origin, globalThis, !props.us)}>
      <Show
        when={props.us}
        fallback={
          <div class="u-set-danger" data-sign-out-here="">
            <Btn kind="danger" onClick={() => setAsking(true)}>
              {said(SIGN_OUT_HERE)}
            </Btn>
          </div>
        }
      >
        <div data-sign-out-here="">
          <LDanger label={said(SIGN_OUT_HERE)} onPress={() => setAsking(true)} />
        </div>
      </Show>
      <Show when={desktopMode() !== "connected"} fallback={<DisconnectOther open={asking()} onClose={() => setAsking(false)} />}>
        <Confirm
          open={asking()}
          title={t("settings.devices.signOutDevice")}
          lead={t("settings.devices.hasPairedAgainSign")}
          ok={t("settingsInline.devices.signOut")}
          danger
          busy={busy()}
          onCancel={() => !busy() && setAsking(false)}
          onOk={run}
        />
      </Show>
    </Show>
  );
}

/** The screens waiting for a member's approval now. */
function useWaiting(): () => Row[] {
  const m = useModel();
  const now = useSecond();
  return createMemo(() => (((m.workspace()?.pairing_requests as Row[] | undefined) ?? []) as Row[]).filter((r) => r.state === "waiting" && Number(r.expires_at) > now()));
}

/** Who made a pairing link: the member it pairs the screen to, the only one who may let it in. */
export function useMaker(): (request: Row) => { mine: boolean; name: string } {
  const m = useModel();
  const members = useRows("member", () => ({ kind: "member" }));
  return (request) => makerOf(request, ((m.workspace()?.enrollments as Row[] | undefined) ?? []) as Row[], status()?.member ?? "", members());
}

/**
 * A screen that showed a pairing link, named as it said, with Deny and Approve. Only the member who made the link
 * lets the screen in (`device.approve_pairing`): anyone else sees Approve held, and who can.
 */
export function Asking(props: { request: Row; maker: { mine: boolean; name: string }; onDenied: (request: Row) => void }): JSX.Element {
  const { why, busy, act } = useAct(() => t("settings.devices.notAnswered"));
  const r = () => props.request;
  const hint = uid("pa");
  return (
    <li class="ppa" data-request={str(r().id)}>
      <Ic i="i-bubble" />
      <span>
        <b>{str(r().name)}</b>
        <span class="q">{str(r().os) ? t("settings.devices.wantsSign", { os: str(r().os) }) : t("settings.devices.wantsSign2")}</span>
      </span>
      <span class="ppab">
        <button type="button" class="btn ton" disabled={busy()} onClick={() => void act("device.deny_pairing", { request: str(r().id) }).then((ok) => ok && props.onDenied(r()))}>
          {t("settingsInline.devices.deny")}
        </button>
        <button
          type="button"
          class="btn pri"
          disabled={busy() || !props.maker.mine}
          aria-describedby={props.maker.mine ? undefined : hint}
          onClick={() => void act("device.approve_pairing", { request: str(r().id) })}
        >
          {t("settingsInline.devices.approve")}
        </button>
      </span>
      <Show when={!props.maker.mine}>
        <span class="q ppaw" id={hint}>
          {props.maker.name ? t("settings.devices.onlyCanApprove", { name: props.maker.name }) : t("settings.devices.onlyWhoeverMadeLinkCan")}
        </span>
      </Show>
      <Why why={why()} />
    </li>
  );
}

/**
 * A pairing link for one way, as the hub mints it: made when the way can carry one, again once a screen was let in
 * with it, and revoked when it leaves the screen unused. Expired or revoked (a newer link took its place), it says so
 * and `mint` makes a new one. While one is being made (`loading`: the first, a way switched, New link, Try again, a
 * new one after a use or a deny) the link before it is off the screen, so nobody scans a code about to be replaced.
 * Asks are counted: a newer one overtakes one still out, and an answer that comes after a newer ask, or after the
 * screen went, is never shown; the link it made works for nobody, so it is revoked. Shared by the window's PairBox and
 * the page "Pair a device".
 */
function usePairLink(via: () => Via | null) {
  const m = useModel();
  const now = useSecond();
  const waiting = useWaiting();
  const [link, setLink] = createSignal<Row | null>(null, { ownedWrite: true });
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  const [loading, setLoading] = createSignal(false, { ownedWrite: true });
  let seq = 0;
  let gone = false;
  const drop = (made: Row | null | undefined) => {
    const e = str(made?.enrollment);
    if (e) void send("token.revoke", { enrollment: e }).answer.catch(() => {});
  };
  const mint = async () => {
    await null;
    const v = via();
    if (!v || gone) return;
    const mine = ++seq;
    // The link on screen now, unless a screen was let in with it, is the one the new link replaces.
    const replaces = link() && !used() ? str(link()!.enrollment) : "";
    setWhy("");
    setLink(null);
    setLoading(true);
    try {
      const made = await asked<Row>("device.pair_link", { via: v, ...(replaces ? { replaces } : {}) });
      if (mine !== seq || gone) return void drop(made);
      setLink(made);
    } catch (e) {
      if (mine !== seq || gone) return;
      setLink(null);
      setWhy(t("settings.devices.couldntMakePairingLinkTry"));
    } finally {
      if (mine === seq) setLoading(false);
    }
  };
  // A memo, so a change elsewhere on the workspace row mints nothing: only the way changing does. A pill.link link
  // names its relay, so switching relays (or the relay going off and on) makes a new one at once.
  const target = createMemo((): string | null => {
    const v = via();
    if (!v) return null;
    if (v !== "relay") return v;
    const c = connectionOf(m.workspace());
    return `relay ${c.relayUrl} ${c.relayOn}`;
  });
  createEffect(target, (key) => {
    if (key) void mint();
  });
  const left = () => (link() ? (Number(link()!.expires_at) - now()) / 1000 : 0);
  const enrollment = createMemo(() => {
    const id = str(link()?.enrollment);
    return (((m.workspace()?.enrollments as Row[] | undefined) ?? []).find((x) => x.id === id) ?? null) as Row | null;
  });
  // Used: a screen was let in with it, and the next link is made at once.
  const used = createMemo(() => Number(enrollment()?.uses ?? 0) > 0);
  // Held: a screen waits on it, so its fifteen minutes no longer matter.
  const held = createMemo(() => waiting().some((r) => r.enrollment === link()?.enrollment));
  // Done with, and not used: it expired, or was revoked. A new one is a tap away.
  const stale = createMemo((): "" | "expired" | "revoked" => {
    if (!link() || used() || held()) return "";
    if (enrollment()?.revoked === true) return "revoked";
    return left() <= 0 ? "expired" : "";
  });
  const spent = createMemo(() => !!link() && used());
  createEffect(spent, (isSpent) => {
    if (isSpent) void mint();
  });
  // Off screen, a link nobody used or waits on works for nobody: revoked. One still being made is revoked as it comes.
  onCleanup(() => {
    gone = true;
    const e = str(link()?.enrollment);
    if (e && !used() && !held()) send("token.revoke", { enrollment: e });
  });
  // Being made: asked and not answered yet, or not asked yet (the first ask waits a tick).
  const making = () => loading() || (!link() && !why());
  return { link, url: () => str(link()?.url), why, left, held, stale, mint, waiting, loading: making };
}

/**
 * A pairing link, its QR code, and its countdown: minted on open, and again once a screen used it. Expired or
 * revoked (a newer link took its place), it offers a new one. A screen that opened a link waits above it.
 */
export function PairBox(props: { via: Via }): JSX.Element {
  const m = useModel();
  const joined = useJoined();
  const maker = useMaker();
  // Over a tailnet that does not serve the hub yet, no link works: the line that serves it, in its place.
  const setup = () => {
    const c = connectionOf(m.workspace());
    return props.via === "tailscale" && c.tsOn && !c.tsFound ? c.tsSetup : "";
  };
  const p = usePairLink(() => (setup() ? null : props.via));
  const { link, left, held, stale, waiting } = p;
  const url = p.url;
  const mint = (_via?: Via) => void p.mint();
  return (
    <div class="ppx">
      <Show when={waiting().length}>
        <ul class="ppas" aria-label={t("settings.devices.waitingSign")}>
          {/* Keyed by the request: a row keeps its own busy state and refusal while the list around it changes. */}
          <For each={waiting()} keyed={(r) => str(r.id)}>
            {(r) => <Asking request={r()} maker={maker(r())} onDenied={(d) => d.enrollment === link()?.enrollment && void mint(props.via)} />}
          </For>
        </ul>
      </Show>
      <Show when={!setup()} fallback={<TailscaleSetup line={setup()} />}>
      <Show
        // The next link may run out behind a device just paired: what is said is still that device.
        when={!stale() || joined.device()}
        fallback={
          <div class="pwt" data-stale={stale()}>
            <span>{stale() === "revoked" ? t("settings.devices.linkReplaced") : t("settings.devices.linkExpired")}</span>
            <button type="button" class="btn" onClick={() => void mint(props.via)}>
              {t("settingsInline.devices.newLink")}
            </button>
          </div>
        }
      >
        <Show when={joined.device()} keyed>
          {(d) => <Joined device={d} onAnother={() => (joined.clear(), stale() && void mint(props.via))} />}
        </Show>
        <Show
          when={!joined.device()}
        >
        <Show
          when={url() || p.loading()}
          fallback={
            <div class="pwt" data-failed="">
              <span role="alert">{t("settings.devices.couldntMakePairingLink")}</span>
              <button type="button" class="btn" onClick={() => void mint(props.via)}>
                {t("settingsInline.settings.tryAgain")}
              </button>
            </div>
          }
        >
        <div class="ppr">
          <Show when={url()} fallback={<Making class="pqw" pending="link" label={t("settings.devices.generatingPairingLink")} />}>
            <div class="pqr" innerHTML={qrSvg(url(), { label: t("settings.devices.pairingCode") })} />
            <div class="pplk">
              <Cmd lines={[url()]} label={t("settings.devices.copyPairingLink")} />
              <Show when={!held()}>
                <span class="q num" data-ttl>
                  {t("settings.devices.expiresWorksOnce", { clock: clock(left()) })}
                </span>
              </Show>
            </div>
          </Show>
        </div>
        </Show>
        </Show>
      </Show>
      </Show>
    </div>
  );
}

/**
 * The device that signed in while its pairing code was on screen: the code's place is its own until another is asked for.
 * One signed in before the box was opened is no news, nor is another member's: a link lets a screen in as whoever made
 * it, so only this member's can have used the one shown here. The next link is made meanwhile, as ever, so Pair another is at once.
 */
function useJoined() {
  const { rows: devices, loaded } = useRowsLoaded("device", () => ({ kind: "device" }));
  const live = () => devices().filter((d) => !d.revoked);
  const [device, setDevice] = createSignal<Row | null>(null, { ownedWrite: true });
  let known: Set<string> | null = null;
  createEffect(
    () => (loaded() ? live().map((d) => str(d.id)) : null),
    (ids) => {
      if (!ids) return;
      const fresh = known ? ids.filter((id) => !known!.has(id)) : [];
      known = new Set(ids);
      const me = str(untrack(status)?.member);
      const mine = fresh.length && me ? untrack(live).filter((d) => fresh.includes(str(d.id)) && str(d.member) === me).at(-1) : undefined;
      if (mine && plays("seal")) setDevice(mine);
      // Signed out again while it is shown: it is no longer there to say so.
      else if (untrack(device) && !REVIEW && !ids.includes(str(untrack(device)!.id))) setDevice(null);
    },
  );
  createEffect(samplePaired, (d) => {
    if (REVIEW && d) setDevice({ ...d } as unknown as Row);
  });
  return { device, clear: () => setDevice(null) };
}

/** Paired: the device seated where its code stood, its name and what it is, and the way to the next one. */
function Joined(props: { device: Row; onAnother: () => void }): JSX.Element {
  let words: HTMLDivElement | undefined;
  const mobile = isMobileDevice(props.device);
  return (
    <div class="ppr ppj">
      <div class="ppj-c">
        <Seal class="lg" words={() => [...(words?.children ?? [])]}>
          <Show when={mobile} fallback={<Ic i="i-laptop" class="ic" />}>
            <Ic i="i-phone" />
          </Show>
        </Seal>
      </div>
      <div class="ppj-w" role="status" ref={(el: HTMLDivElement) => (words = el)}>
        <b>{str(props.device.name) || t("settings.devices.device")}</b>
        <span class="q">{[t("settingsInline.devices.paired"), str(props.device.os)].filter(Boolean).join(" · ")}</span>
        <button type="button" class="btn" onClick={() => props.onAnother()}>
          {t("settings.devices.pairAnother")}
        </button>
      </div>
    </div>
  );
}

/**
 * Tailscale runs on the hub's computer and serves nothing to it yet: said in words, with the one line that turns it
 * on folded under it for whoever sets the hub up.
 */
export function TailscaleSetup(props: { line: string }): JSX.Element {
  return (
    <details class="ptsu">
      <summary>
        <span>{t("settings.devices.tailscaleIsntSharingHubYet")}</span>
        <span class="lk">{t("settings.devices.howTurn")}</span>
      </summary>
      <Cmd lines={[props.line]} label={t("settings.devices.copyLineRunHubsComputer")} />
    </details>
  );
}

/**
 * The hub listens on its own machine alone, so nothing on the local network reaches it: said in words, with the
 * setting that opens it folded under it for whoever sets the hub up.
 */
export function LanSetup(props: { setup: string }): JSX.Element {
  const line = () => /PILL_HUB_CLIENTS=\S+/.exec(props.setup)?.[0] ?? "";
  return (
    <details class="ptsu">
      <summary>
        <span>{t("settings.devices.onlyComputerCanReachHub")}</span>
        <span class="lk">{t("settings.devices.howOpenNetwork")}</span>
      </summary>
      <Show when={line()} fallback={<p class="q">{t("settings.devices.setHubListenNetworkWhere")}</p>}>
        <p class="q">{t("settings.devices.setWhereHubStartsThen")}</p>
        <Cmd lines={[line()]} label={t("settings.devices.copySetting")} />
      </Show>
    </details>
  );
}

// ------------------------------------------------------------ the pill.link relay

export const DEFAULT_RELAY_HOST = "pill.link";
const hostOf = (url: string) => {
  try {
    return new URL(url).host || DEFAULT_RELAY_HOST;
  } catch {
    return url || DEFAULT_RELAY_HOST;
  }
};

// The relay's live state, read once for every panel that shows it (Devices, Places' Connection): one poll however
// many are open, paused while the page is hidden or the relay is off, and an answer older than one already shown is
// dropped.
const [relayLive, setRelayLive] = createSignal<Row | null>(null, { ownedWrite: true });
const relayPoll = { users: 0, on: false, asked: 0, shown: 0, timer: undefined as ReturnType<typeof setInterval> | undefined };
function lookRelay() {
  const n = ++relayPoll.asked;
  void read<Row>("places.list")
    .then((a) => {
      if (n <= relayPoll.shown) return;
      relayPoll.shown = n;
      setRelayLive(() => (a.relay_status ?? null) as Row | null);
    })
    .catch(() => {});
}
function pollRelay() {
  const want = relayPoll.users > 0 && relayPoll.on && !document.hidden;
  if (want && !relayPoll.timer) relayPoll.timer = setInterval(lookRelay, 3000);
  else if (!want && relayPoll.timer) {
    clearInterval(relayPoll.timer);
    relayPoll.timer = undefined;
  }
}
function relayShown() {
  if (!document.hidden && relayPoll.users > 0) lookRelay();
  pollRelay();
}

/**
 * The relay's live state (`places.list` → `relay_status`): it changes with no record event, so it is read every 3 s
 * while a panel shows it and the relay is on, once when it is first shown, and again when it is turned on or off.
 */
export function useRelayStatus(on: () => boolean): () => Row | null {
  createEffect(on, (v) => {
    if (v !== relayPoll.on) {
      relayPoll.on = v;
      if (relayPoll.users > 0) lookRelay();
    }
    pollRelay();
  });
  onSettled(() => {
    if (relayPoll.users++ === 0) {
      document.addEventListener("visibilitychange", relayShown);
      lookRelay();
    }
    pollRelay();
    return () => {
      if (--relayPoll.users === 0) document.removeEventListener("visibilitychange", relayShown);
      pollRelay();
    };
  });
  return relayLive;
}

type Tone = "ok" | "wait" | "bad" | "off";
/** The relay's state in a word, and how it reads. */
export function relayWord(st: Row | null, on: boolean): { word: string; tone: Tone } {
  // Off is the switch's word at once: never a state from before it was turned off.
  if (!on) return { word: t("settingsInline.advancedWords.off"), tone: "off" };
  const s = str(st?.state) || "connecting";
  if (s === "connected") return { word: t("settingsInline.devices.connected"), tone: "ok" };
  if (s === "connecting") return { word: t("settings.devices.connecting"), tone: "wait" };
  if (s === "disconnected") return { word: t("settings.devices.reconnecting"), tone: "wait" };
  if (s === "error") return { word: t("settings.devices.cantReach"), tone: "bad" };
  if (s === "replaced") return { word: t("settings.devices.replaced"), tone: "bad" };
  return { word: t("settingsInline.advancedWords.off"), tone: "off" };
}

/**
 * pill.link: on or off, how it is now and how many screens use it, and the owner's own relay folded under it. Its
 * state is read live; turning it on or off and the relay's address are the record's (`workspace.set_connection`).
 */
export function RelayControl(): JSX.Element {
  const m = useModel();
  const c = () => connectionOf(m.workspace());
  const live = useRelayStatus(() => c().relayOn);
  const { why, busy, act } = useAct(() => t("settingsInline.form.notChanged"), (r) => hubWords(r, t("settingsInline.form.notChanged")));
  const id = uid("rl");
  const w = () => relayWord(live(), c().relayOn);
  const tunnels = () => Number(live()?.tunnels ?? 0);
  const host = () => hostOf(c().relayUrl || str(live()?.relay) || "https://pill.link");
  const detail = () => {
    const st = str(live()?.state);
    if (!c().relayOn) return "";
    if (st === "replaced") return t("settings.devices.anotherHubKeyTookOver");
    if ((st === "error" || st === "connecting" || st === "disconnected") && str(live()?.error)) return hubWords(live()?.error, "");
    return "";
  };
  const [url, setUrl] = createSignal("");
  const [own, setOwn] = createSignal(false);
  const saveUrl = (v: string) => void act("workspace.set_connection", { relay_url: v }).then((ok) => ok && setUrl(""));
  return (
    <div class="rly" data-tone={w().tone}>
      <div class="rlyh">
        <Ic i="i-shield" />
        <span class="rlyn">
          <b id={`${id}-t`}>{t("settings.devices.pillLinkRelay")}</b>
          <span class="q one">{host()}</span>
        </span>
        <span class="rlys" role="status">
          <Show when={w().tone !== "off"}>
            <Ic i={w().tone === "ok" ? "i-check" : w().tone === "bad" ? "i-warn" : "i-loop"} class={w().tone === "wait" ? "ic s rlyi spin" : "ic s rlyi"} />
          </Show>
          <span class="num">{w().word}</span>
          <Show when={w().tone === "ok" && tunnels() > 0}>
            <span class="q num">{t(tunnels() === 1 ? "settings.devices.screens.one" : "settings.devices.screens.many", { n: tunnels() })}</span>
          </Show>
        </span>
        <Toggle class="u-switch" checked={c().relayOn} disabled={busy() || (!c().relayOn && !c().relayKeyed)} aria-labelledby={`${id}-t`} aria-describedby={!c().relayKeyed && !c().relayOn ? `${id}-k` : undefined} onCheckedChange={(v: boolean) => void act("workspace.set_connection", { relay: v })}>
          <i />
        </Toggle>
      </div>
      <Show when={!c().relayKeyed && !c().relayOn}>
        <p class="q rlyx" id={`${id}-k`}>
          {t("settings.devices.hubHasntMadeRelayKey")}
        </p>
      </Show>
      <Show when={detail()}>
        <p class={w().tone === "bad" ? "rlyx bad" : "q rlyx"}>{detail()}</p>
      </Show>
      <Collapsible class="rlyo" open={own()} onOpenChange={(o: boolean) => setOwn(o)}>
        <CollapsibleTrigger class="lk rlyt">
          {c().relayUrl ? t("settings.devices.ownRelay") : t("settings.devices.useOwnRelay")}
          <Ic i="i-chev" class="ic s rlyv" />
        </CollapsibleTrigger>
        <CollapsiblePanel class="rlyp">
          <form
            class="rlyf"
            onSubmit={(e) => {
              e.preventDefault();
              if (url().trim() && !busy()) saveUrl(url().trim());
            }}
          >
            <label class="fld cd">
              <span class="sr">{t("settings.devices.relayAddress")}</span>
              <input type="url" inputmode="url" value={url()} placeholder={c().relayUrl || "https://relay.example.com"} autocomplete="off" autocorrect="off" spellcheck="false" onInput={(e) => setUrl(e.currentTarget.value)} />
            </label>
            <button type="submit" class="btn ton" disabled={busy() || !url().trim()}>
              {t("settingsInline.settings.save")}
            </button>
            <Show when={c().relayUrl}>
              <button type="button" class="lk" disabled={busy()} onClick={() => saveUrl("")}>
                {t("settings.devices.usePillLink")}
              </button>
            </Show>
          </form>
        </CollapsiblePanel>
      </Collapsible>
      <Why why={why()} />
    </div>
  );
}

// ------------------------------------------------------------ pairing

const VIA_NAME: Record<Via, string> = { relay: "pill.link", tailscale: "Tailscale", get custom() { return t("settingsInline.devices.address"); }, get local() { return t("settings.devices.local"); } };

/** Pair a device: the way the link goes (each says if it is not ready, and what makes it), then the link. */
function PairSection(): JSX.Element {
  const m = useModel();
  const c = () => connectionOf(m.workspace());
  const [pick, setPick] = createSignal<Via | null>(null);
  const via = (): Via => pick() ?? defaultVia(c());
  const ready = (v: Via) => (v === "relay" ? c().relayReady : v === "tailscale" ? c().tsOn && !!c().tsFound : v === "custom" ? !!c().custom : true);
  const sub = (v: Via) =>
    v === "relay" ? t("settings.devices.endEndEncryptedAnywhere") : v === "tailscale" ? t("settings.devices.devicesTailnet") : v === "custom" ? c().custom || t("settings.devices.ownAddress") : c().local || t("settings.devices.networkOnly");
  const { why, busy, act } = useAct(() => t("settings.settings.notTurned"), (r) => hubWords(r, t("settings.settings.notTurned")));
  const shown = (): Via | null => (ready(via()) ? via() : null);
  return (
    <section class="sec pls pair" aria-labelledby="pair-h">
      <div class="plh">
        <h2 id="pair-h">{t("settings.devices.pairDevice")}</h2>
      </div>
      <SegmentedControl class="seg pairv" aria-label={t("settings.devices.pairThrough")} value={via()} onValueChange={(v: string | null) => v && setPick(v as Via)}>
        <For each={["relay", "tailscale", "custom", "local"] as Via[]}>
          {(v) => (
            <SegmentedControlItem value={v} data-ready={ready(v) ? "" : undefined}>
              {VIA_NAME[v]}
            </SegmentedControlItem>
          )}
        </For>
      </SegmentedControl>
      <p class="q pairs one">{sub(via())}</p>
      <Show
        when={shown()}
        keyed
        fallback={
          <div class="pwt pairn">
            <Show when={via() === "relay"}>
              <span>{t("settings.devices.turnPillLinkRelayPair")}</span>
              <button type="button" class="btn" disabled={!c().relayKeyed || busy()} onClick={() => void act("workspace.set_connection", { relay: true })}>
                {t("settings.devices.turnRelay")}
              </button>
            </Show>
            <Show when={via() === "tailscale"}>
              <Show
                when={!(c().tsOn && c().tsSetup)}
                fallback={<TailscaleSetup line={c().tsSetup} />}
              >
                <span>{c().tsFound ? t("settings.devices.turnTailscalePairThrough") : t("settings.devices.tailscaleIsntHubsComputer")}</span>
                <Show when={c().tsFound}>
                  <button type="button" class="btn" disabled={busy()} onClick={() => void act("workspace.set_connection", { tailscale: true })}>
                    {t("settings.devices.turnTailscale")}
                  </button>
                </Show>
              </Show>
            </Show>
            <Show when={via() === "custom"}>
              <span>{t("settings.devices.noAddressOwnSetHub")}</span>
            </Show>
            <Why why={why()} />
          </div>
        }
      >
        {(v) => <PairBox via={v} />}
      </Show>
    </section>
  );
}

export function DevicesPart(): JSX.Element {
  const devices = useRows("device", () => ({ kind: "device", order: [{ field: "name" }] }));
  const shown = createMemo(() => devices().filter((d) => !d.revoked));
  const self = createMemo(selfDevice);
  const now = useSecond();
  const { why, act } = useAct(() => t("settings.devices.notRevoked"));
  const client = () => shown().some((d) => str(d.client));
  const active = (d: Row) => deviceActivityOf(d, d.id === self(), now(), activityKept());
  return (
    <div class="stk s10g plc">
      <section class="sec pls" aria-labelledby="dev-h">
        <div class="plh">
          <h2 id="dev-h">{t("settingsInline.devices.signed")}</h2>
          <span class="q num">{t(shown().length === 1 ? "settings.devices.devices.one" : "settings.devices.devices.many", { n: shown().length })}</span>
        </div>
        <Show when={shown().length} fallback={<p class="q">{t("settings.devices.noDevicesYet")}</p>}>
          <table class="ptb dev">
            <thead>
              <tr>
                <th>{t("settings.devices.device2")}</th>
                <Show when={client()}>
                  <th>{t("settingsInline.devices.client")}</th>
                </Show>
                <th>{activityKept() ? t("settings.devices.lastActive") : t("settingsInline.devices.lastSeen")}</th>
                <th>
                  <span class="sr">{t("settings.devices.actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <For each={shown()}>
                {(d) => (
                  <tr data-device={str(d.id)}>
                    <td class="pnm">
                      <div class="pnm-in">
                        <Ic i="i-laptop" />
                        <span>
                          <b>{str(d.name)}</b>
                          <Show when={str(d.os)}>
                            <span class="q">{str(d.os)}</span>
                          </Show>
                        </span>
                      </div>
                    </td>
                    <Show when={client()}>
                      <td class="q">{str(d.client)}</td>
                    </Show>
                    <td class="q num" title={active(d).title || undefined}>
                      {active(d).text}
                    </td>
                    <td class="pac">
                      <Show
                        when={d.id !== self()}
                        fallback={<span class="chip">{t("settings.settings.device")}</span>}
                      >
                        <button type="button" class="btn ton" aria-label={t("settings.devices.signOut2", { name: str(d.name) })} onClick={() => void act("device.revoke", { device: str(d.id) })}>
                          <Ic i="i-x" class="ic s" />
                          {t("settingsInline.devices.signOut")}
                        </button>
                      </Show>
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </Show>
        <Why why={why()} />
      </section>
      <section class="sec pls" aria-labelledby="rly-h">
        <div class="plh">
          <h2 id="rly-h">{t("settings.devices.relay")}</h2>
        </div>
        <RelayControl />
      </section>
      <PairSection />
    </div>
  );
}

// ================================================================ Settings > Devices, the area (section 7.12, Devices)
//
// The screens signed in to the hub, and pairing one more, as pages of the place Settings: `devices` (who waits, who is
// signed in, the row out to the connection), `devices/<device>` (its facts, its name, and signing it out behind a
// confirm) and `devices/pair` (the way a link goes, the relay first, Tailscale kept in each of its states; the code to
// scan and the link). The shell draws the bar from `devicesTitle` and mounts `DevicesArea` for each address; `go`
// moves inside Settings. The window's `DevicesPart` above stays until the window goes (section 9, Settings 1).

/** How the shell moves inside Settings: an area and the path inside it. */
export type SettingsGo = (area: string, path?: string[]) => void;

/** What a way is called, as Places' page "Connection" names it: the relay is pill.link's unless the hub has its own. */
export function wayName(c: ReturnType<typeof connectionOf>, v: Via): string {
  if (v === "relay") return c.relayUrl ? t("settings.devices.relay2") : "pill.link";
  return { tailscale: "Tailscale", custom: t("settings.devices.address2"), local: t("settings.devices.localNetwork") }[v];
}
/** What a way reaches, under its name. The owner's address has none: the link under it starts with the address. */
export const WAY_LINE: Record<Via, string> = { get relay() { return t("settings.devices.endEndEncryptedAnywhere"); }, get tailscale() { return t("settings.devices.devicesTailnet"); }, custom: "", get local() { return t("settings.devices.networkOnly"); } };
/** Why a way cannot carry a link now, in the Connection page's words; "" when it can. It can still be picked. */
export function wayLacks(c: ReturnType<typeof connectionOf>, v: Via): string {
  if (v === "relay") return c.relayReady ? "" : t("settingsInline.advancedWords.off");
  if (v === "tailscale") {
    if (c.tsOn && c.tsFound) return "";
    // The hub fills `found` and `setup` whatever the owner's switch says: Tailscale is on its computer with either.
    if (!c.tsFound && !c.tsSetup) return t("settings.devices.notHubsComputer");
    if (!c.tsOn) return t("settingsInline.advancedWords.off");
    return t("settings.devices.notSharingHubYet");
  }
  if (v === "custom") return c.custom ? "" : t("settingsInline.form.notSet");
  return "";
}
/**
 * Whether screens on the local network reach the hub: on, at an address beyond its own machine. A hub that says
 * nothing of it (an earlier one) is taken to, as before.
 */
export function lanReady(c: ReturnType<typeof connectionOf>): boolean {
  return c.lanKnown ? c.lanOn && !!c.lanFound : true;
}

/**
 * The ways screens reach the hub now, as Places' row "Connection" says them (one helper for both): the relay first
 * ("pill.link", or "your relay" where the hub has its own), the local network while it reaches the hub (else only
 * this computer does), Tailscale while it shares the hub, and the owner's address. "Local network only",
 * "pill.link and local network", then "3 ways".
 */
export function waysInUse(c: ReturnType<typeof connectionOf>): string {
  // As `lanReady` says (inline: the tests read this function alone).
  const lan = c.lanKnown ? c.lanOn && !!c.lanFound : true;
  const names = [c.relayOn ? (c.relayUrl ? t("settings.devices.relay3") : "pill.link") : "", lan ? t("settings.devices.localNetwork2") : t("settings.devices.computer"), c.tsOn && c.tsFound ? "Tailscale" : "", c.custom ? t("settings.devices.address3") : ""].filter(Boolean);
  if (names.length === 1) return lan ? t("settings.devices.localNetworkOnly") : t("settings.devices.computerOnly");
  if (names[0] !== "pill.link") names[0] = names[0]!.replace(/^./, (l) => l.toUpperCase());
  return names.length === 2 ? t("settings.devices.and", { names: names[0], names2: names[1]! }) : t("settings.devices.ways", { n: names.length });
}
/** A person's first name, from the member row. */
const first = (name: string) => name.trim().split(/\s+/)[0] ?? "";
/** Whether the hub this screen is on says when its devices were last active (`deviceState.ts`, `kept`). */
const activityKept = (): boolean => hasFeature("device_last_active");
/** Whether it offers low-bandwidth mode, so Connections has the choice (`DeviceConnections.tsx`). */
const lowBandwidthOffered = (): boolean => hasFeature("low_bandwidth_mode");

// The devices' names, as the area last read them: the bar's title and the search read them with no hook of their own.
const [deviceNames, setDeviceNames] = createSignal<Array<{ id: string; name: string; runs: string }>>([], { ownedWrite: true });

/** The bar's name for a page of the area. */
export function devicesTitle(path: string[]): string {
  if (!path.length) return t("settingsInline.devices.devices2");
  if (path[0] === "pair") return t("settings.devices.pairDevice");
  if (path[0] === "connections") return t("settings.devices.connections");
  return deviceNames().find((d) => d.id === path[0])?.name || t("settings.devices.device2");
}

/** What the search of Settings finds in the area, area-relative. Its Connected to row is General's too, and found there. */
export function devicesIndex(): Array<{ words: string; name: string; path: string[] }> {
  return [
    { name: "Pair a device", path: ["pair"], words: "pairing link code scan qr add phone tablet sign in tailscale relay pill.link" },
    { name: "Signed in", path: [], words: `devices sessions screens${activityKept() ? " last active" : ""}` },
    { name: "Connections", path: ["connections"], words: `ways to reach your hub this device route address pill.link tailscale local network lan pin hub key trust${lowBandwidthOffered() ? " low bandwidth slow data" : ""}` },
    ...deviceNames().map((d) => ({ name: d.name, path: [d.id], words: `${d.runs} rename` })),
    { name: "Sign out a device", path: [], words: "revoke remove log out" },
  ];
}

/** What Devices says of itself on the list of areas: "Approve sign-in" while one waits, else how many are signed in. */
export function devicesSaysOf(devices: number, waiting: number): string {
  if (waiting) return t("settings.devices.approveSign");
  return devices ? (devices === 1 ? t("settings.devices.n1Device") : t("settings.devices.devices3", { devices })) : t("settings.devices.noDevicesYet");
}
// The rows the list of areas reads Devices by, made once, outside any page of Devices.
let devicesLook: (() => { devices: number; waiting: number }) | null = null;
function devicesNow(): { devices: number; waiting: number } {
  devicesLook ??= runWithOwner(null, () =>
    createRoot(() => {
      const devices = useRows("device", () => ({ kind: "device" }));
      const ws = useRows("workspace", () => ({ kind: "workspace" }));
      const members = useRows("member", () => ({ kind: "member" }));
      return createMemo(() => {
        const w = ws()[0];
        const at = Date.now();
        const asks = (((w?.pairing_requests as Row[] | undefined) ?? []) as Row[]).filter((r) => r.state === "waiting" && Number(r.expires_at) > at);
        const enrollments = ((w?.enrollments as Row[] | undefined) ?? []) as Row[];
        // Only the sign-ins this member can approve: the ones that used a link of theirs.
        const waiting = asks.filter((r) => makerOf(r, enrollments, status()?.member ?? "", members()).mine).length;
        return { devices: devices().filter((d) => !d.revoked).length, waiting };
      });
    }),
  )!;
  return devicesLook();
}
export const devicesSays = (): string => devicesSaysOf(devicesNow().devices, devicesNow().waiting);
export const devicesWaits = (): number => devicesNow().waiting;

/**
 * The devices let in since "Pair a device" opened: none until the rows were read (`before` is null while they load,
 * so a page that opens before its rows never counts every device as new), then those not in that first list.
 */
export function pairedSince(before: ReadonlySet<string> | null, shown: readonly Row[]): Row[] {
  return before ? shown.filter((x) => !before.has(str(x.id))) : [];
}
/** Whether a denied sign-in revoked the link on screen, so a new one is made: it used that very link. */
export const remintsOnDeny = (denied: string, enrollment: string): boolean => !!denied && denied === enrollment;

/** The devices, this member, the people and the connection, as every page of the area reads them. */
function useDevicesData() {
  const m = useModel();
  const { rows: devices, loaded } = useRowsLoaded("device", () => ({ kind: "device", order: [{ field: "name" }] }));
  const members = useRows("member", () => ({ kind: "member" }));
  const self = createMemo(selfDevice);
  const me = () => status()?.member ?? "";
  const shown = createMemo(() => sortDevices(devices().filter((d) => !d.revoked), self(), activityKept()));
  createEffect(shown, (list) => void setDeviceNames(list.map((d) => ({ id: str(d.id), name: str(d.name), runs: runsOf(d) }))));
  /** Whether a device is this member's own. One that names nobody counts as theirs: the hub decides. */
  const mine = (d: Row) => !str(d.member) || !me() || str(d.member) === me();
  const person = (id: string) => (members().find((x) => x.id === id) ?? null) as Row | null;
  const c = () => connectionOf(m.workspace());
  return { m, shown, self, mine, person, c, loaded };
}

/** "Waiting to sign in": a row a screen, Deny and Approve at its end, each at once; Approve only on this member's link. */
function WaitingSection(props: { onAnswered?: (request: Row, yes: boolean) => void }): JSX.Element {
  const waiting = useWaiting();
  const maker = useMaker();
  return (
    <Show when={waiting().length}>
      <Sec title={t("settings.devices.waitingSign")} id={uid("dw")} class="u-set-sec">
        <ul class="u-list" aria-label={t("settings.devices.waitingSign")}>
          <For each={waiting()} keyed={(r) => str(r.id)}>
            {(r) => <WaitingRow request={r()} maker={maker(r())} onAnswered={props.onAnswered} />}
          </For>
        </ul>
      </Sec>
    </Show>
  );
}

function WaitingRow(props: { request: Row; maker: { mine: boolean; name: string }; onAnswered?: (request: Row, yes: boolean) => void }): JSX.Element {
  const { why, busy, act } = useAct(() => t("settings.devices.notAnswered"));
  const r = () => props.request;
  const what = () => (props.maker.mine ? t("settings.devices.wantsSign3") : props.maker.name ? t("settings.devices.onlyCanApprove2", { first: first(props.maker.name) }) : t("settings.devices.onlyWhoeverMadeLinkCan2"));
  const second = () => (str(r().os) ? `${str(r().os)}${factComma()}${what()}` : what().replace(/^./, (l) => l.toUpperCase()));
  const answer = (yes: boolean) =>
    void act(yes ? "device.approve_pairing" : "device.deny_pairing", { request: str(r().id) }).then((ok) => ok && props.onAnswered?.(r(), yes));
  return (
    <li data-request={str(r().id)}>
      <LRow
        name={str(r().name)}
        second={second()}
        trail={
          <span class="u-set-acts">
            <Btn disabled={busy()} aria-label={t("settings.devices.deny2", { name: str(r().name) })} onClick={() => answer(false)}>
              {t("settingsInline.devices.deny")}
            </Btn>
            <Show when={props.maker.mine}>
              <Btn kind="pri" disabled={busy()} aria-label={t("settings.devices.approve2", { name: str(r().name) })} onClick={() => answer(true)}>
                {t("settingsInline.devices.approve")}
              </Btn>
            </Show>
          </span>
        }
      />
      <Why why={why()} />
    </li>
  );
}

/** "Hub": the one row out. How screens reach the hub is Places' page "Connection". */
function HubSection(props: { go: SettingsGo; c: ReturnType<typeof connectionOf> }): JSX.Element {
  const live = useRelayStatus(() => props.c.relayOn);
  const replaced = () => props.c.relayOn && str(live()?.state) === "replaced";
  return (
    <Sec title={t("settings.updates.hub")} id={uid("dh")} class="u-set-sec">
      <ul class="u-list">
        <li>
          <LRow
            name={t("settingsInline.devices.connection")}
            trail={<span class={replaced() ? "u-set-v fault" : "u-set-v"}>{replaced() ? t("settings.devices.relayReplaced") : waysInUse(props.c)}</span>}
            chevron
            onClick={() => props.go("places", ["connection"])}
          />
        </li>
      </ul>
    </Sec>
  );
}

/**
 * "Last active" on a device's own page: how long ago with the moment in full under it (`second`: a finger has no
 * tooltip to read it from), until that is said as a date; then the moment in full alone, never the day twice.
 */
export function devicePageLastActive(d: Row, here: boolean, now: number, kept: boolean): { active: boolean; text: string; title?: string; second?: string } {
  const { active, text, title } = deviceActivityOf(d, here, now, kept);
  if (active || !title) return { active, text };
  return deviceSaidAsDate(d, now) ? { active, text: title } : { active, text, title, second: title };
}

/** When a device was last active, as a row's value (`page`: its own page's): a dash for one the hub has not seen since it began to keep it. */
function LastActive(props: { d: Row; here: boolean; now: number; page?: boolean }): JSX.Element {
  const a = () => (props.page ? devicePageLastActive : deviceActivityOf)(props.d, props.here, props.now, activityKept());
  return (
    <span class={a().active ? "u-set-v is-live" : "u-set-v num"} title={a().title || undefined}>
      <Show when={!a().text && activityKept()} fallback={a().text}>
        <span aria-hidden="true">—</span>
        <span class="sr">{t("settings.devices.notRecorded")}</span>
      </Show>
    </span>
  );
}

/** A device's row: its name over what it runs and whose it is, when it was last active at its end, to its page. */
function DeviceRow(props: { d: Row; here: boolean; who: string; go: SettingsGo; more?: LMoreProps }): JSX.Element {
  const now = useSecond();
  const mark = () => (props.here ? t("settings.devices.device3") : props.who ? t("settings.devices.paired2", { who: props.who }) : "");
  const second = () => {
    const runs = runsOf(props.d);
    return runs ? [runs, mark()].filter(Boolean).join(factComma()) : mark().replace(/^./, (l) => l.toUpperCase());
  };
  return (
    <li data-device={str(props.d.id)} class={props.more ? "us-more-r" : undefined}>
      <LRow name={str(props.d.name)} second={second() || undefined} trail={<LastActive d={props.d} here={props.here} now={now()} />} chevron={!props.more} onClick={() => props.go("devices", [str(props.d.id)])} />
      {/* On the phone, Sign out of one of this member's other devices is behind a quiet More beside the row (#19458). */}
      <Show when={props.more}>{(mo) => <LMore {...mo()} />}</Show>
    </li>
  );
}

/**
 * Which device a sign-out asks about: what it runs and when it was last active, as every list of devices says them, so
 * two of one name are told apart. Empty when nothing is known of it. `kept`: see `deviceState.ts`.
 */
export function signOutWhich(d: Row, now: number, kept: boolean): string {
  return kept ? deviceLineOf(d, false, now, kept) : runsOf(d);
}

/**
 * What a device's More is called: its name and what it runs, so two of one name are told apart by ear too. Only where
 * another of `peers` (the devices with a More) would be called the same is when it was last active said as well, so a
 * name that is its own never changes as time passes. `kept`: see `deviceState.ts`.
 */
export function deviceMoreLabel(d: Row, peers?: readonly Row[], now = Date.now(), kept = false): string {
  const called = (x: Row, ...more: string[]) => {
    const name = str(x.name).trim() || t("settings.devices.unnamed");
    const told = [runsOf(x), ...more].filter(Boolean).join(factComma());
    return told ? t("settings.devices.moreForTold", { name, told }) : t("settings.devices.moreFor", { name });
  };
  const own = called(d);
  if (!kept || !peers?.some((p) => p !== d && str(p.id) !== str(d.id) && called(p) === own)) return own;
  const a = deviceActivityOf(d, false, now, kept);
  return called(d, a.active ? t("settings.devices.moreActiveNow") : a.text && t("settings.devices.moreLastActive", { ago: agoWithin(a.text) }));
}

/** Signing out one of the member's other devices, asked first: which one it is on a line of its own, then what it takes to undo. */
function SignOutConfirm(props: { d: Row | null; open: boolean; now: number; busy: boolean; why: string; onOk: () => void; onCancel: () => void }): JSX.Element {
  const id = uid("so");
  const which = () => (props.d ? signOutWhich(props.d, props.now, activityKept()) : "");
  return (
    <Confirm
      open={props.open}
      title={t("settings.devices.signOut3", { name: str(props.d?.name) })}
      lead=""
      describedBy={which() ? `${id}-which ${id}-undo` : `${id}-undo`}
      ok={t("settingsInline.devices.signOut")}
      danger
      busy={props.busy}
      why={props.why}
      onCancel={props.onCancel}
      onOk={props.onOk}
    >
      <Show when={which()}>
        <p class="u-sheet-d" id={`${id}-which`}>
          {which()}
        </p>
      </Show>
      <p class="u-sheet-d" id={`${id}-undo`}>
        {t("settings.devices.hasPairedAgainSign")}
      </p>
    </Confirm>
  );
}

/** "This device": the one row out to the ways this screen reaches its hub, saying the way in use (or the hub's new key). */
function ThisDeviceSection(props: { go: SettingsGo }): JSX.Element {
  const said = () => connectionWord();
  return (
    <Sec title={t("settings.settings.device")} id={uid("dt")} class="u-set-sec">
      <ul class="u-list">
        <ConnectedTo kit />
        <li>
          <LRow
            name={t("settings.devices.connections")}
            second={t("settings.devices.waysReachHub")}
            trail={<span class={said().fault ? "u-set-v fault" : "u-set-v"}>{said().word}</span>}
            chevron
            onClick={() => props.go("devices", ["connections"])}
          />
        </li>
      </ul>
    </Sec>
  );
}

/** The page "Devices": the sign-ins that wait, who is signed in, this device's connections, the row out to the hub's. */
function DevicesPage(props: { go: SettingsGo }): JSX.Element {
  const d = useDevicesData();
  const whoOf = (x: Row) => (d.mine(x) ? "" : first(str(d.person(str(x.member))?.name)));
  // Sign out from the list on the phone: only this member's other devices (the hub lets only whoever paired one sign
  // it out), through the same confirm as the device's page.
  const out = useAct(() => t("settings.devices.notRevoked"));
  const now = useSecond();
  const [asking, setAsking] = createSignal<Row | null>(null);
  // As it stands now, not as it stood when More was pressed: it may come or go while the confirm is open.
  const asked = () => d.shown().find((x) => x.id === asking()?.id) ?? asking();
  const signsOut = (x: Row) => d.mine(x) && x.id !== d.self();
  const moreOf = (x: Row): LMoreProps | undefined =>
    phone() && signsOut(x)
      ? {
          // Read where it is drawn: the clock moves the name alone, never the menu under a finger.
          get label() {
            return deviceMoreLabel(x, d.shown().filter(signsOut), now(), activityKept());
          },
          items: [{ value: "out", label: t("settingsInline.devices.signOut"), danger: true }],
          onSelect: () => (out.setWhy(""), setAsking(x)),
        }
      : undefined;
  const signOut = () => {
    const x = asking();
    if (!x) return;
    const n = str(x.name);
    void out.act("device.revoke", { device: str(x.id) }).then((ok) => {
      if (!ok) return;
      setAsking(null);
      toast(t("settings.devices.signedOut", { n }));
    });
  };
  return (
    <div class="u-set-col u-set-dev">
      <WaitingSection />
      <Sec title={t("settingsInline.devices.signed")} id={uid("ds")} class="u-set-sec">
        <div class="u-set-head-act">
          <Btn icon="i-plus" onClick={() => props.go("devices", ["pair"])}>
            {t("settings.devices.pairDevice")}
          </Btn>
        </div>
        <Show when={d.shown().length} fallback={<p class="u-set-none">{t("settings.devices.noDevicesYet")}</p>}>
          <ul class="u-list" aria-label={t("settingsInline.devices.signed")}>
            <For each={d.shown()} keyed={(x) => str(x.id)}>
              {(x) => <DeviceRow d={x()} here={x().id === d.self()} who={whoOf(x())} go={props.go} more={moreOf(x())} />}
            </For>
          </ul>
        </Show>
      </Sec>
      <ThisDeviceSection go={props.go} />
      <HubSection go={props.go} c={d.c()} />
      <SignOutConfirm d={asked()} open={!!asking()} now={now()} busy={out.busy()} why={asking() ? out.why() : ""} onCancel={() => setAsking(null)} onOk={signOut} />
    </div>
  );
}

/**
 * "Machine": which of the workspace's machines a device runs on, `None` until one is said. The device's own member, and
 * the owner, choose it from a sheet; anyone else reads it. Drawn on a hub that keeps it alone, where there is a machine
 * to choose or one is chosen; for a phone or a tablet, which is no machine, only while one is. `nodes`, and whether they
 * are all here (`loaded`), are the page's own, read as its devices are, so the row comes with the others.
 */
function MachineRow(props: { d: Row; mine: boolean; nodes: Row[]; loaded: boolean }): JSX.Element {
  const me = useRow("member", () => status()?.member);
  const { busy, run } = useAct(() => t("settingsInline.settings.notSaved"));
  const [open, setOpen] = createSignal(false);
  // What was picked, shown at once and until the row holds it: the hub answers a write (`rev`) before its row comes, and
  // the row as it was would show in between.
  const [chosen, setChosen] = createSignal<{ node: string; rev: number } | null>(null);
  const linked = () => {
    const c = chosen();
    return c && Number(props.d.rev ?? 0) < c.rev ? c.node : str(props.d.node);
  };
  const machines = createMemo(() => linkableMachines(props.nodes, linked()));
  const name = () => (linked() ? str(machines().find((n) => str(n.id) === linked())?.name) || (props.loaded ? t("settings.devices.aMachine") : "") : t("settingsInline.projectPage.none"));
  const mayChoose = () => props.mine || me()?.role === "owner";
  const choose = (node: string) => {
    if (busy()) return;
    setOpen(false);
    if (node === linked()) return;
    setChosen({ node, rev: Infinity });
    void run("device.set_node", { device: str(props.d.id), node: node || null }).then((a) => {
      setChosen(a.ok ? { node, rev: a.rev } : null);
      if (!a.ok) toast({ text: a.why, tone: "fault" });
    });
  };
  const value = () => <span class="u-set-v">{name()}</span>;
  const option = (node: string, label: string, line?: string) => (
    <li role="none">
      <button type="button" class="us-row" role="radio" data-machine={node} aria-checked={node === linked() ? "true" : "false"} onClick={() => choose(node)}>
        <LWords name={label} line={line} />
        <span class="us-row-e">
          <Ic i="i-check" class="ic s" />
        </span>
      </button>
    </li>
  );
  return (
    <Show when={deviceNodeOffered() && (!!linked() || (mayBeMachine(props.d) && machines().length > 0))}>
      <li>
        <Show when={mayChoose()} fallback={<LRow name={t("settingsInline.projectPage.machine")} trail={value()} />}>
          <LRow name={t("settingsInline.projectPage.machine")} trail={value()} chevron onClick={() => busy() || setOpen(true)} />
        </Show>
        <Sheet open={open()} title={t("settingsInline.projectPage.machine")} onClose={() => setOpen(false)} initialFocus="[role=radio][aria-checked=true]">
          <ul class="us-rows us-checks" role="radiogroup" aria-label={t("settingsInline.projectPage.machine")}>
            {option("", t("settingsInline.projectPage.none"))}
            <For each={machines()} keyed={(n) => str(n.id)}>
              {(n) => option(str(n().id), str(n().name) || t("settings.devices.aMachine"), str(n().os) || undefined)}
            </For>
          </ul>
        </Sheet>
      </li>
    </Show>
  );
}

/** A device's page: its name (a text that renames it), its facts, what is kept on this one, and signing it out last. */
function DevicePage(props: { id: string; go: SettingsGo }): JSX.Element {
  const d = useDevicesData();
  const nodes = useRowsLoaded("node", () => (deviceNodeOffered() ? { kind: "node", order: [{ field: "name" }] } : null));
  const now = useSecond();
  const x = createMemo(() => (d.shown().find((r) => str(r.id) === props.id) ?? null) as Row | null);
  const here = () => props.id === d.self();
  const own = () => !!x() && d.mine(x()!);
  const who = () => (x() && !own() ? d.person(str(x()!.member)) : null);
  const lastAt = () => (x() ? devicePageLastActive(x()!, here(), now(), activityKept()).second : undefined);
  const rename = useAct(() => t("settings.devices.notRenamed"));
  const out = useAct(() => t("settings.devices.notRevoked"));
  const [naming, setNaming] = createSignal(false);
  const [name, setName] = createSignal("");
  const [asking, setAsking] = createSignal(false);
  const saveName = () => {
    const v = name().trim();
    if (!v || v === str(x()?.name)) return void setNaming(false);
    void rename.act("device.rename", { device: props.id, name: v }).then((ok) => ok && setNaming(false));
  };
  const signOut = () => {
    const n = str(x()?.name);
    void out.act("device.revoke", { device: props.id }).then((ok) => {
      setAsking(false);
      if (!ok) return;
      props.go("devices");
      toast(t("settings.devices.signedOut", { n }));
    });
  };
  return (
    <Show when={x()} fallback={<p class="u-set-none">{d.loaded() ? t("settings.devices.deviceIsntSignedAnyMore") : ""}</p>}>
      <div class="u-set-col u-set-dev">
        <Show when={here()}>
          <p class="u-set-lead">{t("settings.settings.device")}</p>
        </Show>
        <Sec title={t("settings.devices.device2")} id={uid("dd")} class="u-set-sec">
          <ul class="u-list">
            <li>
              {/* Any member renames any device (`device.rename`); only signing out is the pairer's. */}
              <LRow
                name={t("settingsInline.devices.name")}
                trail={<span class="u-set-v">{str(x()!.name)}</span>}
                chevron
                onClick={() => {
                  setName(str(x()!.name));
                  rename.setWhy("");
                  setNaming(true);
                }}
              />
            </li>
            <Show when={str(x()!.os)}>
              <li>
                <LRow name={t("settings.devices.system")} trail={<span class="u-set-v">{str(x()!.os)}</span>} />
              </li>
            </Show>
            <Show when={str(x()!.client)}>
              <li>
                <LRow name={t("settingsInline.devices.client")} trail={<span class="u-set-v">{str(x()!.client)}</span>} />
              </li>
            </Show>
            <Show when={who()}>
              {(w) => (
                <li>
                  <LRow name={t("settings.devices.paired3")} second={t("settings.devices.onlyCanSignOutDevice", { first: first(str(w().name)) })} trail={<span class="u-set-v">{str(w().name)}</span>} />
                </li>
              )}
            </Show>
            <MachineRow d={x()!} mine={own()} nodes={nodes.rows()} loaded={nodes.loaded()} />
            <Show when={activityKept()}>
              <li>
                <LRow name={t("settings.devices.lastActive")} second={lastAt()} trail={<LastActive page d={x()!} here={here()} now={now()} />} />
              </li>
            </Show>
          </ul>
        </Sec>
        <Show when={here()}>
          <Sec title={t("settings.devices.keptDevice")} id={uid("dk")} class="u-set-sec">
            <ul class="u-list">
              <li>
                <LRow name={t("settings.settings.appearance")} chevron onClick={() => props.go(appearanceListed() ? "appearance" : "general")} />
              </li>
              <li>
                <LRow name={t("settings.settings.snoozeIntervals")} chevron onClick={() => props.go("general", ["snooze"])} />
              </li>
            </ul>
          </Sec>
          {/* The ways this screen reaches its hub: this device's own, so on its own page. */}
          <DeviceConnections />
        </Show>
        {/* This device signs itself out: the hub told, and its keys let go of here. */}
        <Show when={here()}>
          <SignOutHere />
        </Show>
        {/* Only this member's other devices: the hub lets only whoever paired one sign it out. */}
        <Show when={own() && !here()}>
          <div class="u-set-danger">
            <Btn kind="danger" onClick={() => (out.setWhy(""), setAsking(true))}>
              {t("settings.devices.signOut2", { name: str(x()!.name) })}
            </Btn>
            <Show when={!asking()}>
              <Why why={out.why()} />
            </Show>
          </div>
        </Show>
        <Sheet
          open={naming()}
          title={t("settingsInline.devices.name")}
          onClose={() => setNaming(false)}
          initialFocus=".u-input"
          foot={
            <Btn kind="pri" disabled={rename.busy() || !name().trim()} onClick={saveName}>
              {t("settingsInline.settings.save")}
            </Btn>
          }
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveName();
            }}
          >
            <Field label={t("settingsInline.devices.name")} value={name()} onInput={setName} error={rename.why() || undefined} required />
          </form>
        </Sheet>
        <SignOutConfirm d={x()} open={asking()} now={now()} busy={out.busy()} why={asking() ? out.why() : ""} onCancel={() => setAsking(false)} onOk={signOut} />
      </div>
    </Show>
  );
}

/** What stands in place of the link while the way picked cannot carry one: one line, and the press that readies it. */
function WayLacks(props: { via: Via; c: ReturnType<typeof connectionOf> }): JSX.Element {
  const { why, busy, act } = useAct(() => t("settings.settings.notTurned"), (r) => hubWords(r, t("settings.settings.notTurned")));
  const c = () => props.c;
  return (
    <div class="u-set-lack" data-via={props.via}>
      <Show when={props.via === "relay"}>
        <Show when={c().relayKeyed} fallback={<p class="u-set-none">{t("settings.devices.hubHasntMadeRelayKey")}</p>}>
          <p class="u-set-none">{c().relayUrl ? t("settings.devices.turnRelayPairThrough") : t("settings.devices.turnPillLinkRelayPair")}</p>
          <Btn disabled={busy()} aria-busy={busy() ? "true" : undefined} onClick={() => void act("workspace.set_connection", { relay: true })}>
            {busy() ? t("settings.devices.turning") : t("settings.devices.turnRelay")}
          </Btn>
        </Show>
      </Show>
      <Show when={props.via === "tailscale"}>
        <Show
          when={!(c().tsOn && c().tsSetup)}
          fallback={
            <>
              <p class="u-set-none">{t("settings.devices.tailscaleIsntSharingHubYet2")}</p>
              <Code code={c().tsSetup} bare label={t("settings.devices.lineRunHubsComputer")} copyLabel={t("settings.devices.copyLineRunHubsComputer")} compact />
            </>
          }
        >
          <Show when={c().tsFound || c().tsSetup} fallback={<p class="u-set-none">{t("settings.devices.tailscaleIsntHubsComputer")}</p>}>
            <p class="u-set-none">{t("settings.devices.turnTailscalePairThrough")}</p>
            <Btn disabled={busy()} aria-busy={busy() ? "true" : undefined} onClick={() => void act("workspace.set_connection", { tailscale: true })}>
              {busy() ? t("settings.devices.turning") : t("settings.devices.turnTailscale")}
            </Btn>
          </Show>
        </Show>
      </Show>
      <Show when={props.via === "custom"}>
        <p class="u-set-none">{t("settings.devices.noAddressSet")}</p>
      </Show>
      <Why why={why()} />
    </div>
  );
}

/** The link of a way that is ready: the code to scan, the link as a code line, and how long it lasts. */
function WayLink(props: { via: Via; denied?: string }): JSX.Element {
  const p = usePairLink(() => props.via);
  // The screen that used this link was denied: the hub revoked the link, so the next one is made now.
  createEffect(
    () => props.denied ?? "",
    (e) => void (remintsOnDeny(e, str(p.link()?.enrollment)) && p.mint()),
  );
  // A link that failed and none on screen yet: the refusal, and a new try.
  return (
    <div class="u-set-link">
      <Show
        when={!p.stale()}
        fallback={
          <>
            <p class="u-set-none">{p.stale() === "revoked" ? t("settings.devices.linkReplaced") : t("settings.devices.linkExpired")}</p>
            <Btn onClick={() => void p.mint()}>{t("settingsInline.devices.newLink")}</Btn>
          </>
        }
      >
        <Show
          when={p.url()}
          fallback={
            <Show when={!p.loading()} fallback={<Making class="u-set-qr" pending="link" label={t("settings.devices.generatingPairingLink")} />}>
              <p class="u-set-fail" role="alert">
                {t("settings.devices.couldntMakePairingLink")}
              </p>
              <Btn onClick={() => void p.mint()}>{t("settingsInline.settings.tryAgain")}</Btn>
            </Show>
          }
        >
          <div class="u-set-qr" innerHTML={qrSvg(p.url(), { label: t("settings.devices.pairingCode") })} />
          <Code code={p.url()} bare wrap label={t("settings.devices.pairingLink")} copyLabel={t("settings.devices.copyPairingLink")} compact />
          <Show when={!p.held()}>
            <p class="u-set-lead" data-ttl>
              {t("settings.devices.expires15MinutesWorksOnce")}
            </p>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

/** The page "Pair a device": who was let in since it opened, who waits, the way the link goes and the link. */
function PairPage(props: { go: SettingsGo }): JSX.Element {
  const d = useDevicesData();
  const [pick, setPick] = createSignal<Via | null>(null);
  const via = (): Via => pick() ?? defaultVia(d.c());
  const ready = () => !wayLacks(d.c(), via());
  // Who was let in since the page opened: the devices it did not hold once its rows were read (review 1, P2-4: the
  // rows come a moment after the page, so the list is taken when they have loaded, never while it is still empty).
  const [before, setBefore] = createSignal<Set<string> | null>(null);
  createEffect(
    () => d.loaded(),
    (l) => void (l && !before() && setBefore(new Set(d.shown().map((x) => str(x.id))))),
  );
  const paired = createMemo(() => pairedSince(before(), d.shown()));
  // A screen denied on this page revoked the link it used (`device.deny_pairing`): a new one is made at once, not left
  // to read "Link replaced" (review 1, P2-5).
  const [denied, setDenied] = createSignal("");
  const pid = uid("pt");
  return (
    <div class="u-set-col u-set-dev">
      <Show when={paired().length}>
        <Sec title={t("settingsInline.devices.signed")} id={uid("dp")} class="u-set-sec">
          <ul class="u-list">
            <For each={paired()} keyed={(x) => str(x.id)}>
              {(x) => <DeviceRow d={x()} here={false} who="" go={props.go} />}
            </For>
          </ul>
        </Sec>
      </Show>
      <WaitingSection onAnswered={(r, yes) => void (!yes && setDenied(str(r.enrollment)))} />
      <Sec title={t("settings.devices.pairingLink")} id={uid("dl")} class="u-set-sec">
        <ul class="u-list">
          <li>
            <div class="u-row u-set-choice">
              <span class="u-row-t">
                <label class="u-row-n" for={pid}>
                  {t("settings.devices.pairThrough")}
                </label>
                <Show when={WAY_LINE[via()]}>
                  <span class="u-row-s">{WAY_LINE[via()]}</span>
                </Show>
              </span>
              <span class="u-row-e">
                <Select
                  id={pid}
                  value={via()}
                  options={(["relay", "tailscale", "custom", "local"] as Via[]).map((v) => {
                    const lacks = wayLacks(d.c(), v);
                    return { value: v, name: lacks ? `${wayName(d.c(), v)}${factComma()}${lacks.toLowerCase()}` : wayName(d.c(), v) };
                  })}
                  onChange={(v) => setPick(v as Via)}
                />
              </span>
            </div>
          </li>
        </ul>
        <Show when={ready()} fallback={<WayLacks via={via()} c={d.c()} />}>
          {/* Keyed on the way: a new way makes a new link, and the old one is revoked as it leaves. */}
          <Show when={via()} keyed>
            {(v) => <WayLink via={v} denied={denied()} />}
          </Show>
        </Show>
      </Sec>
      <HubSection go={props.go} c={d.c()} />
    </div>
  );
}

/** The area Devices: the page at `path`, inside Settings (the shell draws the bar from `devicesTitle`). */
export function DevicesArea(props: { path: string[]; go: SettingsGo }): JSX.Element {
  const at = () => props.path[0] ?? "";
  return (
    <Show when={at()} fallback={<DevicesPage go={props.go} />} keyed>
      {(p) =>
        p === "pair" ? (
          <PairPage go={props.go} />
        ) : p === "connections" ? (
          // Its own address, so it opens at once (the health mark's Review), even while the hub's changed key holds
          // the line and no device row has come yet.
          <div class="u-set-col u-set-dev">
            <DeviceConnections />
          </div>
        ) : (
          <DevicePage id={p} go={props.go} />
        )
      }
    </Show>
  );
}
