// Whether Home shows its first steps, decided on the first screen; the steps themselves (`GettingStartedCard.tsx`, with
// the setup guide's progress) are fetched only by a workspace that has none of it done.

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useListLoaded } from "../sync";
import { syncSettled, useSteady } from "../shell/hub";
import { later, nothing } from "../kit/later";

const GettingStartedCard = later(() => import("./GettingStartedCard"), "GettingStartedCard", nothing);

/**
 * Home's first steps while the workspace has no thread yet, flat on the ground as every UUX list (no panel); `compact`
 * is the phone's, under Home's list. Said only of a workspace known to have none, on the app's one first-sync guard
 * (`syncSettled`, held steady by `useSteady`), so a device newly paired to a full workspace never flashes it before
 * its rows come. A device holding a copy decides from it at once.
 */
export function GettingStarted(props: { compact?: boolean } = {}): JSX.Element {
  const anyThread = useListLoaded(() => ({ kind: "thread", limit: 1 }));
  const none = useSteady(() => syncSettled() && anyThread()?.length === 0);
  return (
    <Show when={none()}>
      <GettingStartedCard compact={props.compact} />
    </Show>
  );
}
