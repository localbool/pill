// The Shared Release & Preview Deliverable Shell (NI-P2): a published build kept as a deliverable
// (`application/vnd.pill.release+json`), one revision per build, drawn by one adapter in every placement. AppDrop's
// app builds now; NI-W1's web deploys reuse the same media type, adapter and shell (`kind: "web_deploy"`).

export { releaseAdapter, RELEASE_MOST } from "./ReleaseAdapter";
export { AppBuildCard, ReleaseDeltaLedger } from "./AppBuildCard";
export * from "./releaseTypes";
export { isTailnetHost, tailscaleConnectedFrom, useTailscaleConnected } from "./tailscaleDetect";
export type { TailscaleFacts } from "./tailscaleDetect";
