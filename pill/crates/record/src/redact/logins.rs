//! Logins as people write them down, which `name: value` alone does not
//! find ([`super::assignments`]): a label in Markdown (`**Password:** …`,
//! `` `password`: … ``, a table's `| Password | … |`), `pass:` and `pw:`,
//! a sentence (`the password for root is …`), a user name and its password
//! side by side (`creds root / …`, `https://host:8006 root@pam …`), and a
//! password in an address (`https://user:…@host`).
//!
//! Only the password goes: the label, the user name and the host stay.
//! What is only a word about passwords (`the password is required`,
//! `pass: 128, fail: 0`) stays too: the looser the way a value is given,
//! the more it must itself read as a password ([`loose`], [`strict`]).

use super::names_secret;

/// The most bytes looked through for a quote's or a parenthesis's end, for
/// `is` after `password for …`, and for a host around an account.
const QUOTED_MOST: usize = 256;
const PAREN_MOST: usize = 40;
const FOR_MOST: usize = 60;
const HOST_WITHIN: usize = 200;
/// The most bytes of an address's login.
const USERINFO_MOST: usize = 512;

/// Accounts a password is written beside with no label.
const ACCOUNTS: &[&str] = &["root", "admin", "administrator", "ubuntu", "postgres", "sa", "pi"];
/// Words that name who signs in.
const USERS: &[&str] = &["user", "username", "login", "creds", "credentials"];
/// Words after a label that are another label or no value at all.
const NO_VALUE: &[&str] = &["and", "or", "user", "username", "login", "host", "hostname", "password", "passwd", "pass", "true", "false", "yes", "no", "none", "null", "nil", "ok", "fail", "failed", "passed", "skip", "skipped", "error"];
/// Words before `pass:` that make it a verb (`all pass: …`, `must still
/// pass: …`).
const PASSES: &[&str] = &["all", "still", "must", "should", "to", "not", "can", "will", "may", "now", "both", "they", "it", "tests", "checks", "that", "which"];
/// Names of ciphers, encodings and the like, which mix letters and digits
/// as a password does.
const TECH: &[&str] = &[
    "sha1", "sha256", "sha512", "md5", "base64", "base32", "utf8", "argon2", "argon2id", "argon2i", "oauth2", "x509", "pbkdf2", "1password", "ipv4", "ipv6", "ed25519", "aes128", "aes256", "http2", "k8s", "e2e", "s3",
    "ec2",
];
/// What stands before `:x@host` that is no user name.
const NO_USER: &[&str] = &["mailto", "cc", "bcc", "to", "from", "email", "mail", "by", "http", "https"];

/// Whether `lower` (a text in lower case) may hold a login.
pub(super) fn could_hold(lower: &str) -> bool {
    ["pass", "pw", "token", "secret", "key", "creds", "login", "user", "://", "root", "admin", "ubuntu", "postgres", "curl"].iter().any(|word| lower.contains(word)) || lower.contains('@')
}

/// `text` with the passwords of the logins it holds redacted.
pub(super) fn logins(text: &str) -> String {
    let lower = text.to_ascii_lowercase();
    if !could_hold(&lower) {
        return text.to_owned();
    }
    let addresses = Scan { text, lower: &lower, spans: Vec::new() }.addresses();
    let text = with_values(text, addresses);
    let lower = text.to_ascii_lowercase();
    let labelled = Scan { text: &text, lower: &lower, spans: Vec::new() }.labels();
    with_values(&text, labelled)
}

/// `text` with each of `spans` (in order, none inside another) redacted.
fn with_values(text: &str, spans: Vec<(usize, usize)>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0usize;
    for (from, to) in spans {
        out.push_str(&text[last..from]);
        out.push_str(super::VALUE);
        last = to;
    }
    out.push_str(&text[last..]);
    out
}

/// How a value is given after its label.
#[derive(Clone, Copy, PartialEq, Eq)]
enum By {
    /// `:` or `=`; whether space follows it.
    Mark { spaced: bool },
    /// `is`, `was`, a dash, an arrow or a table's `|`.
    Said,
    /// Only space.
    Space,
}

/// A value: where it is, whether it was in quotes, and where it was looked
/// for from there on.
#[derive(Clone, Copy)]
struct Value {
    from: usize,
    to: usize,
    quoted: bool,
}

