//! The terminal's own colours, and Pill's few on top of them.
//!
//! The background is never painted. It is asked for once, at the start
//! (`OSC 11`), because the tone of the selected row is mixed from it: a
//! fixed one would vanish on half the themes people use.

use std::time::{Duration, Instant};

use ratatui::style::{Color, Modifier, Style};

pub type Rgb = (u8, u8, u8);

/// How many colours the terminal shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Depth {
    /// `NO_COLOR`, or a terminal with none: bold and reversed alone.
    None,
    Sixteen,
    Indexed,
    True,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ground {
    Dark,
    Light,
    Unknown,
}

#[derive(Clone, Debug)]
pub struct Theme {
    pub depth: Depth,
    pub ground: Ground,
    pub background: Option<Rgb>,
    pub text: Option<Rgb>,
    /// The locale writes UTF-8: `›`, `✓`, the spinner and the code.
    pub utf8: bool,
    /// `TERM=linux`: a console whose 107 is no white.
    pub console: bool,
}

/// What the environment says, before the terminal is asked anything.
pub struct Env<'a>(pub &'a dyn Fn(&str) -> Option<String>);

impl Theme {
    pub fn of_env(env: &Env) -> Theme {
        let var = |name: &str| (env.0)(name).filter(|value| !value.is_empty());
        let term = var("TERM").unwrap_or_default();
        let depth = if var("NO_COLOR").is_some() || term == "dumb" {
            Depth::None
        } else if var("COLORTERM").is_some_and(|c| c == "truecolor" || c == "24bit") {
            Depth::True
        } else if term.contains("256color") {
            Depth::Indexed
        } else {
            Depth::Sixteen
        };
        let locale = var("LC_ALL").or_else(|| var("LC_CTYPE")).or_else(|| var("LANG")).unwrap_or_default().to_ascii_lowercase();
        // A Mac's terminal says nothing over SSH and writes UTF-8 all the same.
        let utf8 = locale.contains("utf-8") || locale.contains("utf8") || (cfg!(target_os = "macos") && locale.is_empty());
        let ground = match var("COLORFGBG").and_then(|c| c.rsplit(';').next().and_then(|last| last.parse::<u8>().ok())) {
            Some(7 | 15) => Ground::Light,
            Some(0..=6 | 8) => Ground::Dark,
            _ => Ground::Unknown,
        };
        Theme { depth, ground, background: None, text: None, utf8, console: term == "linux" }
    }

    /// Takes up what the terminal answered.
    pub fn told(&mut self, answer: &[u8]) {
        self.text = colour(answer, b"\x1b]10;").or(self.text);
        if let Some(background) = colour(answer, b"\x1b]11;") {
            self.background = Some(background);
            self.ground = if luminance(background) < 0.5 { Ground::Dark } else { Ground::Light };
        }
    }

    fn pick(&self, dark: (Rgb, u8), light: (Rgb, u8), sixteen: Style) -> Style {
        let (rgb, index) = match self.ground {
            Ground::Dark => dark,
            Ground::Light => light,
            Ground::Unknown if self.depth == Depth::None => return Style::new(),
            Ground::Unknown => return Style::new().add_modifier(sixteen.add_modifier),
        };
        match self.depth {
            Depth::True => Style::new().fg(Color::Rgb(rgb.0, rgb.1, rgb.2)),
            Depth::Indexed => Style::new().fg(Color::Indexed(index)),
            Depth::Sixteen => sixteen,
            Depth::None => Style::new(),
        }
    }

    pub fn strong(&self) -> Style {
        Style::new().add_modifier(Modifier::BOLD)
    }

    /// The quieter text: a value's second line, the footer.
    pub fn text2(&self) -> Style {
        const DARK: (Rgb, u8) = ((0x9f, 0xa1, 0x97), 247);
        const LIGHT: (Rgb, u8) = ((0x5a, 0x5c, 0x54), 240);
        // On a theme whose own text is fainter than this, quiet is louder.
        if let (Some(text), Some(back)) = (self.text, self.background) {
            let ours = if self.ground == Ground::Dark { DARK.0 } else { LIGHT.0 };
            if contrast(text, back) < contrast(ours, back) {
                return Style::new();
            }
        }
        self.pick(DARK, LIGHT, Style::new().add_modifier(Modifier::DIM))
    }

    pub fn ok(&self) -> Style {
        self.pick(((0x5b, 0xc9, 0x8a), 78), ((0x17, 0x70, 0x3a), 22), Style::new().fg(Color::Green))
    }

    pub fn fault(&self) -> Style {
        self.pick(((0xff, 0x5c, 0x6c), 203), ((0xc0, 0x18, 0x2a), 124), Style::new().fg(Color::Red))
    }

    /// The selected row's band and a text field: the background, an eighth
    /// of the way to the text. None where the background is not known.
    pub fn step(&self) -> Style {
        self.toned(0.12, 2)
    }

