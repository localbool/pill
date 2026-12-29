// What the page says before the app is drawn. `public/boot-guard.js` says the same before any module runs: held to these
// by `test/i18n-boot.test.mjs`.
import { english } from "../../english";

export const boot = english("boot", {
  connecting: "Connecting…",
  failed: "Pill couldn't start",
  reload: "Reload",
});
