// Tier 1's ES module worker (Vite `worker: { format: "es" }`), started with
// `new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" })`, so it is a chunk of its own, fetched
// only when an Office file opens.
//
// It runs `@p10node/office-engine`'s prebuilt worker, which installs its own `onmessage` speaking the engine's
// `{ id, method, args }` protocol, wrapped so only the methods Tier 1 uses reach it. The prebuilt file is taken as a
// URL (`?url`: emitted as a file of its own, byte for byte) and imported at run time: its package declares no side
// effects for it, so bundling it as a module (static or dynamic import) lets the bundler drop the whole engine.

import engineUrl from "@p10node/office-engine/worker?url";
import { startGuardedEngine, type GuardScope } from "./workerGuard";

void startGuardedEngine(self as unknown as GuardScope, () => import(/* @vite-ignore */ engineUrl));
