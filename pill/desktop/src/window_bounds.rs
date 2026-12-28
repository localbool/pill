//! Where the main window opens and how large: all of it, its title bar and
//! its bottom edge too, inside the work area of the monitor it is on (what
//! the taskbar, the Dock or a panel leaves free), whatever the monitor's size
//! and scale. A window that already fits stays as it is.
//!
//! The sums ([`fit`]) are done in the desktop's own units ([`Screen`]), and
//! know nothing of windows or systems, so every system's are tested on each.

use tauri::{AppHandle, LogicalPosition, LogicalSize, Monitor, PhysicalPosition, PhysicalSize, Position, Runtime, Size, WebviewWindow};

/// The size of the page it opens at, in logical pixels, where there is room.
const OPENS_AT: (f64, f64) = (1280.0, 840.0);
/// The smallest a person may make it, where there is room for that.
const SMALLEST: (f64, f64) = (390.0, 600.0);
/// Whether a window tells its frame and its place once it is made, shown or
/// not. On Linux neither is known before the window manager has shown it.
pub const MEASURED: bool = cfg!(any(windows, target_os = "macos"));
/// What the title bar and the borders add to the page's size, in logical
/// pixels, where that is not measured: a little more than they do.
const FRAME: (f64, f64) = if cfg!(windows) {
    (16.0, 40.0)
} else if cfg!(target_os = "macos") {
    (0.0, 32.0)
} else {
    (0.0, 48.0)
};

/// In a [`Screen`]'s units, unlike `windows::Area`.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Area {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

/// A monitor, in the units its desktop places windows in: physical pixels on
/// Windows, logical ones elsewhere (where monitors of two scales have no
/// physical pixels in common).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Screen {
    work: Area,
    /// Units in a logical pixel.
    scale: f64,
    /// Physical pixels in a unit.
    px: f64,
}

impl Screen {
    /// `work` in physical pixels. None for a monitor that says nothing of use.
    fn new(work: Area, scale: f64, physical: bool) -> Option<Screen> {
        if !(scale.is_finite() && scale > 0.0 && work.w >= 1.0 && work.h >= 1.0) {
            return None;
        }
        let (scale, px) = if physical { (scale, 1.0) } else { (1.0, scale) };
        Some(Screen { work: Area { x: work.x / px, y: work.y / px, w: work.w / px, h: work.h / px }, scale, px })
    }

    fn of_monitor(monitor: &Monitor) -> Option<Screen> {
        let work = monitor.work_area();
        let work = Area { x: f64::from(work.position.x), y: f64::from(work.position.y), w: f64::from(work.size.width), h: f64::from(work.size.height) };
        Screen::new(work, monitor.scale_factor(), cfg!(windows))
    }

    /// The one `window` is on.
    pub fn of<R: Runtime>(window: &WebviewWindow<R>) -> Option<Screen> {
        let monitor = window.current_monitor().ok().flatten().or_else(|| window.primary_monitor().ok().flatten())?;
        Screen::of_monitor(&monitor)
    }

    /// [`FRAME`] on this one.
    fn frame(&self) -> (f64, f64) {
        (FRAME.0 * self.scale, FRAME.1 * self.scale)
    }

    /// A size in this one's units, in logical pixels.
    fn logical(&self, (w, h): (f64, f64)) -> LogicalSize<f64> {
        LogicalSize::new(w / self.scale, h / self.scale)
    }
}

/// A window's place, its top left corner with the frame, and its sizes
/// without: in a [`Screen`]'s units.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Bounds {
    at: (f64, f64),
    size: (f64, f64),
    smallest: (f64, f64),
}

/// The window with its page `size` large ([`OPENS_AT`] when none, or nothing,
/// is said) and its corner `at`, made no larger than the work area with its
/// `frame`, and moved no further than it takes to be all inside. The smallest
/// it may be made gives way too: the system would hold it to that otherwise,
/// past the edge.
fn fit(screen: Screen, at: (f64, f64), size: Option<(f64, f64)>, frame: (f64, f64)) -> Bounds {
    let Screen { work, scale, .. } = screen;
    let along = |start: f64, len: f64, at: f64, size: Option<f64>, frame: f64, opens_at: f64, smallest: f64| {
        let room = (len - frame).max(1.0);
        let smallest = (smallest * scale).min(room);
        let size = size.unwrap_or((opens_at * scale).floor()).max(smallest.ceil()).min(room);
        // The start last: where not even the frame has room, the title bar is what is seen.
        (at.min(start + len - frame - size).max(start), size, smallest)
    };
    let size = size.filter(|(w, h)| *w >= 1.0 && *h >= 1.0);
    let (x, w, min_w) = along(work.x, work.w, at.0, size.map(|s| s.0), frame.0, OPENS_AT.0, SMALLEST.0);
    let (y, h, min_h) = along(work.y, work.h, at.1, size.map(|s| s.1), frame.1, OPENS_AT.1, SMALLEST.1);
    Bounds { at: (x, y), size: (w, h), smallest: (min_w, min_h) }
}