struct Scan<'a> {
    text: &'a str,
    lower: &'a str,
    spans: Vec<(usize, usize)>,
}

impl<'a> Scan<'a> {
    fn byte(&self, at: usize) -> Option<u8> {
        self.text.as_bytes().get(at).copied()
    }

    /// Past the white space from `at`, on its line (a page's no-break
    /// spaces too).
    fn blanks(&self, at: usize) -> usize {
        self.text[at..].find(|c: char| !blank(c)).map_or(self.text.len(), |n| at + n)
    }

    /// Past the token at `at`: up to white space, or to one of `stops`.
    fn token(&self, at: usize, stops: &[char]) -> usize {
        self.text[at..].find(|c: char| c.is_whitespace() || stops.contains(&c)).map_or(self.text.len(), |n| at + n)
    }

    /// The word (letters, digits, `_`, `-`) at `at`, in lower case.
    fn word(&self, at: usize) -> &'a str {
        let to = self.lower[at..].bytes().position(|b| !super::name_char(b as char)).map_or(self.lower.len(), |n| at + n);
        &self.lower[at..to]
    }

    // ------------------------------------------------------- addresses

    /// The passwords in addresses: `scheme://user:…@host`, a random token
    /// alone before the `@`, and `user:…@host` with no scheme.
    fn addresses(mut self) -> Vec<(usize, usize)> {
        let mut at = 0usize;
        while at < self.text.len() {
            let from = at + self.text[at..].find(|c: char| !apart(c)).unwrap_or(self.text.len() - at);
            let to = from + self.text[from..].find(apart).unwrap_or(self.text.len() - from);
            if self.text[from..to].contains('@') {
                self.address(from, to);
            }
            at = to.max(at + 1);
            while !self.text.is_char_boundary(at) {
                at += 1;
            }
        }
        self.spans
    }

    /// The passwords of the addresses in one run with no white space.
    fn address(&mut self, from: usize, to: usize) {
        let mut at = from;
        let mut schemes = false;
        while let Some(login) = self.text[at..to].find("://").map(|n| at + n + 3) {
            schemes = true;
            at = login;
            let next = self.text[login..to].find("://").map_or(to, |n| login + n);
            let mut most = next.min(login + USERINFO_MOST);
            while !self.text.is_char_boundary(most) {
                most -= 1;
            }
            let rest = &self.text[login..most];
            let authority = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
            let colon = authority.find(':');
            let end = match (authority.rfind('@'), colon) {
                (Some(end), _) => Some(end),
                // A password with a `/`, `?` or `#` of its own; never a
                // port and then a path (`https://host:443/@scope/x`).
                (None, Some(colon)) if colon > 0 && !authority[colon + 1..].bytes().all(|b| b.is_ascii_digit()) => rest.rfind('@'),
                _ => None,
            };
            let Some(end) = end else { continue };
            match colon.filter(|&colon| colon < end) {
                Some(colon) if end > colon + 1 => self.spans.push((login + colon + 1, login + end)),
                None if super::random_body(&rest[..end]) => self.spans.push((login, login + end)),
                _ => {}
            }
            at = login + end;
        }
        if schemes {
            return;
        }
        // `root:…@host`, as `ssh` and `scp` helpers are given it.
        let run = &self.text[from..to];
        let (Some(colon), Some(end)) = (run.find(':'), run.rfind('@')) else { return };
        let user = &run[..colon];
        let host = &run[end + 1..];
        if end < colon + 4 || user.is_empty() || !user.bytes().all(|b| super::name_char(b as char) || b == b'.') {
            return;
        }
        let user = user.to_ascii_lowercase();
        let password = &run[colon + 1..end];
        if !NO_USER.contains(&user.as_str()) && host_like(host) && (strict(password) || ACCOUNTS.contains(&user.as_str())) {
            self.spans.push((from + colon + 1, from + end));
        }
    }

    // ---------------------------------------------------------- labels

    /// The values given to a label, and those beside a user name.
    fn labels(mut self) -> Vec<(usize, usize)> {
        let bytes = self.lower.as_bytes();
        let mut at = 0usize;
        // Where the last user name given ends: a password's label right
        // after it is part of the same login, whatever its value reads as.
        let mut user_end: Option<usize> = None;
        while at < bytes.len() {
            if !super::name_char(bytes[at] as char) || (at > 0 && super::name_char(bytes[at - 1] as char)) {
                at += 1;
                continue;
            }
            let raw = self.word(at);
            let end = at + raw.len();
            let name = raw.trim_matches(['_', '-']);
            let paired = user_end.is_some_and(|to| to <= at && at - to <= 8 && self.text[to..at].chars().all(|c| matches!(c, ' ' | '\t' | ',' | ';' | '/' | '|' | '-' | '*' | '`' | '"' | '\'')));
            let value = if let Some(named) = names_password(name) {
                let verb = name == "pass" && !paired && PASSES.contains(&self.word_before(at));
                (!verb).then(|| self.password(end, named, paired)).flatten()
            } else if matches!(name, "token" | "secret" | "key") || name.ends_with("_token") || name.ends_with("_key") || name.ends_with("_secret") {
                // Only as `assignments` cannot read it, and only random.
                self.given(end).filter(|(by, value)| *by != By::Space && self.random(value)).map(|(_, value)| value)
            } else if name == "sshpass" {
                self.flag(end, "-p")
            } else if raw == "-u" || raw == "--user" {
                self.curl_user(at, end)
            } else {
                None
            };
            let value = value.or_else(|| {
                if USERS.contains(&name) {
                    let (user, password) = self.user(name, end)?;
                    user_end = Some(user);
                    return password;
                }
                (ACCOUNTS.contains(&name) && self.starts_clean(at)).then(|| self.account(at, end)).flatten()
            });
            at = match value {
                Some(value) => {
                    self.spans.push((value.from, value.to));
                    value.to.max(end)
                }
                None => end,
            };
        }
        self.spans
    }

    /// Whether a value is one random word, no id and no code.
    fn random(&self, value: &Value) -> bool {
        let said = self.of(value);
        super::random_body(said) && !identifier(said) && !said.contains(|c: char| c.is_whitespace() || matches!(c, '(' | ')'))
    }

    /// The word right before the one at `at`, spaces alone between.
    fn word_before(&self, at: usize) -> &'a str {
        let before = self.lower[..at].trim_end_matches([' ', '\t']);
        let from = before.bytes().rposition(|b| !super::name_char(b as char)).map_or(0, |n| n + 1);
        &before[from..]
    }

    fn of(&self, value: &Value) -> &str {
        &self.text[value.from..value.to]
    }

    /// Whether the word at `at` stands by itself: no part of a path, a
    /// host or an address.
    fn starts_clean(&self, at: usize) -> bool {
        !self.text[..at].ends_with(|c: char| matches!(c, '/' | '.' | '@' | '\\' | '#' | '$') || c.is_alphanumeric())
    }

    /// The value after a label that ends at `end`, and how it is given.
    fn given(&self, end: usize) -> Option<(By, Value)> {
        // What may stand between a label and its mark: Markdown, quotes
        // (escaped or not), `(root)`.
        let mut p = self.wrapping(end);
        if self.byte(p) == Some(b'(') {
            let most = (p + PAREN_MOST).min(self.text.len());
            let close = self.text.as_bytes()[p..most].iter().position(|&b| b == b')' || b == b'\n').map(|n| p + n)?;
            if self.byte(close) != Some(b')') {
                return None;
            }
            p = self.wrapping(close + 1);
        }
        let rest = &self.text[p..];
        let (by, mut from) = if rest.starts_with([':', '=']) {
            if rest.starts_with("==") {
                // A comparison in code gives nothing.
                return None;
            }
            let mut after = p + 1;
            while matches!(self.byte(after), Some(b'=' | b'>')) && after == p + 1 {
                after += 1;
            }
            let bare = self.text[after..].trim_start_matches('*').len();
            let bare = self.text.len() - bare;
            (By::Mark { spaced: self.text[bare..].starts_with(char::is_whitespace) }, after)
        } else if rest.starts_with('|') {
            (By::Said, p + 1)
        } else if let Some(dash) = ["->", "=>", "→", "– ", "— ", "- "].iter().find(|dash| rest.starts_with(**dash)).filter(|_| p > end) {
            (By::Said, p + dash.len())
        } else if p > end && matches!(self.word(p), "is" | "was") {
            let mut after = p + self.word(p).len();
            loop {
                let next = self.blanks(after);
                let word = self.word(next);
                if !matches!(word, "now" | "still" | "just" | "currently") {
                    break;
                }
                after = next + word.len();
            }
            if self.byte(self.blanks(after)) == Some(b':') {
                after = self.blanks(after) + 1;
            }
            (By::Said, after)
        } else if p > end && matches!(self.word(p), "for" | "of" | "on") {
            return self.given_for(p);
        } else if p > end {
            (By::Space, p)
        } else {
            return None;
        };
        // Emphasis closing over the mark (`**Password:** …`) or around the
        // value.
        loop {
            from = self.blanks(from);
            match &self.text[from..] {
                rest if rest.starts_with("__") => from += 2,
                rest if rest.starts_with('*') => from += 1,
                _ => break,
            }
        }
        if matches!(by, By::Mark { .. }) && matches!(self.byte(from), Some(b'\n' | b'\r')) {
            return self.next_line(from).map(|value| (By::Said, value));
        }
        self.value(from, by).map(|value| (by, value))
    }

    /// Past what wraps a label: spaces, emphasis, quotes and backticks.
    fn wrapping(&self, at: usize) -> usize {
        let mut at = self.blanks(at);
        while matches!(self.byte(at), Some(b'*' | b'`' | b'"' | b'\'')) || (self.byte(at) == Some(b'\\') && matches!(self.byte(at + 1), Some(b'"' | b'\''))) {
            at = self.blanks(at + 1);
        }
        at
    }

    /// `password for the gateway is …`: to its `is` or `:` within the
    /// sentence.
    fn given_for(&self, from: usize) -> Option<(By, Value)> {
        let mut p = from;
        while p < self.text.len() && p - from < FOR_MOST {
            let next = self.blanks(self.token(p, &[]));
            if next == p {
                // The line's end.
                return None;
            }
            p = next;
            let word = self.word(p);
            let mark = self.text[..p].trim_end().ends_with(':');
            if mark || matches!(word, "is" | "was") {
                let after = if mark { p } else { self.blanks(p + word.len()) };
                return self.value(after, By::Said).map(|value| (By::Said, value));
            }
            if self.text[..p].trim_end().ends_with(['.', ',', ';', '?', '!']) || matches!(self.byte(p), Some(b'\n' | b'\r')) {
                return None;
            }
        }
        None
    }

    /// A value alone on the line after its label's.
    fn next_line(&self, at: usize) -> Option<Value> {
        let from = at + self.text[at..].find('\n')? + 1;
        let from = self.blanks(from);
        let value = self.value(from, By::Mark { spaced: true })?;
        let to = self.wrapping(value.to);
        matches!(self.byte(to), None | Some(b'\n' | b'\r')).then_some(value)
    }

    /// The value at `from`: to its closing quote, or a token without the
    /// marks that end a sentence, a list or a tag after it.
    fn value(&self, from: usize, by: By) -> Option<Value> {
        let rest = &self.text[from..];
        for (open, close) in [("\\\"", "\\\""), ("\\'", "\\'"), ("\"", "\""), ("'", "'"), ("`", "`"), ("“", "”"), ("‘", "’")] {
            let Some(inside) = rest.strip_prefix(open) else { continue };
            if inside.starts_with(char::is_whitespace) {
                // It closes what was before (`` `token=` and … ``).
                return None;
            }
            let line = &inside[..inside.find('\n').unwrap_or(inside.len())];
            if let Some(len) = line.find(close).filter(|&len| len <= QUOTED_MOST) {
                // Typographic quotes go with it: `assignments`, after, knows
                // no such mark and would take them for the value.
                let kept = if open.len() == '“'.len_utf8() { 0 } else { open.len() };
                let to = from + open.len() + len + if kept == 0 { close.len() } else { 0 };
                return (len > 0).then_some(Value { from: from + kept, to, quoted: true });
            }
        }
        let stops: &[char] = match by {
            // As a sheet has it, up to the space: a password holds `;`,
            // `,` and `&` too.
            By::Mark { spaced: true } | By::Said | By::Space => &['`'],
            By::Mark { spaced: false } => &['`', '"', '\'', ',', ';', '&'],
        };
        let to = self.token(from, stops);
        let mut token = &self.text[from..to];
        for tag in ["</", "<br"] {
            token = &token[..token.find(tag).unwrap_or(token.len())];
        }
        let token = token.trim_end_matches(['.', ',', ';', ':', '"', '\'', '\\', '*', '|', ')', ']', '}']);
        (!token.is_empty()).then_some(Value { from, to: from + token.len(), quoted: false })
    }

    /// The value of a password's label: always where a mark gives it to a
    /// name that is a password's alone, else only where it reads as one.
    fn password(&self, end: usize, named: Named, paired: bool) -> Option<Value> {
        let (by, value) = self.given(end)?;
        let said = self.of(&value);
        if said.contains("[redacted") || said.chars().count() < 3 {
            return None;
        }
        if named == Named::Password && matches!(by, By::Mark { .. }) {
            return Some(value);
        }
        // Never a count, a call, a path or a variable.
        let small = said.len() <= 5 && said.bytes().all(|b| b.is_ascii_digit());
        if NO_VALUE.contains(&said.to_ascii_lowercase().as_str()) || said.contains(['(', ')']) || said.contains("?.") || path_like(said) {
            return None;
        }
        let word = value.quoted && !said.contains(char::is_whitespace);
        let taken = match (by, named) {
            // `user root, pass dragonfly`.
            (By::Mark { .. }, _) if paired => true,
            (By::Mark { .. }, Named::Key) => !said.starts_with('&') && loose(said),
            (By::Mark { spaced }, _) => !small && (word || !spaced || loose(said)),
            (By::Said, Named::Password) => (word && !super::prose(said)) || loose(said),
            (By::Said, _) => paired && loose(said),
            (By::Space, Named::Password) => strict(said),
            (By::Space, _) => paired && strict(said),
        };
        taken.then_some(value)
    }

    /// Who signs in, after a label that ends at `end`: where the name
    /// ends, and the password right after it, if it is one.
    fn user(&self, label: &str, end: usize) -> Option<(usize, Option<Value>)> {
        let (by, user) = self.given(end)?;
        let marked = matches!(by, By::Mark { .. });
        if by == By::Said {
            return None;
        }
        // Cut before its password: `root:…`, `root/…`.
        let to = user.from + self.of(&user).find([':', '/', ',', ';', '|']).unwrap_or(user.to - user.from);
        let who = &self.lower[user.from..to];
        if who.is_empty() || who.starts_with("[redacted") || names_password(who).is_some() || NO_VALUE.contains(&who) {
            return None;
        }
        let account = ACCOUNTS.contains(&who.split('@').next().unwrap_or(who));
        let named = marked || account;
        let creds = matches!(label, "creds" | "credentials");
        let after = if user.quoted { self.wrapping(user.to) } else { to };
        let password = self.beside(after).filter(|(tight, slashed, value)| {
            let said = self.of(value);
            match (*tight, *slashed) {
                // `creds: root/…` gives a login and nothing else.
                (_, true) | (true, _) if creds && marked => !path_like(said),
                // `user: src/x2y.rs` and `user:a:b` are no logins.
                (true, slashed) => (account || !slashed) && strict(said),
                (false, true) => named && loose(said),
                // `User: deploy 3f9c…` is someone speaking.
                (false, false) => (account || (marked && label != "user")) && strict(said),
            }
        });
        Some((to, password.map(|(_, _, value)| value))).filter(|(_, password)| named || password.is_some())
    }

    /// The word right after a user name that ends at `end`: whether no
    /// space is between, whether a `/`, `:` or `|` is, and the word.
    fn beside(&self, end: usize) -> Option<(bool, bool, Value)> {
        let mut p = self.blanks(end);
        let mut slashed = false;
        if matches!(self.byte(p), Some(b':' | b'/' | b'|' | b',' | b';')) {
            slashed = matches!(self.byte(p), Some(b':' | b'/' | b'|'));
            p += 1;
        }
        let tight = p == end + 1 && slashed && !self.text[p..].starts_with(blank);
        let from = self.blanks(p);
        if from == end || matches!(self.byte(from), Some(b':' | b'=')) {
            return None;
        }
        let value = self.value(from, By::Space)?;
        let said = self.of(&value);
        let word = self.word(from);
        let label = names_secret(word).is_some() || names_password(word).is_some() || NO_VALUE.contains(&word);
        if label || said.starts_with(['[', '&', '{', '-', '|']) || said.chars().count() < 3 || said.contains(char::is_whitespace) || said.contains(['(', ')']) || identifier(said) {
            return None;
        }
        Some((tight, slashed, value))
    }

    /// The password right after an account's name (`root …`, `root@pam …`)
    /// on a line that names a host.
    fn account(&self, at: usize, end: usize) -> Option<Value> {
        let mut to = end;
        if self.byte(to) == Some(b'@') {
            to = self.token(to, &[':', '/', ',', ';', '|', '"', '\'', '`']);
        }
        let (_, slashed, value) = self.beside(to)?;
        if !strict(self.of(&value)) || !self.near_host(at, value.from) {
            return None;
        }
        // `ssh root@host deploy2prod`: a command.
        let ssh = self.lower[..at].trim_end().ends_with("ssh");
        (slashed || !ssh).then_some(value)
    }

    /// Whether an address, an IP or a labelled host is on the same line
    /// close to `from..to`.
    fn near_host(&self, from: usize, to: usize) -> bool {
        let bytes = self.lower.as_bytes();
        let start = (from.saturating_sub(HOST_WITHIN)..from).rev().find(|&n| bytes[n] == b'\n').map_or(from.saturating_sub(HOST_WITHIN), |n| n + 1);
        let most = (to + HOST_WITHIN).min(bytes.len());
        let stop = (to..most).find(|&n| bytes[n] == b'\n').unwrap_or(most);
        // Cut anywhere: only ASCII is looked for.
        let near = &bytes[start..stop];
        let holds = |what: &str| near.windows(what.len()).any(|w| w == what.as_bytes());
        ["://", "@pam", "@pve", "localhost", "host:", "ip:", "server:"].into_iter().any(holds)
            || near.split(|b| !(b.is_ascii_digit() || *b == b'.')).any(ipv4)
    }

    /// The value of a command's flag right after its name: `sshpass -p …`.
    fn flag(&self, end: usize, flag: &str) -> Option<Value> {
        let at = self.blanks(end);
        let from = at + self.text[at..].strip_prefix(flag).map(|_| flag.len())?;
        let value = self.value(self.blanks(from), By::Space)?;
        (!self.of(&value).starts_with("[redacted")).then_some(value)
    }

    /// `curl … -u user:…`.
    fn curl_user(&self, at: usize, end: usize) -> Option<Value> {
        let mut from = at.saturating_sub(HOST_WITHIN);
        while !self.lower.is_char_boundary(from) {
            from += 1;
        }
        let line = self.lower[from..at].rfind('\n').map_or(from, |n| from + n + 1);
        if !self.lower[line..at].contains("curl") {
            return None;
        }
        let login = self.value(self.blanks(if self.byte(end) == Some(b'=') { end + 1 } else { end }), By::Space)?;
        let from = login.from + self.of(&login).find(':')? + 1;
        (from < login.to && !self.text[from..].starts_with("[redacted")).then_some(Value { from, ..login })
    }
}

