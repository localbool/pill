//! Pill's own colours, painted: its ink or its paper fills the window, and
//! everything else is a tone on it (`design/unified.css`).
//!
//! The terminal is asked for its background once, at the start (`OSC 11`),
//! only to choose between the two. Where it has too few colours for the
//! tones nothing is painted, and what they told apart is told by bold and
//! reversed text at the same places.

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
}

/// What a surface is painted in, from the window up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Ground,
    /// A card.
    Panel,
    /// On a card: the selected row, a keycap, a field, a second button.
    Control,
    /// On `Control`: what is chosen, and the buttons. All text on it is
    /// `text`: the quiet one is not read well there.
    High,
    /// The one main button of a screen.
    Button,
}

/// A colour as each kind of terminal is given it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Shade(Rgb, u8);

struct Palette {
    ground: Shade,
    panel: Shade,
    control: Shade,
    high: Shade,
    text: Shade,
    text2: Shade,
    /// On `Tone::Button`, which is `text` turned round: its label, its key.
    on: Shade,
    on2: Shade,
    ok: Shade,
    fault: Shade,
    /// The capsule's lower half, its light and its shade.
    cream: [Shade; 3],
}

const DARK: Palette = Palette {
    ground: Shade((0x12, 0x13, 0x11), 233),
    panel: Shade((0x1d, 0x1e, 0x1b), 234),
    control: Shade((0x2a, 0x2b, 0x27), 235),
    high: Shade((0x3b, 0x3d, 0x37), 237),
    text: Shade((0xf4, 0xf4, 0xf1), 255),
    text2: Shade((0x9f, 0xa1, 0x97), 247),
    on: Shade((0x12, 0x13, 0x11), 233),
    on2: Shade((0x5a, 0x5c, 0x54), 240),
    ok: Shade((0x5b, 0xc9, 0x8a), 78),
    fault: Shade((0xff, 0x5c, 0x6c), 203),
    cream: [Shade((0xda, 0xd5, 0xc8), 253), Shade((0xf7, 0xf6, 0xf1), 231), Shade((0xb4, 0xae, 0x9f), 249)],
};

const LIGHT: Palette = Palette {
    ground: Shade((0xf4, 0xf4, 0xf1), 231),
    panel: Shade((0xe7, 0xe7, 0xe2), 255),
    control: Shade((0xd8, 0xd8, 0xd2), 253),
    high: Shade((0xc6, 0xc6, 0xbf), 251),
    text: Shade((0x12, 0x13, 0x11), 233),
    text2: Shade((0x5a, 0x5c, 0x54), 240),
    on: Shade((0xf4, 0xf4, 0xf1), 231),
    on2: Shade((0x9f, 0xa1, 0x97), 247),
    ok: Shade((0x17, 0x70, 0x3a), 22),
    fault: Shade((0xc0, 0x18, 0x2a), 124),
    cream: [Shade((0xcf, 0xc9, 0xba), 253), Shade((0xe3, 0xde, 0xd1), 254), Shade((0xa8, 0xa2, 0x92), 249)],
};

/// The capsule's upper half and the tail of the `p`: the only orange.
const ORANGE: [Shade; 3] = [Shade((0xff, 0x40, 0x19), 202), Shade((0xff, 0x7a, 0x55), 209), Shade((0xd2, 0x30, 0x0b), 166)];
const EYES: Shade = Shade((0x1a, 0x16, 0x13), 234);

