// Moved to pill/bench/kit/world.mjs (PillBench's shared world, see
// pill/bench/README.md). This shim re-exports every named export so existing
// imports keep working.
//
// Two differences, on purpose: `PLANS` and `parseHarness` here are
// HiveBench's own, the harnesses whose every model request the telemetry
// proxy meters (`METERED_HARNESSES`). The kit's add Antigravity, whose
// turns run on grants leased from pill-router's broker, outside the proxy
// (WayBench only).
import { METERED_HARNESSES, PLANS as KIT_PLANS, parseMeteredHarness } from "../../bench/kit/world.mjs";

export * from "../../bench/kit/world.mjs";
export const PLANS = Object.fromEntries(METERED_HARNESSES.map((id) => [id, KIT_PLANS[id]]));
export const parseHarness = parseMeteredHarness;
