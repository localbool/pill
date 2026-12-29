// A synced login changed both here and in its password manager (VS-3; wiki `security/vault-password-manager-sync`
// 2.3): the two versions side by side, as metadata alone (name, username, websites), never a value.
// Each version ends in the press that keeps it (`vault.conflict_resolve`), so what is chosen is what is read: the
// manager's, or Pill's pushed over it. Opened from a source's page, a login's page, or the Conflicts filter.
//
// - The two stand side by side on the same rows (one over the other on a phone); what differs is said in the text's own
//   colour, what is the same in the second.
// - The hub sends the manager's version only where it has it (`meta.upstream`): with none, the card says where to look,
//   never a guess, and never a time (what it keeps is when the version last in sync changed, not this one).
// - Where every fact shown is the same on both sides, the sheet says what it cannot show: the password, the code or the
//   notes differ. Two versions reading alike, unexplained, would be a coin toss.
// - A website is its host, read from each version's addresses (`urls`), never Pill's `domains`: the hub keeps those
//   registrable (`google.com` of `accounts.google.com`), which no manager's own address matches. Whole addresses are what is
//   compared, and what is shown where the hosts alone would read the same.
// - Gone from its source, keeping that version is removing the login: the press says so.
// - Pushed only where the manager takes it (`conflictPushes`); where it does not, the card says why in its place.

