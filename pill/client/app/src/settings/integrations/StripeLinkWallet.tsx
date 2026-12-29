// Stripe Link, first class (waves/active #21325): the wallet on the integration's page and on a Link account's own
// page, and the sign-in's two scope switches. Every word and rule is in `stripeLink.ts`; this file draws them.
//
// - The wallet: one flat ledger for each Link account (Direction C: no cards, hairlines between rows), its scope and
//   state as chips, and each payment method as a row: what it is, `•••• 4242`, its expiry (a bank account's type, the
//   balance), its nickname and `Default method` (a card's, a bank account's alike: the copy floor has no bare
//   Default). Rename and Set default act at once
//   through the owner's `integration.wallet_update`, never through an agent's tool. Read by the owner's
//   `integration.wallet_list`, answered from each account's own machine: a machine away, a sign-in gone and a read that
//   failed are each said as a chip, with the one action that fixes it.
// - No card routing: Settings gives access alone (ask_01MAEVZ66A72XBWT3GDZJCTFD4). Which account and card a project
//   pays with belongs in its wiki and rules; the agent names them on each call.
// - No status dots, no mid-dots, no sentences for a state: chips, key-value rows and counts.

import { For, Show, createMemo, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { isImeComposing } from "../../kit/ime";
import { Btn, Chip, Spin, Toggle, toast } from "../../kit";
import { Ic, str } from "../../ui";
import { LSection } from "../DetailParts";
import { plainWords } from "../../shell/refusals";
import { walletList, walletUpdate } from "./api";
import { openSetup } from "./launch";
import { openOut } from "./SetupFields";
import {
  LINK_ID,
  LINK_WALLET_URL,
  canTurnOff,
  flipScope,
  mask,
  methodCounts,
  methodDetail,
  methodLabel,
  methodName,
  nicknameCheck,
  scopeChips,
  scopesOf,
  sortMethods,
  walletFix,
  walletStatusWord,
} from "./stripeLink";
import type { PaymentMethod, WalletProfile } from "./stripeLink";
import type { ConnectionRow, ProfileRow } from "./types";
import "../../design/stripe-link.css";
import "../../i18n/catalogs/en/settingsInline";
import { t } from "../../i18n/t";

let seq = 0;

// ------------------------------------------------------------------ scope, on the sign-in sheet

/** Agentic payments and Financial insights: Link's three ways in as two switches, never both off. */
export function LinkScopes(props: { value: string; fixed?: boolean; onPick: (way: string) => void }): JSX.Element {
  const kid = `slink-scope-${++seq}`;
  const on = () => scopesOf(props.value);
  const flip = (which: "payments" | "insights", to: boolean) => {
    const next = flipScope(props.value, which, to);
    if (next !== props.value) props.onPick(next);
  };
  return (
    <div class="um-int-f" data-k="provider">
      <span class="um-int-k" id={kid}>
        {t("settingsInline.vaultAuthor.scope")}
      </span>
      <Show
        when={!props.fixed}
        fallback={
          <p class="um-int-v slink-chips">
            <For each={scopeChips(props.value)}>{(c) => <Chip>{c}</Chip>}</For>
          </p>
        }
      >
        <div class="slink-scopes" role="group" aria-labelledby={kid}>
          <Toggle label={t("settingsInline.stripeLinkWallet.agenticPayments")} hint={t("settingsInline.stripeLinkWallet.oneTimeCardsMachinePayments")} checked={on().payments} disabled={on().payments && !canTurnOff(props.value, "payments")} onChange={(v) => flip("payments", v)} />
          <Toggle label={t("settingsInline.stripeLinkWallet.financialInsights")} hint={t("settingsInline.stripeLinkWallet.balancesTransactionsSpending")} checked={on().insights} disabled={on().insights && !canTurnOff(props.value, "insights")} onChange={(v) => flip("insights", v)} />
        </div>
      </Show>
    </div>
  );
}

// ------------------------------------------------------------------ the wallet, read

/** The wallet as the hub last answered it, read once the page is drawn and again on Refresh. */
function useWallet(profile?: () => string | undefined) {
  const [list, setList] = createSignal<WalletProfile[] | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [why, setWhy] = createSignal("");
  let n = 0;
  const load = async () => {
    await null;
    const mine = ++n;
    setLoading(true);
    try {
      const a = await walletList(profile?.());
      if (mine !== n) return;
      if (a.ok) {
        setList(() => a.output);
        setWhy("");
      } else setWhy(plainWords(a.reason, t("settingsInline.stripeLinkWallet.walletNotRead")) || t("settingsInline.stripeLinkWallet.walletNotRead"));
    } finally {
      if (mine === n) setLoading(false);
    }
  };
  /** A method the hub answered for after a write, put in place (made default: the others are not any more). */
  const patch = (profileId: string, m: PaymentMethod) =>
    setList((l) =>
      l
        ? l.map((p) =>
            p.profile_id !== profileId ? p : { ...p, payment_methods: p.payment_methods.map((x) => (x.id === m.id ? m : m.is_default ? { ...x, is_default: false } : x)) },
          )
        : l,
    );
  onSettled(() => void load());
  return { list, loading, why, load, patch };
}

/** Counts as tokens: `2 cards`, `1 bank account`. */
function Counts(props: { methods: readonly PaymentMethod[] }): JSX.Element {
  return (
    <span class="slink-chips slink-counts">
      <For each={methodCounts(props.methods)} fallback={<span class="num">0</span>}>
        {(c) => <span class="slink-count num">{c}</span>}
      </For>
    </span>
  );
}

// ------------------------------------------------------------------ the wallet, drawn

/**
 * The integration's page: every Link account's wallet, and the way to add another and to read them again.
 * `profiles`: the integration's profiles (their order, and the names the hub has not answered for yet).
 */
export function StripeLinkWallet(props: { k: ConnectionRow; profiles: readonly ProfileRow[] }): JSX.Element {
  const w = useWallet();
  return (
    <LSection find="Wallet" name={t("settingsInline.stripeLinkWallet.wallet")} id="int-wallet" class="slink" note={w.list()?.length ? <Counts methods={w.list()!.flatMap((p) => p.payment_methods)} /> : undefined}>
      <div class="slink-bar">
        <Btn icon="i-plus" onClick={() => openSetup({ integration: LINK_ID })}>
          {t("settingsInline.stripeLinkWallet.addAnotherLinkAccount")}
        </Btn>
        <Btn icon="i-loop" aria-busy={w.loading() ? "true" : undefined} disabled={w.loading()} onClick={() => void w.load()}>
          {w.loading() && w.list() ? t("settingsInline.stripeLinkWallet.refreshing") : t("settingsInline.stripeLinkWallet.refreshWallet")}
        </Btn>
      </div>
      <WalletBody w={{ why: () => w.why(), load: w.load, patch: w.patch, list: () => w.list() }} />
    </LSection>
  );
}

/** A Link account's own page: its wallet alone. */
export function StripeLinkProfileWallet(props: { k: ConnectionRow | undefined; p: ProfileRow }): JSX.Element {
  const w = useWallet(() => props.p.id);
  const mine = () => (w.list() ?? []).filter((x) => x.profile_id === props.p.id);
  return (
    <LSection
      find="Wallet" name={t("settingsInline.stripeLinkWallet.wallet")}
      id="int-wallet"
      class="slink"
      action={{ label: w.loading() && w.list() ? t("settingsInline.stripeLinkWallet.refreshing") : t("settingsInline.stripeLinkWallet.refreshWallet"), onPress: () => void w.load(), disabled: w.loading() }}
    >
      <WalletBody w={{ why: () => w.why(), load: w.load, patch: w.patch, list: () => (w.list() ? mine() : null) }} single />
    </LSection>
  );
}

/** What a wallet's body reads: plain accessors, so a page may narrow the list to one account. */
interface WalletView {
  list: () => WalletProfile[] | null;
  why: () => string;
  load: () => Promise<void>;
  patch: (profileId: string, m: PaymentMethod) => void;
}

function WalletBody(props: { w: WalletView; single?: boolean }): JSX.Element {
  return (
    <Show
      when={props.w.list()}
      fallback={
        <Show
          when={props.w.why()}
          fallback={
            <p class="slink-state" role="status">
              <Spin label={t("settingsInline.stripeLinkWallet.readingWallet")} />
              <span>{t("settingsInline.setupKinds.reading")}</span>
            </p>
          }
        >
          <div class="slink-state">
            <Chip class="slink-fault">{t("settingsInline.skills.notRead")}</Chip>
            <span class="slink-why">{props.w.why()}</span>
            <Btn onClick={() => void props.w.load()}>{t("settingsInline.settings.tryAgain")}</Btn>
          </div>
        </Show>
      }
    >
      {(list) => (
        <Show
          when={list().length}
          fallback={
            <div class="slink-state">
              <Chip>{t("settingsInline.stripeLinkWallet.noLinkAccount")}</Chip>
            </div>
          }
        >
          <div class="slink-accts">
            <For each={list()} keyed={(p) => p.profile_id}>
              {(p) => <Account p={p()} single={!!props.single} onSaved={(m) => props.w.patch(p().profile_id, m)} />}
            </For>
          </div>
        </Show>
      )}
    </Show>
  );
}

/** One Link account: its name, scope and state as chips, Open Link Wallet, then its payment methods. */
function Account(props: { p: WalletProfile; single: boolean; onSaved: (m: PaymentMethod) => void }): JSX.Element {
  const hid = `slink-a-${++seq}`;
  const st = () => walletStatusWord(props.p);
  const methods = createMemo(() => sortMethods(props.p.payment_methods));
  return (
    <section class="slink-acct" aria-labelledby={hid} data-profile={props.p.profile_id}>
      <div class="slink-acct-h">
        <div class="slink-acct-t">
          <Show when={!props.single}>
            <h3 id={hid}>{props.p.name}</h3>
          </Show>
          <Show when={props.single}>
            <h3 id={hid} class="sr">
              {props.p.name}
            </h3>
          </Show>
          <span class="slink-chips">
            <For each={scopeChips(props.p.provider)}>{(c) => <Chip>{c}</Chip>}</For>
            <Chip class={st().fault ? "slink-fault" : undefined}>{st().word}</Chip>
          </span>
        </div>
        <div class="slink-acct-e">
          <Show when={walletFix(props.p)}>
            {(fix) => (
              <Btn kind="pri" onClick={() => openSetup({ integration: LINK_ID, again: props.p.profile_id })}>
                {fix()}
              </Btn>
            )}
          </Show>
          <Btn icon="i-open" onClick={() => void openOut(props.p.wallet_url || LINK_WALLET_URL)}>
            {t("settingsInline.stripeLinkWallet.openLinkWallet")}
          </Btn>
        </div>
      </div>
      <dl class="slink-kv">
        <Show when={props.p.account_label}>
          <div>
            <dt>{t("settingsInline.harnesses.account")}</dt>
            <dd>{props.p.account_label}</dd>
          </div>
        </Show>
        <Show when={props.p.status === "ok"}>
          <div>
            <dt>{t("settingsInline.stripeLinkWallet.methods")}</dt>
            <dd>
              <Counts methods={props.p.payment_methods} />
            </dd>
          </div>
        </Show>
        <Show when={props.p.status !== "ok" && props.p.error}>
          <div>
            <dt>{t("settingsInline.updates.reason")}</dt>
            <dd>{plainWords(props.p.error, st().word)}</dd>
          </div>
        </Show>
      </dl>
      <Show when={props.p.status === "ok"}>
        <Show when={methods().length} fallback={<p class="slink-state"><Chip>{t("settingsInline.stripeLinkWallet.noPaymentMethods")}</Chip></p>}>
          <ul class="slink-pm" aria-label={t("settingsInline.stripeLinkWallet.paymentMethods", { name: props.p.name })}>
            <For each={methods()} keyed={(m) => m.id}>
              {(m) => <Method p={props.p} m={m()} onSaved={props.onSaved} />}
            </For>
          </ul>
        </Show>
      </Show>
    </section>
  );
}

/** One payment method: what it is, its masked number, its detail, its nickname, Rename and Set default. */
function Method(props: { p: WalletProfile; m: PaymentMethod; onSaved: (m: PaymentMethod) => void }): JSX.Element {
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal("");
  const [busy, setBusy] = createSignal<"" | "name" | "default">("");
  const [why, setWhy] = createSignal("");
  const fid = `slink-n-${++seq}`;
  let input: HTMLInputElement | undefined;
  const begin = () => {
    setDraft(props.m.nickname ?? "");
    setWhy("");
    setEditing(true);
    queueMicrotask(() => input?.focus());
  };
  const cancel = () => {
    setEditing(false);
    setWhy("");
  };
  const write = async (which: "name" | "default") => {
    if (busy()) return;
    let nickname: string | undefined;
    if (which === "name") {
      const c = nicknameCheck(draft());
      if (!c.ok) return void setWhy(c.why);
      if (c.value === (props.m.nickname ?? "")) return cancel();
      nickname = c.value;
    }
    setBusy(which);
    setWhy("");
    const a = await walletUpdate({ profile: props.p.profile_id, method: props.m.id, ...(which === "name" ? { nickname } : { is_default: true }) });
    setBusy("");
    if (!a.ok) return void setWhy(plainWords(a.reason, t("settingsInline.settings.notSaved")) || t("settingsInline.settings.notSaved"));
    props.onSaved(a.output ?? { ...props.m, ...(which === "name" ? { nickname: nickname || undefined } : { is_default: true }) });
    if (which === "name") setEditing(false);
    toast(which === "name" ? t("settingsInline.stripeLinkWallet.nicknameSaved") : t("settingsInline.stripeLinkWallet.defaultSet"));
  };
  const settable = () => !props.m.is_default && props.m.kind !== "link_balance";
  return (
    <li class="slink-pm-r" data-kind={props.m.kind} data-method={props.m.id}>
      <span class="slink-pm-n">
        <Ic i={props.m.kind === "card" ? "i-card" : props.m.kind === "bank_account" ? "i-case" : "i-bag"} class="ic s" />
        <span class="slink-pm-name">{methodName(props.m)}</span>
        <Show when={props.m.is_default}>
          <Chip class="slink-default">{t("settingsInline.stripeLinkWallet.defaultMethod")}</Chip>
        </Show>
      </span>
      <span class="slink-pm-mask num">{mask(props.m.last4)}</span>
      <span class="slink-pm-d num">{methodDetail(props.m)}</span>
      <span class="slink-pm-nick">
        <Show
          when={editing()}
          fallback={
            <Show when={props.m.nickname} fallback={<span class="slink-none">{t("settingsInline.stripeLinkWallet.noNickname")}</span>}>
              {props.m.nickname}
            </Show>
          }
        >
          <label class="sr" for={fid}>
            {t("settingsInline.stripeLinkWallet.nickname", { methodLabel: methodLabel(props.m) })}
          </label>
          <input
            id={fid}
            ref={(el) => (input = el)}
            class="u-input slink-nick-in"
            value={draft()}
            maxlength={80}
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            aria-invalid={why() ? "true" : undefined}
            onInput={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                void write("name");
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                cancel();
              }
            }}
          />
        </Show>
      </span>
      <span class="slink-pm-acts">
        <Show
          when={editing()}
          fallback={
            <>
              <Btn aria-label={t("settingsInline.stripeLinkWallet.rename", { methodLabel: methodLabel(props.m) })} disabled={!!busy()} onClick={begin}>
                {t("settingsInline.stripeLinkWallet.rename2")}
              </Btn>
              <Show when={settable()}>
                <Btn aria-label={t("settingsInline.stripeLinkWallet.setDefault", { methodLabel: methodLabel(props.m) })} aria-busy={busy() === "default" ? "true" : undefined} disabled={!!busy()} onClick={() => void write("default")}>
                  {busy() === "default" ? t("settingsInline.form.setting") : t("settingsInline.stripeLinkWallet.setDefault2")}
                </Btn>
              </Show>
            </>
          }
        >
          <Btn kind="pri" aria-busy={busy() === "name" ? "true" : undefined} disabled={busy() === "name"} onClick={() => void write("name")}>
            {busy() === "name" ? t("settingsInline.sandboxes.saving") : t("settingsInline.settings.save")}
          </Btn>
          <Btn disabled={busy() === "name"} onClick={cancel}>
            {t("settingsInline.form.cancel")}
          </Btn>
        </Show>
      </span>
      <Show when={why()}>
        <p class="slink-pm-why" role="alert">
          {why()}
        </p>
      </Show>
    </li>
  );
}
