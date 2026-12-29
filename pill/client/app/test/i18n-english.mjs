// A source as it reads in English, for the tests that read what a screen is written to say. A screen says its words by key
// (`t("settings.reach.projects")`); `asEnglish(text)` puts each one's English where the key stands, as the file would be
// written with no catalog:
//
//   name={t("settings.reach.projects")}                     name="Projects"
//   t("shell.side.move", { name: name() })                  `Move ${name()}`
//   t(on ? "a.b" : "a.c")                                   on ? "B" : "C"
//   get label() { return t("settings.places.kind"); }       get label() { return "Kind"; }
//   localeNow() === "en" ? `a ${what}` : what               `a ${what}`
//   find="Projects" name={t("settings.reach.projects")}     name="Projects"
//
// So a test holds the key and the English catalog both: another key, or another word under it, and the words it looks for
// are not there; a key renamed or moved to another catalog breaks none.

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const EN = resolve(dirname(fileURLToPath(import.meta.url)), "../src/i18n/catalogs/en");

let held;
/** The English words by whole key (`shell.side.move`), from the catalogs as they are written. */
export function englishWords() {
  if (held) return held;
  held = new Map();
  for (const f of readdirSync(EN).filter((f) => f !== "index.ts")) {
    const body = /english\("(\w+)", (\{[\s\S]*\})\);\s*$/.exec(readFileSync(join(EN, f), "utf8"));
    if (!body) throw new Error(`${f} is no catalog`);
    for (const [key, words] of Object.entries(new Function(`return ${body[2]};`)())) held.set(`${body[1]}.${key}`, words);
  }
  return held;
}

/** The secret form's own ways of saying a word (`secret-form/say.ts`, `early.ts`): `say("band.to")`, its key with no namespace. */
export const SECRET_FORM = { say: "secretForm", sayVault: "vault" };

const PLAIN = { nameComma: '", "', factComma: '", "', notFound: '"Not found"', colon: '": "', semicolon: '"; "' };
/** The helpers of Settings that say a word, each from its own file (a screen may have a `said` of its own). */
const HELPERS = { said: "findWords", asPart: "Within", nameComma: "commas", factComma: "commas", colon: "commas", semicolon: "commas", notFound: "shared", sentences: "commas" };
const isCall = (n, name) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name;
/** A number given as text (`String(n)`), which a sentence holds as it would the number. */
const asText = (n) => (isCall(n, "String") && n.arguments.length === 1 ? n.arguments[0] : n);

/** For `asEnglish`: words with values as markup holds them (`Open {name()}`, not `` {`Open ${name()}`} ``), and a getter that only says a word as the property it stands for (`label: "Kind"`). */
export const AS_MARKUP = { markup: true };

const done = new Map();
/**
 * `text` (a .ts or .tsx file, or a piece of one) with the English for each key it says; one that says none is as it was.
 * `lookups`: a source's own functions that say the words of one namespace by their bare keys, each with that namespace;
 * with "" for one that is `t` by another name, taking whole keys.
 */
export function asEnglish(text, lookups = {}, { markup = false } = {}) {
  const says = { t: "", ...lookups };
  if (!new RegExp(`(?<![\\w.$])(?:${Object.keys(says).join("|")})\\(`).test(text) && !/from "[^"]*\/(?:i18n\/(?:t|current)|findWords|Within|commas|shared)";/.test(text)) return text;
  const key = `${markup}${JSON.stringify(lookups)}${text}`;
  if (!done.has(key)) done.set(key, worded(text, says, markup));
  return done.get(key);
}

/** `text` parsed as markup or, where that misreads it (a plain `.ts` file's `<T>(x) => x` is no tag), as what it is: the reading with fewer faults. */
function parsed(text) {
  const as = (name, kind) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, kind);
  const markup = as("a.tsx", ts.ScriptKind.TSX);
  if (!markup.parseDiagnostics.length) return markup;
  const plain = as("a.ts", ts.ScriptKind.TS);
  return plain.parseDiagnostics.length < markup.parseDiagnostics.length ? plain : markup;
}

