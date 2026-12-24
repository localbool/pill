//! Versions as releases name them: `MAJOR.MINOR.PATCH`, an optional
//! `-pre` part, an optional leading `v`. Ordered as semver orders them: a
//! pre-release is below its release, and pre-release parts compare number
//! by number or text by text.

use std::cmp::Ordering;
use std::fmt;

use crate::Error;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Version {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre: Vec<String>,
}

impl Version {
    /// Reads a version strictly: `MAJOR.MINOR.PATCH`, each part digits; an
    /// optional `-pre` of dot-separated identifiers, each non-empty
    /// `[0-9A-Za-z-]`, a numeric one with no leading zero (`rc.01` is
    /// refused, as semver does, so `==` and the order never disagree); an
    /// optional `+build` of the same (leading zeros fine), checked and then
    /// dropped (it never orders); an optional leading `v`. Anything else
    /// (`1`, `1..2`, `9_9`, `1.2.3-`, `1.2.3-<b>`, `+1.2.3`) is refused.
    /// `pill_proto::release_version::ReleaseVersion` reads by the very same
    /// rules (a test in the hub keeps the two alike).
    pub fn parse(text: &str) -> Result<Version, Error> {
        let given = text;
        let bad = || Error::Malformed(format!("`{given}` is not a version (MAJOR.MINOR.PATCH, an optional -pre and +build)"));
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
        Ok(Version {
            major: num(parts[0])?,
            minor: num(parts[1])?,
            patch: num(parts[2])?,
            pre: pre.map(|p| p.split('.').map(str::to_owned).collect()).unwrap_or_default(),
        })
    }

    /// The `N` of a Redpill build's `-redpill.N` (N at least 1).
    pub fn redpill_build(&self) -> Option<u64> {
        match self.pre.as_slice() {
            [tag, n] if tag == "redpill" && n.bytes().all(|b| b.is_ascii_digit()) && !n.starts_with('0') => n.parse().ok().filter(|n| *n >= 1),
            _ => None,
        }
    }

    /// Whether this version may be released on `channel`: a `redpill`
    /// release is always `MAJOR.MINOR.PATCH-redpill.N` (N at least 1), and a
    /// `stable` one never names `redpill`, so the two never share a
    /// version, nor the release files kept under it.
    pub fn check_channel(&self, channel: &str) -> Result<(), Error> {
        match channel {
            crate::keys::STABLE_CHANNEL if self.pre.iter().any(|p| p.to_ascii_lowercase().contains("redpill")) => {
                Err(Error::Malformed(format!("{self} names redpill: a stable release's version never does")))
            }
            crate::keys::STABLE_CHANNEL => Ok(()),
            crate::keys::REDPILL_CHANNEL if self.redpill_build().is_none() => {
                Err(Error::Malformed(format!("{self} is not a Redpill build's version: MAJOR.MINOR.PATCH-redpill.N, N from 1")))
            }
            crate::keys::REDPILL_CHANNEL => Ok(()),
            other => Err(Error::UnknownChannel(other.to_owned())),
        }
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

impl fmt::Display for Version {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)?;
        if !self.pre.is_empty() {
            write!(f, "-{}", self.pre.join("."))?;
        }
        Ok(())
    }
}

impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Version {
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
    use super::*;

    fn v(s: &str) -> Version {
        Version::parse(s).unwrap()
    }

    #[test]
    fn versions_order_as_semver_does() {
        assert!(v("0.2.0") > v("0.1.9"));
        assert!(v("v1.0.0") > v("1.0.0-rc.2"));
        assert!(v("1.0.0-rc.10") > v("1.0.0-rc.2"));
        assert!(v("1.0.0-alpha") < v("1.0.0-alpha.1"));
        assert_eq!(v("1.2.3+build.5"), v("1.2.3"));
        assert_eq!(v("1.2.3-rc.1").to_string(), "1.2.3-rc.1");
        assert!(Version::parse("1.2").is_err());
        assert!(Version::parse("x.y.z").is_err());
        assert_eq!(v("1.6.0+abc"), v("1.6.0"));
        assert_eq!(v("1.6.0+abc").to_string(), "1.6.0", "build metadata is dropped");
        assert!(v("1.7.0-redpill.6") < v("1.7.0-redpill.10"));
        assert!(v("1.7.0-redpill.10") < v("1.7.0"));
        assert_eq!(v("0.2.0+1a2b3c4d5e6f").to_string(), "0.2.0");
        assert_eq!(v("1.0.0-1234567").pre, ["1234567"]);
    }

    #[test]
    fn a_version_is_read_strictly() {
        for bad in [
            "", "v", "1", "1.2", "1..2", "1.2.3.4", "9_9", "9_9.0.0", "1.2.3-", "1.2.3-<b>", "1.2.3-a..b", "1.2.3-.a", "1.2.3+", "1.2.3+a..b",
            "1.2.3+<b>", "+1.2.3", "1.+2.3", "1.2.-3", "1.2. 3", "vv1.2.3", "1.2.3 beta", "١.٢.٣", "99999999999999999999.0.0",
            "1.0.0-rc.01", "1.0.0-01", "1.0.0-00", "1.0.0-alpha.007", "1.7.0-redpill.01+boat",
        ] {
            assert!(Version::parse(bad).is_err(), "{bad:?}");
        }
        for good in ["1.2.3", "v1.2.3", " 1.2.3 ", "1.2.3-rc.1", "1.2.3-x-y.7", "1.2.3+build.5", "1.2.3-redpill.6+abc", "1.0.0-0", "1.0.0-rc.0", "1.0.0-0a", "1.0.0-0-1", "1.0.0-rc.1+001"] {
            assert!(Version::parse(good).is_ok(), "{good:?}");
        }
    }

    #[test]
    fn equal_and_ordered_equal_are_the_same_thing() {
        // With a leading zero refused, two versions that order as equal are
        // equal, and the other way round: a feed's "listed twice" (`==`)
        // and its "newest first" (`cmp`) never disagree.
        let all = ["1.0.0", "1.0.0-0", "1.0.0-rc.0", "1.0.0-rc.1", "1.0.0-rc.10", "1.0.0-rc.1+b", "v1.0.0+001", "1.0.0-0a", "1.0.0-alpha", "1.0.0-alpha.1", "1.7.0-redpill.6"];
        for a in all {
            for b in all {
                assert_eq!(v(a) == v(b), v(a).cmp(&v(b)) == Ordering::Equal, "{a} vs {b}");
            }
        }
        assert!(Version::parse("1.0.0-rc.01").is_err(), "else it would order as rc.1 and not equal it");
    }

    #[test]
    fn redpill_and_stable_never_share_a_version() {
        for good in ["1.7.0-redpill.1", "v0.2.0-redpill.6", "1.7.0-redpill.10+boat"] {
            v(good).check_channel("redpill").unwrap_or_else(|e| panic!("{good}: {e}"));
            assert!(v(good).check_channel("stable").is_err(), "{good} on stable");
        }
        for bad in ["1.7.0", "1.7.0-rc.1", "1.7.0-redpill", "1.7.0-redpill.0", "1.7.0-redpill.01", "1.7.0-redpill.x", "1.7.0-redpill.1.2", "1.7.0-Redpill.1"] {
            assert!(Version::parse(bad).and_then(|v| v.check_channel("redpill")).is_err(), "{bad} on redpill");
        }
        for good in ["1.7.0", "1.7.0-rc.1", "0.2.0+1a2b3c4d5e6f"] {
            v(good).check_channel("stable").unwrap();
        }
        for bad in ["1.7.0-REDPILL.1", "1.7.0-rc.redpill", "1.7.0-myredpill"] {
            assert!(v(bad).check_channel("stable").is_err(), "{bad} on stable");
        }
        assert_eq!(v("1.7.0").check_channel("beta").unwrap_err().code(), "unknown_channel");
        assert_eq!(v("1.7.0-redpill.3").redpill_build(), Some(3));
    }
}
