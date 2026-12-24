// The Deliverable Layer's client surface (DL-2B1): one import for DL-2C.
//
//   import { DeliverableSurface, registerDeliverableAdapters } from "./deliverables";
//   import "./deliverables/deliverables.css";

export * from "./types";
export * from "./adapterContract";
export { registerDeliverableAdapters, resolveDeliverableAdapter, listDeliverableAdapters, fallbackAdapter, extensionOf } from "./registry";
export { officeAdapter } from "./office/officeAdapter";
export { DeliverableSurface, type DeliverableSurfaceProps, type SurfaceContext } from "./DeliverableSurface";
export { DeliverableView, fileRecord, mimeOfName, revisionNamed, compareBase, type DeliverableTarget, type DeliverableLoaded, type DeliverableViewProps } from "./DeliverableView";
export { bootDeliverables } from "./boot";
export { ChromeTools } from "./ChromeTools";
export {
  DeliverableHostContext,
  DeliverableSaveConflict,
  confirmDiscard,
  isSaveConflict,
  runCloseGuards,
  useDeliverableHost,
  type ConfirmDiscard,
  type DeliverableHost,
  type DeliverableSaveInfo,
  type DeliverableSaveSink,
} from "./hostContext";
export { barModel, revisionLabel, saveWord, stateWord, BAR_SLOTS, PLACEMENT_WORDS, PLACEMENT_ACTIONS, SURFACE_REGIONS } from "./surfaceModel";
export { PendingTray } from "./notes/PendingTray";
export { NotesOverlay } from "./notes/NotesOverlay";
export { ProposalBanner } from "./notes/ProposalBanner";
export { CompareDecision, CompareStepper } from "./CompareView";
