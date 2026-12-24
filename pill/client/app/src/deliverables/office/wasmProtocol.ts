// The calls `wasm.worker.ts` answers: `pill-office-wasm`'s exports, nothing else.

export const WASM_METHODS = ["engine_version", "inspect_document", "inspect_capabilities", "apply_operations_detailed", "diff_documents", "create_blank", "target_hash", "render_copy"] as const;

export type WasmMethod = (typeof WASM_METHODS)[number];
