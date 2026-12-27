//! The Mac's menus at the top of the screen, in the language the shell is in
//! (`i18n`). In English they are Tauri's own; in Chinese they are the same
//! menus, the same items in the same order, with their words written here:
//! Tauri's have no other language. Other systems show none.

use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem as Item, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};
use tauri::{AppHandle, Runtime};

use crate::i18n::{self, DesktopLocale, T};

/// The menus put up again. On the main thread.
pub fn redraw<R: Runtime>(app: &AppHandle<R>) {
    let menu = match i18n::current() {
        DesktopLocale::En => Menu::default(app),
        locale => written(app, locale),
    };
    if let Err(err) = menu.and_then(|menu| app.set_menu(menu)) {
        eprintln!("pill-desktop: the menus: {err}");
    }
}

/// `Menu::default`'s menus as it makes them on a Mac, in `locale`.
fn written<R: Runtime>(app: &AppHandle<R>, locale: DesktopLocale) -> tauri::Result<Menu<R>> {
    let say = |key: T| key.of(locale);
    let (package, bundle) = (app.package_info(), &app.config().bundle);
    let about = AboutMetadata {
        name: Some(package.name.clone()),
        version: Some(package.version.to_string()),
        copyright: bundle.copyright.clone(),
        authors: bundle.publisher.clone().map(|publisher| vec![publisher]),
        ..Default::default()
    };
    let line = || Item::separator(app);
    let pill = Submenu::with_items(
        app,
        package.name.clone(),
        true,
        &[
            &Item::about(app, Some(say(T::AboutPill)), Some(about))?,
            &line()?,
            &Item::services(app, Some(say(T::Services)))?,
            &line()?,
            &Item::hide(app, Some(say(T::HidePill)))?,
            &Item::hide_others(app, Some(say(T::HideOthers)))?,
            &line()?,
            &Item::quit(app, Some(say(T::QuitPill)))?,
        ],
    )?;
    let file = Submenu::with_items(app, say(T::File), true, &[&Item::close_window(app, Some(say(T::CloseWindow)))?])?;
    let edit = Submenu::with_items(
        app,
        say(T::Edit),
        true,
        &[
            &Item::undo(app, Some(say(T::Undo)))?,
            &Item::redo(app, Some(say(T::Redo)))?,
            &line()?,
            &Item::cut(app, Some(say(T::Cut)))?,
            &Item::copy(app, Some(say(T::Copy)))?,
            &Item::paste(app, Some(say(T::Paste)))?,
            &Item::select_all(app, Some(say(T::SelectAll)))?,
        ],
    )?;
    let view = Submenu::with_items(app, say(T::View), true, &[&Item::fullscreen(app, Some(say(T::FullScreen)))?])?;
    // By Tauri's own ids: macOS is told which menu is the windows' and which is Help.
    let window = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        say(T::Window),
        true,
        &[
            &Item::minimize(app, Some(say(T::Minimize)))?,
            &Item::maximize(app, Some(say(T::Zoom)))?,
            &line()?,
            &Item::close_window(app, Some(say(T::CloseWindow)))?,
        ],
    )?;
    let help = Submenu::with_id_and_items(app, HELP_SUBMENU_ID, say(T::Help), true, &[])?;
    Menu::with_items(app, &[&pill, &file, &edit, &view, &window, &help])
}
