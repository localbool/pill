//! The words the shell itself draws (the Menu Bar's menu and tooltip, the
//! Mac's menus, a notification's buttons, who has a shortcut, the page saying
//! Pill could not start, the page a sign-in leaves the browser on), in
//! English, Simplified Chinese and Traditional Chinese. Each language is written on its own, by
//! the wiki's locked glossary (`architecture/i18n-chinese-localization/glossary`).
//! What is logged, and what a command refuses with, stays in English: the
//! page reads a refusal's words (`nativeSaid`) and says its own.
//!
//! The page's `<html lang>` says which language it is in: the script in the
//! main window watches it (`script::LANG`) and tells the shell
//! (`set_app_locale`), and what the shell has up is drawn again at once.
//! Until a page has been in Chinese, the shell is in English whatever the
//! system is in: the app offers Chinese only where its hub does
//! (`feat:i18n_chinese`), and the shell is never ahead of it. What was said
//! is kept (`tray::Prefs::locale`), so the next launch opens in it.
//! `PILL_I18N_CHINESE=1`, as the phones' builds take it, opens a shell with
//! nothing kept in the system's language instead, until the page says its own.

use std::ffi::OsStr;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Mutex;

use serde::{Serialize, Serializer};
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

use crate::notify::MAIN;

/// Set to `1`, the shell may open in the system's language before any page has said one.
const CHINESE_ENV: &str = "PILL_I18N_CHINESE";

/// The command the hub's page may call, as `build.rs` names it.
pub const COMMANDS: &[&str] = &["set_app_locale"];

/// A language the shell is written in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DesktopLocale {
    En,
    ZhCn,
    ZhTw,
}

impl DesktopLocale {
    #[cfg(test)]
    pub const ALL: [DesktopLocale; 3] = [DesktopLocale::En, DesktopLocale::ZhCn, DesktopLocale::ZhTw];

    /// As the page and the preferences name it.
    pub fn tag(self) -> &'static str {
        match self {
            DesktopLocale::En => "en",
            DesktopLocale::ZhCn => "zh-CN",
            DesktopLocale::ZhTw => "zh-TW",
        }
    }

    /// As a page's `lang` says it: by script, which is what picks the font.
    pub fn lang(self) -> &'static str {
        match self {
            DesktopLocale::En => "en",
            DesktopLocale::ZhCn => "zh-Hans",
            DesktopLocale::ZhTw => "zh-Hant",
        }
    }

    /// The language for a system's own name for one (`zh-Hant-HK`,
    /// `zh_TW.UTF-8`, `en-US`). A script named goes before the region
    /// (`zh-Hans-HK` is Simplified); a language not written here is English.
    pub fn from_system(tag: &str) -> DesktopLocale {
        let tag = tag.trim().split(['.', '@']).next().unwrap_or_default().to_ascii_lowercase();
        let mut parts = tag.split(['-', '_']);
        if parts.next() != Some("zh") {
            return DesktopLocale::En;
        }
        let rest: Vec<&str> = parts.collect();
        let has = |names: &[&str]| rest.iter().any(|part| names.contains(part));
        if has(&["hans"]) {
            DesktopLocale::ZhCn
        } else if has(&["hant", "tw", "hk", "mo"]) {
            DesktopLocale::ZhTw
        } else {
            DesktopLocale::ZhCn
        }
    }

    fn from_index(index: u8) -> DesktopLocale {
        match index {
            1 => DesktopLocale::ZhCn,
            2 => DesktopLocale::ZhTw,
            _ => DesktopLocale::En,
        }
    }
}

/// What was asked for: one language, or the system's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Choice {
    System,
    Of(DesktopLocale),
}

impl Choice {
    /// `en`, `zh-CN`, `zh-TW` or `auto`, exactly; none is `auto`.
    pub fn parse(name: Option<&str>) -> Option<Choice> {
        match name {
            None | Some("auto") => Some(Choice::System),
            Some("en") => Some(Choice::Of(DesktopLocale::En)),
            Some("zh-CN") => Some(Choice::Of(DesktopLocale::ZhCn)),
            Some("zh-TW") => Some(Choice::Of(DesktopLocale::ZhTw)),
            Some(_) => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Choice::System => "auto",
            Choice::Of(locale) => locale.tag(),
        }
    }

