// Whether the hub on the line takes a pull request card's commands (NI-W2: `integration.pr_refresh`,
// `integration.pr_action`): its welcome said `integration_pr_card`. An app may be ahead of its hub (a phone's update, a
// hub not updated yet): there the card is read-only (its link to the forge still opens) and an ask that pins it is
// answered by its own buttons, so neither command is ever sent to a hub that knows neither.
//
// The card itself is a part of the app (`feat:git_forges_pr_card`, `src/features.ts`): on a hub that does not say it, a
// pull request deliverable is a plain file, with no card, no action and no word of its own. Until the hub's first
// welcome neither is known, and the card's place waits.

import { INTEGRATION_PR_CARD } from "@pill/sync";
import { hasFeatureIn } from "../../features";
import { status } from "../../sync";

/** What of the line's status this reads: the features its hub's welcome said. */
type Line = { features?: readonly string[] } | null | undefined;

/** Whether the hub has said what it takes: false until its welcome (a hub from before features says none, once welcomed). */
export function hubFeaturesSaidIn(line: Line): boolean {
  return Array.isArray(line?.features);
}

/** Whether the hub takes the pull request commands and offers the card: never before its welcome, nor where it said not both. */
export function hubSupportsPrCardActionsIn(line: Line): boolean {
  return (line?.features ?? []).includes(INTEGRATION_PR_CARD) && hasFeatureIn(line, "git_forges_pr_card");
}

/** Whether the hub has said what it offers, and this card is not of it: a pull request deliverable is then a plain file. */
export function prCardHiddenIn(line: Line): boolean {
  return hubFeaturesSaidIn(line) && !hasFeatureIn(line, "git_forges_pr_card");
}

/** `hubFeaturesSaidIn` for the line now. Reactive. */
export const hubFeaturesSaid = (): boolean => hubFeaturesSaidIn(status());

/** `hubSupportsPrCardActionsIn` for the line now. Reactive. */
export const hubSupportsPrCardActions = (): boolean => hubSupportsPrCardActionsIn(status());

/** `prCardHiddenIn` for the line now. Reactive. */
export const prCardHidden = (): boolean => prCardHiddenIn(status());
