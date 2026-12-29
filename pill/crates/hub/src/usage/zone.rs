//! Days and weeks in the usage time zone.
//!
//! An hour bucket is a unix hour, the same everywhere. A day bucket is the
//! local day an event fell on in the hub's usage time zone, numbered as days
//! since 1970-01-01 there, so a half-hour zone is exact; a week bucket is the
//! Monday-aligned week that day is in.

use chrono::{DateTime, Datelike, NaiveDate, Offset, TimeZone};
use chrono_tz::Tz;

pub const HOUR_MS: i64 = 3_600_000;
pub const DAY_MS: i64 = 86_400_000;

/// A time zone by its IANA name; UTC when the database does not know it.
#[derive(Clone, Debug, PartialEq)]
pub struct Zone {
    name: String,
    tz: Option<Tz>,
}

/// Why `name`, which [`Zone::parse`] does not know, is refused: said back
/// cut and escaped, as it is the caller's.
pub(crate) fn unknown(name: &str) -> String {
    format!("\"{}\" is not a time zone the database knows", crate::tool_args::clipped_escaped(name))
}

impl Zone {
    /// A zone the database knows, or none.
    pub fn parse(name: &str) -> Option<Zone> {
        let name = name.trim();
        if name.is_empty() {
            return None;
        }
        if name.eq_ignore_ascii_case("utc") || name == "Etc/UTC" {
            return Some(Zone { name: "UTC".into(), tz: None });
        }
        name.parse::<Tz>().ok().map(|tz| Zone { name: name.to_owned(), tz: Some(tz) })
    }

    pub fn utc() -> Zone {
        Zone { name: "UTC".into(), tz: None }
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    /// Local time minus UTC at `at_ms`.
    pub fn offset_ms(&self, at_ms: i64) -> i64 {
        let (Some(tz), Some(time)) = (self.tz, DateTime::from_timestamp_millis(at_ms)) else { return 0 };
        tz.offset_from_utc_datetime(&time.naive_utc()).fix().local_minus_utc() as i64 * 1000
    }

    /// The local day `at_ms` falls on.
    pub fn day(&self, at_ms: i64) -> i32 {
        (at_ms + self.offset_ms(at_ms)).div_euclid(DAY_MS) as i32
    }

    /// When local day `day` begins, in UTC milliseconds.
    pub fn day_start_ms(&self, day: i32) -> i64 {
        let Some(tz) = self.tz else { return day as i64 * DAY_MS };
        let Some(date) = NaiveDate::from_ymd_opt(1970, 1, 1).and_then(|epoch| epoch.checked_add_signed(chrono::Duration::days(day as i64))) else {
            return day as i64 * DAY_MS;
        };
        // Midnight, or the first moment of the day where a change of clocks
        // skips midnight.
        for hour in 0..3 {
            let Some(naive) = date.and_hms_opt(hour, 0, 0) else { continue };
            if let Some(at) = tz.from_local_datetime(&naive).earliest() {
                return at.timestamp_millis();
            }
        }
        day as i64 * DAY_MS
    }

    /// Whether every offset of this zone is a whole number of hours, so an
    /// hour bucket lies inside one local day.
    pub fn whole_hours_at(&self, at_ms: i64) -> bool {
        self.offset_ms(at_ms) % HOUR_MS == 0
    }
}

/// The Monday-aligned week a day number is in (1970-01-01 was a Thursday).
pub fn week_of(day: i32) -> i32 {
    (day + 3).div_euclid(7)
}

/// The Monday a week begins on.
pub fn week_start(week: i32) -> i32 {
    week * 7 - 3
}

/// The UTC day number of a `YYYY-MM-DD` date.
pub fn date_day(text: &str) -> Option<i32> {
    let mut parts = text.trim().splitn(3, '-');
    let (year, month, day) = (parts.next()?.parse().ok()?, parts.next()?.parse().ok()?, parts.next()?.parse().ok()?);
    let date = NaiveDate::from_ymd_opt(year, month, day)?;
    let epoch = NaiveDate::from_ymd_opt(1970, 1, 1)?;
    Some((date - epoch).num_days() as i32)
}

/// A day number as `YYYY-MM-DD`.
pub fn day_text(day: i32) -> String {
    NaiveDate::from_ymd_opt(1970, 1, 1)
        .and_then(|epoch| epoch.checked_add_signed(chrono::Duration::days(day as i64)))
        .map(|date| format!("{:04}-{:02}-{:02}", date.year(), date.month(), date.day()))
        .unwrap_or_default()
}

/// The hub machine's own zone, read as the workspace's `auto` time zone is
/// (`pill_proto::settings::system_timezone`: `TZ`, `/etc/localtime` as a
/// link or a copy, `/etc/timezone`), else UTC.
pub fn machine_zone() -> String {
    pill_proto::settings::system_timezone().filter(|name| Zone::parse(name).is_some()).unwrap_or_else(|| "UTC".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tuesday 17 Nov 2026, 00:00 UTC.
    const DAY0: i64 = 1_794_873_600_000;

    #[test]
    fn days_are_local_and_weeks_start_on_monday() {
        let dubai = Zone::parse("Asia/Dubai").unwrap();
        let utc = Zone::utc();
        let day = utc.day(DAY0);
        // 21:00 UTC on the 16th is already the 17th in Dubai.
        assert_eq!(dubai.day(DAY0 - 3 * HOUR_MS), day);
        assert_eq!(utc.day(DAY0 - 3 * HOUR_MS), day - 1);
        assert_eq!(dubai.day_start_ms(day), DAY0 - 4 * HOUR_MS);
        // A half-hour zone: India, 05:30 ahead.
        let india = Zone::parse("Asia/Kolkata").unwrap();
        assert_eq!(india.day(DAY0 - 5 * HOUR_MS - 29 * 60_000), day);
        assert_eq!(india.day(DAY0 - 5 * HOUR_MS - 31 * 60_000), day - 1);
        assert!(!india.whole_hours_at(DAY0));
        // 17 Nov 2026 is a Tuesday: its week began on Monday the 16th.
        assert_eq!(week_start(week_of(day)), day - 1);
        assert_eq!(week_of(day - 1), week_of(day + 5));
        assert_ne!(week_of(day - 2), week_of(day - 1));
        assert_eq!(date_day("2026-11-17"), Some(day));
        assert_eq!(day_text(day), "2026-11-17");
        assert!(Zone::parse("Mars/Olympus").is_none());
    }
}
