// Pulled from newapp-design/.taste-skill/b16a/pierre/pill-theme.mjs (board 16a, round 40). Do not edit here: change it there and copy again.
// pill.dev's theme for Pierre's libraries (round 40, owner 22 Nov: "use these as primitives").
// One file, no imports, so the client loads the same theme the boards render with:
//   import { pillInk, pillPaper, pillThemes } from './pill-theme.mjs';
//   @pierre/diffs     registerCustomTheme('pill-ink', async () => pillInk, 'diffs'); theme: { dark: 'pill-ink', light: 'pill-paper' },
//                     preferredHighlighter: 'highlights'
//   @pierre/highlights codeToHtml(code, { lang, themes: { light: pillPaper.zed, dark: pillInk.zed }, defaultColor: 'light-dark()' })
//   @pierre/words     createHighlightsPlugin({ themes: { light: pillPaper.zed, dark: pillInk.zed }, defaultColor: 'light-dark()' })
//   @pierre/trees     style = themeToTreeStyles(pillInk) (or pillPaper), plus PILL_TREE_VARS below
// Each theme is a DiffsTheme: workbench `colors` (theming, trees), `zed` (highlights) and `textmate` (shiki), all from the
// brand tokens (pill-dev-brand/tokens/tokens.css). Code sits on Ink 2 / Paper 2, the brand's code-block surface.
// Colours: the brand's neutrals carry most of it; three quiet hues (green strings, blue numbers, teal names) and the
// change pair (green added, rose removed) are the only colour. No orange anywhere: Signal belongs to the logo.
// Every token colour is at least 4.5:1 on its ground and on the added and removed tints (checked in render.mjs).

export const BRAND = {
  ink: '#121311', ink2: '#1D1E1B', ink3: '#2A2B27', ash: '#9FA197',
  paper: '#F4F4F1', paper2: '#E7E7E2', graphite: '#5A5C54',
  sans: '"Instrument Sans", ui-sans-serif, system-ui, sans-serif',
  mono: '"JetBrains Mono", ui-monospace, monospace',
};

const PAL = {
  dark: {
    bg: BRAND.ink2, fg: BRAND.paper, muted: BRAND.ash, key: '#D6D8CF', string: '#8FCB9E', number: '#9CC0E4', name: '#86C7C0',
    added: '#3DB06C', deleted: '#EB5A78', modified: '#7FAEDB', renamed: '#D9C77A', hover: BRAND.ink3, line: BRAND.ink3,
  },
  light: {
    bg: BRAND.paper2, fg: BRAND.ink, muted: BRAND.graphite, key: '#33352F', string: '#285E37', number: '#2B5986', name: '#185D58',
    added: '#1E7A43', deleted: '#B42D4B', modified: '#2B5986', renamed: '#7A6512', hover: BRAND.paper, line: '#D6D6D0',
  },
};

// token roles -> highlights (Zed) syntax categories
const ROLES = {
  muted: ['comment', 'comment.doc', 'punctuation', 'punctuation.bracket', 'punctuation.delimiter', 'punctuation.list_marker',
    'punctuation.special', 'operator', 'keyword.operator', 'hint', 'predictive', 'markup.list', 'markup.quote'],
  key: ['property', 'property.css', 'property.custom', 'property.definition', 'property.object', 'property_identifier', 'property_name',
    'shorthand_property_identifier', 'attribute', 'attribute.builtin', 'tag', 'tag.component', 'tag.css', 'tag.jsx', 'tag_name',
    'label', 'variable.member', 'id_name', 'selector', 'selector.class', 'selector.id', 'selector.pseudo', 'class_name'],
  string: ['string', 'string.escape', 'string.plain', 'string.regex', 'string.special', 'string.special.symbol', 'string.template',
    'template_string', 'text.literal', 'markup.raw', 'markup.raw.inline', 'markup.raw.block', 'link_uri', 'markup.link.url'],
  number: ['number', 'number.unit', 'unit', 'boolean', 'constant', 'constant.color', 'constant.css', 'color', 'value', 'plain_value',
    'variable.builtin', 'variable.language', 'self', 'this', 'enum', 'variant'],
  name: ['function', 'function.builtin', 'function.call', 'function.method', 'function.method.call', 'function.special.definition',
    'method_definition', 'type', 'type.builtin', 'type.class', 'class', 'constructor', 'namespace', 'decorator', 'preproc'],
  fg: ['variable', 'variable.parameter', 'variable.special', 'variable.css', 'variable.scss', 'embedded', 'primary', 'title'],
};
const BOLD = ['keyword', 'keyword.directive', 'keyword.important', 'at_keyword', 'markup.heading', 'markup.bold', 'emphasis.strong'];

function zed(type, p) {
  const syntax = {};
  for (const [role, keys] of Object.entries(ROLES)) for (const k of keys) syntax[k] = { color: p[role] };
  for (const k of BOLD) syntax[k] = { color: p.fg, font_weight: 600 };
  for (const k of ['comment', 'comment.doc', 'markup.italic', 'emphasis']) syntax[k] = { ...(syntax[k] || { color: p.fg }), font_style: 'italic' };
  syntax['diff.plus'] = { color: p.added };
  syntax['diff.minus'] = { color: p.deleted };
  syntax['diff.delta'] = { color: p.modified };
  return {
    name: type === 'dark' ? 'pill.dev Dark' : 'pill.dev Light',
    appearance: type,
    style: {
      background: p.bg, text: p.fg, 'editor.background': p.bg, 'editor.foreground': p.fg,
      'editor.active_line.background': p.hover, players: [{ cursor: p.fg, selection: p.line }],
      created: p.added, deleted: p.deleted, modified: p.modified, renamed: p.renamed,
      error: p.deleted, warning: p.renamed, info: p.modified, hint: p.muted,
      syntax,
    },
  };
}

