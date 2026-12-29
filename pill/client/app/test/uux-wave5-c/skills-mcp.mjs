// Wave U5-C, Settings 16 (UNIFIED_SPEC 7.12, Skills): the hub's skills as their own area, with the second kind of
// "Access". MCP servers had an area of their own here until the MCP unification retired it: Integrations (built-in and
// custom plugins) is the one place for CLIs, APIs and MCP servers, and `#/settings/mcp` opens it. No page: the pure
// parts read from their sources (a `.tsx` module compiled with its JSX and its imports stood in for, the few it needs
// given for real), and what the pages send and say read from the source text.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { load } from "../ts.mjs";
import { AS_MARKUP, asEnglish } from "../i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../../src");
const source = (rel) => asEnglish(readFileSync(resolve(SRC, rel), "utf8"), {}, AS_MARKUP);

const stub = new Proxy(function () {}, {
  get: (_, k) => (k === Symbol.iterator ? function* () { yield stub; yield stub; } : k === Symbol.toPrimitive ? () => "" : stub),
  apply: () => stub,
  construct: () => stub,
});

async function loadTsx(rel, real = {}, ext = "tsx") {
  const js = ts.transpileModule(source(`${rel}.${ext}`), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React, jsxFactory: "__h", jsxFragmentFactory: "__F" },
  }).outputText;
  const deps = `__u5c_${Math.random().toString(36).slice(2)}`;
  globalThis[deps] = { real, stub };
  const body = js
    .replace(/^import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^import\s+\{([^}]*)\}\s+from\s+["']([^"']+)["'];?\s*$/gm, (_, names, spec) => {
      const list = names.split(",").map((n) => n.trim()).filter(Boolean).map((n) => n.replace(/\s+as\s+/, ": "));
      return `const { ${list.join(", ")} } = new Proxy(globalThis.${deps}.real[${JSON.stringify(spec)}] ?? {}, { get: (t, k) => (k in t ? t[k] : globalThis.${deps}.stub) });`;
    })
    .replace(/^import\s+(\w+)\s+from\s+["']([^"']+)["'];?\s*$/gm, (_, name) => `const ${name} = globalThis.${deps}.stub;`);
  assert.doesNotMatch(body, /^import\s/m, `an import of ${rel} was not stood in for`);
  const out = join(mkdtempSync(join(tmpdir(), "pill-u5c-")), `${rel.replaceAll("/", "__")}.mjs`);
  writeFileSync(out, `const __h = () => null; const __F = () => null;\n${body}`);
  return import(pathToFileURL(out).href);
}

const str = (v) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const say = await load("kit/say");
const skills = await loadTsx("settings/Skills", { "../ui": { str }, "../kit/say": say, "./listWords": await load("settings/listWords") });
const names = { project: (id) => ({ p1: "Atlas", p2: "Northwind", p3: "Orbit" })[id] ?? "A project", node: (id) => ({ n1: "Studio", n2: "Box" })[id] ?? "A machine" };

// ------------------------------------------------------------------ Skills

test("Skills: the area's line counts its skills and nothing else", () => {
  assert.equal(skills.skillsLine(0), "No skills yet");
  assert.equal(skills.skillsLine(1), "1 skill");
  assert.equal(skills.skillsLine(14), "14 skills");
});