    pub fn locale(self) -> DesktopLocale {
        match self {
            Choice::System => os_locale(),
            Choice::Of(locale) => locale,
        }
    }
}

/// The language the shell is in now: its place in `DesktopLocale`.
static CURRENT: AtomicU8 = AtomicU8::new(DesktopLocale::En as u8);

pub fn current() -> DesktopLocale {
    DesktopLocale::from_index(CURRENT.load(Ordering::SeqCst))
}

/// From here on the shell is in `locale`: the one it was in.
pub fn set_current(locale: DesktopLocale) -> DesktopLocale {
    DesktopLocale::from_index(CURRENT.swap(locale as u8, Ordering::SeqCst))
}

/// The language the person has the system in: English when it cannot be read.
pub fn os_locale() -> DesktopLocale {
    system_tag().map_or(DesktopLocale::En, |tag| DesktopLocale::from_system(&tag))
}

/// The language to open in while none is kept: English, or the system's where `PILL_I18N_CHINESE` is `1`.
pub fn unsaid() -> DesktopLocale {
    unsaid_with(std::env::var_os(CHINESE_ENV).as_deref(), os_locale)
}

fn unsaid_with(set: Option<&OsStr>, system: impl FnOnce() -> DesktopLocale) -> DesktopLocale {
    if set.is_some_and(|set| set == "1") {
        system()
    } else {
        DesktopLocale::En
    }
}

/// The first of the Mac's preferred languages (`zh-Hant-TW`).
#[cfg(target_os = "macos")]
fn system_tag() -> Option<String> {
    objc2_foundation::NSLocale::preferredLanguages().firstObject().map(|tag| tag.to_string())
}

/// The first of Windows' display languages (`zh-TW`).
#[cfg(windows)]
fn system_tag() -> Option<String> {
    use windows_sys::Win32::Globalization::{GetUserPreferredUILanguages, MUI_LANGUAGE_NAME};
    let (mut count, mut len) = (0u32, 0u32);
    // SAFETY: no buffer: only the length wanted is written.
    if unsafe { GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, std::ptr::null_mut(), &mut len) } == 0 || len == 0 {
        return None;
    }
    let mut names = vec![0u16; len as usize];
    // SAFETY: a buffer of `len` characters, which the call never writes past.
    if unsafe { GetUserPreferredUILanguages(MUI_LANGUAGE_NAME, &mut count, names.as_mut_ptr(), &mut len) } == 0 {
        return None;
    }
    names.split(|c| *c == 0).next().filter(|first| !first.is_empty()).map(String::from_utf16_lossy)
}

#[cfg(not(any(target_os = "macos", windows)))]
fn system_tag() -> Option<String> {
    env_tag(|name| std::env::var(name).ok())
}

/// The language messages are in by POSIX's variables: the first one set, in
/// this order, decides.
#[cfg_attr(any(target_os = "macos", windows), allow(dead_code))]
fn env_tag(var: impl Fn(&str) -> Option<String>) -> Option<String> {
    ["LC_ALL", "LC_MESSAGES", "LANG"].iter().find_map(|name| var(name).filter(|value| !value.is_empty()))
}

/// The words: each key with its English, Simplified and Traditional Chinese.
/// A key without all three does not compile.
macro_rules! words {
    ($($key:ident: $en:expr, $cn:expr, $tw:expr;)+) => {
        // Some are one system's alone.
        #[allow(dead_code)]
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum T {
            $($key,)+
        }

        impl T {
            #[cfg(test)]
            pub const ALL: &'static [T] = &[$(T::$key,)+];

            pub fn of(self, locale: DesktopLocale) -> &'static str {
                let [en, cn, tw] = match self {
                    $(T::$key => [$en, $cn, $tw],)+
                };
                match locale {
                    DesktopLocale::En => en,
                    DesktopLocale::ZhCn => cn,
                    DesktopLocale::ZhTw => tw,
                }
            }
        }
    };
}

