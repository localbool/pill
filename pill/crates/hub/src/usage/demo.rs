//! Usage for the demo workspace (`client/app/demo`): a few months of turns
//! across models, harnesses, roles and projects, drawn from a fixed seed so
//! every run of the demo shows the same history, and a few live turns at a
//! time for the screen's live ticks. Only a hub started with
//! `PILL_HUB_USAGE_DEMO=1` takes them.

use pill_proto::usage::Tokens;
use pill_proto::Millis;

use super::ingest::{Event, FROM_IMPORT};
use super::zone::{DAY_MS, HOUR_MS};

/// The environment switch that lets the socket's `usage` verb write demo turns.
pub const SWITCH: &str = "PILL_HUB_USAGE_DEMO";

pub fn allowed() -> bool {
    std::env::var(SWITCH).is_ok_and(|v| v == "1")
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }

    fn pick<'a, T>(&mut self, weighted: &'a [(T, f64)]) -> &'a T {
        let total: f64 = weighted.iter().map(|(_, w)| w).sum();
        let mut at = self.unit() * total;
        for (item, w) in weighted {
            if at < *w {
                return item;
            }
            at -= w;
        }
        &weighted[weighted.len() - 1].0
    }
}

/// (model, provider, harness, weight, input, output, cache read per turn)
const MODELS: &[(&str, &str, &str, f64, u64, u64, u64)] = &[
    ("claude-opus-5-5", "anthropic", "claude-code", 30.0, 9_000, 2_400, 180_000),
    ("claude-sonnet-5-5", "anthropic", "claude-code", 22.0, 12_000, 3_000, 150_000),
    ("claude-haiku-5-5", "anthropic", "claude-code", 9.0, 6_000, 900, 40_000),
    ("gpt-6.1-sol", "openai", "codex", 16.0, 20_000, 2_800, 120_000),
    ("gpt-6.2-astra", "openai", "codex", 7.0, 18_000, 3_600, 90_000),
    ("gemini-4-neon", "google", "opencode", 8.0, 30_000, 2_000, 60_000),
    ("kimi-k3", "moonshot", "opencode", 3.0, 14_000, 1_800, 20_000),
];
const ROLES: &[(&str, f64)] = &[("Lead", 3.0), ("Builder", 6.0), ("Reviewer", 3.0), ("Researcher", 1.5), ("", 1.0)];
const PROJECTS: &[(&str, f64)] = &[("pill.dev site", 5.0), ("Brand film", 2.0), ("Hub", 6.0), ("Mobile app", 3.0)];

fn turn(rng: &mut Rng, at: Millis, n: u64) -> Event {
    let (model, provider, harness, _, input, output, read) = **rng.pick(&MODELS.iter().map(|m| (m, m.3)).collect::<Vec<_>>());
    let scale = 0.35 + rng.unit() * 1.3;
    let s = |v: u64| (v as f64 * scale) as u64;
    let write = s(input) / 2;
    let long = if rng.unit() < 0.2 { write / 3 } else { 0 };
    let output = s(output);
    Event {
        key: format!("demo:{at}:{n}"),
        at_ms: at,
        source: FROM_IMPORT,
        provider: Some(provider.into()),
        model_raw: Some(model.into()),
        harness: harness.into(),
        role: rng.pick(ROLES).to_string(),
        project: rng.pick(PROJECTS).to_string(),
        tokens: Tokens {
            input: s(input),
            output,
            reasoning: if provider == "openai" { output / 3 } else { 0 },
            cache_read: s(read),
            cache_write_short: write - long,
            cache_write_long: long,
        },
        gen_ms: output * 1000 / (40 + rng.next() % 80),
        ..Event::default()
    }
}

/// `days` of history up to `now`: busier on weekdays and in the working day.
pub fn history(now: Millis, days: i64) -> Vec<Event> {
    let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
    let mut out = Vec::new();
    let today = now.div_euclid(DAY_MS);
    for day in (today - days + 1)..=today {
        let weekday = (day + 3).rem_euclid(7);
        let quiet = rng.unit() < if weekday >= 5 { 0.45 } else { 0.08 };
        if quiet {
            continue;
        }
        let ramp = 0.5 + 0.5 * ((day - (today - days)) as f64 / days as f64);
        let turns = ((if weekday >= 5 { 10.0 } else { 34.0 }) * ramp * (0.6 + rng.unit() * 0.8)) as u64;
        for n in 0..turns {
            let hour = 7 + (rng.unit() * rng.unit() * 15.0) as i64;
            let at = day * DAY_MS + hour * HOUR_MS + (rng.next() % HOUR_MS as u64) as i64;
            if at >= now {
                continue;
            }
            out.push(turn(&mut rng, at, n));
        }
    }
    out
}

/// A few turns ending now, for the live ticks.
pub fn live(now: Millis, count: u64) -> Vec<Event> {
    let mut rng = Rng(now as u64 | 1);
    (0..count).map(|n| turn(&mut rng, now - (count - n) as i64 * 700, n)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_demo_history_is_the_same_each_time_and_ends_before_now() {
        let now = 1_795_773_600_000;
        let a = history(now, 120);
        assert_eq!(a, history(now, 120));
        assert!(a.len() > 1_000, "{} turns", a.len());
        assert!(a.iter().all(|e| e.at_ms < now && !e.tokens.is_empty()));
        assert_eq!(live(now, 3).len(), 3);
    }
}
