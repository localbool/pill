/* tslint:disable */
/* eslint-disable */

/**
 * One bundled face's file as fetched (`file` one of [`bundled_font_files`]):
 * true once every one is in. Stamps refuse until then (the browser's build
 * has no system fonts to draw their words in).
 */
export function add_bundled_font(file: string, packed: Uint8Array | number[]): boolean;

/**
 * Apply operations (`{"ops": [...], "date"?, "author"?}` or a bare array) in
 * order and save once: `{bytes: Uint8Array, mode, reason, page_count,
 * applied, removes_data}`.
 */
export function apply_pdf_ops(bytes: Uint8Array | number[], ops_json: string): any;

/**
 * The files of the faces stamps are drawn in (Liberation, Carlito and Caladea,
 * their publishers' TTFs unmodified but zlib-compressed: assets/stamp-fonts):
 * what the page fetches and hands to [`add_bundled_font`] before the first
 * stamp. A native build has `reader-ops`' own copies compiled in, by the same
 * names.
 */
export function bundled_font_files(): string[];

/**
 * Whether every bundled face is in (always, natively).
 */
export function bundled_fonts_ready(): boolean;

/**
 * What changed between two revisions: pages paired, and each change with its
 * words and place on either side.
 */
export function diff_pdfs(before: Uint8Array | number[], after: Uint8Array | number[]): any;

/**
 * The engine's version (the crate's).
 */
export function engine_version(): string;

/**
 * Inspect a PDF: pages (displayed size and turn), form fields, annotations,
 * whether it is encrypted or signed, and whether Pill may edit it.
 */
export function inspect_pdf(bytes: Uint8Array | number[]): any;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly add_bundled_font: (a: number, b: number, c: number, d: number) => number;
    readonly apply_pdf_ops: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly bundled_font_files: () => [number, number];
    readonly bundled_fonts_ready: () => number;
    readonly diff_pdfs: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly engine_version: () => [number, number];
    readonly inspect_pdf: (a: number, b: number) => [number, number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __externref_drop_slice: (a: number, b: number) => void;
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
