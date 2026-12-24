// A typed secret's kind as a chip (VC-3): its mark and its word (`Card`, `Password`, `One-time code`, `API key`,
// `Custom`). A token, never a sentence. Drawn by a `secret` part and by Settings' list of what is kept.

import type { JSX } from "@solidjs/web";
import { KIND_NAMES } from "@pill/sync/vault";
import type { SecretKind } from "@pill/sync/vault";
import { Ic } from "../ui";

/** The kinds' marks. */
export const KIND_ICON: Readonly<Record<SecretKind, string>> = { card: "i-card", password: "i-key", totp: "i-clock", api_key: "i-code", generic: "i-lock", custom: "i-layers" };

/** A kind, as a chip. */
export function KindChip(props: { kind: SecretKind }): JSX.Element {
  return (
    <span class="u-chip vt-kind" data-kind={props.kind}>
      <Ic i={KIND_ICON[props.kind]} class="u-ic" />
      {KIND_NAMES[props.kind]}
    </span>
  );
}
