// Saving a file in the apps: the web side (`platform/native.ts`), iOS (`PillNativePlugin.swift`), Android
// (`PillNativePlugin.kt`, `file_paths.xml`) and the method table (`README.md`) kept in step. Neither native side can be
// built here, so their sources are read: every method the web calls is registered on both, both answer with the keys
// the web reads, the limits agree, only the hub's file address is fetched, and the FileProvider shares nothing more
// than the photos it did and the saved files' own folder.
//
//   node --test scripts/file-save-contract.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const MOBILE = resolve(import.meta.dirname, "..");
const read = (p) => readFileSync(join(MOBILE, p), "utf8");
const WEB = readFileSync(resolve(MOBILE, "../client/app/src/platform/native.ts"), "utf8");
const DOWNLOAD = readFileSync(resolve(MOBILE, "../client/app/src/files/download.ts"), "utf8");
const SWIFT = read("ios/PillNativePlugin/PillNativePlugin.swift");
const KOTLIN = read("android/app/src/main/java/dev/pill/app/PillNativePlugin.kt");
const PATHS = read("android/app/src/main/res/xml/file_paths.xml");
const README = read("README.md");

/** Source with `//` and `/* … *\/` comments blanked, so a commented-out line never passes. */
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"\\])\/\/[^\n]*/g, (m, lead) => lead + " ".repeat(m.length - lead.length));

const WEB_METHODS = (() => {
  const m = /export const FILE_SAVE_METHODS = \[([^\]]+)\] as const;/.exec(WEB);
  assert.ok(m, "FILE_SAVE_METHODS in platform/native.ts");
  return [...m[1].matchAll(/"([A-Za-z]+)"/g)].map((x) => x[1]);
})();

test("the web calls exactly the five file-save methods", () => {
  assert.deepEqual(WEB_METHODS, ["fileSaveFromUrl", "fileSaveBegin", "fileSaveChunk", "fileSaveFinish", "fileSaveAbort"]);
  for (const m of WEB_METHODS) assert.match(WEB, new RegExp(`call(?:Save)?\\("${m}"`), `native.ts calls ${m}`);
});

test("iOS registers and implements every one", () => {
  const swift = code(SWIFT);
  for (const m of WEB_METHODS) {
    assert.match(swift, new RegExp(`CAPPluginMethod\\(name: "${m}", returnType: CAPPluginReturnPromise\\)`), `pluginMethods lists ${m}`);
    assert.match(swift, new RegExp(`@objc func ${m}\\(_ call: CAPPluginCall\\)`), `PillNativePlugin.swift implements ${m}`);
  }
});

test("Android implements every one as a plugin method", () => {
  const kt = code(KOTLIN);
  for (const m of WEB_METHODS) assert.match(kt, new RegExp(`@PluginMethod\\s+fun ${m}\\(call: PluginCall\\)`), `PillNativePlugin.kt implements ${m}`);
});

test("the method table names every one, and the event the page listens for", () => {
  for (const m of WEB_METHODS) assert.match(README, new RegExp(`^\\| \`${m}\` \\|`, "m"), `README.md row for ${m}`);
  assert.match(README, /`fileSaveReady` `\{\}`/);
  // "Preparing…" comes down with the event itself, not with a refusal that sends none.
  assert.match(README, /`fileSaveReady` `\{\}` \(once per save, and the page takes its "Preparing…" down: iOS once the share sheet is shown/);
  assert.match(README, /never for a save refused `BUSY`\)/);
  // The iOS sheet's refusals, as `shareOut`'s row says them: a dropped present `BUSY`, no window `UNAVAILABLE`.
  assert.match(README, /^\| `fileSaveFromUrl` \|.*iOS also rejects `BUSY` when the system drops the present, and `UNAVAILABLE` with no view in a window to present from\) \|$/m);
});

