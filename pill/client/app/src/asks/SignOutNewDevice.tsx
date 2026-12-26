// "Sign out" on the hub's notice of a new device, behind the confirm Settings > Devices asks.

import { Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { send, status, useRow } from "../sync";
import { selfDevice } from "../shell/leave";
import { plainWords } from "../shell/refusals";
import { Confirm } from "../kit/Sheet";
import { toast } from "../kit/Toast";
import { str } from "../ui";
import { newDeviceOf } from "./newDevice";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";

export function SignOutNewDevice(props: { notice: Row | null | undefined; class: string; onDone: () => void }): JSX.Element {
  const device = useRow("device", () => newDeviceOf(props.notice));
  // Only the member who paired it can sign it out.
  const offered = () => {
    const d = device();
    return !!d && d.revoked !== true && str(d.id) !== selfDevice() && str(d.member) === str(status()?.member);
  };
  const [asking, setAsking] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [why, setWhy] = createSignal("");
  const signOut = async () => {
    const id = str(device()?.id);
    const name = str(device()?.name);
    const notice = str(props.notice?.id);
    setBusy(true);
    const failed = await send("device.revoke", { device: id }).answer.then(
      (a) => (a.ok ? "" : plainWords(a.reason, t("inbox.notice.notSignedOut"))),
      () => t("inbox.notice.notSignedOut"),
    );
    setBusy(false);
    setWhy(failed);
    if (failed) return;
    setAsking(false);
    toast(t("inbox.notice.signedOut", { name }));
    send("notice.dismiss", { notice }).answer.catch(() => {});
    props.onDone();
  };
  return (
    <Show when={offered()}>
      <button type="button" class={props.class} onClick={() => (setWhy(""), setAsking(true))}>
        {t("inbox.notice.signOutDevice")}
      </button>
      <Confirm
        open={asking()}
        title={t("inbox.notice.signOutName", { name: str(device()?.name) })}
        lead={t("inbox.notice.signOutLead")}
        ok={t("inbox.notice.signOut")}
        danger
        busy={busy()}
        why={why()}
        onCancel={() => setAsking(false)}
        onOk={() => void signOut()}
      />
    </Show>
  );
}
