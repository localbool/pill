// The secret intake form's own build (VC-3, Spec Addendum): `secrets/index.html` and what it imports alone (the form,
// the typed fields, the end-to-end client of `@pill/sync/secretIntake` and the checks of `@pill/sync/vault`), into
// `dist-secrets/`, with `secrets/public/_headers` (a strict policy of its own) beside it. Deployed as its own Pages
// project at https://secrets.pill.link. test/secret-bundle.test.mjs builds it and checks it holds nothing of the app.
//
//   npx vite build -c vite.secrets.config.ts

import solid from "@solidjs/vite-plugin";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: here("./secrets"),
  publicDir: here("./secrets/public"),
  plugins: [solid()],
  resolve: {
    alias: [
      { find: /^@pill\/sync\/(.+)$/, replacement: `${here("../sync/src/")}$1.ts` },
      // The package as a whole is never taken here: only its modules, one by one.
      { find: /^@pill\/sync$/, replacement: here("./secrets/no-sync-index.ts") },
    ],
  },
  build: { target: "es2022", outDir: here("./dist-secrets"), emptyOutDir: true, sourcemap: false, modulePreload: { polyfill: false } },
  server: { fs: { allow: [here(".."), here("../sync")] } },
});
