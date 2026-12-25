// The Shared Release & Preview Deliverable Shell (NI-P2): a published build kept as a deliverable
// (`application/vnd.pill.release+json`), one revision per build, drawn by one adapter in every placement. AppDrop's
// app builds, and NI-W1's web deploys (Vercel, Cloudflare, Netlify, Railway, Fly.io) on the same media type, adapter and
// shell (`kind: "web_deploy"`), with their Promote to Prod and Roll back.

export { releaseAdapter, RELEASE_MOST } from "./ReleaseAdapter";
export { AppBuildCard, ReleaseDeltaLedger } from "./AppBuildCard";
export { WebDeployCard, WebDeployDeltaLedger, webDeploySurfaceOf } from "./WebDeployCard";
export type { WebDeploySurface } from "./WebDeployCard";
export { faultOf, HUB_FAULTS, hubSupportsWebDeployActions, promoteWebDeploy, rollbackWebDeploy, raisedAskId, PROMOTE_ASK_COMMAND, ROLLBACK_COMMAND, WEB_DEPLOY_ACTIONS_FEATURE } from "./webDeployApi";
export * from "./releaseTypes";
export { isTailnetHost, tailscaleConnectedFrom, useTailscaleConnected } from "./tailscaleDetect";
export type { TailscaleFacts } from "./tailscaleDetect";