    /// One tone further: what is chosen or typed in on the band.
    pub fn step2(&self) -> Style {
        self.toned(0.28, 4)
    }

    fn toned(&self, how: f64, least: i16) -> Style {
        let Some(back) = self.background else { return Style::new() };
        let text = self.text.unwrap_or(if self.ground == Ground::Dark { (255, 255, 255) } else { (0, 0, 0) });
        let mix = |b: u8, t: u8| (f64::from(b) + (f64::from(t) - f64::from(b)) * how).round() as u8;
        let mixed = (mix(back.0, text.0), mix(back.1, text.1), mix(back.2, text.2));
        match self.depth {
            Depth::True => Style::new().bg(Color::Rgb(mixed.0, mixed.1, mixed.2)),
            Depth::Indexed => {
                let grey = |c: Rgb| ((level(c) - 8.0) / 10.0).round().clamp(0.0, 23.0) as i16;
                let (own, wanted) = (grey(back), grey(mixed));
                // Two steps away at least, or it cannot be told from it.
                let at = if self.ground == Ground::Dark { wanted.max(own + least) } else { wanted.min(own - least) };
                Style::new().bg(Color::Indexed(232 + at.clamp(0, 23) as u8))
            }
            _ => Style::new(),
        }
    }

    /// The chosen side of a choice: `step2`, or reversed where there is none.
    pub fn chosen(&self) -> Style {
        let step = self.step2();
        if step.bg.is_some() { step.add_modifier(Modifier::BOLD) } else { self.primary() }
    }

    pub fn primary(&self) -> Style {
        Style::new().add_modifier(Modifier::REVERSED)
    }

    /// The capsule: orange over cream in one cell, and the only orange.
    /// None at sixteen colours, which have neither.
    pub fn mark(&self) -> Option<Style> {
        match self.depth {
            Depth::True => Some(Style::new().fg(Color::Rgb(0xff, 0x40, 0x19)).bg(Color::Rgb(0xda, 0xd5, 0xc8))),
            Depth::Indexed => Some(Style::new().fg(Color::Indexed(202)).bg(Color::Indexed(253))),
            _ => None,
        }
        .filter(|_| self.utf8)
    }
}

/// The colour an `OSC` answer gives: `rgb:` and one to four hex digits each.
fn colour(answer: &[u8], start: &[u8]) -> Option<Rgb> {
    let at = answer.windows(start.len()).position(|w| w == start)? + start.len();
    let rest = &answer[at..];
    let end = rest.iter().position(|b| matches!(b, 0x07 | 0x1b)).unwrap_or(rest.len());
    let said = std::str::from_utf8(&rest[..end]).ok()?;
    let mut parts = said.strip_prefix("rgb:").or_else(|| said.strip_prefix("rgba:"))?.split('/').map(|part| {
        let most = 16u32.checked_pow(part.len() as u32).filter(|_| (1..=4).contains(&part.len()))? - 1;
        Some((u32::from_str_radix(part, 16).ok()? * 255 / most) as u8)
    });
    Some((parts.next()??, parts.next()??, parts.next()??))
}

fn level((r, g, b): Rgb) -> f64 {
    0.2126 * f64::from(r) + 0.7152 * f64::from(g) + 0.0722 * f64::from(b)
}

/// WCAG's relative luminance.
fn luminance((r, g, b): Rgb) -> f64 {
    let part = |c: u8| {
        let c = f64::from(c) / 255.0;
        if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
    };
    0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b)
}

