// Compile-time proof that DL-2B2's adapters register on this surface with no cast (Hive ruling `#10613`, P1-2). Since
// both waves are on `main`, the check reads DL-2B2's own `adapters/types.ts` (DL-2C; DL-2B1 cleanup): a copy could not
// catch later drift, an import does. `tsc` (`npm run typecheck`) fails if the two contracts drift apart. Types only:
// nothing here runs.

import type { Component } from "solid-js";
import type { DeliverableAdapter, DeliverableAdapterProps, DeliverableCapabilities, OutlineItem } from "./adapterContract";
import type {
  DeliverableAdapter as B2DeliverableAdapter,
  DeliverableAdapterProps as B2DeliverableAdapterProps,
  DeliverableCapabilities as B2DeliverableCapabilities,
  OutlineItem as B2OutlineItem,
} from "./adapters/types";

/** `true` only when `T` is assignable to `U` (no distribution over unions). */
type Assignable<T, U> = [T] extends [U] ? true : false;

/** A DL-2B2 adapter is a DL-2B1 adapter: what the surface hands its component satisfies what the component expects. */
export const B2_ADAPTER_REGISTERS: Assignable<B2DeliverableAdapter, DeliverableAdapter> = true;
/** `registerDeliverableAdapters(...BUILTIN_MEDIA_ADAPTERS)` type-checks. */
export const B2_ADAPTER_LIST_REGISTERS: Assignable<readonly B2DeliverableAdapter[], readonly DeliverableAdapter[]> = true;
/** The props the surface builds satisfy a DL-2B2 component. */
export const SURFACE_PROPS_FIT_B2: Assignable<DeliverableAdapterProps, B2DeliverableAdapterProps> = true;
/** The capabilities are one shape. */
export const CAPABILITIES_MATCH: Assignable<B2DeliverableCapabilities, DeliverableCapabilities> = true;
export const CAPABILITIES_MATCH_BACK: Assignable<DeliverableCapabilities, B2DeliverableCapabilities> = true;
/** An outline a DL-2B2 adapter reports reads as the surface's. */
export const OUTLINE_FITS: Assignable<B2OutlineItem[], readonly OutlineItem[]> = true;
/** A component typed by DL-2B2's props mounts where the surface mounts adapters. */
export const B2_COMPONENT_FITS: Assignable<Component<B2DeliverableAdapterProps>, Component<DeliverableAdapterProps>> = true;