import { Show, createMemo, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import { PROVIDER_INFO, conflictPushes, remakes, entryAddresses, entryHosts, entryTitle, lastSyncWords, sourceWritesBack } from "@pill/sync";
import type { VaultEntry } from "@pill/sync";
import { Ic, str } from "../ui";
import { Sheet } from "../kit/Sheet";
import { Btn } from "../kit/Button";
import { plainWords } from "../shell/refusals";
import { useModel } from "../model";
import { noLine, lineUp, refreshVault, useNow, vaultSourcesOf } from "./vaultParts";
import { vaultSend } from "./vaultLock";
import { EntryMark, ManagerMark } from "./vaultMarks";
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";
import { syncSaid } from "./syncSaid";
import { nameComma } from "./commas";

/** One version's metadata as the sheet compares it; `known`: the hub told what it says, not its time alone. */
interface Side {
  label: string;
  username: string;
  sites: string[];
  /** Its addresses whole, as the two are compared. */
  addresses: string[];
  gone: boolean;
  known: boolean;
}

/** A version's websites, from its own addresses alone. */
const sitesOf = (meta: Record<string, unknown>): Pick<Side, "sites" | "addresses"> => {
  const e: VaultEntry = { name: "", kind: "password", meta: { urls: Array.isArray(meta.urls) ? (meta.urls as string[]) : [], ...(typeof meta.url === "string" ? { url: meta.url } : {}) } };
  return { sites: entryHosts(e), addresses: entryAddresses(e) };
};

/**
 * The manager's version: its own metadata when the hub sent it (`meta.upstream`), else only that it is there, or gone.
 * Never a time: the one the hub keeps (`external_updated_at`) is of the version last in sync, not of this one.
 */
function upstreamOf(e: VaultEntry): Side {
  const meta = (e.meta ?? {}) as Record<string, unknown>;
  const up = meta.upstream && typeof meta.upstream === "object" ? (meta.upstream as Record<string, unknown>) : null;
  const gone = e.upstream_deleted === true;
  return {
    label: up ? str(up.label) : "",
    username: up ? str(up.username) : "",
    ...sitesOf(up ?? {}),
    gone,
    known: !!up && !gone,
  };
}

const same = (a: readonly string[], b: readonly string[]) => a.join("\n") === b.join("\n");
/** Whether both versions are known and every fact the sheet shows of them reads the same: what differs is a sealed one. */
const readAlike = (a: Side, b: Side): boolean => a.known && b.known && a.label === b.label && a.username === b.username && same(a.addresses, b.addresses);

/** One version: whose it is, what it says (what the other says otherwise, stronger), its press. */
function SideCard(props: { title: string; lead: JSX.Element; side: Side; other: Side; empty?: string; children: JSX.Element }): JSX.Element {
  const both = () => props.side.known && props.other.known;
  const sameUser = () => props.side.username === props.other.username;
  const sameSites = () => same(props.side.addresses, props.other.addresses);
  // Two that differ only past the host (a path, a port) are told apart by the whole address.
  const sites = () => (both() && !sameSites() && same([...props.side.sites].sort(), [...props.other.sites].sort()) ? props.side.addresses : props.side.sites).join(nameComma());
  return (
    <section class="vt-cf-side" aria-label={props.title}>
      <h3 class="vt-cf-h">
        {props.lead}
        <span class="vt-cf-t">{props.title}</span>
      </h3>
      <Show
        when={props.side.known}
        fallback={
          <div class="vt-cf-none">
            <Show when={props.side.gone}>
              <p class="fault">{t("settings.vaultConflictSheet.noLongerSource")}</p>
            </Show>
            <p>{props.empty}</p>
          </div>
        }
      >
        <dl class="vt-cf-kv">
          <Show when={both() && props.side.label !== props.other.label}>
            <div data-diff="">
              <dt>{t("settingsInline.devices.name")}</dt>
              <dd>{props.side.label || t("settingsInline.projectPage.none")}</dd>
            </div>
          </Show>
          <div data-diff={both() && !sameUser() ? "" : undefined} data-same={both() && sameUser() ? "" : undefined}>
            <dt>{t("settings.vaultEntry.username")}</dt>
            <dd>{props.side.username || t("settingsInline.projectPage.none")}</dd>
          </div>
          <div data-diff={both() && !sameSites() ? "" : undefined} data-same={both() && sameSites() ? "" : undefined}>
            <dt>{t("settings.vaultEntry.websites")}</dt>
            <dd>{sites() || t("settingsInline.projectPage.none")}</dd>
          </div>
        </dl>
      </Show>
      <div class="vt-cf-act">{props.children}</div>
    </section>
  );
}

/** The conflict sheet for one synced login (`entry`), open while it is given. */
export function VaultConflictSheet(props: { entry: VaultEntry | null; onClose: () => void }): JSX.Element {
  const [busy, setBusy] = createSignal<"" | "keep_upstream" | "push_local">("");
  const [why, setWhy] = createSignal("");
  const m = useModel();
  const now = useNow();
  const source = () => (props.entry?.source_id ? (vaultSourcesOf(m.workspace()).find((x) => x.id === props.entry!.source_id) ?? null) : null);
  const canPush = () => !!props.entry && conflictPushes(source(), props.entry);
  const manager = () => (props.entry?.provider ? PROVIDER_INFO[props.entry.provider].name : t("settings.vaultList.passwordManager"));
  const local = createMemo((): Side | null => {
    const e = props.entry;
    if (!e) return null;
    const meta = (e.meta ?? {}) as Record<string, unknown>;
    return { label: e.label ?? "", username: str(meta.username), ...sitesOf(meta), gone: false, known: true };
  });
  const upstream = createMemo(() => (props.entry ? upstreamOf(props.entry) : null));
  // Which opening an answer belongs to: the sheet closes at any time, and a late one changes nothing in the next.
  let session = 0;
  const close = () => {
    session++;
    setBusy("");
    setWhy("");
    props.onClose();
  };
  const resolve = async (resolution: "keep_upstream" | "push_local") => {
    const e = props.entry;
    if (!e || busy()) return;
    if (!lineUp()) return void setWhy(noLine());
    const mine = session;
    setBusy(resolution);
    setWhy("");
    let no = t("settings.vaultConflictSheet.notResolved");
    try {
      const a = await vaultSend("vault.conflict_resolve", { name: e.name, resolution }).answer;
      if (a.ok) {
        void refreshVault(true);
        if (mine === session) close();
        return;
      }
      no = plainWords(str((a as { reason?: unknown }).reason), no) || no;
    } catch {
      /* said below */
    }
    if (mine !== session) return;
    setBusy("");
    setWhy(no);
  };
  return (
    <Sheet open={!!props.entry} title={t("settings.vaultConflictSheet.resolveConflict")} onClose={close} wide class="vt-cf">
      <Show when={props.entry}>
        {(e) => (
          <div class="vt-cf-b" data-conflict={e().name}>
            <p class="vt-whose">
              <EntryMark entry={e()} size={36} />
              <span class="vt-whose-n">{entryTitle(e())}</span>
              <Show when={e().synced_at}>
                <span class="vt-whose-s num">{t("settings.vaultConflictSheet.lastSync", { lastSyncWords: syncSaid(lastSyncWords(e().synced_at, now())).toLowerCase() })}</span>
              </Show>
            </p>
            <Show when={readAlike(local()!, upstream()!)}>
              <p class="vt-cf-alike">{t("settings.vaultConflictSheet.passwordCodeNotesDiffer")}</p>
            </Show>
            <div class="vt-cf-grid">
              <SideCard
                title={t("settings.vaultConflictSheet.pillVault")}
                lead={
                  <span class="um-int-ic vt-mk" data-size="28" aria-hidden="true">
                    <Ic i="i-lock" class="u-ic" />
                  </span>
                }
                side={local()!}
                other={upstream()!}
              >
                <Show when={canPush()} fallback={<span class="vt-cf-no">{!sourceWritesBack(source()) ? t("settings.vaultSources.pullOnly") : upstream()!.gone && source() && !remakes(source()!, e()) ? t("settings.vaultConflictSheet.cantTakeCodeKey", { manager: manager() }) : t("settings.vaultConflictSheet.editsStay", { manager: manager() })}</span>}>
                  <Btn wide aria-busy={busy() === "push_local" ? "true" : undefined} aria-disabled={busy() ? "true" : undefined} onClick={() => void resolve("push_local")}>
                    {busy() === "push_local" ? t("settings.vaultConflictSheet.pushing") : t("settings.vaultConflictSheet.pushPillVersion")}
                  </Btn>
                </Show>
              </SideCard>
              <SideCard
                title={manager()}
                lead={<Show when={e().provider}>{(p) => <ManagerMark provider={p()} size={28} />}</Show>}
                side={upstream()!}
                other={local()!}
                empty={upstream()!.gone ? t("settings.vaultConflictSheet.deletedThereOutsideWhatSource") : t("settings.vaultConflictSheet.openSeeVersion", { manager: manager() })}
              >
                <Btn wide kind={upstream()!.gone ? "danger" : canPush() ? "" : "pri"} aria-busy={busy() === "keep_upstream" ? "true" : undefined} aria-disabled={busy() ? "true" : undefined} onClick={() => void resolve("keep_upstream")}>
                  {busy() === "keep_upstream" ? t("settings.vaultConflictSheet.keeping") : upstream()!.gone ? t("settings.vaultConflictSheet.removePill") : t("settings.vaultConflictSheet.keepVersion", { manager: manager() })}
                </Btn>
              </SideCard>
            </div>
            <p class="u-note fault" role="alert" hidden={!why()}>
              <Ic i="i-fault" class="u-ic" />
              <span>{why()}</span>
            </p>
          </div>
        )}
      </Show>
    </Sheet>
  );
}
