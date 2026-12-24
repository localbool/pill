// The media renders lab drawn to HTML on the server, for test/media-render.test.mjs: the real cards and the surface's
// working-asset banner and strip, with the hub and the router stood in by test/media-render-lab.mjs.

import { renderToString } from "@solidjs/web";
import { MediaRenderCard } from "../../../src/thread/MediaRenderCard";
import { WorkingAssetBanner, WorkingAssetsStrip } from "../../../src/deliverables/WorkingAssets";
import type { MediaRenderJob } from "../../../src/thread/mediaRender";
import type { DeliverableRecord } from "../../../src/deliverables/types";

/** One render's card, as the thread draws it. */
export const card = (job: MediaRenderJob, revisions = 1) => renderToString(() => <MediaRenderCard job={job} open={() => undefined} revisionsOf={() => revisions} onChanged={() => undefined} />);

/** A working asset's banner on the surface: what it is and its parent; the agent promotes it, never a button. */
export const banner = (o: { parentName: string }) => renderToString(() => <WorkingAssetBanner parentName={o.parentName} hasParent onOpenParent={() => undefined} />);

/** A Deliverable's working-assets strip, opened. */
export const strip = (assets: DeliverableRecord[]) => renderToString(() => <WorkingAssetsStrip assets={assets} open onPreview={() => undefined} />);
