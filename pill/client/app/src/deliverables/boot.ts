// The app registers every deliverable adapter once, at startup (DL-2C): the Office adapter registers itself with the
// registry; DL-2B2's ten others are added here, so a deliverable of any kind finds its adapter in every placement. The
// release adapter (NI-P2, a published build) and the pull request adapter (NI-W2, a forge's pull request) go last:
// newest first, each is asked before the code adapter, which would otherwise take its `+json` as text.

import { BUILTIN_MEDIA_ADAPTERS } from "./adapters";
import { releaseAdapter } from "./release/ReleaseAdapter";
import { pullRequestAdapter } from "./pullRequest/PullRequestAdapter";
import { registerDeliverableAdapters } from "./registry";
import { archiveAdapter } from "./archive/archiveAdapter";

let done = false;

/** Registers the built-in adapters; a second call does nothing. */
export function bootDeliverables(): void {
  if (done) return;
  done = true;
  registerDeliverableAdapters(...BUILTIN_MEDIA_ADAPTERS);
  registerDeliverableAdapters(releaseAdapter);
  registerDeliverableAdapters(pullRequestAdapter);
  registerDeliverableAdapters(archiveAdapter);
}