#[derive(Clone, Debug)]
pub struct Theme {
    pub depth: Depth,
    pub ground: Ground,
    /// The locale writes UTF-8: half blocks, `✓`, the spinner and the code.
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
        // Not known, it is Dark: every cell is painted, so either is read.
        let light = var("COLORFGBG").and_then(|c| c.rsplit(';').next().and_then(|last| last.parse::<u8>().ok())).is_some_and(|back| matches!(back, 7 | 15));
        Theme { depth, ground: if light { Ground::Light } else { Ground::Dark }, utf8, console: term == "linux" }
    }

    /// Takes up what the terminal answered.
    pub fn told(&mut self, answer: &[u8]) {
        if let Some(background) = colour(answer, b"\x1b]11;") {
            self.ground = if luminance(background) < 0.5 { Ground::Dark } else { Ground::Light };
        }
    }

    /// Whether the tones are painted. With too few colours for them, or no
    /// half block to shape them with, they are not.
    pub fn painted(&self) -> bool {
        self.utf8 && matches!(self.depth, Depth::True | Depth::Indexed)
    }

    fn palette(&self) -> &'static Palette {
        if self.ground == Ground::Dark { &DARK } else { &LIGHT }
    }

    fn shown(&self, shade: Shade) -> Color {
        match self.depth {
            _ if !self.painted() => Color::Reset,
            Depth::True => Color::Rgb(shade.0.0, shade.0.1, shade.0.2),
            _ => Color::Indexed(shade.1),
        }
    }

    /// A tone's colour, for ink or for paper: half a cell of it is ink.
    pub fn tone(&self, tone: Tone) -> Color {
        let palette = self.palette();
        self.shown(match tone {
            Tone::Ground => palette.ground,
            Tone::Panel => palette.panel,
            Tone::Control => palette.control,
            Tone::High => palette.high,
            // The main button is the text's own colour, turned round.
            Tone::Button => palette.text,
        })
    }

    /// Names and values.
    pub fn text(&self) -> Style {
        Style::new().fg(self.shown(self.palette().text))
    }

    pub fn strong(&self) -> Style {
        self.text().add_modifier(Modifier::BOLD)
    }

    /// The quieter text: labels, second lines, what a key does.
    pub fn text2(&self) -> Style {
        match self.depth {
            _ if self.painted() => Style::new().fg(self.shown(self.palette().text2)),
            Depth::None => Style::new(),
            _ => Style::new().add_modifier(Modifier::DIM),
        }
    }

    /// The label on the main button, and its key.
    pub fn on(&self) -> Style {
        Style::new().fg(self.shown(self.palette().on))
    }

    pub fn on2(&self) -> Style {
        Style::new().fg(self.shown(self.palette().on2))
    }

    fn sign(&self, shade: Shade, sixteen: Color) -> Style {
        Style::new().fg(match self.depth {
            _ if self.painted() => self.shown(shade),
            Depth::None => Color::Reset,
            _ => sixteen,
        })
    }

    /// The `✓` alone.
    pub fn ok(&self) -> Style {
        self.sign(self.palette().ok, Color::Green)
    }

    /// The `!` alone.
    pub fn fault(&self) -> Style {
        self.sign(self.palette().fault, Color::Red)
    }

    /// A pixel of the logo, by its letter in `ui`'s drawing.
    pub fn pixel(&self, letter: u8) -> Option<Color> {
        let palette = self.palette();
        Some(self.shown(match letter {
            b'#' => palette.text,
            b'o' => ORANGE[0],
            b'O' => ORANGE[1],
            b'q' => ORANGE[2],
            b'c' => palette.cream[0],
            b'C' => palette.cream[1],
            b'k' => palette.cream[2],
            b'e' => EYES,
            _ => return None,
        }))
    }

    /// `colour` on its way from the ground: `how` far, 0 to 1. As it is where
    /// nothing is painted.
    pub fn arriving(&self, colour: Color, how: f64) -> Color {
        let (Some(to), Some(from)) = (seen(colour), seen(self.tone(Tone::Ground))) else { return colour };
        let part = |a: u8, b: u8| (f64::from(a) + (f64::from(b) - f64::from(a)) * how.clamp(0.0, 1.0)).round() as u8;
        let at = (part(from.0, to.0), part(from.1, to.1), part(from.2, to.2));
        if self.depth == Depth::True { Color::Rgb(at.0, at.1, at.2) } else { Color::Indexed(nearest(at)) }
    }
}

