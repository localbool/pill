// `libheif-js` ships no types for its self-contained ES module build: its default export makes the library (the
// WebAssembly is carried inside). Only what `heicCore.ts` uses is typed there.
declare module "libheif-js/libheif-wasm/libheif-bundle.mjs" {
  const make: () => unknown;
  export default make;
}
