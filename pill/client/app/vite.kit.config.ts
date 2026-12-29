// The mini-app card kit as one script (`src/cards2/kit/kit.ts`), for the hub to put into a card's page: `dist-kit/kit.js`.
import { defineConfig } from "vite";
export default defineConfig({
  publicDir: false,
  build: { outDir: "dist-kit", emptyOutDir: true, minify: true, target: "es2022", lib: { entry: "src/cards2/kit/kit.ts", formats: ["iife"], name: "PillCardKit", fileName: () => "kit.js" } },
});
