// `@pill/sync` for the test harnesses' own Vite builds, as the app's bundler resolves it (`vite.config.ts` `SYNC_ALIAS`):
// `@pill/sync/<module>` one module of the sync package's source, `@pill/sync` the whole of it. A single string alias
// for `@pill/sync` would also prefix-match `@pill/sync/<module>` and send it under `index.ts/`, which Vite can't load.
import { fileURLToPath } from "node:url";

export const SYNC_ALIAS = [
  { find: /^@pill\/sync\/(.+)$/, replacement: `${fileURLToPath(new URL("../../sync/src/", import.meta.url))}$1.ts` },
  { find: /^@pill\/sync$/, replacement: fileURLToPath(new URL("../../sync/src/index.ts", import.meta.url)) },
];
