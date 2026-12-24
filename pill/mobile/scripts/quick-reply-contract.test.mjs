// IM-3: the lock-screen reply to the assistant's In-app message, kept in step across the shells as text (neither native
// side can be built here): the plugin methods and their README rows, the event the page listens for, the iOS category
// and action ids (and the desktop's), the native-only queue keys, and the bounds every side keeps.
//
//   node --test scripts/quick-reply-contract.test.mjs      (in pill/mobile)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MOBILE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(resolve(MOBILE, p), "utf8");
const swiftPlugin = read("ios/PillNativePlugin/PillNativePlugin.swift");
const kotlinPlugin = read("android/app/src/main/java/dev/pill/app/PillNativePlugin.kt");
const README = read("README.md");
const native = read("../client/app/src/platform/native.ts");
const quickReplyTs = read("../client/app/src/platform/quickReply.ts");
const presentation = read("ios/PillCore/Sources/PillCore/PushPresentation.swift");
const categories = read("ios/PillCore/Sources/PillCore/PillNotificationCategories.swift");
const keychain = read("ios/PillCore/Sources/PillCore/AppGroupKeychain.swift");
const swiftReply = read("ios/PillCore/Sources/PillCore/QuickReply.swift");
const swiftPayload = read("ios/PillCore/Sources/PillCore/PushPayload.swift");
const kotlinReply = read("android/app/src/main/java/dev/pill/app/QuickReply.kt");
const kotlinPayload = read("android/app/src/main/java/dev/pill/app/PushPayload.kt");
const vault = read("android/app/src/main/java/dev/pill/app/KeystoreVault.kt");
const manifest = read("android/app/src/main/AndroidManifest.xml");
const handler = read("ios/App/App/QuickApproveHandler.swift");
const nse = read("ios/PillNotificationService/NotificationService.swift");
const macos = read("../desktop/src/notify/macos.rs");
const desktopNotify = read("../desktop/src/notify.rs");

const METHODS = ["quickRepliesRead", "quickRepliesDone"];

