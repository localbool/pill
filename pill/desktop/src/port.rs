//! The loopback port the hub's clients listener takes. Chosen once and kept
//! in the app's data folder: the page's origin (`http://127.0.0.1:<port>`)
//! is where the browser keeps the app's own storage (drafts, the hub it
//! talks to), so it must not move between launches.

use std::net::TcpListener;
use std::path::Path;

/// The port Pill asks for first.
pub const PREFERRED: u16 = 7420;
/// How far past it to look before letting the system choose.
pub const SPAN: u16 = 200;

/// The port to use: the one kept from before when it is free, else 7420,
/// else the first free one after it. None: let the system pick.
pub fn choose(kept: Option<u16>, free: impl Fn(u16) -> bool) -> Option<u16> {
    if let Some(port) = kept.filter(|p| *p != 0) {
        if free(port) {
            return Some(port);
        }
    }
    (PREFERRED..=PREFERRED.saturating_add(SPAN)).find(|p| free(*p))
}

pub fn is_free(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

/// Reads the kept port, chooses, keeps the choice.
pub fn pick(dir: &Path) -> Result<u16, String> {
    let file = dir.join("port");
    let kept = std::fs::read_to_string(&file).ok().and_then(|t| t.trim().parse::<u16>().ok());
    let port = match choose(kept, is_free) {
        Some(port) => port,
        None => TcpListener::bind(("127.0.0.1", 0)).and_then(|l| l.local_addr()).map(|a| a.port()).map_err(|e| format!("no free port: {e}"))?,
    };
    if kept != Some(port) {
        pill_release::trust::write_atomic(&file, format!("{port}\n").as_bytes()).map_err(|e| e.to_string())?;
    }
    Ok(port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_kept_port_wins_while_it_is_free() {
        assert_eq!(choose(Some(7431), |_| true), Some(7431));
    }

    #[test]
    fn the_preferred_port_first_then_the_next_free_one() {
        assert_eq!(choose(None, |_| true), Some(7420));
        assert_eq!(choose(None, |p| p >= 7423), Some(7423));
        assert_eq!(choose(Some(7431), |p| p != 7431), Some(7420));
        assert_eq!(choose(Some(0), |_| true), Some(7420));
    }

    #[test]
    fn nothing_free_in_the_span_lets_the_system_choose() {
        assert_eq!(choose(Some(7431), |_| false), None);
    }

    #[test]
    fn the_choice_is_kept() {
        let dir = std::env::temp_dir().join(format!("pill-desktop-port-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let first = pick(&dir).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("port")).unwrap().trim(), first.to_string());
        assert_eq!(pick(&dir).unwrap(), first);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