/// White space on a line.
fn blank(c: char) -> bool {
    c.is_whitespace() && !matches!(c, '\n' | '\r')
}

/// What an address never holds: white space, quotes and brackets around it.
fn apart(c: char) -> bool {
    c.is_whitespace() || matches!(c, '"' | '\'' | '`' | '<' | '>')
}

/// What a name is a password's for.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Named {
    /// A password's alone (`password`, `db_passwd`).
    Password,
    /// A key's or a token's (`api_key`): what `assignments` does not read
    /// of it is as often what the key is for.
    Key,
    /// Maybe another word's (`pass`: a test's; `pwd`: a folder's).
    Maybe,
}

/// Whether a name is a password's or a key's, and how surely.
fn names_password(name: &str) -> Option<Named> {
    if ["password", "passwd", "passphrase", "passcode"].iter().any(|word| name.ends_with(word)) {
        return Some(Named::Password);
    }
    if names_secret(name) == Some(true) {
        // What follows `credentials` is a login, never a password alone:
        // `user` reads those, `assignments` what is left.
        return (!name.ends_with("credentials")).then_some(Named::Key);
    }
    ["pass", "pw", "pwd"].iter().any(|short| name.strip_suffix(short).is_some_and(|before| before.is_empty() || before.ends_with(['_', '-']))).then_some(Named::Maybe)
}

