// The deliverables the hub keeps as its own snapshots of something outside Pill, one revision per snapshot: a release
// (NI-P2, a published build) and a pull request (NI-W2, a forge's pull request or merge request). Their source says a
// provider, but neither is a provider's document: no cloud copy to sync, no provider's bar or live frame, no raw
// Download, Upload revised file or drag out of a file. Their cards' own links (Install, Open on GitHub) are their ways
// out. Pure.

import { isReleaseDeliverable } from "./release/releaseTypes";
import { isPullRequestDeliverable } from "./pullRequest/prTypes";

/** Whether a deliverable (or a pin of one) is one of the hub's own snapshots: a release or a pull request. */
export function isHubSnapshotDeliverable(d: { media_type?: string | null } | null | undefined): boolean {
  return isReleaseDeliverable(d) || isPullRequestDeliverable(d);
}
