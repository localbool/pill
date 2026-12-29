// Every control that shows only an icon has a tooltip, held in the source (wiki design-system-and-ux/tooltips, section 8;
// "Tooltips on hover for icons should be everywhere", owner, 2026-12-27). The host (kit/tooltip.ts) reads a control's
// `data-tip`, else its `title`, else its `aria-label`, so each needs one of them, and
//   - a label built from data (`Remove report.pdf`) says more than a tip should: it needs its own `data-tip` (`Remove`);
//   - a control named by its `title` alone loses its name while the tip is up, so it needs an `aria-label` too.
// The kit's `IconBtn` takes its tip from its `label`, so a label put together where it is used needs a `tip` beside it.
// Each `.tsx` is parsed, never searched as text. There is no debt list: a new icon with no tip fails here. What is let be
// is named below, by file and class, with why.
//
// The page's own answer, for every icon drawn, is the layout lint's (`uux-icon-tip`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { SECRET_FORM, asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

/** Controls with no tip, on purpose. */
const EXEMPT = [
  ["asks/ReviewBlocks.tsx", "rbk-img", "a content picture"],
  ["asks/ReviewBlocks.tsx", "rbk-img thumb vid", "a content picture"],
  ["chat/InAppCard.tsx", "iac-pic", "a content picture"],
  ["chat/InAppChat.tsx", "iac-photo", "a content picture"],
  ["shell/Sidebar.tsx", "wmk", "the logo is its own words"],
  ["onboarding/Onboarding.tsx", "onb-logo", "the logo is its own words"],
  ["onboarding/flow/Room.tsx", "onb-logo", "the logo is its own words"],
  ["settings/Tip.tsx", "inf", "Help, whose press and hover open its own"],
  ["thread/TurnScrubber.tsx", "te-trg", "the Turn Outline, its own hover surface"],
  ["deliverables/DeliverableSurface.tsx", "dlv-sheet-handle", "a finger's sheet handle"],
  ["deliverables/office/RedlineRail.tsx", "dlv-rl-grab", "a finger's sheet handle"],
  ["deliverables/office/PresentationEditor.tsx", "dlv-od-hit", "an object on a canvas"],
  ["deliverables/pdf/PdfViewTools.tsx", "pdfe-rail-page", "a page's thumbnail"],
];

const CONTROLS = new Set(["button", "a", "summary"]);
const ROLES = new Set(["button", "link", "tab", "switch", "checkbox", "radio", "menuitem", "menuitemradio", "menuitemcheckbox", "option"]);
/** ui-sdk's own buttons, drawn as one: `MenuTrigger`, `PopoverTrigger`, `ComboboxTrigger`. */
const TRIGGER = /^(Menu|MenuContext|Popover|Combobox|Select|Dialog|Tooltip|Collapsible|Accordion|HoverCard)Trigger$/;
/** What draws an icon: the app's `Ic` and the screens' own, a mark, a picture. */
const ICON = /^(Ic|I|Pg|Glyph|Pic|svg|img|canvas|[A-Z]\w*(Icon|Mark|Glyph|Logo))$/;
/** Flow that draws nothing itself. */
const FLOW = new Set(["Show", "For", "Switch", "Match", "Dynamic", "Index"]);
const SAID = /(^|[\s-])sr(\s|$)/;

const tagOf = (el) => (ts.isJsxElement(el) ? el.openingElement : el);
const attrsOf = (open) => {
  const out = new Map();
  for (const p of open.attributes.properties) if (ts.isJsxAttribute(p)) out.set(p.name.getText(), p.initializer ? (ts.isJsxExpression(p.initializer) ? p.initializer.expression : p.initializer) : null);
  return out;
};
const isJsx = (n) => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);

