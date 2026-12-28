//! Where the main window and the pop-outs (`windows`) open and how large: all
//! of it, its title bar and its bottom edge too, inside the work area of the
//! monitor it is on (what the taskbar, the Dock or a panel leaves free),
//! whatever the monitor's size and scale. A window that already fits stays as
//! it is, and one moved to another monitor may be made as small as that one
//! needs ([`follow`]).
//!
//! The sums ([`fit`]) are done in the desktop's own units ([`Screen`]), and
//! know nothing of windows or systems, so every system's are tested on each.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, Position, Runtime, Size, WebviewWindow, WindowEvent};

/// A window's page, in logical pixels, where there is room.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sizes {
    pub opens_at: (f64, f64),
    /// The smallest a person may make it.
    pub smallest: (f64, f64),
}

/// The main window's.
pub const MAIN: Sizes = Sizes { opens_at: (1280.0, 840.0), smallest: (390.0, 600.0) };
/// How long after a window moves or changes size [`follow`] looks at it: once for all that happens meanwhile.
const PAUSE: Duration = Duration::from_millis(200);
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

    /// The one a new window opens on, with no other to go by.
    pub fn first<R: Runtime>(app: &AppHandle<R>) -> Option<Screen> {
        // Wayland names no primary monitor.
        let monitor = app.primary_monitor().ok().flatten().or_else(|| app.available_monitors().ok()?.into_iter().next())?;
        Screen::of_monitor(&monitor)
    }

    /// Its work area, in logical pixels.
    pub fn work(&self) -> crate::windows::Area {
        let Area { x, y, w, h } = self.work;
        crate::windows::Area { x: x / self.scale, y: y / self.scale, w: w / self.scale, h: h / self.scale }
    }

    /// A place in logical pixels ([`Screen::work`]), in physical ones.
    pub fn physical(&self, (x, y): (f64, f64)) -> PhysicalPosition<i32> {
        let px = self.scale * self.px;
        PhysicalPosition::new((x * px).round() as i32, (y * px).round() as i32)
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

/// The window with its page `size` large (what it opens at when none, or
/// nothing, is said) and its corner `at`, made no larger than the work area with its
/// `frame`, and moved no further than it takes to be all inside. The smallest
/// it may be made gives way too: the system would hold it to that otherwise,
/// past the edge.
fn fit(screen: Screen, sizes: Sizes, at: (f64, f64), size: Option<(f64, f64)>, frame: (f64, f64)) -> Bounds {
    let Screen { work, scale, .. } = screen;
    let along = |start: f64, len: f64, at: f64, size: Option<f64>, frame: f64, opens_at: f64, smallest: f64| {
        let room = (len - frame).max(1.0);
        let smallest = (smallest * scale).min(room);
        let size = size.unwrap_or((opens_at * scale).floor()).max(smallest.ceil()).min(room);
        // The start last: where not even the frame has room, the title bar is what is seen.
        (at.min(start + len - frame - size).max(start), size, smallest)
    };
    let size = size.filter(|(w, h)| *w >= 1.0 && *h >= 1.0);
    let (x, w, min_w) = along(work.x, work.w, at.0, size.map(|s| s.0), frame.0, sizes.opens_at.0, sizes.smallest.0);
    let (y, h, min_h) = along(work.y, work.h, at.1, size.map(|s| s.1), frame.1, sizes.opens_at.1, sizes.smallest.1);
    Bounds { at: (x, y), size: (w, h), smallest: (min_w, min_h) }
}

/// A new window's size and the smallest it may be made, in logical pixels,
/// before there is a window to measure: on `screen`, when there is one.
pub fn opening(screen: Option<Screen>, sizes: Sizes) -> ((f64, f64), (f64, f64)) {
    let Some(screen) = screen else { return (sizes.opens_at, sizes.smallest) };
    let bounds = fit(screen, sizes, (screen.work.x, screen.work.y), None, screen.frame());
    (screen.logical(bounds.size).into(), screen.logical(bounds.smallest).into())
}

/// A page's size with its window's frame, in logical pixels, before there is a window to measure.
pub fn framed((w, h): (f64, f64)) -> (f64, f64) {
    (w + FRAME.0, h + FRAME.1)
}

/// Fits `window`, made and not shown yet, into its monitor's work area: where
/// the system put it, or `at` on the monitor `on` when it takes the place of
/// one that stood there, `size` large.
pub fn settle<R: Runtime>(window: &WebviewWindow<R>, sizes: Sizes, on: Option<Screen>, at: Option<PhysicalPosition<i32>>, size: Option<PhysicalSize<u32>>) {
    // Not known yet where it is: the window manager finds it a place, at the size it was made ([`opening`]).
    if at.is_none() && !MEASURED {
        return;
    }
    let (Some(screen), Some(at)) = (on.or_else(|| Screen::of(window)), at.or_else(|| window.outer_position().ok())) else { return };
    let at = (f64::from(at.x) / screen.px, f64::from(at.y) / screen.px);
    let size = size.map(|size| (f64::from(size.width) / screen.px, f64::from(size.height) / screen.px));
    // Onto its monitor first: the frame is as large as that one's scale makes it, and Windows sizes a window anew as it
    // comes to another scale.
    let _ = window.set_position(position(fit(screen, sizes, at, size, screen.frame()).at));
    apply(window, &screen, fit(screen, sizes, at, size, frame(window, &screen)));
}

/// What a window is told: a test listens in its place.
trait Told {
    fn smallest(&self, size: Size);
    fn size(&self, size: Size);
    fn place(&self, at: Position);
}

impl<R: Runtime> Told for WebviewWindow<R> {
    fn smallest(&self, size: Size) {
        let _ = self.set_min_size(Some(size));
    }

    fn size(&self, size: Size) {
        let _ = self.set_size(size);
    }

    fn place(&self, at: Position) {
        let _ = self.set_position(at);
    }
}

fn apply(window: &impl Told, screen: &Screen, bounds: Bounds) {
    // Before the size: the system would hold the window to the one before.
    hold(window, screen.logical(bounds.smallest));
    window.size(extent(bounds.size));
    window.place(position(bounds.at));
}

/// In logical pixels: the system holds the window to it on every monitor it is moved to, at that one's scale.
fn hold(window: &impl Told, smallest: LogicalSize<f64>) {
    window.smallest(smallest.into());
}

/// Keeps the smallest `window` may be made to what the monitor it is on has
/// room for, as it is moved to another or that one's scale changes: Windows
/// would hold it to the one it opened with, past the edge of a lower monitor.
/// Its size and its place stay the person's.
///
/// Looked at a moment after, never from the event itself. On Windows the event
/// comes amid the change (a window being maximized does not say so yet), and a
/// window dragged sends one for every step.
pub fn follow<R: Runtime>(window: &WebviewWindow<R>, sizes: Sizes) {
    let (app, label) = (window.app_handle().clone(), window.label().to_owned());
    let (due, held) = (Arc::new(AtomicBool::new(false)), Arc::new(Mutex::new(None)));
    window.on_window_event(move |event| {
        if !matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }) || due.swap(true, Ordering::SeqCst) {
            return;
        }
        let (app, label, held, looked) = (app.clone(), label.clone(), held.clone(), due.clone());
        let later = std::thread::Builder::new().name("pill-window-bounds".into()).spawn(move || {
            std::thread::sleep(PAUSE);
            // What happens from here on is looked at again.
            looked.store(false, Ordering::SeqCst);
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(window) = handle.get_webview_window(&label) {
                    refit(&window, sizes, &mut held.lock().unwrap_or_else(|e| e.into_inner()));
                }
            });
        });
        if later.is_err() {
            due.store(false, Ordering::SeqCst);
        }
    });
}

