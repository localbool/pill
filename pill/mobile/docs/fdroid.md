# Pill on F-Droid and other stores without Google services

`scripts/build-android.sh --flavor foss` builds the app these stores take. It comes in two phases: a repository of our own
first, then F-Droid's main one (`dev.pill.app.yml` here is the draft of its recipe). Nothing has been submitted.

## What the foss flavor is

The same app as `play` with no Firebase or Google Play services code, so no push: new messages arrive while Pill runs.

- `scripts/check-foss-apk.sh` reads the built file and fails the build when a dex names a class of Firebase, ML Kit,
  Play services, Google Play's own libraries or Google's data transport, when one of their `.properties` files is in it, or
  when the dependency list or the Git commit is. `build-android.sh` runs it on every foss build. It can only tell that the
  dependency list is off in a signed APK: an unsigned one has no signing block to hold it. It goes by the names left after
  R8, which drops and renames classes.
- F-Droid's source scanner reads Gradle files a line at a time and does not notice the `play` flavor's Firebase lines, as they
  start with `"playImplementation"` and `if (googleServices)`. A quiet scan therefore says nothing about Google code. The
  check of the built file is the proof.
- Tink (`com.google.crypto.tink`) and ZXing (`com.google.zxing`) stay: both are Apache-2.0.

## Versions

A release tag `mobile-vX.Y.Z` gives the name and code (`scripts/android-version.sh`), and `X.Y.Z` is
`X * 10000000 + Y * 100000 + Z * 1000 + 900`. The codes already in stores are small (Google Play has 2), and no store goes back
to a lower one: from the first build that uses a tag's code, every later one must too.

Each release needs `fastlane/metadata/android/en-US/changelogs/<version code>.txt`, at most 500 characters.
`2.txt` belongs to 1.0.0 (2), which had no tag code.

## Store texts and pictures

F-Droid reads `fastlane/metadata/android/en-US/` at the root of the repository. The name there is `Pill` alone. The pictures are
still to come from Pill Marketing, with no other company's logo in them (gate `V1-03`):

| File | Size |
|---|---|
| `images/icon.png` | 512 x 512 |
| `images/featureGraphic.png` | 1024 x 500 |
| `images/phoneScreenshots/1.png`, `2.png`, ... | as taken |
| `images/sevenInchScreenshots/`, `images/tenInchScreenshots/` | as taken |

## F-Droid's build machine

Read from `registry.gitlab.com/fdroid/fdroidserver:buildserver-trixie` (`sha256:dee12d53...`) on 25 December 2026, with the
scanner of fdroidserver 2.4.6:

| Part | There | What the recipe does |
|---|---|---|
| Java | OpenJDK 21 | nothing |
| Gradle | its launcher fetches the wrapper's 9.8.2, against F-Droid's own list of checksums | nothing |
| Node | none; Debian has 20, the app needs 22.4 or newer | installs 22.24.0, checked by SHA-256 |
| Android SDK | licenses accepted; no platform and no build tools | nothing yet: not tried with API 37 |
| Rust | none; Debian has rustup | nothing yet: needed to build the two modules below |

`gradleprops` is passed on as written, with no `$$VERSION$$` filled in, so the recipe adds the version to `gradle.properties`
in `prebuild`.

## Prebuilt binaries: what phase 2 has to settle

The scanner refuses every `.wasm` it finds. In this repository it stops at 11 files. Eight are in folders the app is not built
from, which the recipe removes. Three are not:

| File | Bytes | Built from |
|---|---|---|
| `pill/client/app/src/deliverables/office/wasm/pill_office_wasm_bg.wasm` | 3,232,234 | `pill/crates/office-wasm`, by its `scripts/sync-client-wasm.sh` |
| `pill/client/app/src/deliverables/pdf/wasm/pill_pdf_wasm_bg.wasm` | 14,101,938 | `pill/crates/pdf-wasm` and Darkline, by its `scripts/sync-client-wasm.sh` |
| `pill/crates/pdf-wasm/assets/standard-fonts.bin` | 264,801 | fourteen PDFium fonts, packed by `pill/crates/pdf-wasm/scripts/pack-assets.py`; data, not code |