/// A new main window's size and the smallest it may be made, in logical
/// pixels, before there is a window to measure: on the first monitor.
pub fn opening<R: Runtime>(app: &AppHandle<R>) -> ((f64, f64), (f64, f64)) {
    // Wayland names no primary monitor.
    let monitor = app.primary_monitor().ok().flatten().or_else(|| app.available_monitors().ok()?.into_iter().next());
    let Some(screen) = monitor.as_ref().and_then(Screen::of_monitor) else { return (OPENS_AT, SMALLEST) };
    let bounds = fit(screen, (screen.work.x, screen.work.y), None, screen.frame());
    (screen.logical(bounds.size).into(), screen.logical(bounds.smallest).into())
}

/// Fits `window`, made and not shown yet, into its monitor's work area: where
/// the system put it, or `at` on the monitor `on` when it takes the place of
/// one that stood there, `size` large.
pub fn settle<R: Runtime>(window: &WebviewWindow<R>, on: Option<Screen>, at: Option<PhysicalPosition<i32>>, size: Option<PhysicalSize<u32>>) {
    // Not known yet where it is: the window manager finds it a place, at the size it was made ([`opening`]).
    if at.is_none() && !MEASURED {
        return;
    }
    let (Some(screen), Some(at)) = (on.or_else(|| Screen::of(window)), at.or_else(|| window.outer_position().ok())) else { return };
    let at = (f64::from(at.x) / screen.px, f64::from(at.y) / screen.px);
    let size = size.map(|size| (f64::from(size.width) / screen.px, f64::from(size.height) / screen.px));
    // Onto its monitor first: the frame is as large as that one's scale makes it, and Windows sizes a window anew as it
    // comes to another scale.
    let _ = window.set_position(position(fit(screen, at, size, screen.frame()).at));
    let bounds = fit(screen, at, size, frame(window, &screen));
    // In logical pixels: the system holds the window to it on every monitor it is moved to, at that one's scale.
    let _ = window.set_min_size(Some(screen.logical(bounds.smallest)));
    let _ = window.set_size(extent(bounds.size));
    let _ = window.set_position(position(bounds.at));
}

/// What `window`'s frame adds to its page's size, in `screen`'s units.
fn frame<R: Runtime>(window: &WebviewWindow<R>, screen: &Screen) -> (f64, f64) {
    match (window.outer_size(), window.inner_size()) {
        (Ok(outer), Ok(inner)) if MEASURED && outer.width >= inner.width && outer.height >= inner.height => {
            (f64::from(outer.width - inner.width) / screen.px, f64::from(outer.height - inner.height) / screen.px)
        }
        _ => screen.frame(),
    }
}

/// Units as the system takes them back.
fn position((x, y): (f64, f64)) -> Position {
    if cfg!(windows) {
        PhysicalPosition::new(x.round() as i32, y.round() as i32).into()
    } else {
        LogicalPosition::new(x, y).into()
    }
}