test("Skills: each sentence for a folder that cannot be a skill appears for its case, in the spec's order", () => {
  const md = { path: "SKILL.md", size: 900 };
  const P = skills.folderProblem;
  assert.equal(P([{ path: "run.sh", size: 10 }]), "This folder has no SKILL.md at its root.");
  assert.equal(P([{ path: "docs/SKILL.md", size: 10 }]), "This folder has no SKILL.md at its root.", "SKILL.md must be at the root");
  assert.equal(P([md, { path: ".git/HEAD", size: 20 }]), "A skill cannot hold a .git folder. Remove it, then choose the folder again.");
  assert.equal(P([md, { path: "ref/shared", size: 0, link: true }]), "A skill's files must be inside its folder. ref/shared is a link to somewhere else.");
  const most = skills.SKILL_FILES_MOST;
  assert.equal(most, 1024);
  const rust = readFileSync(resolve(SRC, "../../../crates/proto/src/skills_mcp.rs"), "utf8").match(/pub const SKILL_FILES_MOST: usize = (\d+);/);
  assert.ok(rust, "the hub's SKILL_FILES_MOST is found in crates/proto/src/skills_mcp.rs");
  assert.equal(most, Number(rust[1]), "the page and the hub hold a skill to the same number of files");
  const atMost = [md, ...Array.from({ length: most - 1 }, (_, i) => ({ path: `f${i}.txt`, size: 1 }))];
  assert.equal(atMost.length, 1024);
  assert.equal(P(atMost), "", "exactly SKILL_FILES_MOST files is allowed");
  const many = [md, ...Array.from({ length: most }, (_, i) => ({ path: `f${i}.txt`, size: 1 }))];
  assert.equal(P(many), "A skill holds 1024 files at most. This folder has 1025.");
  assert.equal(P([md, { path: "data/big.bin", size: 3_000_000 }]), "A file can be 2 MB at most. data/big.bin is 3 MB.");
  assert.equal(P([{ path: "SKILL.md", size: 600_000 }]), "SKILL.md can be 512 KB at most. This one is 600 KB.");
  const heavy = [md, ...Array.from({ length: 6 }, (_, i) => ({ path: `p${i}.bin`, size: 2_000_000 }))];
  assert.equal(P(heavy), "A skill can be 10 MB at most. This folder is 12 MB.");
  assert.equal(P([md], false), "SKILL.md is not plain text. Save it as UTF-8, then choose the folder again.");
  assert.equal(P([md, { path: "scripts/run.sh", size: 400 }]), "");
  // At the limits exactly: allowed.
  assert.equal(P([{ path: "SKILL.md", size: 512 * 1024 }, ...Array.from({ length: skills.SKILL_FILES_MOST - 1 }, (_, i) => ({ path: `f${i}`, size: 1 }))]), "");
});

test("Skills: a short name's refusals, and one made from a folder's name", () => {
  const S = skills.slugProblem;
  const rule = "Lowercase letters, digits, hyphens and underscores only, starting with a letter or a digit.";
  for (const bad of ["", "Deploy", "-deploy", "_x", "has space", "a".repeat(65), "dé"]) assert.equal(S(bad), rule, bad);
  assert.equal(S("deploy-preview"), "");
  assert.equal(S("9lives_ok"), "");
  assert.equal(S("deploy", "Deploy preview"), "Deploy preview already has this short name.");
  // P1-5: `add` is the page that adds one, so no skill can have it (the lab's words, set-skills-0.js:69).
  assert.equal(S("add"), "This short name is not available. Choose another.");
  assert.equal(S(" add "), "This short name is not available. Choose another.");
  assert.equal(S("add", "Other"), "This short name is not available. Choose another.", "before another skill's");
  assert.equal(S("adds"), "");
  assert.equal(skills.slugFrom("Deploy Preview!"), "deploy-preview");
  assert.equal(skills.slugFrom("__Lint"), "lint");
  assert.equal(skills.slugFrom("x".repeat(80)).length, 64);
  assert.equal(skills.slugProblem(skills.slugFrom("My Skill (v2)")), "");
});

test("Skills: SKILL.md's front matter gives a name and a one-line description", () => {
  const md = "---\nname: Deploy preview\ndescription: \"Ships a preview\"\n---\n# Deploy\n";
  assert.equal(skills.frontField(md, "name"), "Deploy preview");
  assert.equal(skills.frontField(md, "description"), "Ships a preview");
  assert.equal(skills.frontField("# no front matter", "name"), "");
  assert.equal(skills.frontField("---\ndescription: >\n  folded\n---\n", "description"), "", "a folded block is SKILL.md's to read");
});

// ------------------------------------------------------------------ Access, the second kind