function worded(text, says, markup) {
  const WORDS = englishWords();
  const whole = (call, key) => (says[call.expression.text] ? `${says[call.expression.text]}.${key}` : key);
  /** A call that says a word by its key: `t`, or one of `lookups`. */
  const isSaid = (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && Object.hasOwn(says, n.expression.text);
  const tree = parsed(text);
  const edits = [];
  const here = new Set();
  for (const n of tree.statements)
    if (ts.isImportDeclaration(n) && n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings))
      for (const { name } of n.importClause.namedBindings.elements) if (HELPERS[name.text] && n.moduleSpecifier.text.endsWith(`/${HELPERS[name.text]}`)) here.add(name.text);
  /** The code of `n` with the edits inside it made. */
  const code = (n) => {
    const from = edits.length;
    visit(n);
    const mine = edits.splice(from);
    return apply(text, mine, n.getStart(), n.getEnd());
  };
  const literal = (words, params) => {
    if (words === undefined) return null;
    if (!params) return JSON.stringify(words);
    const given = new Map(params.properties.filter((p) => p.name).map((p) => [p.name.text, ts.isShorthandPropertyAssignment(p) ? p.name.text : ((said) => (markup ? said.replace(/!$/, "") : said))(code(asText(p.initializer)))]));
    const whole = /^\{(\w+)\}$/.exec(words);
    if (whole && given.has(whole[1])) return given.get(whole[1]);
    return `\`${words.replace(/[`\\]/g, "\\$&").replace(/\{(\w+)\}/g, (all, name) => {
      const said = given.get(name);
      if (said === undefined) return all;
      const plain = /^"((?:[^"\\]|\\.)*)"$/.exec(said);
      return plain ? plain[1] : `\${${said}}`;
    })}\``;
  };
  /** The English of a call of `t`, as code; null where its key is not written there. */
  const say = (call) => {
    const [key, params] = call.arguments;
    if (!key || (params && !ts.isObjectLiteralExpression(params))) return null;
    const of = (k) => {
      if (ts.isParenthesizedExpression(k)) return of(k.expression);
      if (ts.isStringLiteralLike(k)) return literal(WORDS.get(whole(call, k.text)), params);
      if (!ts.isConditionalExpression(k)) return null;
      const [yes, no] = [of(k.whenTrue), of(k.whenFalse)];
      return yes === null || no === null ? null : `${code(k.condition)} ? ${yes} : ${no}`;
    };
    return of(key);
  };
  const put = (n, words) => void edits.push([n.getStart(), n.getEnd(), words]);
  function visit(n) {
    // The screen's own way to a language is no part of what it says.
    if (ts.isImportDeclaration(n) && /\/i18n\/(?:catalogs\/en\/\w+|t)$/.test(n.moduleSpecifier.text)) return void edits.push([n.getStart(), n.getEnd() + 1, ""]);
    if (markup && ts.isGetAccessorDeclaration(n) && n.body?.statements.length === 1 && ts.isReturnStatement(n.body.statements[0]) && n.body.statements[0].expression && ts.isObjectLiteralExpression(n.parent)) {
      const words = n.body.statements[0].expression;
      if (isSaid(words) && code(words) !== words.getText()) return put(n, `${n.name.getText()}: ${code(words)}`);
    }
    if (ts.isJsxAttribute(n) && n.name.text === "find") {
      // The English a row is found by, given beside its name: said once.
      const name = n.parent.properties.find((p) => ts.isJsxAttribute(p) && p.name.text === "name");
      if (name && n.initializer && code(n.initializer) === code(name.initializer)) return void edits.push([n.getStart(), name.getStart() > n.getEnd() ? n.getEnd() + /^\s*/.exec(text.slice(n.getEnd()))[0].length : n.getEnd(), ""]);
    }
    if (ts.isJsxExpression(n) && n.expression) {
      const said = code(n.expression);
      const plain = /^"((?:[^"\\]|\\.)*)"$/.exec(said);
      if (plain && !ts.isStringLiteralLike(n.expression)) {
        const words = JSON.parse(said);
        if (ts.isJsxAttribute(n.parent)) return put(n, words.includes('"') ? `{${said}}` : `"${words}"`);
        return put(n, /[{}<>]/.test(words) ? `{${said}}` : words);
      }
      if (markup && !ts.isJsxAttribute(n.parent) && isSaid(n.expression) && /^`[^`]*`$/.test(said)) return put(n, said.slice(1, -1).replace(/\$\{/g, "{"));
      return put(n, text.slice(n.getStart(), n.expression.getStart()) + said + text.slice(n.expression.getEnd(), n.getEnd()));
    }
    // What is said one way in English and another in a language that writes it so.
    if (ts.isConditionalExpression(n) && n.condition.getText() === 'localeNow() === "en"') return put(n, code(n.whenTrue));
    // Words looked up by their own English, which is what is said there.
    if (ts.isConditionalExpression(n) && /^Object\.hasOwn\(/.test(n.condition.getText()) && isSaid(n.whenTrue)) return put(n, code(n.whenFalse));
    if (isSaid(n)) {
      const said = say(n);
      // One key or another is a choice of words: in brackets where it is part of something longer.
      const bare = ts.isConditionalExpression(n.arguments[0] ?? n) && (ts.isArrowFunction(n.parent) || ts.isBinaryExpression(n.parent) || ts.isPropertyAccessExpression(n.parent));
      if (said !== null) return put(n, bare ? `(${said})` : said);
    }
    if (here.has("said") && isCall(n, "said") && n.arguments.length === 1) return put(n, code(n.arguments[0]));
    if (here.has("asPart") && isCall(n, "asPart")) return put(n, code(n.arguments[0]));
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && !n.arguments.length && here.has(n.expression.text) && PLAIN[n.expression.text]) return put(n, PLAIN[n.expression.text]);
    if (ts.isTemplateSpan(n) && ts.isCallExpression(n.expression) && ts.isIdentifier(n.expression.expression) && here.has(n.expression.expression.text) && PLAIN[n.expression.expression.text])
      return void edits.push([n.expression.getStart() - 2, n.expression.getEnd() + 1, JSON.parse(PLAIN[n.expression.expression.text])]);
    if (here.has("sentences") && isCall(n, "sentences")) {
      const [first, then] = n.arguments.map(code);
      return put(n, `\`\${${/^[\w.()]+$/.test(first) ? first : `(${first})`}.replace(/\\.$/, "")}. \${${then}}\``);
    }
    // A refusal's words, asked for as they are said.
    if ((isCall(n, "useAct") || isCall(n, "rowWrite")) && n.arguments[0] && ts.isArrowFunction(n.arguments[0]) && isSaid(n.arguments[0].body)) {
      put(n.arguments[0], code(n.arguments[0].body));
      return void n.arguments.slice(1).forEach(visit);
    }
    ts.forEachChild(n, visit);
  }
  visit(tree);
  return apply(text, edits, 0, text.length);
}

function apply(text, edits, from, to) {
  let out = "";
  let at = from;
  for (const [start, end, words] of [...edits].sort((a, b) => a[0] - b[0])) {
    out += text.slice(at, start) + words;
    at = end;
  }
  return out + text.slice(at, to);
}