/** What `nodes` draw: `icon`, and `words` when any of it is, or may be, words on the screen. */
function drawn(nodes) {
  let icon = false;
  let words = false;
  const add = (d) => ((icon ||= d.icon), (words ||= d.words));
  for (const n of nodes) {
    if (ts.isJsxText(n)) words ||= n.text.trim() !== "";
    else if (ts.isJsxExpression(n)) add(n.expression ? value(n.expression) : { icon: false, words: false });
    else if (isJsx(n)) add(element(n));
  }
  return { icon, words };
}
function element(n) {
  if (ts.isJsxFragment(n)) return drawn(n.children);
  const open = tagOf(n);
  const name = open.tagName.getText();
  const attrs = attrsOf(open);
  if (SAID.test(attrs.get("class")?.text ?? "")) return { icon: false, words: false };
  if (ICON.test(name)) return { icon: true, words: false };
  // Markup handed over whole: a logo, a drawing.
  if (attrs.has("innerHTML")) return { icon: true, words: false };
  const inside = drawn(ts.isJsxElement(n) ? n.children : []);
  if (FLOW.has(name)) {
    const other = attrs.get("fallback");
    const b = other ? value(other) : { icon: false, words: false };
    return { icon: inside.icon || b.icon, words: inside.words || b.words };
  }
  // A component of the app's own that is no icon: its words are its own.
  if (/^[A-Z]/.test(name)) return { icon: inside.icon, words: true };
  return inside;
}
/** What an expression among the children draws: JSX in it as JSX, nothing for `null` or `false`, else words. */
function value(e) {
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) return value(e.expression);
  if (isJsx(e)) return element(e);
  if (ts.isConditionalExpression(e)) {
    const [a, b] = [value(e.whenTrue), value(e.whenFalse)];
    return { icon: a.icon || b.icon, words: a.words || b.words };
  }
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return value(e.right);
  if (ts.isArrowFunction(e)) {
    if (!ts.isBlock(e.body)) return value(e.body);
    return { icon: false, words: true };
  }
  if (e.kind === ts.SyntaxKind.NullKeyword || e.kind === ts.SyntaxKind.FalseKeyword || (ts.isIdentifier(e) && e.text === "undefined")) return { icon: false, words: false };
  if (ts.isStringLiteralLike(e)) return { icon: false, words: e.text.trim() !== "" };
  return { icon: false, words: true };
}

/** Whether an expression is a line of the catalogue, by its own key: `t("...")`, with or without slots to fill. */
const said = (e) => ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "t" && e.arguments.length > 0 && ts.isStringLiteralLike(e.arguments[0]);

/** Whether a label is words written in the source, whichever of them is said: never put together from data. */
function fixed(e) {
  if (!e) return true;
  if (ts.isStringLiteralLike(e)) return true;
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) return fixed(e.expression);
  if (ts.isConditionalExpression(e)) return fixed(e.whenTrue) && fixed(e.whenFalse);
  if (ts.isBinaryExpression(e) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(e.operatorToken.kind)) return fixed(e.left) && fixed(e.right);
  if (ts.isIdentifier(e) && e.text === "undefined") return true;
  // Words of the catalogue with nothing to fill (`t("thread.menu.more")`): written once, in each language the app speaks.
  if (said(e)) return e.arguments.length === 1;
  // A screen's own table of words (`W.close`, `PDF_EDIT_WORDS.undo`, `TAPBACK_NAMES[t]`).
  if ((ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) && /^[A-Z][A-Z0-9_]*$/.test(e.expression.getText())) return true;
  return false;
}

/** Whether a label is put together from data where it stands, and is no way back: `Back to Payments` says where to. */
const composed = (e) => !!e && ((ts.isTemplateExpression(e) && !e.head.text.startsWith("Back to ")) || (ts.isConditionalExpression(e) && (composed(e.whenTrue) || composed(e.whenFalse))) || (ts.isParenthesizedExpression(e) && composed(e.expression)) || (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "t" && e.arguments.length > 1));