test("Access: a policy read with the record's defaults, and said in a few words on a row", () => {
  const W = (access, on = true) => skills.accessWords(access, on, names);
  assert.deepEqual(skills.accessOf(undefined), { audience: { kind: "all" }, runtime: { kind: "all" } });
  assert.equal(W(undefined), "Everyone");
  assert.equal(W(undefined, false), "Off");
  assert.equal(W({ audience: { kind: "scoped", projects: ["p1"], assistant: false } }), "Atlas");
  assert.equal(W({ audience: { kind: "scoped", projects: ["p1", "p2"], assistant: true } }), "Atlas and Northwind and the Assistant");
  assert.equal(W({ audience: { kind: "scoped", projects: ["p1", "p2", "p3"], assistant: false } }), "3 projects");
  assert.equal(W({ audience: { kind: "scoped", projects: [], assistant: true } }), "The Assistant");
  assert.equal(W({ audience: { kind: "scoped", projects: [], assistant: false } }), "No one");
  const rt = (r) => W({ runtime: { kind: "scoped", sandboxes: false, vms: false, ...r } });
  assert.equal(rt({ nodes: { kind: "all" } }), "Everyone, on all machines");
  assert.equal(rt({ nodes: { kind: "specific", nodes: ["n1"] } }), "Everyone, on Studio");
  assert.equal(rt({ nodes: { kind: "specific", nodes: ["n1", "n2"] } }), "Everyone, in some places");
  assert.equal(rt({ nodes: { kind: "none" }, sandboxes: true }), "Everyone, in cloud sandboxes");
  assert.equal(rt({ nodes: { kind: "none" }, vms: true }), "Everyone, in Isolated VMs");
  assert.equal(rt({ nodes: { kind: "all" }, sandboxes: true }), "Everyone, in some places");
  assert.equal(rt({ nodes: { kind: "none" } }), "Nowhere");
});

test("Access: who a deleted skill or a removed server is taken from, as its confirm says it", () => {
  assert.equal(skills.whoLoses(undefined, true, names.project), "Threads");
  assert.equal(skills.whoLoses({ audience: { kind: "scoped", projects: ["p1"], assistant: false } }, true, names.project), "Threads in Atlas");
  assert.equal(skills.whoLoses({ audience: { kind: "scoped", projects: ["p1"], assistant: true } }, true, names.project), "Threads in Atlas and the Assistant");
  assert.equal(skills.whoLoses({ audience: { kind: "scoped", projects: [], assistant: true } }, true, names.project), "The Assistant");
  assert.equal(skills.whoLoses({ audience: { kind: "scoped", projects: [], assistant: false } }, true, names.project), "");
  assert.equal(skills.whoLoses(undefined, false, names.project), "", "an off one is no one's now");
});

test("Access: its rows and words, written once and shared by both areas", () => {
  const s = source("settings/Skills.tsx");
  for (const w of ["Who gets it", "Everyone", "Only some", "Sealed projects and outside contacts are left out.", "Outside contacts are left out.", "Projects", "Search projects", '"Sealed"', "Never with outside contacts.", "Where it's used", "Everywhere", "Some places", "All machines", "Some machines", "Which machines", "Search machines", "Cloud sandboxes", "Isolated VMs", "Allowing a machine does not allow its VMs.", "Runs the server"])
    assert.ok(s.includes(w), w);
  // On the ledger's parts: choices, some of a list, switches; a refused one goes back with a toast.
  for (const part of ['<LChoice\n          seg\n          name="Who gets it"', '<LSubset\n                name="Projects"', '<LSwitch name="Assistant"', '<LSubset\n              name="Which machines"', "least={1}", "openFirst={picking()}"])
    assert.ok(s.includes(part), part);
  // "Only some" starts with the Assistant on; "Some places" with every place.
  assert.match(s, /\{ kind: "scoped", projects: \[\], assistant: true \}/);
  assert.match(s, /\{ kind: "scoped", nodes: \{ kind: "all" \}, sandboxes: true, vms: true \}/);
  // "Which machines" holds once one is named.
  assert.match(s, /if \(!ns\.length\) return;/);
});

