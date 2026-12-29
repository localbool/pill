//! A GitHub Release's body: a Download & Install block first, then the
//! release's What's New.
//!
//! The block is built from the release's own file names (a manifest's
//! artifacts, or the `SHA256SUMS` CI drafts from), so it links only what the
//! release carries: an installer missing for an OS or an arch is left out,
//! never linked to a file that is not there. Every link is the GitHub
//! Release's own asset (`https://github.com/<repo>/releases/download/v<version>/<name>`).
//!
//! The in-app What's New (`channels/<channel>-whats-new.json`) never carries
//! this block: it is for the release page alone.

use crate::{Error, Version};

/// The desktop app's Linux installers, in the order the table lists them:
/// (file extension, row label, the command that installs the file).
const LINUX_INSTALLERS: &[(&str, &str, &str)] = &[
    ("deb", "Ubuntu / Debian (`.deb`)", "sudo apt install ./{file}"),
    ("rpm", "Fedora / RHEL (`.rpm`)", "sudo dnf install ./{file}"),
    ("AppImage", "Any distribution (`.AppImage`)", "chmod +x {file} && ./{file}"),
];

/// Linux arches, as file names say them and as the table heads them.
const LINUX_ARCHES: &[(&str, &str)] = &[("x86_64", "x86_64"), ("aarch64", "ARM64")];

/// macOS disk images, best first: as file names say the arch, and who it is for.
const MACOS_DMGS: &[(&str, &str)] = &[("universal", "Apple Silicon & Intel"), ("aarch64", "Apple Silicon"), ("x86_64", "Intel")];

const INSTALL_SH: &str = "curl --proto '=https' --tlsv1.2 -fsSL https://pill.dev/install.sh | bash";
const BREW_CASK: &str = "brew install --cask pill-tech/tap/pill";

/// The Download & Install block for one release of `repo` (`owner/name`),
/// linking each of `names` (the release's file names) it knows.
///
/// A `stable` release also gives the Homebrew cask and `install.sh`, which
/// install the newest `stable` release. A Redpill build (`-redpill.N`) gives
/// its own files alone, and says those two install `stable`.
pub fn render_install_markdown(repo: &str, version: &str, names: &[&str]) -> Result<String, Error> {
    check_repo(repo)?;
    let parsed = Version::parse(version)?;
    let version = parsed.to_string();
    let redpill = parsed.pre.iter().any(|p| p.to_ascii_lowercase().contains("redpill"));
    let has = |name: &str| names.contains(&name);
    let url = |name: &str| format!("https://github.com/{repo}/releases/download/v{version}/{name}");

    let mut out = String::from("## Download & Install\n\n");
    if redpill {
        out.push_str("> **Redpill pre-release.** The files below install this build. Homebrew and `install.sh` install the latest stable release.\n\n");
    }

    // macOS: the one disk image, and the cask.
    let dmgs: Vec<(String, &str)> =
        MACOS_DMGS.iter().map(|(arch, who)| (format!("Pill-v{version}-macos-{arch}.dmg"), *who)).filter(|(name, _)| has(name)).collect();
    if !dmgs.is_empty() || !redpill {
        out.push_str("### macOS\n\n");
        for (name, who) in &dmgs {
            out.push_str(&format!("**[Download Pill for macOS (`.dmg`)]({})** · {who}\n\n", url(name)));
        }
        if !redpill {
            let lead = if dmgs.is_empty() { "With Homebrew:" } else { "Or with Homebrew:" };
            out.push_str(&format!("{lead}\n\n```bash\n{BREW_CASK}\n```\n\n"));
        }
    }

    // Linux: one row per package format, one column per arch.
    let rows: Vec<String> = LINUX_INSTALLERS
        .iter()
        .filter_map(|(ext, label, how)| {
            let cells: Vec<String> = LINUX_ARCHES
                .iter()
                .map(|(arch, head)| {
                    let name = format!("Pill-v{version}-linux-{arch}.{ext}");
                    if has(&name) {
                        format!("[{head}]({})", url(&name))
                    } else {
                        "—".to_owned()
                    }
                })
                .collect();
            if cells.iter().all(|c| c == "—") {
                return None;
            }
            // `uname -m` says `x86_64` or `aarch64`, as the file names do: the
            // one command fits either machine, and never picks up both files.
            let file = format!("Pill-v{version}-linux-$(uname -m).{ext}");
            Some(format!("| {label} | {} | `{}` |\n", cells.join(" | "), how.replace("{file}", &file)))
        })
        .collect();
    if !rows.is_empty() {
        out.push_str("### Linux\n\n");
        let heads: Vec<&str> = LINUX_ARCHES.iter().map(|(_, head)| *head).collect();
        out.push_str(&format!("| Package | {} | Install |\n", heads.join(" | ")));
        out.push_str(&format!("|{}\n", " --- |".repeat(heads.len() + 2)));
        for row in rows {
            out.push_str(&row);
        }
        out.push('\n');
    }

    // Anything, by one line: stable's installer.
    if !redpill {
        out.push_str("### One Line, macOS & Linux\n\n");
        out.push_str(&format!(
            "Asks what to install: the desktop app, an always-on hub for a server, or this machine as a node of a hub you already run. Checks the release's signature and checksums before anything runs.\n\n```bash\n{INSTALL_SH}\n```\n\nWith no questions, for scripts and servers:\n\n```bash\n# The desktop app\n{INSTALL_SH} -s -- --desktop\n\n# An always-on hub as a service (systemd on Linux, launchd on macOS)\n{INSTALL_SH} -s -- --hub\n\n# The pill CLI, hub, and node programs alone\n{INSTALL_SH} -s -- --cli-only\n```\n\n"
        ));
    }

    out.push_str(&format!(
        "**Verify:** [`SHA256SUMS`]({}) · [`manifest.json`]({}) · [`manifest.json.sig`]({}) · [How to verify](https://github.com/{repo}/blob/main/pill/docs/reproducible-builds.md)\n",
        url("SHA256SUMS"),
        url("manifest.json"),
        url("manifest.json.sig"),
    ));
    Ok(out)
}

