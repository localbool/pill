// A screen's source as it reads in English, for the tests that look for its words there: each `t("ns.key")` with nothing
// to fill is put back as the words it says (`label={t("jobs.screen.runs")}` reads `label="Runs"`), from the catalog of
// `ns`. One that fills a placeholder is left as it is written. `say` is `t` where a file has a `t` of its own.

import { load } from "./ts.mjs";

/** The namespaces one screen's words are parted into, so its first ones come alone: read as one. */
const PARTS = { thread: ["thread", "threadBoot"], composer: ["composer", "thread"] };

/** `inEnglish("jobs")(source)`. */
export async function inEnglish(ns) {
  const parts = await Promise.all((PARTS[ns] ?? [ns]).map(one));
  return (source) => parts.reduce((said, read) => read(said), source);
}

async function one(ns) {
  const words = (await load(`i18n/catalogs/en/${ns}`))[ns];
  const say = (key) => {
    if (words[key] === undefined) throw new Error(`No words for ${ns}.${key}`);
    return words[key];
  };
  const call = `(?:t|say)\\("${ns}\\.([\\w.]+)"\\)`;
  return (source) =>
    source
      .replace(new RegExp(`=\\{${call}\\}`, "g"), (_, key) => `=${JSON.stringify(say(key))}`)
      .replace(new RegExp(`\\{${call}\\}`, "g"), (_, key) => say(key))
      .replace(new RegExp(`(?<![\\w.])${call}`, "g"), (_, key) => JSON.stringify(say(key)));
}