// the same roles as TextMate scopes, for the shiki backend
const SCOPES = {
  muted: ['comment', 'punctuation', 'keyword.operator', 'meta.brace', 'punctuation.definition.list'],
  key: ['entity.name.tag', 'entity.other.attribute-name', 'support.type.property-name', 'meta.object-literal.key', 'variable.other.property',
    'entity.name.tag.yaml', 'support.type.property-name.json'],
  string: ['string', 'constant.character.escape', 'string.regexp', 'markup.inline.raw', 'markup.fenced_code'],
  number: ['constant.numeric', 'constant.language', 'constant.other', 'support.constant', 'variable.language'],
  name: ['entity.name.function', 'support.function', 'entity.name.type', 'entity.name.class', 'support.type', 'support.class',
    'entity.other.inherited-class', 'meta.decorator'],
};
function textmate(type, p) {
  const settings = [{ settings: { foreground: p.fg, background: p.bg } }];
  for (const [role, scope] of Object.entries(SCOPES)) settings.push({ scope, settings: { foreground: p[role] } });
  settings.push({ scope: ['keyword', 'storage', 'storage.type', 'storage.modifier', 'markup.heading', 'markup.bold'], settings: { foreground: p.fg, fontStyle: 'bold' } });
  settings.push({ scope: ['comment', 'markup.italic'], settings: { foreground: p.muted, fontStyle: 'italic' } });
  settings.push({ scope: ['markup.inserted'], settings: { foreground: p.added } });
  settings.push({ scope: ['markup.deleted'], settings: { foreground: p.deleted } });
  return { name: type === 'dark' ? 'pill-ink' : 'pill-paper', type, fg: p.fg, bg: p.bg, settings, tokenColors: settings, colors: workbench(p) };
}

// workbench keys: what @pierre/theming normalises and @pierre/trees reads
function workbench(p) {
  return {
    'editor.background': p.bg, 'editor.foreground': p.fg, foreground: p.fg, focusBorder: p.fg,
    'sideBar.background': p.bg, 'sideBar.foreground': p.fg, 'sideBar.border': p.bg, 'sideBarSectionHeader.foreground': p.muted,
    'list.hoverBackground': p.hover, 'list.activeSelectionBackground': p.hover, 'list.activeSelectionForeground': p.fg,
    'list.focusBackground': p.hover, 'list.inactiveSelectionBackground': p.hover,
    'input.background': p.hover, 'input.foreground': p.fg, 'input.placeholderForeground': p.muted,
    'scrollbarSlider.background': p.line,
    'gitDecoration.addedResourceForeground': p.added, 'gitDecoration.untrackedResourceForeground': p.added,
    'gitDecoration.modifiedResourceForeground': p.modified, 'gitDecoration.deletedResourceForeground': p.deleted,
    'gitDecoration.renamedResourceForeground': p.renamed, 'gitDecoration.ignoredResourceForeground': p.muted,
    'editorGutter.addedBackground': p.added, 'editorGutter.deletedBackground': p.deleted, 'editorGutter.modifiedBackground': p.modified,
    'terminal.ansiGreen': p.added, 'terminal.ansiRed': p.deleted, 'terminal.ansiBlue': p.modified, 'terminal.ansiYellow': p.renamed,
  };
}

function diffsTheme(type) {
  const p = PAL[type];
  return { name: type === 'dark' ? 'pill-ink' : 'pill-paper', type, fg: p.fg, bg: p.bg, colors: workbench(p), zed: zed(type, p), textmate: textmate(type, p) };
}

export const pillInk = diffsTheme('dark');
export const pillPaper = diffsTheme('light');
export const pillThemes = { dark: pillInk, light: pillPaper };
export const PALETTE = PAL;

// Trees' own icon hues, remapped so no file icon is orange (Signal is the logo's), each a palette hue that reads on
// both grounds; set on the tree's host with the theme's styles.
export const PILL_TREE_VARS = {
  '--trees-icon-orange': 'light-dark(#7A6512, #D9C77A)',
  '--trees-icon-vermilion': 'light-dark(#B42D4B, #EB5A78)',
  '--trees-icon-red': 'light-dark(#B42D4B, #EB5A78)',
  '--trees-icon-yellow': 'light-dark(#7A6512, #D9C77A)',
  '--trees-icon-green': 'light-dark(#1E7A43, #3DB06C)',
  '--trees-icon-teal': 'light-dark(#185D58, #86C7C0)',
  '--trees-icon-cyan': 'light-dark(#185D58, #86C7C0)',
  '--trees-icon-blue': 'light-dark(#2B5986, #9CC0E4)',
  '--trees-icon-indigo': 'light-dark(#2B5986, #9CC0E4)',
  '--trees-icon-purple': 'light-dark(#2B5986, #9CC0E4)',
  '--trees-icon-mauve': 'light-dark(#5A5C54, #9FA197)',
  '--trees-icon-pink': 'light-dark(#B42D4B, #EB5A78)',
  '--trees-icon-gray': 'light-dark(#5A5C54, #9FA197)',
  '--trees-file-icon-vermilion': 'light-dark(#B42D4B, #EB5A78)',
  '--trees-file-icon-cyan': 'light-dark(#185D58, #86C7C0)',
};
