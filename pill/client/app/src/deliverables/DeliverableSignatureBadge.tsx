// A Deliverable's signature status in its bar (NI-W6, waves/active #50016 §3.3): one pill beside `Rev N` that says
// where its DocuSign envelope stands (`Sent`, `Delivered`, `Signed`, `Declined`, `Voided`) with how many have signed in
// tabular figures (`1/2`), and opens a popover with the provider, the state, when it last moved, the signers in their
// order with each one's state, Refresh while the envelope is still out, and View approval where its ask is known. Never
// a status dot, a mid-dot, an orange fill or a raw id; every control a pill, 44px under a finger.
//
// `useSignatures` / `useSignature`: the files shown now, read together from one shared store (`deliverableSignature.ts`):
// a thread's cards in one read, never one by one, and read again together on one sweep while any is shown. Only on a hub
// that offers it (`deliverable_signature_status`): elsewhere no file has a status and nothing is asked.

import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/solid/popover";
import { hasFeature } from "../features";
import { read } from "../sync";
import { Ic, ago, now } from "../ui";
import { go } from "../route";
import {
  SIGNATURE_READ,
  SIGNATURE_SWEEP_MS,
  canRefresh,
  chunkIds,
  createSignatureStore,
  providerWord,
  signatureIcon,
  signatureLabel,
  signatureTone,
  signatureWord,
  signedOfAll,
  signerCountWord,
  signerStateWord,
  type SignatureStatus,
  type SignatureStore,
} from "./deliverableSignature";
import "../i18n/catalogs/en/deliverables";
import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";

let shared: SignatureStore | null = null;
/** Bumped after every read that changed what the store keeps: what the hooks below read on. */
const [version, setVersion] = createSignal(0);
let sweep: ReturnType<typeof setInterval> | undefined;

/** The app's one store of signature statuses, read through the hub's line. */
export function signatureStore(): SignatureStore {
  if (!shared) {
    shared = createSignatureStore({ read: (args) => read(SIGNATURE_READ, args) });
    shared.subscribe(() => setVersion((v) => v + 1));
  }
  return shared;
}

/** One sweep for every file shown: read again together while the page is seen; stopped once none is held. */
function follow(): void {
  if (sweep !== undefined) return;
  sweep = setInterval(() => {
    if (!hasFeature("deliverable_signature_status")) {
      clearInterval(sweep);
      sweep = undefined;
      return;
    }
    const store = signatureStore();
    const ids = store.held();
    if (!ids.length) {
      clearInterval(sweep);
      sweep = undefined;
      return;
    }
    if (typeof document === "undefined" || document.visibilityState === "visible") store.want(ids, true);
  }, SIGNATURE_SWEEP_MS);
}

/**
 * The statuses of the files named, by id: only those with an envelope. Every file named in one tick is one read. None,
 * and nothing read, while the hub does not offer them; moved to a hub that does, they are read afresh.
 */
export function useSignatures(ids: () => readonly string[]): Accessor<ReadonlyMap<string, SignatureStatus>> {
  const offered = createMemo(() => hasFeature("deliverable_signature_status"));
  const key = createMemo(() => (offered() ? chunkIds(ids()).flat().join(",") : ""));
  createEffect(offered, (on) => {
    if (!on) shared?.forget();
  });
  createEffect(key, (k) => {
    if (!k) return undefined;
    const release = signatureStore().hold(k.split(","));
    follow();
    return release;
  });
  return createMemo(() => {
    version();
    const out = new Map<string, SignatureStatus>();
    if (!offered()) return out;
    const store = signatureStore();
    for (const id of key().split(",")) {
      const st = id ? store.get(id) : null;
      if (st) out.set(id, st);
    }
    return out;
  });
}

/** One file's status: null for none (no envelope, not read yet, or no file). */
export function useSignature(id: () => string | null | undefined): Accessor<SignatureStatus | null> {
  const many = useSignatures(() => {
    const one = id();
    return one ? [one] : [];
  });
  return () => {
    const one = id();
    return one ? (many().get(one) ?? null) : null;
  };
}

export interface DeliverableSignatureBadgeProps {
  status: SignatureStatus;
  /** The file's project: where View approval opens its ask in Inbox. */
  project?: string | null;
  /** Refresh at the provider; left out, the shared store's. */
  onRefresh?: () => Promise<unknown>;
}