fn contrast(a: Rgb, b: Rgb) -> f64 {
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

/// Asks the terminal its colours, in raw mode and before anything else reads
/// it: what came back, at most `within` later. `CSI c` is asked last, which
/// every terminal answers, so one that knows no `OSC 11` is not waited for.
pub fn ask(within: Duration) -> Vec<u8> {
    use std::io::Write;
    let mut out = std::io::stdout();
    if out.write_all(b"\x1b]10;?\x1b\\\x1b]11;?\x1b\\\x1b[c").and_then(|()| out.flush()).is_err() {
        return Vec::new();
    }
    let until = Instant::now() + within;
    let mut answer = Vec::new();
    while let Some(left) = until.checked_duration_since(Instant::now()) {
        match crate::term::read(left) {
            crate::term::Read::Some(bytes) => answer.extend(bytes),
            _ => break,
        }
        if answered(&answer) {
            break;
        }
    }
    answer
}

/// Whether the answer to `CSI c` (`CSI ? … c`) is in.
fn answered(answer: &[u8]) -> bool {
    answer.windows(3).enumerate().any(|(at, w)| w == b"\x1b[?" && answer[at + 3..].iter().find(|b| !(0x20..=0x3f).contains(*b)) == Some(&b'c'))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn theme(depth: Depth, back: Rgb, text: Rgb) -> Theme {
        let mut theme = Theme { depth, ground: Ground::Unknown, background: None, text: Some(text), utf8: true, console: false };
        theme.told(format!("\x1b]11;rgb:{:02x}/{:02x}/{:02x}\x07", back.0, back.1, back.2).as_bytes());
        theme
    }

    fn env(vars: &[(&str, &str)]) -> Theme {
        Theme::of_env(&Env(&|name| vars.iter().find(|(n, _)| *n == name).map(|(_, v)| (*v).to_owned())))
    }

    #[test]
    fn the_environment_says_how_many_colours_and_no_colour_wins() {
        assert_eq!(env(&[("TERM", "xterm-256color"), ("COLORTERM", "truecolor")]).depth, Depth::True);
        assert_eq!(env(&[("TERM", "xterm-256color")]).depth, Depth::Indexed);
        assert_eq!(env(&[("TERM", "screen")]).depth, Depth::Sixteen);
        assert_eq!(env(&[("TERM", "dumb"), ("COLORTERM", "truecolor")]).depth, Depth::None);
        let none = env(&[("NO_COLOR", "1"), ("COLORTERM", "truecolor"), ("LANG", "en_US.UTF-8")]);
        assert_eq!((none.depth, none.utf8), (Depth::None, true));
        assert_eq!((none.text2(), none.fault(), none.mark()), (Style::new(), Style::new(), None));
        // Set and empty is not set, as the convention has it.
        assert_eq!(env(&[("NO_COLOR", ""), ("COLORTERM", "24bit")]).depth, Depth::True);
        assert_eq!(env(&[("COLORFGBG", "0;15")]).ground, Ground::Light);
        assert_eq!(env(&[("COLORFGBG", "15;default;0")]).ground, Ground::Dark);
        assert!(!env(&[("LC_ALL", "C"), ("LANG", "en_US.UTF-8")]).utf8);
    }

    #[test]
    fn the_background_is_read_off_every_way_a_terminal_writes_it() {
        for answer in ["\x1b]11;rgb:2828/2c2c/3434\x1b\\", "\x1b]11;rgb:28/2c/34\x07", "x\x1b]10;rgb:f/f/f\x07\x1b]11;rgba:2828/2c2c/3434/ffff\x07"] {
            let mut theme = env(&[]);
            theme.told(answer.as_bytes());
            assert_eq!((theme.background, theme.ground), (Some((0x28, 0x2c, 0x34)), Ground::Dark), "{answer:?}");
        }
        let mut theme = env(&[]);
        theme.told(b"\x1b]11;rgb:zz/2/3\x07\x1b[?62c");
        assert_eq!((theme.background, theme.ground), (None, Ground::Unknown));
        assert!(answered(b"\x1b]11;rgb:0/0/0\x07\x1b[?62;4c") && !answered(b"\x1b]11;rgb:0/0/0\x07\x1b[?62;4"));
    }

    #[test]
    fn the_selected_row_is_told_from_every_background() {
        // Ghostty, Dracula, black, Solarized Dark, white, Solarized Light, Gruvbox Light.
        for (back, text) in [
            ((0x28, 0x2c, 0x34), (255, 255, 255)),
            ((0x28, 0x2a, 0x36), (0xf8, 0xf8, 0xf2)),
            ((0, 0, 0), (0xcc, 0xcc, 0xcc)),
            ((0x00, 0x2b, 0x36), (0x83, 0x94, 0x96)),
            ((255, 255, 255), (0, 0, 0)),
            ((0xfd, 0xf6, 0xe3), (0x65, 0x7b, 0x83)),
            ((0xfb, 0xf1, 0xc7), (0x3c, 0x38, 0x36)),
        ] {
            let Some(Color::Rgb(r, g, b)) = theme(Depth::True, back, text).step().bg else { panic!("no step on {back:?}") };
            let told = contrast((r, g, b), back);
            assert!(told > 1.1, "{told:.2} on {back:?}");
            let Some(Color::Indexed(at)) = theme(Depth::Indexed, back, text).step().bg else { panic!("no step on {back:?}") };
            let grey = 8 + 10 * (at - 232);
            assert!((f64::from(grey) - level(back)).abs() >= 9.0, "{at} on {back:?}");
        }
        // Solarized's own text is fainter than the quiet one: it is used as it is.
        assert_eq!(theme(Depth::True, (0, 0x2b, 0x36), (0x58, 0x6e, 0x75)).text2(), Style::new());
        assert_ne!(theme(Depth::True, (0, 0, 0), (255, 255, 255)).text2(), Style::new());
    }

    #[test]
    fn a_background_not_known_is_never_guessed_at() {
        let theme = Theme { depth: Depth::True, ground: Ground::Unknown, background: None, text: None, utf8: true, console: false };
        assert_eq!(theme.step(), Style::new());
        assert_eq!((theme.ok().fg, theme.fault().fg), (None, None));
        assert!(theme.text2().add_modifier.contains(Modifier::DIM));
        assert!(theme.chosen().add_modifier.contains(Modifier::REVERSED), "the chosen side is still told");
    }
}
