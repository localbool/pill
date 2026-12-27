// Whether Home shows its first steps, decided on the first screen; the steps themselves (`GettingStartedCard.tsx`, with
// the setup guide's progress) are fetched only by a workspace that has none of it done.

import { Show, createEffect, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useListLoaded } from "../sync";
import { syncSettled, useSteady } from "../shell/hub";
import { later, nothing } from "../kit/later";

const GettingStartedCard = later(() => import("./GettingStartedCard"), "GettingStartedCard", nothing);

/** The Home whose first steps stand as they will: all drawn, or known not to come. What is drawn under them waits for it. */
const [stands, setStands] = createSignal<object | null>(null, { ownedWrite: true });
export const firstStepsStand = (): boolean => stands() !== null;

/**
 * Home's first steps while the workspace has no thread yet, flat on the ground as every UUX list (no panel); `compact`
 * is the phone's, under Home's list. Said only of a workspace known to have none, on the app's one first-sync guard
 * (`syncSettled`, held steady by `useSteady`), so a device newly paired to a full workspace never flashes it before
 * its rows come. A device holding a copy decides from it at once.
 */
export function GettingStarted(props: { compact?: boolean } = {}): JSX.Element {
  const anyThread = useListLoaded(() => ({ kind: "thread", limit: 1 }));
  const none = useSteady(() => syncSettled() && anyThread()?.length === 0);
  const [whole, setWhole] = createSignal(false, { ownedWrite: true });
  const here = {};
  // Another Home may have come already (a window made a phone's width): its word is its own.
  const leave = () => setStands((was) => (was === here ? null : was));
  createEffect(
    () => (none() && whole()) || !!anyThread()?.length,
    (now) => void (now ? setStands(here) : leave()),
  );
  onCleanup(leave);
  // Steps that could not be fetched are not waited for.
  createEffect(none, (now) => void (now && GettingStartedCard.preload().catch(() => setWhole(true))));
  return (
    <Show when={none()}>
      <GettingStartedCard compact={props.compact} onWhole={() => setWhole(true)} />
    </Show>
  );
}