/// A GitHub Release's whole body: the Download & Install block, a rule, and
/// the release's What's New (`whats_new`, as
/// [`crate::whats_new::render_release_markdown`] writes it) when there is one.
pub fn render_github_release_notes(repo: &str, version: &str, names: &[&str], whats_new: Option<&str>) -> Result<String, Error> {
    let mut out = render_install_markdown(repo, version, names)?;
    if let Some(notes) = whats_new.map(str::trim).filter(|n| !n.is_empty()) {
        out.push_str("\n---\n\n");
        out.push_str(notes);
        out.push('\n');
    }
    Ok(out)
}

/// `owner/name`, each part GitHub's own characters: nothing that could
/// close a Markdown link or open HTML.
fn check_repo(repo: &str) -> Result<(), Error> {
    let part = |p: &str| !p.is_empty() && !p.starts_with('.') && p.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'));
    match repo.split_once('/') {
        Some((owner, name)) if part(owner) && part(name) => Ok(()),
        _ => Err(Error::Malformed(format!("`{repo}` is not a GitHub repository (owner/name)"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPO: &str = "pill-tech/pill";

    /// Every file a full release carries, as `release.yml` names them.
    fn full(version: &str) -> Vec<String> {
        let mut names = vec![
            format!("Pill-v{version}-macos-universal.dmg"),
            format!("pill-desktop-v{version}-macos-universal.tar.gz"),
            format!("pill-v{version}-macos-universal.tar.gz"),
        ];
        for arch in ["x86_64", "aarch64"] {
            for ext in ["deb", "rpm", "AppImage"] {
                names.push(format!("Pill-v{version}-linux-{arch}.{ext}"));
            }
            names.push(format!("pill-v{version}-linux-{arch}.tar.gz"));
            names.push(format!("pill-desktop-v{version}-linux-{arch}.tar.gz"));
            names.push(format!("pill-vm-image-v{version}-linux-{arch}.tar.gz"));
        }
        names.push("SHA256SUMS".into());
        names
    }

    fn render(version: &str, names: &[String]) -> String {
        let names: Vec<&str> = names.iter().map(String::as_str).collect();
        render_install_markdown(REPO, version, &names).unwrap()
    }

    fn dl(version: &str, name: &str) -> String {
        format!("https://github.com/{REPO}/releases/download/v{version}/{name}")
    }

    #[test]
    fn a_full_stable_release_links_every_installer_by_its_exact_url() {
        let md = render("1.0.0", &full("1.0.0"));
        assert!(md.starts_with("## Download & Install\n\n### macOS\n\n"), "{md}");
        assert!(md.contains(&format!("**[Download Pill for macOS (`.dmg`)]({})** · Apple Silicon & Intel", dl("1.0.0", "Pill-v1.0.0-macos-universal.dmg"))), "{md}");
        assert!(md.contains("```bash\nbrew install --cask pill-tech/tap/pill\n```"), "{md}");
        assert!(md.contains("| Package | x86_64 | ARM64 | Install |\n| --- | --- | --- | --- |\n"), "{md}");
        for (ext, label, how) in [
            ("deb", "Ubuntu / Debian (`.deb`)", "`sudo apt install ./Pill-v1.0.0-linux-$(uname -m).deb`"),
            ("rpm", "Fedora / RHEL (`.rpm`)", "`sudo dnf install ./Pill-v1.0.0-linux-$(uname -m).rpm`"),
            ("AppImage", "Any distribution (`.AppImage`)", "`chmod +x Pill-v1.0.0-linux-$(uname -m).AppImage && ./Pill-v1.0.0-linux-$(uname -m).AppImage`"),
        ] {
            let row = format!(
                "| {label} | [x86_64]({}) | [ARM64]({}) | {how} |\n",
                dl("1.0.0", &format!("Pill-v1.0.0-linux-x86_64.{ext}")),
                dl("1.0.0", &format!("Pill-v1.0.0-linux-aarch64.{ext}"))
            );
            assert!(md.contains(&row), "no row {row:?} in\n{md}");
        }
        assert!(md.contains("### One Line, macOS & Linux\n\n"), "{md}");
        assert!(md.contains("\ncurl --proto '=https' --tlsv1.2 -fsSL https://pill.dev/install.sh | bash\n"), "{md}");
        for option in ["--desktop", "--hub", "--cli-only"] {
            assert!(md.contains(&format!("\ncurl --proto '=https' --tlsv1.2 -fsSL https://pill.dev/install.sh | bash -s -- {option}\n")), "{md}");
        }
        assert!(md.contains(&format!("[`SHA256SUMS`]({})", dl("1.0.0", "SHA256SUMS"))), "{md}");
        assert!(md.contains(&format!("[`manifest.json.sig`]({})", dl("1.0.0", "manifest.json.sig"))), "{md}");
        // The order a visitor reads in: macOS, Linux, the CLI, verifying.
        let at = |s: &str| md.find(s).unwrap_or_else(|| panic!("{s} missing"));
        assert!(at("### macOS") < at("### Linux") && at("### Linux") < at("### One Line") && at("### One Line") < at("**Verify:**"));
        // Code fences close, and the table's rows all have four cells.
        assert_eq!(md.matches("```").count() % 2, 0);
        for line in md.lines().filter(|l| l.starts_with('|')) {
            assert_eq!(line.matches(" | ").count(), 3, "{line}");
        }
    }

    /// Each option on the release page is one the repository's own
    /// `install.sh` says it takes.
    #[test]
    fn every_option_given_is_one_install_sh_takes() {
        let script = include_str!("../../../scripts/install.sh");
        let md = render("1.0.0", &full("1.0.0"));
        let options: Vec<&str> = md.lines().filter_map(|l| l.split_once("| bash -s -- ").map(|(_, option)| option)).collect();
        assert_eq!(options.len(), 3, "{md}");
        for option in options {
            assert!(script.contains(&format!("\n  {option} ")) && script.contains(&format!("\n    {option}) ")), "install.sh does not take {option}");
        }
    }

    #[test]
    fn an_installer_the_release_lacks_is_never_linked() {
        // No ARM64 .rpm, no AppImage at all, no disk image.
        let names: Vec<String> =
            full("1.2.3").into_iter().filter(|n| !n.ends_with("aarch64.rpm") && !n.ends_with(".AppImage") && !n.ends_with(".dmg")).collect();
        let md = render("1.2.3", &names);
        assert!(md.contains(&format!("| Fedora / RHEL (`.rpm`) | [x86_64]({}) | — | ", dl("1.2.3", "Pill-v1.2.3-linux-x86_64.rpm"))), "{md}");
        assert!(!md.contains("AppImage"), "{md}");
        assert!(!md.contains(".dmg"), "{md}");
        // A stable release still gives the cask under macOS.
        assert!(md.contains("### macOS\n\nWith Homebrew:"), "{md}");
        // Every link is to a file the release carries, or to what publish adds.
        let extra = ["manifest.json", "manifest.json.sig"];
        for link in md.split("](").skip(1).filter_map(|s| s.split(')').next()) {
            if let Some(name) = link.strip_prefix("https://github.com/pill-tech/pill/releases/download/v1.2.3/") {
                assert!(names.iter().any(|n| n == name) || extra.contains(&name), "links {name}, which the release lacks");
            }
        }
    }

    #[test]
    fn a_release_with_no_linux_installers_has_no_linux_table() {
        let md = render("1.0.0", &["Pill-v1.0.0-macos-universal.dmg".to_owned()]);
        assert!(!md.contains("### Linux") && !md.contains("| Package"), "{md}");
        // Another version's files are not this release's.
        let md = render("1.0.1", &full("1.0.0"));
        assert!(!md.contains(".dmg") && !md.contains("### Linux"), "{md}");
    }

    #[test]
    fn a_redpill_build_links_its_own_files_and_never_the_stable_installers() {
        let v = "1.0.0-redpill.7";
        let md = render(v, &full(v));
        assert!(md.contains("> **Redpill pre-release.**"), "{md}");
        assert!(md.contains(&dl(v, "Pill-v1.0.0-redpill.7-macos-universal.dmg")), "{md}");
        assert!(md.contains(&dl(v, "Pill-v1.0.0-redpill.7-linux-aarch64.deb")), "{md}");
        assert!(!md.contains("brew install"), "{md}");
        assert!(!md.contains("install.sh |"), "{md}");
        assert!(!md.contains("### One Line"), "{md}");
        // With no disk image, a Redpill build has no macOS heading at all.
        let names: Vec<String> = full(v).into_iter().filter(|n| !n.ends_with(".dmg")).collect();
        assert!(!render(v, &names).contains("### macOS"));
    }

    #[test]
    fn the_version_is_written_in_its_normal_form() {
        let md = render("v1.0.0", &full("1.0.0"));
        assert!(md.contains(&dl("1.0.0", "Pill-v1.0.0-macos-universal.dmg")), "{md}");
        assert!(!md.contains("vv1.0.0"), "{md}");
    }

    #[test]
    fn nothing_given_can_inject_markup_or_links() {
        for repo in ["pill-tech/pill)<script>", "pill-tech", "a/b/c", "", "/pill", "pill-tech/", "pill tech/pill", "pill-tech/../x", "<a>/b"] {
            assert!(render_install_markdown(repo, "1.0.0", &[]).is_err(), "{repo}");
        }
        for version in ["1.0.0<b>", "1.0.0)", "1.0", "1.0.0-<img>", "1.0.0 x"] {
            assert!(render_install_markdown(REPO, version, &[]).is_err(), "{version}");
        }
        // A file name with markup in it is never one the release is looked up
        // by: it is simply not linked.
        let md = render_install_markdown(REPO, "1.0.0", &["Pill-v1.0.0-macos-universal.dmg<script>", "x)[y](z"]).unwrap();
        assert!(!md.contains("<script"), "{md}");
        assert!(!md.contains("x)[y](z"), "{md}");
        assert!(!md.contains("<details>") && !md.contains("<a "), "{md}");
    }

    #[test]
    fn the_body_puts_the_install_block_above_the_whats_new() {
        let names: Vec<String> = full("1.0.0");
        let names: Vec<&str> = names.iter().map(String::as_str).collect();
        let whats_new = "## Smoother updates\n\n_v1.0.0 — 2026-12-21_\n\nUpdates arrive on their own.\n";
        let body = render_github_release_notes(REPO, "1.0.0", &names, Some(whats_new)).unwrap();
        assert!(body.starts_with("## Download & Install\n"), "{body}");
        assert!(body.ends_with("\n---\n\n## Smoother updates\n\n_v1.0.0 — 2026-12-21_\n\nUpdates arrive on their own.\n"), "{body}");
        assert_eq!(body.matches("\n---\n").count(), 1, "{body}");
        // No What's New: the block alone, with no dangling rule.
        let alone = render_github_release_notes(REPO, "1.0.0", &names, None).unwrap();
        assert_eq!(alone, render_install_markdown(REPO, "1.0.0", &names).unwrap());
        assert_eq!(render_github_release_notes(REPO, "1.0.0", &names, Some("  \n")).unwrap(), alone);
    }
}