/// Four numbers of a host's address.
fn ipv4(run: &[u8]) -> bool {
    let run = run.strip_suffix(b".").unwrap_or(run);
    let mut parts = 0;
    run.split(|&b| b == b'.').all(|part| {
        parts += 1;
        (1..=3).contains(&part.len())
    }) && parts == 4
}

/// Whether what follows an `@` is a host: an address, a name with a
/// domain, `localhost`; never a version (`react@18.2.0`).
fn host_like(host: &str) -> bool {
    let name = &host[..host.find([':', '/', ',', ';', ')']).unwrap_or(host.len())];
    let name = name.trim_end_matches('.');
    name == "localhost" || ipv4(name.as_bytes()) || name.rsplit_once('.').is_some_and(|(before, top)| !before.is_empty() && top.len() >= 2 && top.bytes().all(|b| b.is_ascii_alphabetic()))
}

/// Whether a value reads as a path, an address, a variable or a
/// placeholder, never as a password.
fn path_like(value: &str) -> bool {
    let variable = value.strip_prefix('$').is_some_and(|name| {
        let plain = !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphabetic() || b == b'_');
        name.starts_with(['{', '(']) || (plain && (name.contains('_') || !name.bytes().any(|b| b.is_ascii_lowercase()) || names_password(&name.to_ascii_lowercase()).is_some()))
    });
    variable || value.starts_with(['/', '~', '<', '[']) || value.starts_with("./") || value.starts_with("../") || value.starts_with("{{") || value.contains("://")
}

