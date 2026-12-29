// Reading which libraries a Gradle build file asks for, so each one the Android app ships has its notice in
// THIRD_PARTY_NOTICES.md: `pill/client/app/test/licenses.test.mjs` for the app's own build, `store-hardening.test.mjs`
// for the installed Capacitor's.

/** A line asking for a library, in Kotlin or Groovy: `implementation("g:n:v")`, `"playImplementation"(platform("g:n:v"))`, `api 'g:n:v'`. */
const LIBRARY = /^(["']?)(\w+)\1\s*\(?\s*(?:(?:enforcedP|p)latform\s*\(\s*)?(["'])([\w.-]+:[\w.-]+)(?::(?:\$\{libVersion\("(\w+)"\)\}|\$(\w+)|(\d[\w.+-]*)))?\3[\s)]*$/;
/** A line asking for a project or jars of the repository's own. */
const OWN = /^(["']?)\w+\1\s*\(?\s*(?:project|fileTree)\s*\(.*\)$/;
/** What only a build or its tests use: never in an APK. */
const NOT_SHIPPED = /^(?:test|androidTest)[A-Z]|[cC]ompileOnly$/;

/**
 * The libraries every top-level `dependencies` block of `gradle` ships, whichever flavor or build type asks for them:
 * `{ name, key, version }`, with the name of the version's variable or the version itself (neither: a platform's to give).
 * Throws on a line or a block it cannot read, so none is passed over in silence.
 */
export function shippedLibraries(gradle) {
  const blocks = [...gradle.matchAll(/^dependencies\s*\{([^]*?)^\}/gm)].map((m) => m[1]);
  if (!blocks.length) throw new Error("no dependencies block");
  if (blocks.length !== gradle.match(/^dependencies\b/gm).length) throw new Error("a dependencies block that is not read here");
  const out = [];
  for (const raw of blocks.join("\n").replace(/\/\*[^]*?\*\//g, "").split("\n")) {
    const line = raw.replace(/(^|\s)\/\/.*$/, "").trim();
    if (!line || OWN.test(line)) continue;
    const m = LIBRARY.exec(line);
    if (!m) throw new Error(`a dependency that is not read here: ${line}`);
    if (!NOT_SHIPPED.test(m[2])) out.push({ name: m[4], key: m[5] ?? m[6], version: m[7] });
  }
  return out;
}

/** The libraries `gradle` ships that `notices` does not name at their version, in words; `variables` is variables.gradle's text. */
export function missingNotices(notices, gradle, variables) {
  const flat = notices.replace(/\s+/g, " ");
  const out = [];
  for (const { name, key, version: exact } of shippedLibraries(gradle)) {
    const version = key ? new RegExp(`\\b${key} = '([^']+)'`).exec(variables)?.[1] : exact;
    if (key && !version) out.push(`${name}: no ${key} in variables.gradle`);
    else if (!version) {
      if (!flat.includes(`\`${name}\``)) out.push(name);
    } else {
      const at = `\`${name}\` ${version}`;
      // The whole version: 1.2.0 is not 1.2.0.1, but may end a sentence.
      const next = flat.split(at).slice(1);
      if (!next.some((rest) => !/^(?:[\w+-]|\.\w)/.test(rest))) out.push(`${name} ${version}`);
    }
  }
  return out;
}