/** Every icon-only control in `text`, with what is wrong with it (null when nothing is). */
export function iconControls(text, file = "x.tsx") {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out = [];
  const visit = (n) => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      const open = tagOf(n);
      const name = open.tagName.getText();
      const attrs = attrsOf(open);
      const role = attrs.get("role")?.text;
      if (name === "IconBtn") out.push({ file, line: sf.getLineAndCharacterOfPosition(open.getStart()).line + 1, name, class: attrs.get("class")?.text ?? "", label: attrs.get("label")?.getText() ?? "", wrong: !attrs.has("tip") && composed(attrs.get("label")) ? "a label built from data" : null });
      if (CONTROLS.has(name) || TRIGGER.test(name) || (/^[a-z]/.test(name) && ROLES.has(role))) {

        const own = attrs.has("innerHTML") ? { icon: true, words: false } : ts.isJsxElement(n) ? drawn(n.children) : { icon: false, words: false };

        if (own.icon && !own.words) {
          const spread = open.attributes.properties.some((p) => ts.isJsxSpreadAttribute(p) && /\bprops\b/.test(p.getText()));
          const tip = attrs.has("data-tip");
          const title = attrs.has("title");
          const label = attrs.has("aria-label");
          const wrong = !tip && !title && !label && !spread ? "no tip" : !label && !attrs.has("aria-labelledby") && !spread ? (attrs.get("aria-hidden")?.text === "true" ? null : "named only by its title") : !tip && !title && !fixed(attrs.get("aria-label")) ? "a label built from data" : null;
          const cls = attrs.get("class");
          out.push({ file, line: sf.getLineAndCharacterOfPosition(open.getStart()).line + 1, name, class: cls ? (cls.text ?? cls.getText()) : "", label: attrs.get("aria-label")?.getText() ?? "", wrong });
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const sources = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : e.name.endsWith(".tsx") ? [join(dir, e.name)] : []));
const named = (p) => relative(SRC, p).replaceAll("\\", "/");
/** A source with its keys said in English, so a label from a catalog is read as the words it is (`i18n-english.mjs`). */
const english = (p) => asEnglish(readFileSync(p, "utf8"), named(p).startsWith("secret-form/") ? SECRET_FORM : {});
const every = () => sources(SRC).flatMap((p) => iconControls(english(p), named(p)));
const exempt = (c) => EXEMPT.find(([file, cls]) => file === c.file && cls.split(" ").every((w) => new RegExp(`(^|[^\\w-])${w}($|[^\\w-])`).test(c.class)));

test("the guard sees an icon with no words, and tells it from one that shows some", () => {
  const of = (jsx) => iconControls(`const x = () => (${jsx});`).map((c) => c.wrong);
  for (const [jsx, wrong] of [
    ['<button><Ic i="i-x" /></button>', "no tip"],
    ['<button class="ib"><Show when={a()} fallback={<Ic i="i-x" />}><Ic i="i-y" /></Show></button>', "no tip"],
    ["<a href={h()}><svg /></a>", "no tip"],
    ['<MenuTrigger class="ib"><Ic i="i-more" /></MenuTrigger>', "no tip"],
    ['<span role="button"><Ic i="i-x" /></span>', "no tip"],
    ['<button><Ic i="i-x" /><span class="sr">Close</span></button>', "no tip"],
    ["<button aria-label={`Remove ${name()}`}><Ic i=\"i-x\" /></button>", "a label built from data"],
    ['<button aria-label={label()}><Ic i="i-x" /></button>', "a label built from data"],
    ['<button aria-label={open() ? "Hide" : `Show ${n()}`}><Ic i="i-x" /></button>', "a label built from data"],
    ["<IconBtn icon=\"i-x\" label={`Remove ${name()}`} />", "a label built from data"],
    ["<IconBtn icon=\"i-x\" label={on() ? `Hide ${name()}` : \"Show\"} />", "a label built from data"],
    ['<IconBtn icon="i-x" label={t("a.remove", { name: name() })} />', "a label built from data"],
    ['<IconBtn icon="i-x" label={t(KEYS[k], { name: name() })} />', "a label built from data"],
    ['<IconBtn icon="i-x" label={on() ? t(KEYS[k], { n: n() }) : "Show"} />', "a label built from data"],
    ['<button aria-label={t("a.remove", { name: name() })}><Ic i="i-x" /></button>', "a label built from data"],
    ['<button aria-label={t(key())}><Ic i="i-x" /></button>', "a label built from data"],
    ['<button title="Close"><Ic i="i-x" /></button>', "named only by its title"],
    ['<button data-tip="Close"><Ic i="i-x" /></button>', "named only by its title"],
  ])
    assert.deepEqual(of(jsx), [wrong], jsx);
  for (const jsx of [
    '<button aria-label="Close"><Ic i="i-x" /></button>',
    '<button aria-label={open() ? "Hide" : "Show"}><Ic i="i-x" /></button>',
    '<button aria-label={t("a.close")}><Ic i="i-x" /></button>',
    '<button aria-label={open() ? t("a.hide") : t("a.show")}><Ic i="i-x" /></button>',
    '<button aria-label={W.close}><Ic i="i-x" /></button>',
    "<button data-tip=\"Remove\" aria-label={`Remove ${name()}`}><Ic i=\"i-x\" /></button>",
    "<button title={full()} aria-label={`Remove ${name()}`}><Ic i=\"i-x\" /></button>",
    '<button data-tip="Clear" aria-hidden="true"><Ic i="i-x" /></button>',
    "<IconBtn icon=\"i-x\" label={`Remove ${name()}`} tip=\"Remove\" />",
    "<IconBtn icon=\"i-back\" label={`Back to ${name()}`} />",
    '<IconBtn icon="i-x" label={closes()} />',
    '<IconBtn icon="i-x" label={t(KEYS[k])} />',
    '<IconBtn icon="i-x" label={t(KEYS[k], { name: name() })} tip={t("a.remove")} />',
  ])
    assert.deepEqual(of(jsx), [null], jsx);
  for (const jsx of ['<button><Ic i="i-x" />Close</button>', '<button><Ic i="i-x" /><span>{name()}</span></button>', "<button>Close</button>", '<button><Ic i="i-x" /><Face of={x()} /></button>', '<span><Ic i="i-x" /></span>']) assert.deepEqual(of(jsx), [], jsx);
});

test("every control that shows only an icon has a tooltip, its own words where its label is built from data", () => {
  const found = every();
  // The parse still sees them: 392 as this was written.
  assert.ok(found.length > 340, `only ${found.length} icon controls found: the guard no longer reads the source`);
  const wrong = found.filter((c) => c.wrong && !exempt(c));
  assert.deepEqual(wrong.map((c) => `${c.file}:${c.line} <${c.name} class="${c.class}">: ${c.wrong}${c.label ? ` ${c.label}` : ""}`), [], "add data-tip (an IconBtn's `tip`; one to three words, wiki design-system-and-ux/tooltips/coverage), and an aria-label where it has none");
});

test("each exemption is still there to be let be, and one that draws an icon says so to the host", () => {
  const all = sources(SRC).map((p) => [relative(SRC, p).replaceAll("\\", "/"), readFileSync(p, "utf8")]);
  for (const [file, cls, why] of EXEMPT) {
    const text = all.find(([f]) => f === file)?.[1];
    assert.ok(text && cls.split(" ").every((w) => text.includes(w)), `${file} has no .${cls} any more (${why})`);
  }
  // The rest of them the host passes over by class (`.inf`, `.te-trg`), or draw no icon for it to read.
  for (const file of ["shell/Sidebar.tsx", "onboarding/Onboarding.tsx", "onboarding/flow/Room.tsx", "chat/InAppChat.tsx"]) assert.match(all.find(([f]) => f === file)[1], /class="(wmk|onb-logo|iac-photo)"[^>]*data-tips="off"/, file);
});