fn refit<R: Runtime>(window: &WebviewWindow<R>, sizes: Sizes, held: &mut Option<LogicalSize<f64>>) {
    let Some(screen) = Screen::of(window) else { return };
    let smallest = screen.logical(fit(screen, sizes, (screen.work.x, screen.work.y), None, frame(window, &screen)).smallest);
    // On Windows a new smallest size also puts a maximized or full window back to its own size.
    let resting = || !(window.is_minimized().unwrap_or(false) || window.is_maximized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false));
    if changed(held, smallest, resting) {
        hold(window, smallest);
    }
}

/// Whether a window `held` to one smallest size is to be held to this one
/// now, noted if so. One that is not `resting` keeps its own until it is.
fn changed(held: &mut Option<LogicalSize<f64>>, smallest: LogicalSize<f64>, resting: impl FnOnce() -> bool) -> bool {
    if *held == Some(smallest) || !resting() {
        return false;
    }
    *held = Some(smallest);
    true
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
    use crate::windows::{cascade_position, PopoutKind, MAX_POPOUTS, SMALLEST as POPOUT_SMALLEST};

    const OPENS_AT: (f64, f64) = MAIN.opens_at;
    const SMALLEST: (f64, f64) = MAIN.smallest;

    /// The main window's.
    fn fit(screen: Screen, at: (f64, f64), size: Option<(f64, f64)>, frame: (f64, f64)) -> Bounds {
        super::fit(screen, MAIN, at, size, frame)
    }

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

    /// What a window is told, in order.
    #[derive(Debug, PartialEq)]
    enum Said {
        Smallest(Size),
        Size(Size),
        Place(Position),
    }

    impl Told for std::cell::RefCell<Vec<Said>> {
        fn smallest(&self, size: Size) {
            self.borrow_mut().push(Said::Smallest(size));
        }

        fn size(&self, size: Size) {
            self.borrow_mut().push(Said::Size(size));
        }

        fn place(&self, at: Position) {
            self.borrow_mut().push(Said::Place(at));
        }
    }

    /// What reaches the window itself, not only the sums: physical pixels there would hold it to 1.5 times as much.
    #[test]
    fn a_window_is_told_its_smallest_size_in_logical_pixels() {
        for (h, scale, smallest) in [(800.0, 1.5, (390.0, 446.0)), (800.0, 2.0, (390.0, 313.0)), (2160.0, 1.25, SMALLEST), (2160.0, 1.0, SMALLEST)] {
            let screen = windows(0.0, 0.0, 1280.0, h - 48.0 * scale, scale);
            let b = fit(screen, (26.0, 26.0), None, chrome(scale));
            let window = std::cell::RefCell::default();
            apply(&window, &screen, b);
            // The smallest first, or the one before it would bound the size.
            let said = [Said::Smallest(Size::Logical(smallest.into())), Said::Size(extent(b.size)), Said::Place(position(b.at))];
            assert_eq!(window.into_inner(), said, "{h} at {scale}");
        }
    }

    #[test]
    fn a_window_moved_to_a_lower_monitor_may_be_made_smaller() {
        let smallest = |screen: Screen, scale: f64| screen.logical(fit(screen, (0.0, 0.0), None, chrome(scale)).smallest);
        let large = smallest(windows(0.0, 0.0, 2560.0, 1392.0, 1.0), 1.0);
        let compact = smallest(windows(2560.0, 0.0, 1280.0, 728.0, 1.5), 1.5);
        assert_eq!((large, compact), (LogicalSize::new(390.0, 600.0), LogicalSize::new(390.0, 446.0)));
        let mut held = None;
        assert!(changed(&mut held, large, || true));
        // Moved about on one monitor, or its own change come back as an event: told nothing, nor asked how it stands.
        assert!(!changed(&mut held, large, || unreachable!()));
        // Maximized as it comes to the other: only once it is put back.
        assert!(!changed(&mut held, compact, || false));
        assert_eq!(held, Some(large));
        assert!(changed(&mut held, compact, || true));
        assert!(!changed(&mut held, compact, || unreachable!()));
        assert!(changed(&mut held, large, || true), "and back");
    }

    /// As `pill_window_open` makes them: 780 to 820 high, and a title bar, where 752 are free.
    #[test]
    fn a_popout_opens_wholly_inside_the_work_area() {
        let monitors = [(0.0, 0.0, 1280.0, 752.0, 1.0), (0.0, 0.0, 1280.0, 728.0, 1.5), (0.0, 0.0, 1366.0, 720.0, 1.0), (-1920.0, 40.0, 1920.0, 1040.0, 1.25), (0.0, 0.0, 3840.0, 2064.0, 2.0)];
        for (x, y, w, h, scale) in monitors {
            let screen = windows(x, y, w, h, scale);
            for opens_at in [PopoutKind::Deliverable.default_size(), PopoutKind::Ask.default_size(), PopoutKind::Thread.default_size(), (2400.0, 1800.0), POPOUT_SMALLEST] {
                let sizes = Sizes { opens_at, smallest: POPOUT_SMALLEST };
                let (size, smallest) = opening(Some(screen), sizes);
                assert!(size.0 <= opens_at.0 && size.1 <= opens_at.1 && smallest.0 <= size.0 && smallest.1 <= size.1, "{size:?} {smallest:?}");
                for n in 0..MAX_POPOUTS {
                    let at = screen.physical(cascade_position(n, framed(size), screen.work()));
                    let b = super::fit(screen, sizes, (at.x.into(), at.y.into()), None, chrome(scale));
                    inside(screen, chrome(scale), b);
                }
            }
        }
        // Where there is room, as large as it was asked to be, and where it was stepped to.
        let screen = windows(0.0, 0.0, 1920.0, 1032.0, 1.0);
        let sizes = Sizes { opens_at: PopoutKind::Thread.default_size(), smallest: POPOUT_SMALLEST };
        assert_eq!(opening(Some(screen), sizes), (sizes.opens_at, sizes.smallest));
        assert_eq!(opening(None, sizes), (sizes.opens_at, sizes.smallest));
        let at = cascade_position(2, framed(sizes.opens_at), screen.work());
        assert_eq!(super::fit(screen, sizes, at, None, chrome(1.0)), Bounds { at: (104.0, 104.0), size: sizes.opens_at, smallest: sizes.smallest });
        // An Ask on 1280x800 with a taskbar 48 high: all 752, less the title bar.
        let compact = windows(0.0, 0.0, 1280.0, 752.0, 1.0);
        let ask = Sizes { opens_at: PopoutKind::Ask.default_size(), smallest: POPOUT_SMALLEST };
        assert_eq!(super::fit(compact, ask, (48.0, 0.0), None, chrome(1.0)), Bounds { at: (48.0, 0.0), size: (760.0, 713.0), smallest: POPOUT_SMALLEST });
    }

    #[test]
    fn a_work_area_in_logical_pixels_and_back() {
        let screen = windows(-1920.0, 60.0, 1920.0, 1020.0, 1.5);
        let work = screen.work();
        assert_eq!((work.x, work.y, work.w, work.h), (-1280.0, 40.0, 1280.0, 680.0));
        assert_eq!(screen.physical((work.x, work.y)), PhysicalPosition::new(-1920, 60));
        // A Mac at 2x: its units are logical already, and its physical pixels its own.
        let mac = Screen::new(Area { x: 3840.0, y: 50.0, w: 2880.0, h: 1610.0 }, 2.0, false).unwrap();
        assert_eq!((mac.work().x, mac.work().h), (1920.0, 805.0));
        assert_eq!(mac.physical((1920.0, 25.0)), PhysicalPosition::new(3840, 50));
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
