//! Release versions as the record orders them: `member.whats_new_seen`
//! keeps the newest release whose What's New a member dismissed, and only
//! ever moves it forward, so it reads and orders versions exactly as
//! `pill_release::Version` does (the release crate stays out of this
//! crate's dependencies; a test in the hub keeps the two alike).
//!
//! `MAJOR.MINOR.PATCH`, each part digits; an optional `-pre` of
//! dot-separated identifiers, each non-empty `[0-9A-Za-z-]`, a numeric one
//! with no leading zero (`rc.01` is refused, so `==` and the order never
//! disagree); an optional `+build` of the same, checked and dropped; an
//! optional leading `v`.
//! Ordered as semver orders them: a pre-release is below its release, and
//! pre-release identifiers compare number by number or text by text.

use std::cmp::Ordering;
use std::fmt;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ReleaseVersion {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre: Vec<String>,
}

impl ReleaseVersion {
    pub fn parse(text: &str) -> Result<ReleaseVersion, String> {
        let given = text;
        let bad = || format!("`{given}` is not a release version (MAJOR.MINOR.PATCH, an optional -pre and +build)");
        let text = text.trim();
        let text = text.strip_prefix('v').unwrap_or(text);
        let (text, build) = match text.split_once('+') {
            Some((text, build)) => (text, Some(build)),
            None => (text, None),
        };
        if build.is_some_and(|b| !identifiers(b)) {
            return Err(bad());
        }
        let (core, pre) = match text.split_once('-') {
            Some((core, pre)) => (core, Some(pre)),
            None => (text, None),
        };
        if pre.is_some_and(|p| !identifiers(p) || p.split('.').any(leading_zero)) {
            return Err(bad());
        }
        let parts: Vec<&str> = core.split('.').collect();
        if parts.len() != 3 || parts.iter().any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit())) {
            return Err(bad());
        }
        let num = |s: &str| s.parse::<u64>().map_err(|_| bad());
        Ok(ReleaseVersion {
            major: num(parts[0])?,
            minor: num(parts[1])?,
            patch: num(parts[2])?,
            pre: pre.map(|p| p.split('.').map(str::to_owned).collect()).unwrap_or_default(),
        })
    }
}

/// Dot-separated identifiers, each non-empty `[0-9A-Za-z-]`.
fn identifiers(text: &str) -> bool {
    !text.is_empty() && text.split('.').all(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
}

/// A numeric pre-release identifier with a leading zero (`01`), which
/// semver forbids: `rc.01` would order as `rc.1` and yet not equal it.
/// `0` alone, and `0a` (not numeric), are fine.
fn leading_zero(id: &str) -> bool {
    id.len() > 1 && id.starts_with('0') && id.bytes().all(|b| b.is_ascii_digit())
}

impl fmt::Display for ReleaseVersion {
    /// The normal form: no `v`, no build metadata.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)?;
        if !self.pre.is_empty() {
            write!(f, "-{}", self.pre.join("."))?;
        }
        Ok(())
    }
}

impl PartialOrd for ReleaseVersion {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for ReleaseVersion {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch).cmp(&(other.major, other.minor, other.patch)).then_with(|| {
            match (self.pre.is_empty(), other.pre.is_empty()) {
                (true, true) => Ordering::Equal,
                (true, false) => Ordering::Greater,
                (false, true) => Ordering::Less,
                (false, false) => {
                    for (a, b) in self.pre.iter().zip(&other.pre) {
                        let order = match (a.parse::<u64>(), b.parse::<u64>()) {
                            (Ok(a), Ok(b)) => a.cmp(&b),
                            (Ok(_), Err(_)) => Ordering::Less,
                            (Err(_), Ok(_)) => Ordering::Greater,
                            (Err(_), Err(_)) => a.cmp(b),
                        };
                        if order != Ordering::Equal {
                            return order;
                        }
                    }
                    self.pre.len().cmp(&other.pre.len())
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::ReleaseVersion;

    fn v(s: &str) -> ReleaseVersion {
        ReleaseVersion::parse(s).unwrap()
    }

    #[test]
    fn versions_order_as_semver_does_and_are_read_strictly() {
        assert!(v("0.2.0") > v("0.1.9"));
        assert!(v("v1.0.0") > v("1.0.0-rc.2"));
        assert!(v("1.0.0-rc.10") > v("1.0.0-rc.2"));
        assert!(v("1.7.0-redpill.6") < v("1.7.0-redpill.10"));
        assert!(v("1.7.0-redpill.10") < v("1.7.0"));
        assert_eq!(v("1.6.0+abc"), v("1.6.0"));
        assert_eq!(v(" v1.6.0+abc ").to_string(), "1.6.0");
        for bad in ["", "v", "1", "1..2", "9_9", "1.2.3-", "1.2.3-<b>", "1.2.3+", "+1.2.3", "1.2.3.4", "vv1.2.3", "1.6 .0", "1.6.0; drop", "1.0.0-rc.01", "1.0.0-01", "1.7.0-redpill.01"] {
            assert!(ReleaseVersion::parse(bad).is_err(), "{bad:?}");
        }
        for good in ["1.0.0-0", "1.0.0-rc.0", "1.0.0-0a", "1.0.0-rc.1+001"] {
            assert!(ReleaseVersion::parse(good).is_ok(), "{good:?}");
        }
    }

    #[test]
    fn equal_and_ordered_equal_are_the_same_thing() {
        let all = ["1.0.0", "1.0.0-0", "1.0.0-rc.0", "1.0.0-rc.1", "1.0.0-rc.10", "1.0.0-rc.1+b", "v1.0.0+001", "1.0.0-0a", "1.0.0-alpha", "1.7.0-redpill.6"];
        for a in all {
            for b in all {
                assert_eq!(v(a) == v(b), v(a).cmp(&v(b)) == std::cmp::Ordering::Equal, "{a} vs {b}");
            }
        }
    }
}
