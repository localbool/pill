// Active shared links (`architecture/pill-link-cards` §4, PC-3): a project's or the Assistant's public pill.link cards
// still open, one scannable row each: its title, a lock when a password guards it and how long it has left, then Copy
// and Revoke. Shown under the scope's "Public pill.link shares" switch (blanket approval: its agents share public
// links without asking each time) in a project's settings and on the Assistant's Sharing page. Read again whenever a
// card is changed here (`cardsData.changes`), so a revoke in the chat or the ledger shows everywhere at once.

import { For, Match, Show, Switch, createEffect, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { Confirm } from "../kit/Sheet";
import { toast } from "../kit/Toast";
import { copyText } from "../clipboard";
import { lineDown } from "../sync";
import { expiryWord, ledgerOrder, live } from "./cards";
import type { CardView } from "./cards";
import { changes, listLinks, revokeCard } from "./cardsData";
import type { LinkCounts, Scope } from "./cardsData";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/assistant";

/** The Assistant's Sharing page's address under Channels and routines (`#/assistant/lines/sharing`). */
export const SHARING_SEL = "sharing";

/** The words under the blanket-approval switch, wherever it stands. */
export const PUBLIC_LINKS_NAME = (): string => t("assistant.links.public");
export const PUBLIC_LINKS_HINT = (): string => t("assistant.links.publicHow");

type Listed = { state: "wait" } | { state: "fail"; why: string } | { state: "ok"; cards: CardView[]; counts: LinkCounts; relay: boolean };

export function ActiveLinks(props: { scope: Scope; class?: string }): JSX.Element {
  const [listed, setListed] = createSignal<Listed>({ state: "wait" }, { ownedWrite: true });
  const [revoking, setRevoking] = createSignal<CardView | null>(null, { ownedWrite: true });
  const [busy, setBusy] = createSignal(false, { ownedWrite: true });
  const key = () => ("project" in props.scope ? `p:${props.scope.project}` : "assistant");
  createEffect(
    () => ({ key: key(), n: changes() }),
    () => {
      let left = false;
      listLinks(props.scope)
        .then((out) => !left && setListed({ state: "ok", cards: out.cards, counts: out.counts, relay: out.relay }))
        .catch((e: unknown) => !left && setListed({ state: "fail", why: lineDown(e) ? t("assistant.offline") : t("assistant.links.couldntLoad") }));
      return () => {
        left = true;
      };
    },
  );
  const now = () => Date.now();
  const open = () => {
    const l = listed();
    return l.state === "ok" ? ledgerOrder(l.cards, now()).filter((v) => live(v, now())) : [];
  };
  // As the hub counts them, whatever its list's limit left out.
  const counts = (): LinkCounts => {
    const l = listed();
    return l.state === "ok" ? l.counts : { open: 0, ended: 0 };
  };
  const copy = async (v: CardView) => {
    if (!v.url) return void toast(t("assistant.card.linkOff"));
    toast((await copyText(v.url)) ? t("assistant.links.copied") : t("assistant.couldntCopy"));
  };
  const revoke = async () => {
    const v = revoking();
    if (!v) return;
    setBusy(true);
    try {
      await revokeCard(v.id);
      setRevoking(null);
      toast(t("assistant.links.off"));
    } catch (e) {
      toast(lineDown(e) ? t("assistant.offlineRetry") : String((e as Error)?.message || t("assistant.couldntRevoke")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class={["shl", props.class ?? ""].join(" ")} data-scope={key()}>
      <div class="shl-h">
        <h4>{t("assistant.links.active")}</h4>
        <Show when={counts().open > 0}>
          <span class="shl-n num">{counts().open}</span>
        </Show>
        <Show when={listed().state === "ok" && !(listed() as { relay: boolean }).relay}>
          <span class="shl-off">{t("assistant.links.linkOff")}</span>
        </Show>
      </div>
      <Switch>
        <Match when={listed().state === "wait"}>
          <div class="shl-ph" aria-hidden="true">
            <i />
            <i />
          </div>
        </Match>
        <Match when={listed().state === "fail" && (listed() as { why: string })}>{(f) => <p class="shl-empty">{f().why}</p>}</Match>
        <Match when={open().length === 0}>
          <p class="shl-empty">{t("assistant.links.none")}</p>
        </Match>
        <Match when={true}>
          <ul class="shl-l">
            <For each={open()} keyed={(v) => v.id}>
              {(v) => (
                <li class="shl-r" data-card={v().id}>
                  <span class="shl-t">{v().title || t("assistant.card.name")}</span>
                  <span class="shl-c num">
                    <Show when={v().password}>
                      <span class="shl-k" role="img" aria-label={t("assistant.links.password")} title={t("assistant.links.password")}>
                        <Ic i="i-lock" class="ic xs" />
                      </span>
                    </Show>
                    <span>{expiryWord(v(), now())}</span>
                  </span>
                  <span class="shl-a">
                    {/* No link while pill.link is off (the head says so): never a Copy that copies nothing. */}
                    <Show when={v().url}>
                      <button type="button" class="iac-card-b" onClick={() => void copy(v())} aria-label={t("assistant.links.copyFor", { title: v().title })}>
                        <span>{t("assistant.w.copy")}</span>
                      </button>
                    </Show>
                    <button type="button" class="iac-card-b bad" onClick={() => setRevoking(v())} aria-label={t("assistant.links.revokeFor", { title: v().title })}>
                      <span>{t("assistant.revoke")}</span>
                    </button>
                  </span>
                </li>
              )}
            </For>
          </ul>
        </Match>
      </Switch>
      <Confirm
        open={!!revoking()}
        title={t("assistant.links.revokeAsk")}
        lead={t("assistant.links.revokeWhat", { card: revoking()?.title || t("assistant.links.theCard") })}
        ok={t("assistant.revoke")}
        danger
        busy={busy()}
        onOk={() => void revoke()}
        onCancel={() => setRevoking(null)}
      />
    </div>
  );
}
