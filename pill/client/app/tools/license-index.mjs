// What Open Source Licenses lists (src/settings/licenses): every text in `public/licenses/`, read off the folder as the
// app is built (vite.config.ts, `__PILL_LICENSES__`), so a text added there is in the app with nothing else to change.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const OPENS = /\.(?:txt|md)$/;

/** The texts in `dir`, by name. One the app could not open fails the build: Capacitor serves no name without an extension. */
export function licenseIndex(dir) {
  const names = readdirSync(dir).filter((n) => !n.startsWith(".")).sort();
  // `NOTICE` ships as `NOTICE.txt` too (pill/scripts/client-licenses.mjs): that one is listed.
  const listed = names.filter((n) => OPENS.test(n) || !names.includes(`${n}.txt`));
  const shut = listed.filter((n) => !OPENS.test(n));
  if (shut.length) throw new Error(`public/licenses: ${shut.join(", ")} cannot be opened in the app: name it .txt or .md`);
  return listed.map((file) => ({ file, ofl: file.endsWith(".txt") && /SIL OPEN FONT LICENSE\s+Version 1\.1/i.test(readFileSync(join(dir, file), "utf8")) }));
}