test("Skills: the pages, their addresses and what each sends", () => {
  const s = source("settings/Skills.tsx");
  for (const c of ["skill.create", "skill.update", "skill.put_files", "skill.set_access", "skill.delete", "skill.get_file"]) assert.ok(s.includes(`"${c}"`), c);
  assert.match(s, /send\("skill\.put_files", \{ id: sid\(\), upserts: await filesOut\(f\), replace_all: true \}\)/);
  assert.match(s, /send\(command, \{ id: sid\(\), \.\.\.args \}\)/);
  assert.match(s, /write\(\{ access \}, "skill\.set_access"\)/);
  for (const w of [
    "Add skill",
    "Search skills",
    "No skills yet",
    "No skill called ",
    "A skill is a folder with SKILL.md at its root.",
    "Choose folder",
    "Choose another",
    "Short name",
    "Taken from SKILL.md",
    "This file is not text.",
    "Adding",
    "That folder didn't upload. Try again.",
    "This short name is not available. Choose another.",
    "The workspace holds 500 skills, the most it can. Delete one to add another.",
    "Give it a name.",
    "Version",
    "Changed",
    "Replace files",
    "Replacing",
    "Files replaced",
    "Files not replaced.",
    "and the version goes up to",
    ", executable",
    "can no longer use it, and its files are deleted from the hub.",
    "No one gets it now. Its files are deleted from the hub.",
  ])
    assert.ok(s.includes(w), w);
  assert.match(s, /title=\{`Replace the files of \$\{name\(\)\}\?`\}/);
  assert.match(s, /title=\{`Delete \$\{name\(\)\}\?`\}/);
  assert.match(s, /toast\(`\$\{n\} deleted`\)/);
  assert.match(s, /toast\(`\$\{sent\.name\} added`\)/);
  // A file's path is cut in the middle (A22), in a cell its button may shrink into (`skp-b`), and on the phone's rows.
  assert.match(s, /<button type="button" class="us-table-b skp-b" aria-label=\{str\(f\(\)\.path\)\} onClick=\{\(\) => openFile\(f\(\)\)\}>\s*<MidPath path=\{str\(f\(\)\.path\)\} aria-hidden \/>/);
  assert.match(s, /<LRow class="skr" name=\{<MidPath path=\{str\(f\(\)\.path\)\} \/>\}/);
  // Addresses: the list, add, a skill by its short name, a file by its path; `go(area, path)`.
  assert.match(s, /props\.go\("skills", \[SLUG_KEPT\]\)/);
  assert.match(s, /props\.go\("skills", \[str\(s\(\)\.slug\)\]\)/);
  assert.match(s, /props\.go\("skills", \[str\(s\(\)\.slug\), str\(f\.path\)\]\)/);
  assert.doesNotMatch(s, /·/, "no mid-dot");
});

// ------------------------------------------------------------------ Step 4 fixes (review #10130, audit #10137)

test("P1-8: Skills is U5-A's AreaDef, their pages on the ledger's parts with no name or Back of their own", () => {
  for (const [file, name] of [["Skills", "skillsArea"]]) {
    const s = source(`settings/${file}.tsx`);
    assert.match(s, new RegExp(`export const ${name}: AreaDef = \\{`), name);
    for (const k of ["Area: (p) =>", "title: (path) =>", "index: () =>", "says: () =>", "wide: (path) =>"]) assert.ok(s.includes(k), `${name} ${k}`);
    assert.match(s, /import type \{ AreaDef, AreaProps \} from "\.\/areaPage";/);
    for (const gone of ["AreaPage", "Ledger", "LeadRow", "InfoRow", "NotFound", "addr(", "uap-"]) assert.ok(!s.includes(gone), `${file}: ${gone}`);
    for (const part of ["<LPage", "<LSection", "<LRows", "<LRow", "<LDanger", "<Confirm"]) assert.ok(s.includes(part), `${file}: ${part}`);
  }
});