words! {
    // The Menu Bar's menu (`tray`).
    OpenPill: "Open Pill", "打开 Pill", "開啟 Pill";
    QuickCapture: "Quick Capture", "快速记录", "快速記錄";
    Settings: "Settings…", "设置…", "設定…";
    QuitPill: "Quit Pill", "退出 Pill", "結束 Pill";
    // Its tooltip: threads that run, asks that wait.
    TooltipLead: "Pill — ", "Pill：", "Pill：";
    TooltipJoin: ", ", "，", "，";
    Running: "{n} running", "{n}个工作中", "{n}個工作中";
    Waiting: "{n} waiting", "{n}个等待中", "{n}個等待中";
    // The Mac's menus (`menu_bar`), in Apple's own words where the glossary has none.
    AboutPill: "About Pill", "关于 Pill", "關於 Pill";
    Services: "Services", "服务", "服務";
    HidePill: "Hide Pill", "隐藏 Pill", "隱藏 Pill";
    HideOthers: "Hide Others", "隐藏其他", "隱藏其他";
    File: "File", "文件", "檔案";
    CloseWindow: "Close Window", "关闭窗口", "關閉視窗";
    Edit: "Edit", "编辑", "編輯";
    Undo: "Undo", "撤销", "復原";
    Redo: "Redo", "重做", "重做";
    Cut: "Cut", "剪切", "剪下";
    Copy: "Copy", "复制", "複製";
    Paste: "Paste", "粘贴", "貼上";
    SelectAll: "Select All", "全选", "全選";
    View: "View", "显示", "顯示方式";
    FullScreen: "Toggle Full Screen", "切换全屏", "切換全螢幕";
    Window: "Window", "窗口", "視窗";
    Minimize: "Minimize", "最小化", "縮到最小";
    Zoom: "Zoom", "缩放", "縮放";
    Help: "Help", "帮助", "輔助說明";
    // A notification's click and its reply field (`notify`).
    NotifyOpen: "Open", "打开", "開啟";
    NotifyReply: "Reply", "回复", "回覆";
    NotifyMessage: "Message", "消息", "訊息";
    NotifySend: "Send", "发送", "傳送";
    // A pop-out's title when the page names none (`windows`).
    Deliverable: "Deliverable", "交付物", "交付成果";
    InboxAsk: "Inbox Ask", "收件箱请求", "收件匣請求";
    Thread: "Thread", "会话", "對話串";
    // The page saying Pill could not start (`ui/index.html`).
    CouldNotStart: "Pill could not start", "Pill 未能启动", "Pill 未能啟動";
    TryAgain: "Try again", "重试", "再試一次";
    // Who has a shortcut the system keeps (`hotkey`), said in Settings: by the system's own names. Those the Mac's
    // menus have too are theirs, above.
    Spotlight: "Spotlight", "聚焦", "Spotlight";
    InputSources: "Input Sources", "输入法", "輸入方式";
    EmojiSymbols: "Emoji & Symbols", "表情与符号", "表情符號和其他符號";
    AppSwitcher: "App Switcher", "切换应用", "切換應用程式";
    WindowSwitcher: "Window Switcher", "切换窗口", "切換視窗";
    Quit: "Quit", "退出", "結束";
    Hide: "Hide", "隐藏", "隱藏";
    LockScreen: "Lock Screen", "锁定屏幕", "鎖定螢幕";
    Screenshot: "Screenshot", "截屏", "截圖";
    System: "System", "系统", "系統";
    // The page a sign-in leaves the browser on: its English is the phones' and the hub's too, held alike by their tests.
    SignInReceived: crate::oauth_capture::RECEIVED.0, "已收到登录信息", "已收到登入資訊";
    SignInCancelled: crate::oauth_capture::CANCELLED.0, "已取消登录", "已取消登入";
    SignInFailed: crate::oauth_capture::FAILED.0, "登录失败", "登入失敗";
    SignInReturn: crate::oauth_capture::RECEIVED.1, "可以关闭此标签页，返回 Pill。", "可以關閉此分頁，返回 Pill。";
    SignInAgain: crate::oauth_capture::FAILED.1, "可以关闭此标签页，在 Pill 中重试。", "可以關閉此分頁，在 Pill 中再試一次。";
    // Pill's AppImage in the applications menu (`appimage`).
    AppComment: "Self-hosted AI workspace", "自托管 AI 工作区", "自行架設的 AI 工作區";
}