The app ships more, from npm, seen in the assets of a built foss APK (`d4cac3a`). None of these packages holds the source of its
module. In that APK the four `.wasm` files also have a `.br` copy beside them.

| In `assets/public/assets/` | Bytes | From | License | Used for |
|---|---|---|---|---|
| `pill_pdf_wasm_bg-*.wasm` | 14,101,938 | this repository | MIT | editing and comparing PDFs |
| `f_office_wasm_bg-*.wasm` | 10,563,752 | `@f-office/core` 0.9.1 | MIT | laying out Word files as pages |
| `pill_office_wasm_bg-*.wasm` | 3,232,234 | this repository | MIT | editing Office files |
| `wasm_bg-*.wasm` | 2,546,925 | `@ironcalc/wasm-xlsx` 0.9.1 | MIT or Apache-2.0 | spreadsheet formulas |
| `libheif-bundle-*.js` (two) | about 2,031,000 each | `libheif-js` 1.23.7 | LGPL-3.0 | HEIC photos |
| `highlights-*.js` (two) | 438,725 and 481,346 | `@pierre/highlights` 0.5.1 and 0.4.0 | Apache-2.0 | code colors |
| `html-*.js` | 97,739 | `@pierre/words` 0.1.1 | Apache-2.0 | Markdown |

- The last three hold their module as text inside a script. The scanner goes by file name and will not see them, so the merge
  request has to name them.
- `@p10node/office-engine` has no WebAssembly that we found; its worker is one prebuilt script of 2.1 MB. `pdfjs-dist` and
  `three` have `.wasm` files in their packages that the app does not ship.
- `@pierre/highlights` and `@pierre/words` name no source repository in their packages. It is
  [`pierrecomputer/pierre`](https://github.com/pierrecomputer/pierre) (Apache-2.0): `packages/highlights` and
  `packages/words`, written as WebAssembly text and built with `packages/wat-tools` (wabt, which `wat2wasm` is part of, and
  Binaryen). Which commits our pinned
  versions were built from is not worked out yet.
- Licenses are covered already: `libheif-js` (LGPL-3.0, section 4) in `THIRD_PARTY_NOTICES.md`, `NOTICE` and
  `pill/docs/licenses.md`; the `@pierre/*` packages (Apache-2.0) in the last two.

For each module there are two ways: build it from its source in the recipe, or leave its feature out of a foss web build. PDF
and Office editing, formulas, page layout and HEIC are each loaded only when used, so they can be left out one at a time. Code
colors and Markdown are part of every thread, so those two have to be built from source. Nothing is decided.

## Same source, same file

Two signed foss builds made one after the other on one machine, the second after `gradlew clean`, were the same bytes. That
covers the Android half alone: both used one web build. Not tried: building the web client twice, another machine, and
F-Droid's own image. Our two modules are known not to come out the same on different hosts (`sync-client-wasm.sh` in
`pill/crates/office-wasm`), which `Binaries:` in the recipe needs, so phase 2 has to solve that too or let F-Droid sign its own build.

## Before phase 2 can be submitted

1. Decide on each module above.
2. Register the foss signing key with Google (gate `F-04`), and put its SHA-256 in `AllowedAPKSigningKeys` and in
   `pill.link/.well-known/assetlinks.json`, or pairing links will not open this build of the app by themselves.
3. Leave `mobile-v*` tags out of `.github/workflows/mirror.yml` and `deploy-app-pages.yml`: both start on every published
   release, take only `vX.Y.Z` tags, and would fail.
4. Make a `mobile-v` release tag, with `Pill-foss.apk` attached to its GitHub release, and fill in the recipe's commit.
   Publish that release as **not the latest** (`gh release create --latest=false`): the Linux downloads in `README.md` go to
   `releases/latest`.
5. Run the recipe with `fdroid build` on F-Droid's image. It has only been read so far, never run.