test("both apps answer with the keys and values the web reads, and say when the sheet is up", () => {
  // `fileSaveOutcome`: `completed`, and `destination: "downloads"` for a file in Downloads.
  assert.match(WEB, /v\.completed !== true/);
  assert.match(WEB, /v\.destination === "downloads"/);
  assert.match(WEB, /listen\(plugin, "fileSaveReady"/);
  const swift = code(SWIFT);
  assert.match(swift, /call\.resolve\(\["completed": completed, "destination": "share"\]\)/);
  assert.match(swift, /call\.resolve\(\["id": save\.id\]\)/);
  assert.match(swift, /notifyListeners\("fileSaveReady", data: \[:\]\)/);
  const kt = code(KOTLIN);
  assert.match(kt, /put\("completed", true\)\.put\("destination", "downloads"\)/);
  assert.match(kt, /put\("completed", ShareChosenReceiver\.chosen\)\.put\("destination", "share"\)/);
  assert.match(kt, /JSObject\(\)\.put\("id", id\)/);
  assert.equal((kt.match(/notifyListeners\("fileSaveReady", JSObject\(\)\)/g) ?? []).length, 2, "Downloads and the share sheet");
});

test("the limits agree: pieces, a file's size, open saves, a name's length", () => {
  assert.match(WEB, /export const FILE_SAVE_CHUNK = 512 \* 1024;/);
  assert.match(WEB, /export const FILE_SAVE_MOST = 2 \* 1024 \*\* 3;/);
  assert.match(WEB, /const NAME_MOST = 180;/);
  const swift = code(SWIFT);
  assert.match(swift, /static let maxChunk = 1 << 20/, "iOS takes 1 MiB a piece, twice what the web sends");
  assert.match(swift, /static let maxBytes: Int64 = 2 << 30/);
  assert.match(swift, /static let maxOpen = 4/);
  assert.match(swift, /static let maxNameCharacters = 180/);
  const kt = code(KOTLIN);
  assert.match(kt, /MAX_CHUNK = 1 shl 20/);
  assert.match(kt, /MAX_SAVE_BYTES = 2\.0 \* 1024 \* 1024 \* 1024/);
  assert.match(kt, /MAX_OPEN_SAVES = 4/);
  assert.match(kt, /MAX_NAME_CHARS = 180/);
  // The base64 bound each side checks before decoding covers a whole 1 MiB piece.
  const base64Of1MiB = Math.ceil((1 << 20) / 3) * 4;
  assert.ok(((1 << 20) / 3 + 1) * 4 >= base64Of1MiB);
  assert.match(swift, /static let maxChunkBase64 = \(\(1 << 20\) \/ 3 \+ 1\) \* 4/);
  assert.match(kt, /MAX_CHUNK_BASE64 = \(\(1 shl 20\) \/ 3 \+ 1\) \* 4/);
});

test("only the hub's file address is fetched, a redirect only to the same origin, and only its file kept", () => {
  assert.match(WEB, /const STREAM_PATH = \/\\\/files\\\/stream\\\/\[0-9a-f\]\+\$\/;/);
  assert.match(WEB, /if \(!nativeSave \|\| !isStreamFileUrl\(url\)\) return \{ outcome: "failed" \};/);
  const swift = code(SWIFT);
  assert.match(swift, /guard let text = call\.getString\("url"\), let url = FileSave\.streamURL\(text\) else \{/);
  assert.match(swift, /path\.range\(of: "\/files\/stream\/", options: \.backwards\)/);
  assert.match(swift, /c\.user == nil, c\.password == nil, c\.query == nil, c\.fragment == nil/);
  assert.match(swift, /willPerformHTTPRedirection/);
  assert.match(swift, /FileSave\.streamURL\(next\.absoluteString\) != nil, FileSave\.sameOrigin\(origin, next\)/);
  assert.match(swift, /http\.statusCode == 200,\s*http\.value\(forHTTPHeaderField: "Content-Disposition"\) != nil/);
  assert.match(swift, /request\.httpShouldHandleCookies = false/);
  const kt = code(KOTLIN);
  assert.match(kt, /val url = streamUrl\(call\.getString\("url"\)\) \?: return call\.reject\("Not the hub's file address", "BAD_URL"\)/);
  assert.match(kt, /Regex\("\/files\/stream\/\[0-9a-f\]\+\$"\)/);
  assert.match(kt, /conn\.instanceFollowRedirects = false/);
  assert.match(kt, /streamUrl\(next\.toString\(\)\) == null \|\| !sameOrigin\(start, next\)/);
  assert.match(kt, /code != 200 \|\| conn\.getHeaderField\("Content-Disposition"\) == null/);
});

test("names are cleaned on every side the same way: last part, no controls or bidi, no leading dot", () => {
  const bidi = ["200e", "200f", "202a", "202e", "2066", "2069"];
  for (const cp of bidi) {
    assert.match(WEB, new RegExp(`\\\\u${cp}`, "i"), `web drops U+${cp}`);
    assert.match(KOTLIN, new RegExp(`\\\\\\\\u${cp}`, "i"), `Android drops U+${cp}`);
    assert.match(SWIFT, new RegExp(`0x${cp}`, "i"), `iOS drops U+${cp}`);
  }
  assert.match(WEB, /const NAME_SWAP = \/\[<>:"\|\?\*\]\/g;/);
  assert.match(KOTLIN, /Regex\("\[<>:\\"\|\?\*\]"\)/);
  assert.match(SWIFT, /"<>:\\"\|\?\*"\.unicodeScalars\.contains\(scalar\)/);
  assert.match(code(SWIFT), /let name = FileSave\.cleanName\(call\.getString\("name"\)\)/);
  assert.equal((code(KOTLIN).match(/val name = cleanFileName\(call\.getString\("name"\)\)/g) ?? []).length, 2, "fileSaveFromUrl and fileSaveBegin");
  assert.match(WEB, /name: cleanFileName\(name\)/);
});

test("saved files live in their own folder under pill-downloads, and are swept", () => {
  assert.match(code(SWIFT), /appendingPathComponent\("pill-downloads", isDirectory: true\)/);
  assert.match(code(SWIFT), /staleAfter: TimeInterval = 60 \* 60/);
  assert.match(code(KOTLIN), /File\(context\.cacheDir, "pill-downloads"\)/);
  assert.match(code(KOTLIN), /STALE_MS = 60L \* 60 \* 1000/);
});

test("Android writes into Downloads atomically and shares through the FileProvider otherwise", () => {
  const kt = code(KOTLIN);
  assert.match(kt, /Build\.VERSION\.SDK_INT >= 29 && runCatching \{ saveToDownloads\(file, name, mime\) \}/);
  assert.match(kt, /put\(MediaStore\.MediaColumns\.IS_PENDING, 1\)/);
  assert.match(kt, /values\.put\(MediaStore\.MediaColumns\.IS_PENDING, 0\)/);
  assert.match(kt, /MediaStore\.Downloads\.EXTERNAL_CONTENT_URI/);
  assert.match(kt, /FileProvider\.getUriForFile\(context, "\$\{context\.packageName\}\.fileprovider", file\)/);
  assert.match(kt, /addFlags\(Intent\.FLAG_GRANT_READ_URI_PERMISSION\)/);
  assert.match(read("android/app/src/main/AndroidManifest.xml"), /android:authorities="\$\{applicationId\}\.fileprovider"/);
});

test("Android saves under the type it is given, and shares under the file's own", () => {
  for (const m of ["fileSaveFromUrl", "fileSaveBegin"]) {
    assert.match(WEB, new RegExp(`callSave\\("${m}", \\{[^\\n]*\\.\\.\\.\\(typeof shareMime === "string" \\? \\{ shareMime \\} : \\{\\}\\)`), `native.ts passes ${m} shareMime`);
    assert.match(README, new RegExp(`^\\| \`${m}\` \\| \`\\{[^}]*shareMime\\?`, "m"), `README.md says ${m} takes shareMime`);
  }
  const kt = code(KOTLIN);
  assert.equal((kt.match(/val shareMime = shareMimeOf\(call\.getString\("shareMime"\), mime\)/g) ?? []).length, 2, "fileSaveFromUrl and fileSaveBegin");
  assert.match(kt, /deliver\(call, dir, file, name, mime, shareMime\)/);
  assert.match(kt, /deliver\(call, save\.dir, save\.file, save\.name, save\.mime, save\.shareMime\)/);
  assert.match(kt, /saveToDownloads\(file, name, mime\)[\s\S]{0,400}?\n        shareFile\(call, file, name, shareMime\)/);
});

test("the FileProvider shares the camera's photos and the saved files' folder, nothing more", () => {
  const entries = [...PATHS.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<([a-z-]+-path)\s+([^>]*)\/>/g)].map(([, kind, attrs]) => ({
    kind,
    name: /name="([^"]*)"/.exec(attrs)?.[1],
    path: /path="([^"]*)"/.exec(attrs)?.[1],
  }));
  assert.deepEqual(entries, [
    { kind: "external-files-path", name: "capture_images", path: "Pictures/" },
    { kind: "cache-path", name: "pill_downloads", path: "pill-downloads/" },
  ]);
});

test("the page's saver uses the app's save whenever the app has one", () => {
  assert.match(DOWNLOAD, /if \(p\.files\?\.nativeSave\) return "native";/);
  assert.match(DOWNLOAD, /e\.platform\(\)\.files\.saveFromUrl\(/);
  assert.match(DOWNLOAD, /E\(\)\.platform\(\)\.files\.saveBlob\(/);
});

test("one saved file's sheet at a time on each app; a second is refused BUSY before it says it is ready", () => {
  const swift = code(SWIFT);
  /** A method's body, from its signature to its closing brace at method depth. */
  const body = (sig) => {
    const at = swift.indexOf(sig);
    assert.ok(at > 0, sig);
    return swift.slice(at, swift.indexOf("\n    }\n", at));
  };
  // What UIKit needs before a present it would otherwise drop with no completion: nothing presented over the host or
  // the window's root (the SwiftUI host), even on its way out, and the host neither coming nor going.
  const can = body("private static func canPresent(from host: UIViewController, in window: UIWindow) -> Bool {");
  for (const cond of [
    "host.presentedViewController == nil",
    "window.rootViewController?.presentedViewController == nil",
    "!host.isBeingDismissed",
    "!host.isBeingPresented",
  ]) {
    assert.ok(can.includes(cond), `canPresent requires ${cond}`);
  }
  // A presented sheet on its way out is still presented: never waved through by its own isBeingDismissed.
  assert.doesNotMatch(swift, /presentedViewController\??\.isBeingDismissed/);
  // One latch for every sheet of the plugin's: the file's, a plain share's and the scanner's.
  assert.match(swift, /private var presentingSheet = false/);
  assert.doesNotMatch(swift, /presentingFileShare/, "no latch of the file sheet's alone");

  // A present UIKit drops anyway is found presentGrace (15 s) later, and only then: never a sheet still coming up.
  assert.match(swift, /static let presentGrace: TimeInterval = 15\b/);
  const held = body("private func presentHeld(_ controller: UIViewController, from host: UIViewController, presented: @escaping () -> Void,");
  assert.match(held, /let heal = DispatchWorkItem \{\}\s+Self\.healAfterGrace\(heal, host: host, controller: controller, dropped: dropped\)\s+host\.present\(/, "the check armed before the present");
  assert.match(held, /host\.present\(controller, animated: true\) \{\s+heal\.cancel\(\)\s+presented\(\)\s+\}/, "the completion cancels the check");
  const heal = body("private static func healAfterGrace(_ heal: DispatchWorkItem, host: UIViewController, controller: UIViewController,");
  assert.match(heal, /dropped: @escaping \(\) -> Void, at due: DispatchTime\? = nil\) \{/);
  assert.match(heal, /DispatchQueue\.main\.asyncAfter\(deadline: due \?\? DispatchTime\.now\(\) \+ presentGrace\) \{ \[weak host, weak controller\] in\s+guard !heal\.isCancelled else \{ return \}\s+if let controller, controller\.presentingViewController != nil \|\| host\?\.presentedViewController === controller \{\s+return\s+\}/, "a cancelled check, or a sheet up, does nothing");
  // The clock runs on while the app is suspended: a sheet UIKit still holds while the app is not in front gets another
  // grace, never taken for dropped (its file let go) on the app's return. Only a scene there and not in front: a host in
  // no window (a nil state) never re-arms on it, so it cannot wait forever.
  assert.match(heal, /if let host, let controller \{\s+if let state = host\.viewIfLoaded\?\.window\?\.windowScene\?\.activationState, state != \.foregroundActive \{\s+Self\.healAfterGrace\(heal, host: host, controller: controller, dropped: dropped\)\s+return\s+\}/);
  assert.doesNotMatch(heal, /activationState != \.foregroundActive/, "never the optional compared, nil counted as not in front");
  // Back in front lately: a whole grace from that return (a sheet UIKit deferred may only now be coming up), then the
  // check once more; only a sheet gone, or one overdue a full grace in front, is dropped.
  assert.match(heal, /if let back = Self\.lastActive\.map\(\{ \$0 \+ Self\.presentGrace \}\), back > \.now\(\) \{\s+Self\.healAfterGrace\(heal, host: host, controller: controller, dropped: dropped, at: back\)\s+return\s+\}\s+\}\s+dropped\(\)\s+\}\s*$/);
  // `lastActive` is the uptime clock `asyncAfter` keeps (stopped in sleep alike), stamped on every return to the front.
  assert.match(swift, /private static var lastActive: DispatchTime\?\n/);
  assert.match(body("@objc private func didBecomeActive(_ note: Notification) {"), /\{\s+Self\.lastActive = \.now\(\)\s+notifyListeners\("resume"/);
  assert.equal(swift.match(/lastActive = /g).length, 1, "stamped in didBecomeActive alone");
  assert.equal(swift.split(/\.present\(\w+, animated:/).length, 2, "every sheet presents through presentHeld alone");

  /** A sheet's guards and answers: a host in a window, then the latch and canPresent, held just before presentHeld. */
  const guarded = (fn, { discard }) => {
    const windowAt = fn.indexOf("guard let host = self.bridge?.viewController, let window = host.viewIfLoaded?.window else {") >= 0
      ? fn.indexOf("guard let host = self.bridge?.viewController, let window = host.viewIfLoaded?.window else {")
      : fn.indexOf("guard let host = bridge?.viewController, let window = host.viewIfLoaded?.window else {");
    const guardAt = fn.search(/guard !(self\.)?presentingSheet, Self\.canPresent\(from: host, in: window\) else \{/);
    const setAt = fn.search(/(self\.)?presentingSheet = true/);
    const presentAt = fn.search(/heal = (self\.)?presentHeld\(/);
    assert.ok(windowAt > 0, "a host in a window, or UNAVAILABLE");
    assert.match(fn.slice(windowAt, windowAt + 220), new RegExp(`${discard ? "FileSave\\.discard\\(file\\)\\s+" : ""}call\\.reject\\("No view to present from", "UNAVAILABLE"\\)`));
    assert.ok(guardAt > windowAt, "the latch and canPresent checked");
    assert.match(fn.slice(guardAt, guardAt + 200), new RegExp(`${discard ? "FileSave\\.discard\\(file\\)\\s+" : ""}call\\.reject\\("Another sheet is open", "BUSY"\\)`));
    assert.ok(setAt > guardAt && presentAt > setAt, "latch held only once allowed, before the present");
    return fn.slice(presentAt);
  };

  // The saved file's sheet.
  const presentFile = body("private func presentFile(_ file: URL, _ call: CAPPluginCall) {");
  const fileHeld = guarded(presentFile, { discard: true });
  assert.match(presentFile, /sheet\.completionWithItemsHandler = \{ \[weak self\] _, completed, _, _ in\s+heal\?\.cancel\(\)\s+heal = nil\s+guard !answered else \{ return \}\s+answered = true\s+self\?\.presentingSheet = false\s+if !completed \{ FileSave\.discard\(file\) \}\s+call\.resolve\(\["completed": completed, "destination": "share"\]\)/, "a shared file stays for the extension reading it");
  // Ready is said from the present's completion, once UIKit has the (deferred) share sheet up.
  assert.match(fileHeld, /^heal = self\.presentHeld\(sheet, from: host, presented: \{ \[weak self\] in\s+self\?\.notifyListeners\("fileSaveReady", data: \[:\]\)\s+\}, dropped: \{ \[weak self\] in\s+guard !answered else \{ return \}\s+answered = true\s+self\?\.presentingSheet = false\s+FileSave\.discard\(file\)\s+call\.reject\("Another sheet is open", "BUSY"\)\s+\}\)/);
  assert.equal(presentFile.split('notifyListeners("fileSaveReady"').length, 2, "ready said once, from the completion");
  // Regression guard: the share sheet presents asynchronously, so its presenter is nil right after `present` returns; a
  // check of it there refused (and deleted) every save while the sheet still opened on the deleted file. Only the
  // delayed check in presentHeld reads a presenter.
  assert.doesNotMatch(swift, /sheet\.presentingViewController/, "never checks the sheet's presenter after present");

  // A plain share holds to the same rules and latch, so its promise never hangs on a dropped present.
  const shareOut = body("@objc func shareOut(_ call: CAPPluginCall) {");
  const shareHeld = guarded(shareOut, { discard: false });
  assert.match(shareOut, /sheet\.completionWithItemsHandler = \{ \[weak self\] _, completed, _, _ in\s+heal\?\.cancel\(\)\s+heal = nil\s+guard !answered else \{ return \}\s+answered = true\s+self\?\.presentingSheet = false\s+call\.resolve\(\["completed": completed\]\)/);
  assert.match(shareHeld, /^heal = self\.presentHeld\(sheet, from: host, presented: \{\}, dropped: \{ \[weak self\] in\s+guard !answered else \{ return \}\s+answered = true\s+self\?\.presentingSheet = false\s+call\.reject\("Another sheet is open", "BUSY"\)/);

  // The scanner waits behind any sheet, holds the latch while up, and lets it go however it ends.
  const scanner = body("private func presentScanner(_ call: CAPPluginCall) {");
  const scanHeld = guarded(scanner, { discard: false });
  assert.match(scanner, /scanner\.onFinish = \{ \[weak self, weak scanner\] text in\s+heal\?\.cancel\(\)\s+heal = nil\s+scanner\?\.dismiss\(animated: true\)\s+self\?\.presentingSheet = false\s+self\?\.scanCall = nil\s+call\.resolve/);
  assert.match(scanHeld, /^heal = presentHeld\(scanner, from: host, presented: \{\}, dropped: \{ \[weak self, weak scanner\] in\s+scanner\?\.onFinish = nil\s+self\?\.presentingSheet = false\s+self\?\.scanCall = nil\s+call\.reject\("Another sheet is open", "BUSY"\)/);
  const kt = code(KOTLIN);
  const ktGuard = kt.indexOf("if (!fileShareInFlight.compareAndSet(false, true)) {");
  assert.ok(ktGuard > 0, "Android guards the chooser");
  assert.match(kt.slice(ktGuard, ktGuard + 200), /call\.reject\("Another sheet is open", "BUSY"\)/);
  assert.ok(ktGuard < kt.indexOf('notifyListeners("fileSaveReady", JSObject())\n                startActivityForResult'), "refused before fileSaveReady");
  assert.match(kt, /private fun fileShareResult\(call: PluginCall\?[^\n]*\{\n\s+fileShareInFlight\.set\(false\)/);
});

test("an open save no piece reaches for 15 minutes is let go; fetches never hold up pieces", () => {
  assert.match(code(SWIFT), /static let idleAfter: TimeInterval = 15 \* 60/);
  assert.match(code(SWIFT), /for \(id, save\) in fileSaves where save\.lastTouch < cutoff/);
  assert.match(code(KOTLIN), /IDLE_MS = 15L \* 60 \* 1000/);
  assert.match(code(KOTLIN), /if \(save\.lastTouch < idle && fileSaves\.remove\(id, save\)\) save\.discard\(\)/);
  assert.match(code(KOTLIN), /private val fileFetch: ExecutorService = Executors\.newFixedThreadPool\(2\)/);
  assert.match(code(KOTLIN), /fileIo\.execute \{ sweepDownloads\(\) \}\s+fileFetch\.execute \{/);
});

test("Android never sweeps the folder a long fetch is still writing", () => {
  const kt = code(KOTLIN);
  assert.match(kt, /private val activeFetches: MutableSet<String> = ConcurrentHashMap\.newKeySet\(\)/);
  assert.match(kt, /activeFetches\.add\(id\)\s+var dir: File\? = null\s+try \{\s+dir = newSaveDir\(id\)/);
  assert.match(kt, /\} finally \{\s+activeFetches\.remove\(id\)\s+\}/);
  assert.match(kt, /!fileSaves\.containsKey\(dir\.name\) && !activeFetches\.contains\(dir\.name\) && dir\.lastModified\(\) < cutoff/);
});