/// `key` in the language the shell is in now.
pub fn t(key: T) -> &'static str {
    key.of(current())
}

/// To the page a word is said in the language the shell is in as it is sent, whenever it was come to.
impl Serialize for T {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(t(*self))
    }
}

/// `key` with its `{n}` as a number. The Chinese is written with no space
/// beside the placeholder (the glossary's rule): one is put between the
/// number and a Chinese character here.
pub fn count(key: T, locale: DesktopLocale, n: u32) -> String {
    let words = key.of(locale);
    let Some((before, after)) = words.split_once("{n}") else { return words.to_owned() };
    let gap = |beside: Option<char>| if beside.is_some_and(is_hanzi) { " " } else { "" };
    format!("{before}{}{n}{}{after}", gap(before.chars().next_back()), gap(after.chars().next()))
}

fn is_hanzi(c: char) -> bool {
    matches!(c, '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}')
}

/// The page is in `locale` now (`en`, `zh-CN`, `zh-TW`; `auto` or none, the
/// system's): what the shell has up is drawn again in it, and the next launch
/// opens in it. English, with nothing kept and the shell in it already, says
/// nothing new and changes nothing. Answers the language the shell is in. For the hub's
/// page in the main window alone.
#[tauri::command]
pub async fn set_app_locale(window: WebviewWindow, app: AppHandle, locale: Option<String>) -> Result<&'static str, String> {
    let port = app.state::<crate::Shell>().workspace.port()?;
    let url = window.url().map_err(|_| "no page".to_owned())?;
    if !crate::host_proof::is_allowed_caller(window.label(), &url, port) {
        return Err("not allowed".to_owned());
    }
    let choice = Choice::parse(locale.as_deref()).ok_or_else(|| "not a language Pill is in".to_owned())?;
    let taken = choice.locale();
    match crate::tray::take_locale(&app, choice, taken) {
        None => return Ok(current().tag()),
        Some(was) if was != taken => crate::tray::on_main(&app, redraw).await?,
        Some(_) => {}
    }
    Ok(taken.tag())
}

/// What is up already, in the language the shell is in now. On the main
/// thread. What is made after this reads the language as it is made.
pub fn redraw<R: Runtime>(app: &AppHandle<R>) {
    crate::tray::redraw(app);
    #[cfg(target_os = "macos")]
    {
        crate::menu_bar::redraw(app);
        crate::notify::redraw(app);
    }
}

/// The IPC the page in the main window gets for this: the one command, for
/// exactly `http://127.0.0.1:<port>`.
pub fn capability(port: u16) -> String {
    serde_json::json!({
        "identifier": format!("locale-{port}"),
        "description": "The app's page in the main window may say which language the app is in.",
        "local": false,
        "remote": { "urls": [crate::script::origin(port)] },
        "windows": [MAIN],
        "permissions": COMMANDS.iter().map(|c| format!("allow-{}", c.replace('_', "-"))).collect::<Vec<_>>(),
    })
    .to_string()
}