/// Whether a value is an id or a commit, which people write beside names:
/// `thr_01J…`, `3f9c2ab`.
fn identifier(value: &str) -> bool {
    let ulid = |body: &str| body.len() == 26 && body.bytes().all(|b| b.is_ascii_digit() || b.is_ascii_uppercase());
    let hex = value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    value.split_once('_').is_some_and(|(kind, body)| kind.len() <= 6 && ulid(body)) || (hex && (matches!(value.len(), 7..=12 | 40 | 64)))
}

/// Whether a value is the name of a cipher or an encoding, alone or with
/// words joined to it (`sha256-hashed`).
fn technical(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    let first = lower.split(['-', '_', '/', '.', '\'']).next().unwrap_or_default();
    TECH.contains(&first) && !lower[first.len()..].bytes().any(|b| b.is_ascii_digit())
}

/// A mark people put in a password and seldom inside a word.
fn symbol(b: u8) -> bool {
    matches!(b, b'!' | b'@' | b'#' | b'$' | b'%' | b'^' | b'&' | b'*' | b'+' | b'=' | b'?' | b'~' | b'|')
}

/// Whether a value after `password is` and the like reads as a password:
/// letters with digits or symbols among them, or four digits or more;
/// never a word (`required`, `case-sensitive`), a length (`16-character`),
/// a cipher or a path.
fn loose(value: &str) -> bool {
    let value = value.trim_end_matches(['!', '?']);
    if value.len() < 4 || path_like(value) || technical(value) {
        return false;
    }
    let digits = value.bytes().filter(u8::is_ascii_digit).count();
    if digits == value.len() {
        return true;
    }
    let counted = value.split_once('-').is_some_and(|(count, unit)| count.bytes().all(|b| b.is_ascii_digit()) && unit.bytes().all(|b| b.is_ascii_alphabetic() || b == b'-'));
    let letters = value.chars().any(char::is_alphabetic);
    !counted && letters && (digits > 0 || value.bytes().any(symbol))
}

/// Whether a value with no mark before it reads as a password: six
/// characters or more, with letters and digits in one part of it, or a
/// symbol inside. Words and numbers joined (`reset-2026`) are none.
fn strict(value: &str) -> bool {
    if value.len() < 6 || !loose(value) || identifier(value) {
        return false;
    }
    let mixed = value.split(|c: char| !c.is_alphanumeric()).any(|part| part.chars().any(char::is_alphabetic) && part.bytes().any(|b| b.is_ascii_digit()));
    let marked = value.trim_end_matches(['!', '?']).bytes().any(symbol);
    let email = value.split_once('@').is_some_and(|(who, host)| !who.is_empty() && host_like(host));
    (mixed || marked) && !email
}