/// What a colour of ours looks like; none for the terminal's own.
fn seen(colour: Color) -> Option<Rgb> {
    match colour {
        Color::Rgb(r, g, b) => Some((r, g, b)),
        Color::Indexed(n @ 16..=231) => {
            let level = |n: u8| if n == 0 { 0 } else { 55 + 40 * n };
            Some((level((n - 16) / 36), level((n - 16) / 6 % 6), level((n - 16) % 6)))
        }
        Color::Indexed(n @ 232..) => Some((8 + 10 * (n - 232), 8 + 10 * (n - 232), 8 + 10 * (n - 232))),
        _ => None,
    }
}

/// The one of the 240 fixed colours that is nearest.
fn nearest(to: Rgb) -> u8 {
    let far = |n: u8| {
        let (r, g, b) = seen(Color::Indexed(n)).unwrap_or_default();
        let part = |a: u8, b: u8| (i32::from(a) - i32::from(b)).pow(2);
        part(r, to.0) + part(g, to.1) + part(b, to.2)
    };
    (16..=255).min_by_key(|n| far(*n)).unwrap_or(16)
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

/// WCAG's relative luminance.
fn luminance((r, g, b): Rgb) -> f64 {
    let part = |c: u8| {
        let c = f64::from(c) / 255.0;
        if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
    };
    0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b)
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

    pub fn theme(depth: Depth, ground: Ground) -> Theme {
        Theme { depth, ground, utf8: true, console: false }
    }

    fn env(vars: &[(&str, &str)]) -> Theme {
        Theme::of_env(&Env(&|name| vars.iter().find(|(n, _)| *n == name).map(|(_, v)| (*v).to_owned())))
    }

    fn contrast(a: Shade, b: Shade, depth: Depth) -> f64 {
        let look = |shade: Shade| luminance(if depth == Depth::True { shade.0 } else { seen(Color::Indexed(shade.1)).unwrap() });
        let (a, b) = (look(a), look(b));
        (a.max(b) + 0.05) / (a.min(b) + 0.05)
    }

    #[test]
    fn the_environment_says_how_many_colours_and_no_colour_wins() {
        assert_eq!(env(&[("TERM", "xterm-256color"), ("COLORTERM", "truecolor")]).depth, Depth::True);
        assert_eq!(env(&[("TERM", "xterm-256color")]).depth, Depth::Indexed);
        assert_eq!(env(&[("TERM", "screen")]).depth, Depth::Sixteen);
        assert_eq!(env(&[("TERM", "dumb"), ("COLORTERM", "truecolor")]).depth, Depth::None);
        let none = env(&[("NO_COLOR", "1"), ("COLORTERM", "truecolor"), ("LANG", "en_US.UTF-8")]);
        assert_eq!((none.depth, none.utf8, none.painted()), (Depth::None, true, false));
        assert_eq!((none.text2(), none.fault().fg), (Style::new(), Some(Color::Reset)));
        // Set and empty is not set, as the convention has it.
        assert_eq!(env(&[("NO_COLOR", ""), ("COLORTERM", "24bit")]).depth, Depth::True);
        assert_eq!(env(&[("COLORFGBG", "0;15")]).ground, Ground::Light);
        assert_eq!(env(&[("COLORFGBG", "15;default;0")]).ground, Ground::Dark);
        assert_eq!(env(&[]).ground, Ground::Dark, "not known is Dark");
        assert!(!env(&[("LC_ALL", "C"), ("LANG", "en_US.UTF-8")]).utf8);
    }

    #[test]
    fn the_background_is_read_off_every_way_a_terminal_writes_it() {
        for answer in ["\x1b]11;rgb:f8f8/f8f8/f2f2\x1b\\", "\x1b]11;rgb:f8/f8/f2\x07", "x\x1b]10;rgb:0/0/0\x07\x1b]11;rgba:f8f8/f8f8/f2f2/ffff\x07"] {
            let mut theme = env(&[]);
            theme.told(answer.as_bytes());
            assert_eq!(theme.ground, Ground::Light, "{answer:?}");
        }
        // What it says is over what the environment guessed.
        let mut theme = env(&[("COLORFGBG", "0;15")]);
        theme.told(b"\x1b]11;rgb:28/2c/34\x07");
        assert_eq!(theme.ground, Ground::Dark);
        let mut theme = env(&[]);
        theme.told(b"\x1b]11;rgb:zz/2/3\x07\x1b[?62c");
        assert_eq!(theme.ground, Ground::Dark);
        assert!(answered(b"\x1b]11;rgb:0/0/0\x07\x1b[?62;4c") && !answered(b"\x1b]11;rgb:0/0/0\x07\x1b[?62;4"));
    }

    /// All text is read on whatever it can be on, and each tone is told from
    /// the one under it.
    #[test]
    fn every_text_is_read_on_every_tone_it_is_on() {
        for (palette, name) in [(&DARK, "dark"), (&LIGHT, "light")] {
            for depth in [Depth::True, Depth::Indexed] {
                for (text, back) in [
                    (palette.text, palette.ground),
                    (palette.text, palette.high),
                    (palette.text2, palette.ground),
                    (palette.text2, palette.panel),
                    (palette.text2, palette.control),
                    (palette.on, palette.text),
                    (palette.on2, palette.text),
                    (palette.ok, palette.panel),
                    (palette.fault, palette.panel),
                ] {
                    let told = contrast(text, back, depth);
                    assert!(told >= 4.5, "{told:.2} for {text:?} on {back:?}, {name} {depth:?}");
                }
                for (upper, lower) in [(palette.panel, palette.ground), (palette.control, palette.panel), (palette.high, palette.control)] {
                    assert!(contrast(upper, lower, depth) > 1.07, "{upper:?} on {lower:?}, {name} {depth:?}");
                }
            }
        }
    }

    /// Each pixel of the capsule is told from the ground it is on, or its
    /// outline has a bite out of it.
    #[test]
    fn the_capsule_is_whole_on_either_ground() {
        for (palette, name) in [(&DARK, "dark"), (&LIGHT, "light")] {
            for depth in [Depth::True, Depth::Indexed] {
                for shade in palette.cream.iter().chain(&ORANGE) {
                    let told = contrast(*shade, palette.ground, depth);
                    assert!(told >= 1.2, "{told:.2} for {shade:?}, {name} {depth:?}");
                }
            }
        }
    }

    #[test]
    fn a_colour_arrives_from_the_ground_and_ends_as_itself() {
        for ground in [Ground::Dark, Ground::Light] {
            for depth in [Depth::True, Depth::Indexed] {
                let theme = theme(depth, ground);
                for tone in [Tone::Panel, Tone::Control, Tone::High, Tone::Button] {
                    let to = theme.tone(tone);
                    assert_eq!(seen(theme.arriving(to, 0.0)), seen(theme.tone(Tone::Ground)), "{tone:?}");
                    assert_eq!(seen(theme.arriving(to, 1.0)), seen(to), "{tone:?}");
                }
            }
            // With nothing painted there is nothing to fade.
            assert_eq!(theme(Depth::Sixteen, ground).arriving(Color::Green, 0.5), Color::Green);
        }
    }

    #[test]
    fn with_no_utf8_or_few_colours_nothing_is_painted() {
        let mut plain = theme(Depth::True, Ground::Light);
        plain.utf8 = false;
        for theme in [plain, theme(Depth::Sixteen, Ground::Dark), theme(Depth::None, Ground::Dark)] {
            for tone in [Tone::Ground, Tone::Panel, Tone::Control, Tone::High, Tone::Button] {
                assert_eq!(theme.tone(tone), Color::Reset);
            }
            assert_eq!(theme.text().fg, Some(Color::Reset));
        }
    }
}
