// Whether node was started on the module at `url`, by whatever path: node resolves a symlink for `import.meta.url` but
// leaves it in argv[1], so the two are compared as real paths. Without that, a tool called through a symlink does
// nothing and exits 0.
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function real(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

export const runDirectly = (url, started = process.argv[1]) => !!started && real(started) === real(fileURLToPath(url));
