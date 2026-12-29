// An entry of the vault named in words (a message, a table's cell), as a chip in place: what it is called and its kind's
// mark, never anything it holds; a press opens its page.

import type { JSX } from "@solidjs/web";
import { asJump, go, settingsAt } from "../route";
import { Ic } from "../ui";
import { KIND_ICON, useVaultKind } from "../settings/vaultParts";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";

export function VaultChip(props: { name: string; label: string }): JSX.Element {
  const kind = useVaultKind(() => props.name);
  return (
    <button
      type="button"
      class="ech"
      data-vault={props.name}
      title={props.name === props.label ? undefined : props.name}
      aria-label={t("thread.attach.vaultItem", { name: props.label })}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        asJump(() => go(settingsAt("vault", props.name)));
      }}
    >
      <Ic i={KIND_ICON[kind() ?? "generic"]} class="ic s" />
      <span class="echt">{props.label}</span>
    </button>
  );
}
