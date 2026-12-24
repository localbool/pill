//! The hub's `wip/<slug>` names and commit hygiene are
//! `pill/scripts/wip-common.sh`'s, run side by side: every name its
//! `wip_slug` takes or refuses, every line its `WIP_AI_TRAILER_RE` and every
//! `name <email>` its `WIP_AI_IDENTITY_RE` matches or not, the Rust says the
//! same; and each alternative of either pattern has a line it must match, so
//! one dropped on both sides fails too.

use std::path::{Path, PathBuf};
use std::io::Write;
use std::process::{Command, Stdio};

use pill_git_handoff::wip::{ai_identity, ai_trailer, wip_slug};

fn script() -> PathBuf {
    let at = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/wip-common.sh");
    assert!(at.is_file(), "wip-common.sh is not at {}", at.display());
    at
}

/// What the script's `wip_slug` prints for `name`, or None when it refuses.
fn script_slug(name: &str) -> Option<String> {
    let out = Command::new("bash").args(["-c", r#". "$1"; wip_slug "$2""#, "_"]).arg(script()).arg(name).output().unwrap();
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim_end_matches('\n').to_owned())
}

#[test]
fn every_name_is_taken_or_refused_as_the_script_does() {
    let mut names: Vec<String> = [
        "feat-x", "wip/feat-x", "refs/heads/wip/a.b_c-1", "0day", "releasenotes", "version", "v", "mainline", "", "wip/", "main", "wip/master", "head", "HEAD", "trunk", "develop", "gh-pages", "release", "release-1", "release.2", "release_x", "v1", "v2.0",
        "refs/tags/v1", "tags/v1", "refs/heads/main", "refs/heads/feat", "refs/remotes/origin/x", "origin/feat", "Feat", "-x", ".x", "_x", "a/b", "wip/a/b", "a..b", "a.lock", "a.", "a b", "+wip/foo", "wip/+foo", "x~1", "x^", "x:y",
        "wip/wip/x", "refs/heads/wip/", "wip/main", "wip/release-2", "feat\nx", "wip/feat\n", "\nfeat",
        // Starts with a release but is none, and versioned releases: both sides of the line.
        "release-timing-guards", "wip/release-timing-guards", "release-verify", "release-v", "release.notes", "release_notes", "release_1", "release-v1", "release-v1.2.3", "release.v2", "release_v3", "wip/release-v2.0", "release-", "release.",
        "release/1.2", "release-V1",
    ]
    .iter()
    .map(|s| (*s).to_owned())
    .collect();
    names.push("a".repeat(100));
    names.push("a".repeat(101));
    for name in &names {
        let ours = wip_slug(name).ok().map(|w| w.slug);
        assert_eq!(ours, script_slug(name), "`{name}`: ours vs wip-common.sh");
    }
}

/// Which of `lines` the script's pattern (the variable named `var`)
/// matches, as `wip-common.sh` runs it: awk on the lowercased line, in the
/// C locale.
fn script_matches(var: &str, lines: &[String]) -> Vec<bool> {
    let program = format!(r#". "$1"; WIP_RE="${var}" LC_ALL=C awk 'BEGIN {{ re = ENVIRON["WIP_RE"] }} {{ print (tolower($0) ~ re) ? 1 : 0 }}'"#);
    let mut child = Command::new("bash").args(["-c", &program, "_"]).arg(script()).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    child.stdin.take().unwrap().write_all(format!("{}\n", lines.join("\n")).as_bytes()).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success());
    let said: Vec<bool> = String::from_utf8_lossy(&out.stdout).lines().map(|line| line == "1").collect();
    assert_eq!(said.len(), lines.len(), "one answer a line");
    said
}

/// Asserts the script and the Rust agree on every line, and that each of
/// `yes` is matched (by both) and each of `no` is not.
fn agree(var: &str, ours: impl Fn(&str) -> bool, yes: &[String], no: &[String], either: &[String]) {
    let lines: Vec<String> = yes.iter().chain(no).chain(either).cloned().collect();
    let script = script_matches(var, &lines);
    for (n, (line, said)) in lines.iter().zip(script).enumerate() {
        assert_eq!(ours(line), said, "`{line}`: ours vs {var}");
        if n < yes.len() {
            assert!(said, "`{line}` should match {var}");
        } else if n < yes.len() + no.len() {
            assert!(!said, "`{line}` should not match {var}");
        }
    }
}

fn owned(lines: &[&str]) -> Vec<String> {
    lines.iter().map(|s| (*s).to_owned()).collect()
}

// Each alternative of the two patterns, as `wip-common.sh` spells them: a
// dropped one (on either side) leaves a line below unmatched and fails.
const TOOLS: [&str; 16] = ["claude", "codex", "chatgpt", "gemini", "copilot", "cursor", "devin", "aider", "antigravity", "opencode", "amp", "jules", "windsurf", "tabnine", "codeium", "factory-droid"];
const QUALIFIERS: [&str; 10] = ["code", "opus", "sonnet", "haiku", "fable", "agent", "cli", "bot", "assist", "cowork"];
const KEYS: [&str; 7] = ["Co-authored-by", "Co-developed-by", "Generated-by", "Assisted-by", "AI-Assisted-By", "Signed-off-by", "Helped-by"];
const NAMES: [&str; 15] = ["Anthropic", "OpenAI", "ChatGPT", "Codex", "Gemini", "Copilot", "Antigravity", "Windsurf", "Codeium", "Tabnine", "Amazon Q", "opencode", "ampcode", "Sourcegraph", "factory-droid"];
const LOCALS: [&str; 11] = ["noreply", "no-reply", "claude", "codex", "chatgpt", "cursoragent", "amp", "opencode", "devin", "agent", "bot"];
const DOMAINS: [&str; 10] = ["anthropic.com", "openai.com", "cursor.com", "ampcode.com", "opencode.ai", "cognition.ai", "aider.chat", "windsurf.com", "codeium.com", "tabnine.com"];
const BOTS: [&str; 11] = ["claude", "copilot", "codex", "chatgpt", "devin", "cursor", "gemini", "jules", "aider", "opencode", "factory-droid"];
const FOOTERS: [&str; 10] = ["Claude", "Codex", "ChatGPT", "Gemini", "Copilot", "Cursor", "aider", "Antigravity", "opencode", "Amp"];

/// The display names an AI author has, one per alternative of the name rule
/// for every tool.
fn ai_names() -> Vec<String> {
    let mut names = Vec::new();
    for tool in TOOLS {
        names.push(format!("{tool} (workhorse)"));
        names.push(format!("{tool}(reviewer)"));
        names.extend(QUALIFIERS.iter().map(|q| format!("{tool} {q}")));
        names.push(format!("{tool}-{}", QUALIFIERS[0]));
        names.push(format!("{tool} 4"));
        names.push(format!("{tool}-ai-integration"));
        names.push(format!("{tool}-ai"));
        names.push(format!("{tool}agent"));
        names.push(format!("{tool}[bot]"));
        names.push(format!("{tool}:{tool}-model-1"));
    }
    names
}

/// People: every false positive a review found, and their kin.
const PEOPLE: [&str; 20] = [
    "Devin Botha", "Claude Clifford", "Jules Clinton", "Devin Cline", "Claude Coderre", "Claude Botelho", "Claude-Aimé Dupont", "Jules-Aimé Martin", "Claude (Jay) Dupont", "Claude Dupont", "Claude", "Amparo Ruiz", "Cursor Smith", "Jules Verne", "Haider Ali",
    "Claude Agentsson", "Devin Opusdei", "Claude: Dupont", "Raider (aiders)", "Jane (aider) Doe",
];

#[test]
fn every_line_is_a_trailer_or_not_as_the_script_says() {
    let mut yes: Vec<String> = Vec::new();
    for key in KEYS {
        yes.push(format!("{key}: Claude Opus 5.5 <noreply@anthropic.com>"));
    }
    yes.extend(ai_names().iter().map(|name| format!("Co-authored-by: {name} <x@example.com>")));
    yes.extend(ai_names().iter().map(|name| format!("Assisted-by: {name}")));
    yes.extend(NAMES.iter().map(|name| format!("Generated-by: {name}")));
    yes.extend(NAMES.iter().map(|name| format!("Co-authored-by: {name} <x@example.com>")));
    yes.extend(["Generated-by: Google Gemini", "Co-authored-by: GitHub Copilot <x@example.com>"].map(String::from));
    yes.extend(["Assisted-by: GPT-5", "Helped-by: gpt4 <x@example.com>", "Co-authored-by: Jane Doe via gpt-4o", "Assisted-by:gpt-5"].map(String::from));
    yes.extend(["Co-authored-by: Jane Doe (aider) <jane@example.com>", "Co-authored-by: Jane Doe (aider)", "Co-authored-by: Jane Doe (aider)  <x>"].map(String::from));
    for local in LOCALS {
        yes.push(format!("Co-authored-by: Jane <{local}@{}>", DOMAINS[0]));
    }
    for domain in DOMAINS {
        yes.push(format!("Co-authored-by: Jane <{}@{domain}>", LOCALS[0]));
    }
    yes.extend(["Co-authored-by: x <claude@users.noreply.github.com>", "Co-authored-by: x <1+copilot@users.noreply.github.com>"].map(String::from));
    yes.extend(BOTS.iter().map(|bot| format!("Co-authored-by: x <123+my-{bot}-app[bot]@users.noreply.github.com>")));
    yes.extend(FOOTERS.iter().map(|tool| format!("🤖 Generated with [{tool}](https://example.com)")));
    yes.extend(["Generated by Codex", "> generated with Cursor", "Generated by amp.", "Generated with amp"].map(String::from));

    let mut no: Vec<String> = PEOPLE.iter().map(|name| format!("Co-authored-by: {name} <someone@example.com>")).collect();
    no.extend(
        [
            "Co-authored-by: Jane Doe <jane@anthropic.com>",
            "Signed-off-by: Sam Altman <sam@openai.com>",
            "\tCo-authored-by\t: x <x@anthropic.com>",
            "Co-authored-by: Mara Gemini <mara@example.com>",
            "Co-authored-by: Mara <mara@codexsoftware.com>",
            "Co-authored-by: Jane <jane@cursor.com>",
            "Co-authored-by: Ampersand Lee <amp@example.com>",
            "Co-authored-by: Egypt4 Fan <e@example.com>",
            "Co-authored-by: Codexia Moss <c@example.com>",
            "Co-authored-by: gpt-x",
            "Co-authored-by: gpt--5",
            "Co-authored-by Claude Code",
            "Reviewed-by: Claude Code",
            "x co-authored-by: claude code",
            "Assisted-by: Claude: thanks",
            "Drop duplicate items generated by Codex app-server.",
            "Regenerated with Claude Code by hand",
            "fix: lint the files generated with claude-gen",
            "Thread titles generated by Gemini are now cached.",
            "Generated by amplify.sh, not by hand.",
            "Generated with: Claude",
            "",
            " ",
            "Co-authored-by:",
        ]
        .map(String::from),
    );
    // Either way, as long as both say the same.
    let either = owned(&[
        "co-authored-by:claude 4", "Co-authored-by: claude  code", "Co-authored-by: Devin <devin-ai-integration[bot]@users.noreply.github.com>", "Co-authored-by: a <b> (aider) <c>", "Co-authored-by: x <noreply@x@anthropic.com>", "Co-authored-by: Claude (x) <y (z)>",
        "Co-authored-by: x <<noreply@anthropic.com>>", "Co-authored-by: x <12+34+claude[bot]@users.noreply.github.com>", "Co-authored-by: Ⓒlaude Code", "Co-authored-by: claude\u{0b}code", "Co-authored-by: claude-\u{301}code", "generated  with claude", "generated with  claude",
        "GENERATED WITH ANTIGRAVITY", "  * Generated by Codex", "Generated by amp3", "Co-authored-by: Google  Gemini", "Co-authored-by: googlegemini", "Co-authored-by: Amazon Qwen", "Co-authored-by: é gpt-4", "Co-authored-by: Claude (a(b)) <x>", "Co-authored-by: Claude () <x>",
    ]);
    agree("WIP_AI_TRAILER_RE", ai_trailer, &yes, &no, &either);
}

#[test]
fn every_identity_is_ai_or_not_as_the_script_says() {
    let line = |(name, email): &(String, String)| format!("{name} <{email}>");
    let split = |line: &str| -> (String, String) {
        let (name, email) = line.rsplit_once(" <").unwrap();
        (name.to_owned(), email.strip_suffix('>').unwrap().to_owned())
    };
    let mut yes: Vec<(String, String)> = ai_names().into_iter().map(|name| (name, "x@example.com".to_owned())).collect();
    yes.push(("Jane Doe (aider)".into(), "jane@example.com".into()));
    yes.push(("Jane Doe (aider) ".into(), "jane@example.com".into()));
    for local in LOCALS {
        yes.push(("Jane".into(), format!("{local}@{}", DOMAINS[0])));
    }
    for domain in DOMAINS {
        yes.push(("Jane".into(), format!("{}@{domain}", LOCALS[0])));
    }
    yes.push(("x".into(), "claude@users.noreply.github.com".into()));
    yes.push(("x".into(), "198982749+Copilot@users.noreply.github.com".into()));
    yes.extend(BOTS.iter().map(|bot| ("x".to_owned(), format!("123+my-{bot}-app[bot]@users.noreply.github.com"))));
    yes.push(("x".into(), "161369871+google-labs-jules[bot]@users.noreply.github.com".into()));

    let mut no: Vec<(String, String)> = PEOPLE.iter().map(|name| ((*name).to_owned(), "someone@example.com".to_owned())).collect();
    for (name, email) in [
        ("Abdullah1738", "12951142+Abdullah1738@users.noreply.github.com"),
        ("Jane", "jane@anthropic.com"),
        ("Jane", "noreply@x@anthropic.com"),
        ("Pill Test", "test@pill.invalid"),
        ("Ampersand (x)", "x@example.com"),
        ("Gemini", "gemini@example.com"),
        ("x", "12+octo[bot]@users.noreply.github.com"),
        ("x", "abc+claude[bot]@users.noreply.github.com"),
        ("x", "12+34+claude[bot]@users.noreply.github.com"),
        ("x", "+claude@users.noreply.github.com"),
        ("x", "[bot]@users.noreply.github.com"),
        ("", ""),
    ] {
        no.push((name.to_owned(), email.to_owned()));
    }
    let either: Vec<(String, String)> = [
        ("Claude-", "code@example.com"), ("claude - code", "x@example.com"), ("Cursor Agent", "x@example.com"), ("Claude (a(b))", "x@example.com"), ("Claude ()", "x@example.com"), ("Claude (x) y", "x@example.com"), ("claude\tcli", "x@example.com"), ("Claude Opusé", "x@example.com"),
        ("Claude Codé", "x@example.com"), ("devin-aï", "x@example.com"), ("Gemini", "gemini@example.com"),
    ]
    .iter()
    .map(|(name, email)| ((*name).to_owned(), (*email).to_owned()))
    .collect();
    let (yes, no, either): (Vec<String>, Vec<String>, Vec<String>) = (yes.iter().map(line).collect(), no.iter().map(line).collect(), either.iter().map(line).collect());
    agree(
        "WIP_AI_IDENTITY_RE",
        |text| {
            let (name, email) = split(text);
            ai_identity(&name, &email)
        },
        &yes,
        &no,
        &either,
    );
}