test("both plugins offer the reply methods the web calls, and the README says them", () => {
  for (const m of METHODS) {
    assert.match(swiftPlugin, new RegExp(`CAPPluginMethod\\(name: "${m}", returnType: CAPPluginReturnPromise\\)`), `pluginMethods lists ${m}`);
    assert.match(swiftPlugin, new RegExp(`@objc func ${m}\\(_ call: CAPPluginCall\\)`), `PillNativePlugin.swift implements ${m}`);
    assert.match(kotlinPlugin, new RegExp(`@PluginMethod\\s+fun ${m}\\(call: PluginCall\\)`), `PillNativePlugin.kt implements ${m}`);
    assert.match(native, new RegExp(`call\\("${m}"`), `native.ts calls ${m}`);
    assert.match(README, new RegExp(`^\\| \`${m}\` \\|`, "m"), `README.md row for ${m}`);
  }
  // The event the page listens for, sent by both.
  assert.match(native, /listen\(plugin, "quickReply"/);
  assert.match(swiftPlugin, /notifyListeners\("quickReply"/);
  assert.match(kotlinPlugin, /notifyListeners\("quickReply"/);
  assert.match(README, /`quickReply` `\{\}`/);
});

test("the category and action ids, and the handle key, are one on iOS and the desktop", () => {
  assert.match(presentation, /inAppCategory = "PILL_IN_APP_ASSISTANT"/);
  assert.match(presentation, /replyAction = "PILL_IN_APP_REPLY"/);
  assert.match(presentation, /quickReplyHandle = "pill_qr_handle"/);
  assert.match(categories, /UNTextInputNotificationAction\(\s*identifier: PushPresentation\.replyAction/);
  assert.match(categories, /options: \[\.authenticationRequired\]/);
  assert.match(categories, /setNotificationCategories\(\[ask, inApp\]\)/);
  assert.match(macos, /REPLY_CATEGORY: &str = "PILL_IN_APP_ASSISTANT"/);
  assert.match(macos, /REPLY_ACTION: &str = "PILL_IN_APP_REPLY"/);
  // Each reply field asks for the device unlocked, the Mac's too.
  assert.match(macos, /UNNotificationActionOptions::AuthenticationRequired/);
  // The extension records the channel; the app's handler answers the action.
  assert.match(nse, /recordingQuickReply\(in: QuickReplyPending\(store: store\), pairedHub: pairedHub\)/);
  assert.match(handler, /case PushPresentation\.replyAction:/);
  assert.match(handler, /UNTextInputNotificationResponse/);
});

test("the queues are native-only and bounded alike everywhere", () => {
  assert.match(keychain, /quickReplies = "qa\.replies"/);
  assert.match(keychain, /quickReplyPending = "qa\.reply_pending"/);
  assert.match(vault, /QR_QUEUE = "qa\.replies"/);
  assert.match(keychain, /nativePrefixes = \["push\.", "qa\.", "share\."\]/);
  assert.match(native, /NATIVE_ONLY_KEYS = \/\^\(push\|qa\|share\)\\\.\//);
  const bound = (src, re) => Number((src.match(re) ?? [])[1]);
  assert.equal(bound(quickReplyTs, /MAX_REPLY_TEXT = (\d+)/), 4000);
  assert.equal(bound(swiftReply, /maxText = (\d+)/), 4000);
  assert.equal(bound(kotlinReply, /MAX_TEXT = (\d+)/), 4000);
  assert.equal(bound(desktopNotify, /REPLY_TEXT_MAX: usize = (\d+)/), 4000);
  assert.equal(bound(quickReplyTs, /MOST_REPLIES = (\d+)/), 50);
  assert.equal(bound(swiftReply, /maxEntries = (\d+)/), 50);
  assert.equal(bound(kotlinReply, /const val MAX = (\d+)/), 50);
  assert.equal(bound(desktopNotify, /REPLIES_MOST: usize = (\d+)/), 50);
  assert.equal(bound(quickReplyTs, /MAX_REPLY_CHANNEL = (\d+)/), 64);
  assert.equal(bound(swiftPayload, /maxReplyChannel = (\d+)/), 64);
  assert.equal(bound(kotlinPayload, /MAX_REPLY_CHANNEL = (\d+)/), 64);
  assert.equal(bound(desktopNotify, /REPLY_CHANNEL_MAX: usize = (\d+)/), 64);
  assert.equal(bound(quickReplyTs, /MAX_REPLY_PLACEHOLDER = (\d+)/), 128);
  assert.equal(bound(swiftPayload, /maxReplyPlaceholder = (\d+)/), 128);
  assert.equal(bound(kotlinPayload, /MAX_REPLY_PLACEHOLDER = (\d+)/), 128);
  assert.equal(bound(desktopNotify, /REPLY_PLACEHOLDER_MAX: usize = (\d+)/), 128);
  // A reply not handed to the hub in 7 days goes, on every shell: the desktop's and Android's in ms, iOS's queue in s.
  const product = (src, re) => {
    const m = src.match(re);
    assert.ok(m, `${re} found`);
    return m[1].split("*").reduce((n, f) => n * Number(f.trim().replace(/_/g, "").replace(/L$/, "")), 1);
  };
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  assert.equal(product(desktopNotify, /pub const REPLY_KEPT_MS: u64 = ([\d_* L]+);/), WEEK_MS);
  assert.equal(product(kotlinReply, /const val MAX_AGE_MS = ([\d_* L]+)\n/), WEEK_MS);
  const queueAt = swiftReply.indexOf("public final class QuickReplyQueue");
  assert.notEqual(queueAt, -1, "QuickReplyQueue found");
  const swiftQueue = swiftReply.slice(queueAt);
  assert.equal(product(swiftQueue, /static let maxAge: TimeInterval = ([\d_* ]+)\n/) * 1000, WEEK_MS);
  // The command id a reply is sent under, the hub's replay key.
  assert.match(quickReplyTs, /return `qr_\$\{clientMsgId\}`;/);
});

test("Android's reply receiver is Pill's own and needs the device unlocked", () => {
  assert.match(manifest, /<receiver\s+android:name="\.QuickReplyReceiver"\s+android:exported="false" \/>/);
  const notifications = read("android/app/src/main/java/dev/pill/app/PillNotifications.kt");
  assert.match(notifications, /Intent\(context, QuickReplyReceiver::class\.java\)/);
  assert.match(notifications, /\.setAuthenticationRequired\(true\)/);
  assert.match(notifications, /RemoteInput\.Builder\(KEY_REPLY_TEXT\)/);
  const receiver = read("android/app/src/main/java/dev/pill/app/QuickReplyReceiver.kt");
  assert.match(receiver, /Build\.VERSION\.SDK_INT < 31 && app\.getSystemService\(KeyguardManager::class\.java\)\?\.isDeviceLocked != false/);
});

test("every shell binds a reply to the paired hub, hands it with its hubId, and wipes on unpair or another hub", () => {
  const notifications = read("android/app/src/main/java/dev/pill/app/PillNotifications.kt");
  // The page drops a reply that names no hub, or another.
  assert.match(quickReplyTs, /REPLY_HUB_ID\.test\(hubId\)/);
  // iOS: the handle and the queued reply carry the hub; reads give the paired hub's alone; register and unregister wipe.
  assert.match(swiftReply, /public let hubId: String/);
  assert.match(swiftPlugin, /replies\.all\(for: pairedHub\)/);
  assert.match(swiftPlugin, /QuickReplyBinding\.bind\(hubId: hubId, in: store\)/);
  assert.match(swiftPlugin, /QuickReplyBinding\.forget\(in: store\)/);
  // Android: the hub rides in the PendingIntent; reads give the paired hub's alone; register and unregister wipe.
  assert.match(notifications, /putExtra\(EXTRA_HUB_ID, hubId\)/);
  assert.match(kotlinReply, /\.put\("hubId", e\.hubId\)/);
  assert.match(kotlinPlugin, /forHub\(vault\.get\(KeystoreVault\.PUSH_HUB_ID\)\)/);
  assert.match(kotlinPlugin, /QuickReplyQueue\.wipesOnPair\(/);
  assert.match(kotlinPlugin, /QuickReplyQueue\(vault\)\.clear\(\)/);
  // Desktop: the field names the hub, the notification carries it back, the shell reads one hub's.
  assert.match(desktopNotify, /pub hub_id: Option<String>/);
  assert.match(macos, /USER_INFO_REPLY_HUB: &str = "reply_hub"/);
  assert.match(desktopNotify, /fn pill_notify_quick_replies<R: Runtime>\(app: AppHandle<R>, webview: tauri::Webview<R>, hub_id: String\)/);
  assert.match(README, /hubId \}\] \}/);
});

test("a store that cannot be read is refused on both apps (the page reads null, not none), and a stale hub's follow-up opens no chat", () => {
  const body = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
  // iOS: the paired hub and the queue read with `try`, never `try?`; a failure rejects, as Android's Keystore does.
  const iosRead = body(swiftPlugin, "@objc func quickRepliesRead(", "@objc func quickRepliesDone(");
  assert.match(iosRead, /let pairedHub = try store\.string\(for: PillKeys\.pushHubId\)/);
  assert.doesNotMatch(iosRead, /try\?/);
  assert.match(iosRead, /call\.reject\("The replies could not be read", "KEYCHAIN", error\)/);
  assert.match(swiftReply, /public func all\(for pairedHub: String\?\) throws -> \[QuickReplyEntry\]/);
  const androidRead = body(kotlinPlugin, "fun quickRepliesRead(", "fun quickRepliesDone(");
  assert.match(androidRead, /call\.reject\("The replies could not be read", "KEYSTORE", e\)/);
  // A rejected call reads as null in the web bridge, which keeps its wait.
  assert.match(body(native, "const call = async (method", "const callSave"), /catch \{\s*return null;\s*\}/);
  // A refused reply's follow-up keeps the chat only for the hub still paired.
  assert.match(swiftReply, /QuickReplyBinding\.isPaired\(record\.hubId, pairedHub\) else \{ return \.open\(nil\) \}/);
  assert.match(handler, /case \.open\(let chat\):[\s\S]*?followUpUserInfo\(replacing: info, link: chat\)/);
  const receiver = read("android/app/src/main/java/dev/pill/app/QuickReplyReceiver.kt");
  // Both follow-ups (refused, and locked before Android 12) check the hub paired now, read off the main thread; a
  // Keystore that cannot be read gives no hub, so no chat.
  assert.equal(receiver.match(/QuickReplyQueue\.followUpLink\(link, hubId, pairedHub\(context\)\)/g)?.length, 2);
  assert.match(receiver, /fun pairedHub\(context: Context\): String\? = QuickReplyQueue\.pairedHubOrNull \{/);
  assert.match(kotlinReply, /fun pairedHubOrNull\(open: \(\) -> QuickReplyQueue\): String\? = try \{[\s\S]*?catch \(_: Exception\) \{\s*null\s*\}/);
  assert.match(receiver, /scope\.launch \{[\s\S]*?if \(locked\) unlockToReply\(app, tag, hubId, link\)/);
  // iOS: the extension names the hub a reply's notification was shown for, so a handle gone still keeps the paired
  // hub's chat, never another's.
  assert.match(presentation, /out\.userInfo\[InfoKey\.hubId\] = pairedHub/);
  assert.match(swiftReply, /userInfo\[PushPresentation\.InfoKey\.hubId\] as\? String/);
  assert.match(swiftReply, /\.open\(QuickReplyBinding\.isPaired\(shownFor, pairedHub\) \? link : nil\)/);
  assert.match(receiver, /showReplyFollowUp\(context, tag, chat, R\.string\.notification_open_to_reply\)/);
});

test("Android: a reply sent ends the Direct Reply extension with a silent update that goes by itself, never a cancel", () => {
  const notifications = read("android/app/src/main/java/dev/pill/app/PillNotifications.kt");
  const receiver = read("android/app/src/main/java/dev/pill/app/QuickReplyReceiver.kt");
  const strings = read("android/app/src/main/res/values/strings.xml");
  // Android 15 refuses a cancel while FLAG_LIFETIME_EXTENDED_BY_DIRECT_REPLY holds (notification_cancel_prevented).
  assert.match(receiver, /QuickReplyRelay\.Result\.SENT -> PillNotifications\.finishReply\(context, tag\)/);
  assert.doesNotMatch(receiver, /Result\.SENT -> PillNotifications\.cancel/);
  const body = notifications.slice(notifications.indexOf("fun finishReply("), notifications.indexOf("fun cancel("));
  assert.ok(body.length > 0, "finishReply comes before cancel");
  assert.match(body, /setOnlyAlertOnce\(true\)/);
  assert.match(body, /setSilent\(true\)/);
  assert.match(body, /setTimeoutAfter\(REPLY_SENT_DISMISS_MS\)/);
  assert.match(body, /R\.string\.notification_reply_sent/);
  assert.doesNotMatch(body, /cancel\(/);
  // Never on a channel the person turned off: the update would be dropped, and the notification stay held.
  assert.match(body, /base\(context, replyChannel\(context, tag\)\)/);
  const followUp = notifications.slice(notifications.indexOf("fun showReplyFollowUp("), notifications.indexOf("fun showLocal("));
  assert.match(followUp, /base\(context, replyChannel\(context, tag\)\)/);
  assert.match(notifications, /importance == NotificationManager\.IMPORTANCE_NONE/);
  const ms = Number((notifications.match(/REPLY_SENT_DISMISS_MS = ([\d_]+)L/) ?? [])[1]?.replace(/_/g, ""));
  assert.ok(ms >= 1000, `REPLY_SENT_DISMISS_MS ${ms} outlasts the system's post of the update`);
  assert.match(strings, /<string name="notification_reply_sent">Reply sent<\/string>/);
});