fn extent((w, h): (f64, f64)) -> Size {
    if cfg!(windows) {
        PhysicalSize::new(w.round() as u32, h.round() as u32).into()
    } else {
        LogicalSize::new(w, h).into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A Windows monitor's work area, in physical pixels.
    fn windows(x: f64, y: f64, w: f64, h: f64, scale: f64) -> Screen {
        Screen::new(Area { x, y, w, h }, scale, true).unwrap()
    }

    /// Windows' own frame at a scale: a title bar, and borders that are not seen.
    fn chrome(scale: f64) -> (f64, f64) {
        ((16.0 * scale).round(), (39.0 * scale).round())
    }

    /// All of it inside the work area, its frame too, and never held to a size larger than it has.
    fn inside(screen: Screen, frame: (f64, f64), b: Bounds) {
        let work = screen.work;
        assert!(b.at.0 >= work.x && b.at.1 >= work.y, "{b:?} {screen:?}");
        assert!(b.at.0 + b.size.0 + frame.0 <= work.x + work.w, "{b:?} {screen:?}");
        assert!(b.at.1 + b.size.1 + frame.1 <= work.y + work.h, "{b:?} {screen:?}");
        assert!(b.smallest.0 <= b.size.0 && b.smallest.1 <= b.size.1 && b.smallest.0 >= 1.0 && b.smallest.1 >= 1.0, "{b:?}");
    }

    /// Windows 11 on a 1280x800 desktop with the 48 pixel taskbar: the window opened 840 high, its bottom under the taskbar.
    #[test]
    fn a_first_window_ends_above_the_taskbar() {
        let screen = windows(0.0, 0.0, 1280.0, 752.0, 1.0);
        let b = fit(screen, (26.0, 26.0), None, chrome(1.0));
        assert_eq!(b, Bounds { at: (0.0, 0.0), size: (1264.0, 713.0), smallest: SMALLEST });
        inside(screen, chrome(1.0), b);
    }

    #[test]
    fn a_scaled_monitor_has_room_for_less() {
        // 1920x1080 with a taskbar 48 logical pixels high.
        for (scale, size) in [(1.25, (1600.0, 971.0)), (1.5, (1896.0, 949.0)), (2.0, (1888.0, 906.0))] {
            let screen = windows(0.0, 0.0, 1920.0, 1080.0 - 48.0 * scale, scale);
            let b = fit(screen, (52.0, 52.0), None, chrome(scale));
            assert_eq!(b.size, size, "{scale}");
            inside(screen, chrome(scale), b);
        }
        // Lower than the smallest it may be made: that gives way, or Windows would hold the window to it.
        for (w, h, scale) in [(1280.0, 800.0, 1.25), (1280.0, 800.0, 1.5), (1366.0, 768.0, 1.5), (1280.0, 800.0, 2.0)] {
            let screen = windows(0.0, 0.0, w, h - 48.0 * scale, scale);
            let b = fit(screen, (26.0, 26.0), None, chrome(scale));
            assert_eq!((b.size.1, b.smallest.1), (screen.work.h - chrome(scale).1, (600.0 * scale).min(screen.work.h - chrome(scale).1)), "{w}x{h} at {scale}");
            inside(screen, chrome(scale), b);
        }
    }

    /// In physical ones, a window opened at 200% is held to a height of 1200 on a 1920x1080 monitor at 100% too.
    #[test]
    fn the_smallest_it_may_be_made_is_in_logical_pixels() {
        let smallest = |w: f64, h: f64, scale: f64| {
            let screen = windows(0.0, 0.0, w, h - 48.0 * scale, scale);
            screen.logical(fit(screen, (26.0, 26.0), None, chrome(scale)).smallest)
        };
        for scale in [1.0, 1.25, 1.5, 2.0] {
            assert_eq!(smallest(3840.0, 2160.0, scale), LogicalSize::new(390.0, 600.0), "{scale}");
        }
        // 1280x800 at 150%: 728 pixels above the taskbar, 669 without the frame.
        assert_eq!(smallest(1280.0, 800.0, 1.5), LogicalSize::new(390.0, 446.0));
        assert_eq!(smallest(1280.0, 800.0, 2.0), LogicalSize::new(390.0, 313.0));
    }

    #[test]
    fn a_taskbar_on_any_side_is_kept_clear() {
        for (x, y, w, h) in [(0.0, 48.0, 1280.0, 752.0), (62.0, 0.0, 1218.0, 800.0), (0.0, 0.0, 1218.0, 800.0), (0.0, 0.0, 1280.0, 752.0)] {
            let screen = windows(x, y, w, h, 1.0);
            for at in [(0.0, 0.0), (26.0, 26.0), (900.0, 700.0)] {
                let b = fit(screen, at, None, chrome(1.0));
                inside(screen, chrome(1.0), b);
                assert_eq!(b.at, (x, y), "as large as there is room for");
            }
        }
    }

    #[test]
    fn a_monitor_left_of_the_first_or_above_it_is_as_good() {
        let left = windows(-1920.0, 0.0, 1920.0, 1032.0, 1.0);
        let stays = fit(left, (-1800.0, 60.0), Some((1280.0, 840.0)), chrome(1.0));
        assert_eq!((stays.at, stays.size), ((-1800.0, 60.0), (1280.0, 840.0)));
        // Partly on the monitor to the right of it: back, all on its own.
        let b = fit(left, (-500.0, 400.0), Some((1280.0, 840.0)), chrome(1.0));
        assert_eq!((b.at, b.size), ((-1296.0, 153.0), (1280.0, 840.0)));
        inside(left, chrome(1.0), b);
        let above = windows(-300.0, -1440.0, 2560.0, 1368.0, 1.5);
        let b = fit(above, (-2000.0, -3000.0), None, chrome(1.5));
        assert_eq!((b.at, b.size), ((-300.0, -1440.0), (1920.0, 1260.0)));
        inside(above, chrome(1.5), b);
    }

    #[test]
    fn a_window_put_back_off_the_screen_or_too_large_comes_inside() {
        let screen = windows(0.0, 0.0, 1920.0, 1032.0, 1.0);
        for at in [(5000.0, 5000.0), (-32_000.0, -32_000.0), (1900.0, 1000.0), (-8.0, -8.0)] {
            for size in [Some((1280.0, 840.0)), Some((3840.0, 2160.0)), Some((100.0, 100.0)), Some((0.0, 0.0)), None] {
                inside(screen, chrome(1.0), fit(screen, at, size, chrome(1.0)));
            }
        }
        assert_eq!(fit(screen, (5000.0, 5000.0), Some((1000.0, 700.0)), chrome(1.0)).at, (904.0, 293.0), "no further than it takes");
        assert_eq!(fit(screen, (0.0, 0.0), Some((3840.0, 2160.0)), chrome(1.0)).size, (1904.0, 993.0));
        assert_eq!(fit(screen, (0.0, 0.0), Some((100.0, 100.0)), chrome(1.0)).size, SMALLEST);
        // A minimized window says it has no size.
        assert_eq!(fit(screen, (0.0, 0.0), Some((0.0, 0.0)), chrome(1.0)).size, OPENS_AT);
    }

    #[test]
    fn a_window_that_fits_stays_as_it_is() {
        for scale in [1.0, 1.25, 1.5, 2.0] {
            let screen = windows(0.0, 0.0, 3840.0, 2160.0 - 48.0 * scale, scale);
            let size = (1000.0 * scale, 700.0 * scale);
            let b = fit(screen, (333.0, 111.0), Some(size), chrome(scale));
            assert_eq!((b.at, b.size), ((333.0, 111.0), size), "{scale}");
            assert_eq!(b.smallest, (390.0 * scale, 600.0 * scale));
            // To the edge exactly is inside too, and fitted once it stays fitted.
            let edge = (3840.0 - size.0 - chrome(scale).0, screen.work.h - size.1 - chrome(scale).1);
            assert_eq!(fit(screen, edge, Some(size), chrome(scale)).at, edge);
            let once = fit(screen, (9000.0, 9000.0), None, chrome(scale));
            assert_eq!(fit(screen, once.at, Some(once.size), chrome(scale)), once);
        }
    }

    /// The Mac and Linux place windows by logical pixels: a monitor's physical ones are its own.
    #[test]
    fn elsewhere_the_units_are_logical() {
        // A 1440x900 Mac at 2x, its menu bar 25 high and its Dock 70, right of one at 1x.
        let screen = Screen::new(Area { x: 3840.0, y: 50.0, w: 2880.0, h: 1610.0 }, 2.0, false).unwrap();
        assert_eq!(screen, Screen { work: Area { x: 1920.0, y: 25.0, w: 1440.0, h: 805.0 }, scale: 1.0, px: 2.0 });
        let b = fit(screen, (2000.0, 30.0), None, (0.0, 28.0));
        assert_eq!(b, Bounds { at: (2000.0, 25.0), size: (1280.0, 777.0), smallest: SMALLEST });
        inside(screen, (0.0, 28.0), b);
        // Half a logical pixel is a whole one there: kept.
        assert_eq!(fit(screen, (2000.5, 40.5), Some((1000.5, 700.5)), (0.0, 28.0)).size, (1000.5, 700.5));
    }

    #[test]
    fn a_monitor_that_says_nothing_of_use_is_none() {
        let work = Area { x: 0.0, y: 0.0, w: 1280.0, h: 752.0 };
        for scale in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert_eq!(Screen::new(work, scale, true), None);
        }
        assert_eq!(Screen::new(Area { w: 0.0, ..work }, 1.0, true), None);
        // Nor does one with no room at all for a window make it none.
        let b = fit(windows(10.0, 10.0, 12.0, 20.0, 1.0), (0.0, 0.0), None, chrome(1.0));
        assert_eq!(b, Bounds { at: (10.0, 10.0), size: (1.0, 1.0), smallest: (1.0, 1.0) });
    }
}