/// Gives the page the command, once per port.
pub fn allow_ipc<R: Runtime>(app: &AppHandle<R>, port: u16) -> Result<(), String> {
    static ALLOWED: Mutex<Vec<u16>> = Mutex::new(Vec::new());
    let mut allowed = ALLOWED.lock().unwrap_or_else(|e| e.into_inner());
    if allowed.contains(&port) {
        return Ok(());
    }
    app.add_capability(capability(port)).map_err(|e| format!("the language capability: {e}"))?;
    allowed.push(port);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::DesktopLocale::{En, ZhCn, ZhTw};
    use super::*;

    #[test]
    fn a_systems_own_name_for_a_language_is_read() {
        for (tag, locale) in [
            ("zh-TW", ZhTw),
            ("zh-HK", ZhTw),
            ("zh-MO", ZhTw),
            ("zh-Hant", ZhTw),
            ("zh-Hant-TW", ZhTw),
            ("zh-Hant-HK", ZhTw),
            ("zh-Hant-CN", ZhTw),
            ("zh_TW.UTF-8", ZhTw),
            ("zh_HK.Big5@stroke", ZhTw),
            ("ZH-hant", ZhTw),
            ("zh", ZhCn),
            ("zh-CN", ZhCn),
            ("zh-SG", ZhCn),
            ("zh-Hans", ZhCn),
            ("zh-Hans-CN", ZhCn),
            // The script a person chose, not the region they are in.
            ("zh-Hans-HK", ZhCn),
            ("zh_CN.UTF-8", ZhCn),
            (" zh_SG ", ZhCn),
            ("en-US", En),
            ("en_GB.UTF-8", En),
            ("ja-JP", En),
            ("fr", En),
            // No language but Chinese begins with `zh` alone.
            ("zha-TW", En),
            ("C", En),
            ("POSIX", En),
            ("C.UTF-8", En),
            ("", En),
            ("-TW", En),
        ] {
            assert_eq!(DesktopLocale::from_system(tag), locale, "{tag:?}");
        }
    }

    #[test]
    fn the_first_posix_variable_set_decides() {
        let read = |set: &[(&str, &str)]| env_tag(|name| set.iter().find(|(key, _)| *key == name).map(|(_, value)| (*value).to_owned()));
        assert_eq!(read(&[("LANG", "zh_CN.UTF-8")]).as_deref(), Some("zh_CN.UTF-8"));
        assert_eq!(read(&[("LANG", "zh_CN.UTF-8"), ("LC_MESSAGES", "zh_TW.UTF-8")]).as_deref(), Some("zh_TW.UTF-8"));
        assert_eq!(read(&[("LANG", "zh_CN.UTF-8"), ("LC_MESSAGES", "zh_TW.UTF-8"), ("LC_ALL", "C")]).as_deref(), Some("C"));
        assert_eq!(read(&[("LANG", "zh_CN.UTF-8"), ("LC_ALL", "")]).as_deref(), Some("zh_CN.UTF-8"), "set to nothing is not set");
        assert_eq!(read(&[]), None);
    }

    #[test]
    fn the_page_names_a_language_exactly_or_the_systems() {
        assert_eq!(Choice::parse(None), Some(Choice::System));
        assert_eq!(Choice::parse(Some("auto")), Some(Choice::System));
        for locale in DesktopLocale::ALL {
            assert_eq!(Choice::parse(Some(locale.tag())), Some(Choice::Of(locale)));
            assert_eq!(Choice::Of(locale).locale(), locale);
            assert_eq!(DesktopLocale::from_index(locale as u8), locale);
            assert_eq!(DesktopLocale::from_system(locale.tag()), locale);
            assert_eq!(DesktopLocale::from_system(locale.lang()), locale);
        }
        for choice in [Choice::System, Choice::Of(ZhTw)] {
            assert_eq!(Choice::parse(Some(choice.name())), Some(choice), "what is kept is read back");
        }
        for no in ["", "zh", "zh-cn", "zh-Hans", "fr", "en-US", "AUTO", " en"] {
            assert_eq!(Choice::parse(Some(no)), None, "{no:?}");
        }
    }

    #[test]
    fn the_shell_opens_in_english() {
        // Nothing in the tests changes the shell's own language, which they share.
        assert_eq!(current(), En);
        assert_eq!(t(T::OpenPill), "Open Pill");
    }

    #[test]
    fn with_nothing_kept_it_opens_in_english_or_where_asked_in_the_systems() {
        for system in DesktopLocale::ALL {
            for off in [None, Some(""), Some("0"), Some("true"), Some("zh-TW"), Some(" 1"), Some("11")] {
                let read = std::cell::Cell::new(false);
                let opens = unsaid_with(off.map(OsStr::new), || {
                    read.set(true);
                    system
                });
                assert_eq!((opens, read.get()), (En, false), "{off:?}: the system is not even asked");
            }
            assert_eq!(unsaid_with(Some(OsStr::new("1")), || system), system);
        }
        assert_eq!(CHINESE_ENV, "PILL_I18N_CHINESE", "as the phones' builds have it");
    }

    #[test]
    fn a_count_has_its_space_beside_chinese_alone() {
        assert_eq!(count(T::Running, En, 1), "1 running");
        assert_eq!(count(T::Running, ZhCn, 12), "12 个工作中");
        assert_eq!(count(T::Waiting, ZhTw, 3), "3 個等待中");
        assert_eq!(count(T::OpenPill, En, 3), "Open Pill", "no placeholder, no number");
    }

    /// What is not Chinese in a word: it is there to stay as it is.
    const KEPT: &[&str] = &["Pill", "AI", "{n}", "Spotlight"];

    #[test]
    fn every_word_is_there_in_every_language() {
        for key in T::ALL {
            for locale in DesktopLocale::ALL {
                let said = key.of(locale);
                assert!(!said.is_empty() && (said == said.trim() || matches!(key, T::TooltipLead | T::TooltipJoin)), "{key:?} {locale:?}");
                assert_eq!(said.contains("{n}"), key.of(En).contains("{n}"), "{key:?} {locale:?}: its placeholder");
                assert_eq!(said.contains("Pill"), key.of(En).contains("Pill") || matches!(key, T::TooltipLead), "{key:?} {locale:?}: the name");
                assert_eq!(said.ends_with('…'), key.of(En).ends_with('…'), "{key:?} {locale:?}: a dialog to come");
            }
            for locale in [ZhCn, ZhTw] {
                let said = KEPT.iter().fold(key.of(locale).to_owned(), |said, kept| said.replace(kept, ""));
                assert!(!said.chars().any(|c| c.is_ascii_alphabetic()), "{key:?} {locale:?}: English left in");
                assert!(said.chars().any(is_hanzi) || matches!(key, T::TooltipLead | T::TooltipJoin) || (key, locale) == (&T::Spotlight, ZhTw), "{key:?} {locale:?}: no Chinese");
            }
        }
    }

    /// The glossary's rules of writing (6 and 7): spacing, punctuation, voice.
    #[test]
    fn the_chinese_is_written_by_the_glossary() {
        for key in T::ALL {
            for locale in [ZhCn, ZhTw] {
                let said = key.of(locale);
                for no in ["您", "！", "——", "～", "成功", "进行", "進行", "一下", "哦", "啦", "\"", "'", "...", " {", "} "] {
                    assert!(!said.contains(no), "{key:?} {locale:?}: {no}");
                }
                let chars: Vec<char> = said.chars().collect();
                for pair in chars.windows(2) {
                    let (a, b) = (pair[0], pair[1]);
                    let joined = (is_hanzi(a) && b.is_ascii_alphanumeric()) || (a.is_ascii_alphanumeric() && is_hanzi(b));
                    assert!(!joined, "{key:?} {locale:?}: a space goes between {a} and {b}");
                    assert!(!(is_hanzi(a) && matches!(b, ',' | '.' | ':' | ';' | '?' | '!' | '(')), "{key:?} {locale:?}: {b} is half-width");
                    let full = |c: char| "，。：；？！（）".contains(c);
                    assert!(!((full(a) && b == ' ') || (a == ' ' && full(b))), "{key:?} {locale:?}: a space beside {a}{b}");
                }
            }
        }
    }

    /// The glossary's section 8: a word of the other region's, and what to say.
    const NOT_IN_TW: &str = "軟件 網絡 信息 默認 保存 搜索 登錄 運行 代碼 命令 鏈接 設備 緩存 刷新 創建 集成 歸檔 屏幕 鼠標 菜單 窗口 用戶 賬號 服務器 數據 實時 優化 兼容 配置 支持 視頻 音頻 粘貼 剪貼板 加載 激活 全屏 後台 內存 硬盤 調試 模板 二維碼 高級 自定義 撤銷 批量 導入 導出 圖標 拖拽 字體 界面 智能 發送 項目 文件 复制 複制 回复 回復 后台 云端 制作 并行";
    const NOT_IN_CN: &str = "软体 网路 资讯 讯息 预设 储存 搜寻 登入 程式 连结 装置 快取 档案 资料夹 专案 设定 萤幕 滑鼠 选单 视窗 帐号 伺服器 资料库 相容 支援 影片 贴上 载入 记忆体 范本 进阶 自订 复原 汇入 汇出 图示 拖曳 字型 介面 封存 收件匣 核准";
    /// Characters of one script alone, in pairs: Simplified, then Traditional.
    const PAIRS: &str = "开開 设設 录錄 记記 启啟 动動 个個 关關 闭閉 于於 务務 隐隱 编編 辑輯 销銷 贴貼 选選 显顯 换換 缩縮 帮幫 复複 发發 传傳 请請 话話 对對 儿兒 为為 这這 说說 读讀 写寫 语語 认認 识識 证證 试試 误誤 调調 询詢 该該 详詳 计計 许許 论論 评評 译譯 词詞 课課 谁誰 谢謝 变變 让讓 议議 订訂 讯訊 训訓 讨討 则則 贝貝 负負 责責 败敗 货貨 质質 购購 费費 资資 赛賽 车車 转轉 软軟 轮輪 载載 输輸 达達 过過 运運 还還 进進 远遠 连連 迟遲 适適 递遞 逻邏 遗遺 门門 问問 间間 闻聞 阅閱 队隊 阶階 际際 陆陸 陈陳 险險 页頁 顶頂 项項 顺順 须須 预預 领領 频頻 题題 颜顏 额額 风風 飞飛 饭飯 馆館 马馬 驱驅 验驗 鱼魚 鸟鳥 麦麥 黄黃 龙龍 东東 丝絲 两兩 严嚴 丰豐 临臨 丽麗 举舉 义義 乐樂 习習 书書 买買 产產 亲親 亿億 仅僅 从從 仓倉 仪儀 价價 众眾 优優 会會 伟偉 体體 佣傭 侧側 侦偵 储儲 关關 兴興 养養 兽獸 内內 军軍 农農 冲衝 决決 况況 净淨 凭憑 击擊 划劃 刘劉 创創 删刪 别別 剂劑 办辦 劳勞 势勢 区區 医醫 华華 协協 单單 卖賣 卫衛 厂廠 历歷 压壓 参參 双雙 号號 叶葉 听聽 员員 响響 哑啞 团團 园園 围圍 国國 图圖 圆圓 场場 块塊 坏壞 坚堅 声聲 处處 备備 够夠 头頭 夹夾 夺奪 奖獎 学學 宁寧 宝寶 实實 审審 宽寬 对對 导導 寻尋 将將 层層 属屬 岁歲 岛島 币幣 师師 带帶 广廣 库庫 应應 废廢 异異 弃棄 张張 弹彈 归歸 当當 态態 总總 恢恢 恶惡 惊驚 惯慣 户戶 执執 扩擴 扫掃 护護 报報 担擔 择擇 据據 损損 摄攝 数數 断斷 无無 旧舊 时時 显顯 术術 机機 权權 条條 来來 极極 构構 标標 样樣 树樹 档檔 检檢 欢歡 气氣 汇匯 没沒 测測 浏瀏 灵靈 点點 热熱 爱愛 状狀 独獨 环環 现現 电電 画畫 监監 盘盤 码碼 确確 离離 种種 积積 称稱 稳穩 签簽 简簡 类類 粮糧 紧緊 纪紀 级級 纯純 纸紙 线線 组組 细細 终終 经經 结結 给給 络絡 统統 继繼 续續 维維 综綜 绿綠 网網 罗羅 职職 联聯 脉脈 脚腳 节節 范範 荐薦 获獲 虑慮 虽雖 补補 装裝 见見 观觀 规規 视視 览覽 觉覺 触觸 订訂 踪蹤 释釋 钟鐘 钥鑰 链鏈 锁鎖 错錯 键鍵 镜鏡 长長 静靜 韩韓 筛篩 荐薦 贴貼 签簽 标標 辅輔 助助 视視 剪剪 听聽 导導 产產 会會 件件 听聽 托託 云雲 与與 输輸 换換 应應 锁鎖 专專 务務 态態 纸紙 图圖 恼惱 吗嗎 么麼 刚剛 剩剩 启啟";

    #[test]
    fn no_word_or_character_is_the_other_regions() {
        let pairs: Vec<(char, char)> = PAIRS.split(' ').map(|pair| (pair.chars().next().unwrap(), pair.chars().nth(1).unwrap())).filter(|(cn, tw)| cn != tw).collect();
        for key in T::ALL {
            let (cn, tw) = (key.of(ZhCn), key.of(ZhTw));
            for (said, words, where_) in [(cn, NOT_IN_CN, "zh-CN"), (tw, NOT_IN_TW, "zh-TW")] {
                for word in words.split(' ') {
                    assert!(!said.contains(word), "{key:?}: {word} is not said in {where_}: {said}");
                }
            }
            for (simplified, traditional) in &pairs {
                assert!(!cn.contains(*traditional), "{key:?}: {traditional} in zh-CN: {cn}");
                assert!(!tw.contains(*simplified), "{key:?}: {simplified} in zh-TW: {tw}");
            }
        }
    }

    /// The glossary's own terms, said as it locks them.
    #[test]
    fn the_locked_terms_are_the_glossarys() {
        for (key, cn, tw) in [
            (T::Deliverable, "交付物", "交付成果"),
            (T::Thread, "会话", "對話串"),
            (T::InboxAsk, "收件箱请求", "收件匣請求"),
            (T::TryAgain, "重试", "再試一次"),
            (T::NotifySend, "发送", "傳送"),
            (T::NotifyOpen, "打开", "開啟"),
            (T::Copy, "复制", "複製"),
            (T::Undo, "撤销", "復原"),
            (T::File, "文件", "檔案"),
            (T::CouldNotStart, "Pill 未能启动", "Pill 未能啟動"),
        ] {
            assert_eq!((key.of(ZhCn), key.of(ZhTw)), (cn, tw), "{key:?}");
        }
        assert!(T::Running.of(ZhCn).contains("工作中") && T::Waiting.of(ZhTw).contains("等待中"));
    }

    #[test]
    fn the_command_is_built_handled_and_the_hubs_page_in_the_main_windows_alone() {
        let (build, main) = (include_str!("../build.rs"), include_str!("main.rs"));
        for command in COMMANDS {
            assert!(build.contains(&format!("\"{command}\"")), "build.rs does not name {command}");
            assert!(main.contains(&format!("i18n::{command},")), "main.rs does not handle {command}");
        }
        assert!(main.contains("i18n::allow_ipc(app, port)"));
        let cap: serde_json::Value = serde_json::from_str(&capability(7420)).unwrap();
        assert_eq!(cap["remote"]["urls"], serde_json::json!(["http://127.0.0.1:7420"]));
        assert_eq!((&cap["windows"], &cap["local"]), (&serde_json::json!(["main"]), &serde_json::json!(false)));
        assert_eq!(cap["permissions"], serde_json::json!(["allow-set-app-locale"]));
    }
}
