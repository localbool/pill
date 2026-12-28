// The question before this computer lets go of the other device it is connected to (the desktop app alone): asked by every
// way out of a pairing that still holds, in Settings, over a first sync that cannot reach it, and where its sign-in could
// not be read. It goes by the shell's own facts, so it stands with no hub behind it too.

import { createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import "../i18n/catalogs/en/shell";
import { t } from "../i18n/t";
import { Confirm } from "../kit/Sheet";
import { status } from "../sync";
import { otherKnown, otherNow } from "./OtherName";
import { leaveOther } from "./leave";
import { leaveWords } from "./workspace";

export function DisconnectOther(props: { open: boolean; onClose: () => void }): JSX.Element {
  // Letting go waits a few seconds on a device that is away: said on the button, and nothing else is taken meanwhile.
  const [busy, setBusy] = createSignal(false);
  const other = () => (otherKnown() ? otherNow() : t("shell.device.other"));
  return (
    <Confirm
      open={props.open}
      title={t("shell.leave.title", { name: other() })}
      lead={leaveWords(other(), status()?.waiting ?? 0)}
      ok={t(busy() ? "shell.health.disconnecting" : "shell.leave.disconnect")}
      danger
      busy={busy()}
      onCancel={() => !busy() && props.onClose()}
      onOk={() => {
        if (busy()) return;
        setBusy(true);
        void leaveOther();
      }}
    />
  );
}