test("P1-3: a page's name waits for the rows, and is Not found only once they have loaded", () => {
  const rows = [{ slug: "deploy", name: "Deploy preview", files: [{ path: "SKILL.md" }, { path: "scripts/run.sh" }] }];
  const T = skills.skillTitle;
  assert.equal(T([], [], false), "Skills");
  assert.equal(T(["add"], [], false), "Add skill");
  assert.equal(T(["add", "x"], rows, true), "Not found");
  assert.equal(T(["deploy"], [], false), "Skill", "still loading");
  assert.equal(T(["deploy"], [], true), "Not found");
  assert.equal(T(["deploy"], rows, true), "Deploy preview");
  assert.equal(T(["deploy", "scripts/run.sh"], rows, true), "scripts/run.sh", "a file's path is one part");
  assert.equal(T(["deploy", "scripts", "run.sh"], rows, true), "Not found");
  assert.equal(T(["deploy", "nope.md"], rows, true), "Not found");
  // The pages draw nothing for a row not there yet: the shell's Not found is the only one.
  assert.doesNotMatch(source("settings/Skills.tsx"), /fallback=\{<NotFound/);
});

test("P1-8: what Search finds, the list's words, and what waits", () => {
  const ix = skills.skillsIndex([{ slug: "deploy", name: "Deploy preview", description: "Ships it" }]);
  assert.deepEqual(ix.map((e) => [e.name, e.path]), [["Skills", []], ["Add skill", ["add"]], ["Deploy preview", ["deploy"]]]);
  assert.match(ix[2].words, /deploy Ships it/);
  // Wide where the page is a table (ruling 25): a skill's page with its files.
  const sk = source("settings/Skills.tsx");
  assert.match(sk, /wide: \(path\) => path\.length === 1 && path\[0\] !== SLUG_KEPT,/);
});

test("P2-13: the hub's refusal of a short name in the page's words", () => {
  const R = skills.slugRefusal;
  const known = [{ slug: "deploy", name: "Deploy preview" }];
  assert.equal(R("a skill named `deploy` is kept already", "deploy", known), "Deploy preview already has this short name.");
  assert.equal(R("a skill named `ghost` is kept already", "ghost", known), "This short name is not available. Choose another.");
  assert.equal(R("`Bad Slug`: a skill's slug is 1 to 64 lowercase letters, digits, `-` and `_`", "Bad Slug", known), "Lowercase letters, digits, hyphens and underscores only, starting with a letter or a digit.");
  assert.equal(R("a file can be 2 MB at most", "deploy", known), "", "not about the short name");
  assert.match(source("settings/Skills.tsx"), /const said = slugRefusal\(reason, sent\.slug, props\.skills\);/);
});

test("P2-13: a description saved empty is SKILL.md's, read as the hub reads it", () => {
  const D = skills.mdDescription;
  assert.equal(D("---\nname: x\ndescription: Ships a preview\n---\n# x"), "Ships a preview");
  assert.equal(D("---\ndescription: \"Quoted one\"\n---\n"), "Quoted one");
  assert.equal(D("---\ndescription: >\n  folded over\n  two lines\nname: x\n---\n"), "folded over two lines");
  assert.equal(D("---\ndescription: |\n  kept\n  lines\n---\n"), "kept\nlines");
  assert.equal(D("# no front matter\ndescription: no"), "");
  assert.equal(D("---\nname: x\n---\n"), "");
  assert.equal(D(`---\ndescription: ${"a".repeat(600)}\n---\n`).length, 500);
  const s = source("settings/Skills.tsx");
  assert.match(s, /if \(v\.trim\(\)\) return write\(\{ description: v\.trim\(\) \}\);/);
  assert.match(s, /read<Row>\("skill\.get_file", \{ id: sid\(\), path: "SKILL\.md" \}\)/);
  assert.match(s, /write\(\{ description: mdDescription\(/);
});

test("hygiene: alerts stand outside lists, and each file ends in one line break", () => {
  for (const f of ["Skills"]) {
    const s = source(`settings/${f}.tsx`);
    assert.ok(s.endsWith("}\n") && !s.endsWith("\n\n"), `${f} ends in one line break`);
    // No alert of its own inside a list: a <Why> or a role=alert sits outside <LRows>.
    for (const block of s.match(/<LRows[\s\S]*?<\/LRows>/g) ?? []) assert.doesNotMatch(block, /<Why |role="alert"/, `${f}: ${block.slice(0, 60)}`);
    assert.doesNotMatch(s, /\b1 a second\b/);
  }
});

// ------------------------------------------------------------------ Extra round 1 (Review 2, #10280)

test("P1-2: a file in a skill's subfolder is one part of the address, so Back from it lands on the skill", () => {
  const rows = [{ slug: "deploy", name: "Deploy preview", files: [{ path: "SKILL.md" }, { path: "scripts/run.sh" }] }];
  const T = skills.skillTitle;
  const at = ["deploy", "scripts/run.sh"];
  assert.equal(T(at, rows, true), "scripts/run.sh");
  // SettingsAt's Back drops one part: the skill's own page, never "Not found".
  assert.equal(T(at.slice(0, -1), rows, true), "Deploy preview");
  const s = source("settings/Skills.tsx");
  assert.match(s, /const openFile = \(f: Row\) => props\.go\("skills", \[str\(s\(\)\.slug\), str\(f\.path\)\]\);/);
  assert.doesNotMatch(s, /str\(f\.path\)\.split\("\/"\)/, "never split into parts");
  assert.match(s, /<SkillFile skill=\{s\(\)\} path=\{props\.path\[1\]!\} \/>/);
});

test("Micro-round: no root in U5-C's settings files is owned by the computation that makes it (source sweep)", () => {
  const files = ["Places", "Integrations", "Git", "Sandboxes", "Updates", "Skills", "areaPage", "PlaceTargetPicker"];
  let seen = 0;
  for (const f of [...files.map((f) => `${f}.tsx`), "shared.ts"]) {
    const text = source(`settings/${f}`);
    // Every call of createRoot (never the word in an import or a comment): each inside runWithOwner(null, ...).
    for (const m of text.matchAll(/(^|[^\w.])createRoot\(/gm)) {
      const before = text.slice(Math.max(0, m.index - 40), m.index + m[0].length);
      assert.match(before, /runWithOwner\(null, \(\) => createRoot\($/, `${f}: a bare createRoot near "${before.trim()}"`);
      seen++;
    }
  }
  assert.ok(seen >= 2, "shared() and stableBy each make one");
  // Skills' rows for the shell come through shared(), never a root of their own.
  assert.match(source("settings/Skills.tsx"), /const skillRows: \(\) => \{ rows: Accessor<Row\[\]>; loaded: Accessor<boolean> \} = shared\(/);
});

test("Micro-round: a skill added after the first title read is found, though that computation ran again (browser build)", async () => {
  const sol = await import(import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js"));
  const ap = await loadTsx("settings/shared", { "solid-js": sol }, "ts");
  const [skillRowsNow, setSkillRows] = sol.createSignal([{ id: "sk_1", slug: "deploy", name: "Deploy preview" }]);
  // The rows as `useRowsLoaded` gives them: a memo owned by the root that asks, as the real one is.
  const rowsOf = (sig) => () => {
    const rows = sol.createMemo(() => sig());
    return { rows, loaded: () => true };
  };
  const sk = await loadTsx("settings/Skills", { "solid-js": sol, "../ui": { str }, "../kit/say": say, "./areaPage": { shared: ap.shared }, "../sync": { useRowsLoaded: rowsOf(skillRowsNow) } });
  let skillTitle;
  let tick;
  const dispose = sol.createRoot((d) => {
    const [t, setT] = sol.createSignal(0);
    tick = setT;
    // Asked first inside the shell's title memos.
    skillTitle = sol.createMemo(() => (t(), sk.skillsArea.title(["review"])));
    return d;
  });
  assert.equal(skillTitle(), "Not found");
  tick(1);
  sol.flush();
  setSkillRows([...skillRowsNow(), { id: "sk_2", slug: "review", name: "Code review" }]);
  sol.flush();
  assert.equal(skillTitle(), "Code review", "a skill added later is found");
  dispose();
});

test("Re-check P1-2: stableBy's objects keep their own memos live when the memo that builds them runs again (browser build)", async () => {
  // Under Node, bare `solid-js` is the server build: the browser build is the one whose owners can be lost.
  const sol = await import(import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js"));
  const live = await loadTsx("settings/Skills", { "solid-js": sol, "../ui": { str }, "../kit/say": say, "./listWords": await load("settings/listWords") });
  const [status, setStatus] = sol.createSignal({ s1: "Running", s2: "Running" });
  const [ids, setIds] = sol.createSignal(["s1", "s2"]);
  let table;
  const dispose = sol.createRoot((d) => {
    const row = live.stableBy();
    // As ServerList: the outer memo builds the rows, and each row's words are a memo of its own.
    table = sol.createMemo(() =>
      row(ids(), (id) => {
        const word = sol.createMemo(() => status()[id]);
        return { id, get word() { return word(); } };
      }),
    );
    return d;
  });
  const first = table();
  assert.deepEqual(first.map((r) => r.word), ["Running", "Running"]);
  // The outer memo runs again (a new list of the same ids): a root it owned would be disposed here.
  setIds(["s1", "s2"]);
  sol.flush();
  const second = table();
  assert.equal(second[0], first[0], "the same objects");
  assert.equal(second[1], first[1]);
  setStatus({ s1: "Not answering", s2: "Broken" });
  sol.flush();
  assert.deepEqual(table().map((r) => r.word), ["Not answering", "Broken"], "their words still update, never frozen");
  dispose();
  const s = source("settings/Skills.tsx");
  assert.match(s, /const box = runWithOwner\(null, \(\) => createRoot\(\(dispose\) => \(\{ o: make\(id\), dispose \}\)\)\);/);
});

test("P1-3: an option or a table row is the same object across heartbeats, and says the latest", async () => {
  const solid = await import("solid-js");
  const live = await loadTsx("settings/Skills", { "solid-js": solid, "../ui": { str }, "../kit/say": say, "./listWords": await load("settings/listWords") });
  await new Promise((done) =>
    solid.createRoot((dispose) => {
      let online = { n1: true, n2: true };
      const rows = [{ id: "n1", name: "Studio" }, { id: "n2", name: "Box" }];
      const build = live.stableBy();
      const make = (id) => ({ value: id, get hint() { return online[id] ? undefined : "Offline"; }, get name() { return rows.find((r) => r.id === id)?.name ?? ""; } });
      const one = build(["n1", "n2"], make);
      online = { n1: true, n2: false };
      rows[0].name = "Studio 2";
      const two = build(["n1", "n2"], make);
      assert.equal(one[0], two[0], "the same object: its row is not drawn again");
      assert.equal(one[1], two[1]);
      assert.equal(two[1].hint, "Offline", "it says the latest");
      assert.equal(two[0].name, "Studio 2");
      const three = build(["n2"], make);
      assert.equal(three[0], one[1]);
      const four = build(["n1", "n2"], make);
      assert.notEqual(four[0], one[0], "one let go and listed again is made again");
      dispose();
      done();
    }),
  );
  // Every list drawn by reference in Skills goes through it.
  const s = source("settings/Skills.tsx");
  assert.match(s, /const machineOpt = stableBy<\{ value: string; name: string; hint\?: string \}>\(\);/);
  assert.match(s, /options=\{machineOpts\(\)\}/);
});

test("P2-7: Add skill sends and says what the fields held when Add was pressed, not after the upload", () => {
  const s = source("settings/Skills.tsx");
  const add = s.slice(s.indexOf("const add = async () => {"), s.indexOf("return (", s.indexOf("const add = async () => {")));
  const snap = add.indexOf("const sent = { slug: slug().trim(), name: name().trim(), description: desc().trim() };");
  const wait = add.indexOf("await filesOut(f)");
  assert.ok(snap > -1 && wait > -1 && snap < wait, "snapshot before the first await");
  const after = add.slice(wait);
  assert.doesNotMatch(after, /\bslug\(\)|\bname\(\)|\bdesc\(\)/, "nothing read from the fields after the await");
  assert.match(after, /toast\(`\$\{sent\.name\} added`\);\s*props\.go\("skills", \[sent\.slug\]\);/);
});

// ------------------------------------------------------------------ MCP unification: no MCP servers area

test("MCP unification: Settings has no MCP servers area; Integrations is the one place, and Skills stays", () => {
  assert.ok(!existsSync(resolve(SRC, "settings/McpServers.tsx")), "the standalone MCP servers page is gone");
  const settings = source("settings/Settings.tsx");
  const integrations = source("settings/Integrations.tsx");
  for (const [f, text] of [["Settings.tsx", settings], ["Integrations.tsx", integrations]]) {
    assert.doesNotMatch(text, /McpServers|mcpArea/, `${f}: no MCP servers area`);
    assert.doesNotMatch(text, /\bmcp: /, `${f}: no "mcp" slot`);
  }
  assert.doesNotMatch(settings, /name: "MCP servers"/, "no MCP servers row on the list of areas");
  assert.match(settings, /\{ id: "skills", name: "Skills", group: "Workspace" \},\n  \{ id: "integrations", name: "Integrations", group: "Workspace" \},/);
  assert.match(integrations, /export const hostedAreas = \(\): Record<string, AreaDef> => \(\{ places: placesArea, integrations: integrationsArea, updates: updatesArea, skills: skillsArea \}\);/);
  // Searching Settings for "MCP" finds Integrations.
  assert.match(integrations, /name: "Integrations", path: \[\] \}/);
  assert.match(integrations, /words: "[^"]*\bmcp server\b[^"]*", name: "Integrations"/);
  // Skills keeps its own area and page.
  assert.match(source("settings/Skills.tsx"), /export const skillsArea: AreaDef = \{/);
  // No file left imports the page.
  for (const f of ["Places", "Integrations", "Git", "Sandboxes", "Updates", "Skills", "areaPage", "PlaceTargetPicker", "Settings"]) assert.doesNotMatch(source(`settings/${f}.tsx`), /from "\.\/McpServers"/, f);
});