export function DeliverableSignatureBadge(props: DeliverableSignatureBadgeProps): JSX.Element {
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  const [busy, setBusy] = createSignal(false, { ownedWrite: true });
  const [why, setWhy] = createSignal("", { ownedWrite: true });
  const st = () => props.status;
  const count = () => signerCountWord(st());
  const tone = () => signatureTone(st().status);
  const reachable = () => !!props.onRefresh || hasFeature("deliverable_signature_status");
  const refreshable = () => reachable() && canRefresh(st(), now());
  const refresh = async () => {
    if (busy() || !reachable()) return;
    setBusy(true);
    setWhy("");
    try {
      await (props.onRefresh ? props.onRefresh() : signatureStore().refresh(st().deliverable));
    } catch {
      setWhy(t("deliverables.sign.notRefreshed"));
    } finally {
      setBusy(false);
    }
  };
  const viewApproval = () => {
    const ask = st().askId;
    if (!ask) return;
    setOpen(false);
    go({ project: props.project ?? null, screen: { kind: "needs", ask } });
  };
  return (
    <Popover open={open()} onOpenChange={(o: boolean) => setOpen(o)}>
      <PopoverTrigger class={`dlv-sig-btn is-${tone()}`} aria-label={signatureLabel(st())} title={signatureLabel(st())} data-status={st().status}>
        {/* The trigger is the target (44px under a finger); the pill drawn is its face, so its ends stay round. */}
        <span class="dlv-sig-face">
          <Ic i={signatureIcon(st().status)} class="ic s dlv-sig-ic" />
          <span class="dlv-sig-word">{signatureWord(st().status)}</span>
          <Show when={count()}>
            <span class="dlv-sig-n num" aria-hidden="true">
              {count()}
            </span>
          </Show>
        </span>
      </PopoverTrigger>
      <PopoverContent class="pop upop dlv-sig-pop" aria-label={t("deliverables.sign.signature")} side="bottom" align="start" sideOffset={4} collisionPadding={8}>
        <header class="dlv-sig-hd">
          <span class="dlv-sig-prov">{providerWord(st().provider)}</span>
          <span class={`dlv-sig-chip is-${tone()}`}>{signatureWord(st().status)}</span>
        </header>
        <Show when={signedOfAll(st()) || st().updatedAt > 0}>
          <dl class="dlv-sig-kv">
            <Show when={signedOfAll(st())}>
              <div>
                <dt>{t("deliverables.sign.signed")}</dt>
                <dd class="num">{signedOfAll(st())}</dd>
              </div>
            </Show>
            <Show when={st().updatedAt > 0}>
              <div>
                <dt>{t("deliverables.sign.updated")}</dt>
                <dd class="num" title={new Date(st().updatedAt).toLocaleString(localeNow() === "en" ? undefined : localeNow())}>
                  {ago(st().updatedAt, now())}
                </dd>
              </div>
            </Show>
          </dl>
        </Show>
        <Show when={st().signers.length}>
          <ol class="dlv-sig-list" aria-label={t("deliverables.sign.signingOrder")}>
            <For each={st().signers}>
              {(sg) => {
                const w = () => signerStateWord(sg.status);
                return (
                  <li class="dlv-sig-row">
                    <span class="dlv-sig-ord num" aria-hidden="true">
                      {sg.order}
                    </span>
                    <span class="dlv-sig-who">
                      <span class="dlv-sig-line">
                        <span class="dlv-sig-name" title={sg.name}>
                          {sg.name}
                        </span>
                        <Show when={sg.role}>
                          <span class="dlv-sig-role">{sg.role}</span>
                        </Show>
                      </span>
                      <Show when={sg.email}>
                        <span class="dlv-sig-mail" title={sg.email}>
                          {sg.email}
                        </span>
                      </Show>
                    </span>
                    <Show when={w().word}>
                      <span class={`dlv-sig-state is-${w().tone}`}>
                        <Show when={w().tone !== "quiet"}>
                          <Ic i={w().tone === "ok" ? "i-check" : "i-fault"} class="ic s" />
                        </Show>
                        <span>{w().word}</span>
                      </span>
                    </Show>
                  </li>
                );
              }}
            </For>
          </ol>
        </Show>
        <Show when={!st().terminal || st().askId}>
          <div class="dlv-sig-acts">
            <Show when={!st().terminal}>
              <button type="button" class="dlv-sig-act" disabled={busy() || !refreshable()} aria-busy={busy() ? "true" : undefined} onClick={() => void refresh()}>
                <Ic i="i-loop" class="ic s" />
                <span>{t("deliverables.pr.refresh")}</span>
              </button>
            </Show>
            <Show when={st().askId}>
              <button type="button" class="dlv-sig-act" onClick={viewApproval}>
                <Ic i="i-ask" class="ic s" />
                <span>{t("deliverables.sign.viewApproval")}</span>
              </button>
            </Show>
          </div>
        </Show>
        <Show when={why()}>
          <p class="dlv-sig-why" role="alert">
            {why()}
          </p>
        </Show>
      </PopoverContent>
    </Popover>
  );
}

/** The compact pill a thread's card shows beside its revision words: the state, and the count while it is out. */
export function SignatureToken(props: { status: SignatureStatus }): JSX.Element {
  const count = () => signerCountWord(props.status);
  return (
    <span class={`dlc-sig is-${signatureTone(props.status.status)}`} title={signatureLabel(props.status)} data-status={props.status.status}>
      <span>{signatureWord(props.status.status)}</span>
      <Show when={count()}>
        <span class="num">{count()}</span>
      </Show>
    </span>
  );
}
