/* tslint:disable */
/* eslint-disable */

/**
 * Apply operations (a JSON array, or `{"base_hash", "ops"}`) atomically;
 * the patched document.
 */
export function apply_operations(bytes: Uint8Array | number[], ops_json: string): Uint8Array;

/**
 * Apply operations; `{bytes: Uint8Array, base_hash, result_hash,
 * modified_parts, added_parts, removed_parts, untouched_verified,
 * recalc_on_load, changes}`.
 */
export function apply_operations_detailed(bytes: Uint8Array | number[], ops_json: string): any;

/**
 * A blank `"xlsx"`, `"docx"` or `"pptx"`.
 */
export function create_blank(kind: string): Uint8Array;

/**
 * The semantic change set between two revisions.
 */
export function diff_documents(before: Uint8Array | number[], after: Uint8Array | number[]): any;

/**
 * The engine's version (the crate's).
 */
export function engine_version(): string;

/**
 * The capability map alone: what is editable, preview-only or
 * unsupported.
 */
export function inspect_capabilities(bytes: Uint8Array | number[]): any;

/**
 * Inspect a document for an editor: kind, audit, capability map, semantic
 * summary (`workbook`, `document` or `deck`) and target hashes, with every
 * `.docx` table cell in full (`TableSummary.cells`).
 */
export function inspect_document(bytes: Uint8Array | number[]): any;

/**
 * A presentation copy made only to be drawn, never saved: each slide
 * placeholder whose box a simpler renderer would resolve differently (a
 * partial `a:xfrm` of its own, a centred title on a title-only layout)
 * given that box whole. `undefined` when there is nothing to write or it
 * is not a presentation: draw the bytes as they are.
 */
export function render_copy(bytes: Uint8Array | number[]): Uint8Array | undefined;

/**
 * The hash of a target (`{"kind": "block", "block_index": 3}`), as
 * `expected_hash` compares it.
 */
export function target_hash(bytes: Uint8Array | number[], target_json: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly apply_operations: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly apply_operations_detailed: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly create_blank: (a: number, b: number) => [number, number, number, number];
    readonly diff_documents: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly engine_version: () => [number, number];
    readonly inspect_capabilities: (a: number, b: number) => [number, number, number];
    readonly inspect_document: (a: number, b: number) => [number, number, number];
    readonly render_copy: (a: number, b: number) => [number, number, number, number];
    readonly target_hash: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
