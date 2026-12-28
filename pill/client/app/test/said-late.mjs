// A list of words whose each is said as it is read (`get find() { return "Find in file"; }`), so it follows a language
// switch, written as the plain list it was (`find: "Find in file"`): for a test that holds a source to those words, over
// what `i18n-english.mjs` gives of it.

export const saidAtOnce = (source) => source.replace(/\bget (\w+)\(\) \{ return ("(?:[^"\\]|\\.)*"|`[^`]*`|\w+(?:\.\w+)*); \}/g, "$1: $2");
