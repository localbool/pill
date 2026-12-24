#!/usr/bin/env bash
# Installs every candidate into a throwaway dir and prints what the adapters are written against: package metadata,
# the public API declarations each adapter calls, README usage, transitive licences and hard-coded URLs.
# Run on boat.dev only (job_start sandbox: {}). Section headers start with "####".
set +e
D=$(mktemp -d); cd "$D"; npm init -y >/dev/null
PKGS="@p10node/office-engine@0.22.0 @ironcalc/wasm@0.9.1 @ironcalc/wasm-xlsx @univerjs/presets@1.6.3 @univerjs/preset-sheets-core@1.6.3 @f-office/core@0.9.1 @f-office/docs@0.9.1 @oxidocs/wasm@0.10.1 @betteroffice/docx @betteroffice/xlsx @betteroffice/pptx @betteroffice/fonts"
npm i --no-audit --no-fund --ignore-scripts $PKGS 2>&1 | tail -3
for p in @ironcalc/wasm-xlsx @betteroffice/docx @betteroffice/xlsx @betteroffice/pptx @betteroffice/fonts; do
  P=node_modules/$p; echo "#### PKG $p"
  node -e 'const p=require("./'$P'/package.json");console.log(JSON.stringify({version:p.version,license:p.license,main:p.main,module:p.module,types:p.types,exports:p.exports,dependencies:p.dependencies,peerDependencies:p.peerDependencies},null,0))'
  (cd $P && find . -type f -size +20k | xargs ls -la 2>/dev/null | awk '{print $5, $9}' | grep -v "\.map$")
  sed -n 1,140p $P/README.md 2>/dev/null | head -c 6000; echo
done
echo "#### P10NODE Methods"; F=$(grep -rl "interface Methods\|type Methods" node_modules/@p10node/office-engine/dist/types | head -3); echo "$F"; for f in $F; do cat $f | head -c 12000; done
grep -rl "xlsx.set\|'xlsx.set'\|\"xlsx.set\"" node_modules/@p10node/office-engine/dist/types | head; 
echo "#### P10NODE docx/pptx edit types"; grep -rhn "docx\.\(start\|insert\|edit\|apply\|type\|op\)\|pptx\.\(text\|edit\|set\|apply\)" node_modules/@p10node/office-engine/dist/types | head -60
echo "#### IRONCALC Model"; grep -nE "^export class|^  (static )?[a-zA-Z]+\(" node_modules/@ironcalc/wasm/wasm.d.ts | head -120
echo "#### IRONCALC wasm-xlsx d.ts"; find node_modules/@ironcalc/wasm-xlsx -name "*.d.ts" -not -name "*_bg*" -exec cat {} \; | head -c 5000
echo "#### FOFFICE applyEdits"; grep -n -B3 -A25 "applyEdits" node_modules/@f-office/core/dist/core.d.ts | head -80; grep -n -A60 "EditOperation" node_modules/@f-office/core/dist/types.d.ts | head -140
echo "#### FOFFICE font fetcher"; grep -rn "noInstalledFonts\|fontFetcher\|FontFetcher\|fonts?:" node_modules/@f-office/docs/dist/types.d.ts | head -20
echo "#### OXIDOCS edit docs"; grep -n -B25 "export function edit_\(docx\|xlsx\|pptx\)(" node_modules/@oxidocs/wasm/oxidocs_wasm.d.ts | head -160
grep -n -B12 -A3 "export default function\|export function initSync\|export function parse_spreadsheet\|export function parse_presentation\|export function layout_document" node_modules/@oxidocs/wasm/oxidocs_wasm.d.ts | head -80
echo "#### BETTEROFFICE d.ts"; for p in docx xlsx pptx fonts; do echo "== $p"; T=$(node -e 'const p=require("./node_modules/@betteroffice/'$p'/package.json");const e=p.exports&&p.exports["."];console.log((e&&(e.types||(e.import&&e.import.types)))||p.types||"")'); echo "types=$T"; [ -n "$T" ] && head -c 9000 node_modules/@betteroffice/$p/$T; echo; done
echo "#### UNIVER xlsx import"; ls node_modules/@univerjs | tr '\n' ' '; echo; npm search --json "univer xlsx import" 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{for(const p of JSON.parse(s).slice(0,10))console.log(p.name,p.version,p.license||"",(p.description||"").slice(0,100))}catch(e){console.log("search failed")}})'
echo "#### LICENSES (transitive)"; node -e '
const fs=require("fs"),path=require("path");const seen={};
function walk(d){for(const n of fs.readdirSync(d)){if(n.startsWith("."))continue;const p=path.join(d,n);if(n.startsWith("@")){walk(p);continue;}const pj=path.join(p,"package.json");if(fs.existsSync(pj)){const j=JSON.parse(fs.readFileSync(pj));const l=typeof j.license==="object"?j.license.type:j.license||"UNKNOWN";(seen[l]=seen[l]||[]).push(j.name+"@"+j.version);}const nm=path.join(p,"node_modules");if(fs.existsSync(nm))walk(nm);}}
walk("node_modules");for(const [l,ps] of Object.entries(seen))console.log(l.padEnd(28),ps.length,/GPL|SSPL|BUSL|UNKNOWN|MPL|LGPL|CC-/i.test(l)?ps.join(" "):"");'
echo "#### URLS in betteroffice"; grep -rhoE "https://[a-zA-Z0-9./_@-]{6,90}" node_modules/@betteroffice --include=*.js | grep -v schemas | sort | uniq -c | sort -rn | head -20
