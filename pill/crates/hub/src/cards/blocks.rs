//! Cards an agent composes of blocks (`CardTemplate::Blocks`,
//! `architecture/pill-link-cards/design-v2` §3, wave V2): what each block
//! takes, checked when a card is made or changed.
//!
//! The app draws a card's blocks (`client/app/src/cards2/model.ts`), and
//! leaves out one it cannot read. So the hub takes only what the app draws
//! whole: a block of a kind it does not know, one with a field missing, of
//! the wrong type or not its own, or past a cap is refused in one line
//! naming the block and the field, for the agent to mend. The two are held
//! to one set of cases, `pill_proto`'s `card_blocks_cases.json`.
//!
//! - **Offered** only on a hub that says [`FEATURE`]: in `card_create`'s
//!   schema ([`offer`]) and as a card is made. One made there is kept, read
//!   and changed as any other, on or off.
//! - **Kept in Pill** ([`stays`]) until its `pill.link` page is drawn (wave
//!   V4): nothing of a page is rendered for it, and every way to a public
//!   link refuses it before anyone is asked.
//! - **Told in words** ([`words`]): an app from before blocks draws a card of
//!   a template it does not know as its title and `summary` alone, so
//!   `cards.get` gives it one.
//! - **Never rewritten.** What is checked is kept as it was given.

use std::collections::HashSet;

use pill_proto::cards::{CardPayload, CardTemplate, CARD_KIT};
use pill_proto::wire::ToolSpec;
use serde_json::{json, Map, Value};

use super::templates::{capped, loose_number, money, over, DECIMALS_MOST, EVENTS_MOST, FIELDS_MOST, ITEMS_MOST, OPTIONS_LEAST, OPTIONS_MOST, POINTS_MOST, RANGES_MOST, RANGE_NAME_MOST};

/// The product feature cards of blocks stand behind (`pill_proto::features`).
pub const FEATURE: &str = "cards_ux_v2";

/// The most blocks one card holds.
pub const BLOCKS_MOST: usize = 12;
/// The fewest and most figures a `metrics` block holds.
pub const METRICS_LEAST: usize = 2;
pub const METRICS_MOST: usize = 8;
/// The most pairs a `facts` block holds.
pub const FACTS_MOST: usize = 12;
/// The fewest and most answers a `choice` block offers.
pub const CHOICES_LEAST: usize = 2;
pub const CHOICES_MOST: usize = 12;
/// How far a `total` may be from the sum of its parts, of the total: what
/// rounding the parts leaves (33 three times, of 100). The app draws each
/// share of the sum, so past this it would draw a wrong one.
const TOTAL_OFF_MOST: f64 = 0.01;
/// What adding the parts up as floats leaves on top, of the total: 0.33 three
/// times is a hair more than 0.01 off 1, where 33 three times is 1 off 100.
const TOTAL_FLOAT_OFF: f64 = 1e-9;
/// What a press on a `choice` with no `action` of its own is sent as.
const CHOOSE: &str = "choose";
/// The fewest points that make a line.
const LINE_LEAST: usize = 2;
/// The most characters [`words`] says of a card.
const WORDS_MOST: usize = 600;

/// The kinds of block, in the order they are told.
pub const KINDS: [&str; 10] = ["trend", "metrics", "facts", "options", "parts", "steps", "items", "route", "choice", "text"];

/// What an agent is told of a public link for one.
pub const STAYS: &str = "a `blocks` card stays in Pill for now, as it has no pill.link page yet: leave it `in_app_only`, or make one to share with another `template` (`price`, `stat`, `compare`, `list`, `timeline`, `breakdown`)";
/// What the member is told as he shares one.
pub const STAYS_FOR_MEMBER: &str = "This card stays in Pill for now: a card like it can't be shared as a link yet";
/// What an agent is told of `blocks` on a hub that does not offer them.
pub const NOT_OFFERED: &str = "`template` is one of `price`, `stat`, `compare`, `list`, `timeline`, `breakdown`";

/// Whether a card is one of blocks, which is kept in Pill.
pub fn stays(payload: &CardPayload) -> bool {
    matches!(payload, CardPayload::Structured { template: CardTemplate::Blocks, .. })
}

// ------------------------------------------------------------- what is taken

/// Whether a card's `data` is blocks the app draws, every one whole. An error
/// is one line, for the agent, naming the block and the field.
pub fn check(data: &Value) -> Result<(), String> {
    let data = match data {
        Value::Object(map) => map,
        _ => return Err("`data` must be an object with `blocks`".into()),
    };
    if let Some(other) = data.keys().find(|key| *key != "blocks") {
        return Err(format!("a `blocks` card's `data` takes `blocks` alone, not `{}`", short(other)));
    }
    let blocks = match data.get("blocks") {
        Some(Value::Array(blocks)) => blocks,
        None | Some(Value::Null) => return Err("`blocks` is missing: give 1 to 12 blocks, each with its `type`".into()),
        Some(_) => return Err("`blocks` must be a list of blocks".into()),
    };
    if blocks.is_empty() {
        return Err("`blocks` needs at least 1 block".into());
    }
    over("blocks", blocks.len(), BLOCKS_MOST)?;
    blocks.iter().enumerate().try_for_each(|(at, block)| check_one(block).map_err(|(kind, why)| format!("`blocks[{at}]`{}: {why}", kind.map(|kind| format!(" ({kind})")).unwrap_or_default())))
}

/// Whether each `choice` of a card's `data` is pressed by a name among the
/// `actions` it declares: another's every press would be refused, long after
/// the card was made. With none declared there is nothing to hold it to. Of
/// `data` that [`check`] took.
pub fn presses_declared(data: &Value, actions: &[String]) -> Result<(), String> {
    if actions.is_empty() {
        return Ok(());
    }
    for (at, block) in data.get("blocks").and_then(Value::as_array).into_iter().flatten().enumerate() {
        if block.get("type").and_then(Value::as_str) != Some("choice") {
            continue;
        }
        match block.get("action").and_then(Value::as_str) {
            Some(name) if actions.iter().any(|one| one == name) => {}
            Some(name) => return Err(format!("`blocks[{at}]` (choice): its `action` is `{name}`, which `actions` does not declare: add it there")),
            None if actions.iter().any(|one| one == CHOOSE) => {}
            None => return Err(format!("`blocks[{at}]` (choice): give it an `action`, one of `actions`: with none it sends `{CHOOSE}`, which `actions` does not declare")),
        }
    }
    Ok(())
}

/// One block; its error says its kind too, where it has one.
fn check_one(block: &Value) -> Result<(), (Option<&'static str>, String)> {
    let kinds = || KINDS.join(", ");
    let Value::Object(map) = block else { return Err((None, "it must be an object with its `type`".into())) };
    let named = match map.get("type") {
        Some(Value::String(named)) => named,
        None | Some(Value::Null) => return Err((None, format!("`type` is missing: one of {}", kinds()))),
        Some(_) => return Err((None, format!("`type` must be one of {}", kinds()))),
    };
    let Some(kind) = KINDS.into_iter().find(|kind| kind == named) else {
        return Err((None, format!("no block is a `{}`: `type` is one of {}", short(named), kinds())));
    };
    let b = Part { map, at: String::new() };
    match kind {
        "trend" => trend(&b),
        "metrics" => metrics(&b),
        "facts" => facts(&b),
        "options" => options(&b),
        "parts" => parts(&b),
        "steps" => steps(&b),
        "items" => items(&b),
        "route" => route(&b),
        "choice" => choice(&b),
        _ => b.only(&["type", "text"]).and_then(|()| b.need_words("text")).map(drop),
    }
    .map_err(|why| (Some(kind), why))
}

/// The fields a `stat` card takes beside its first ones, which only the
/// second design draws: `good`, `goal`, `chart`. Asked only where that design
/// is offered and only of data given now, so no card made before is refused
/// for a field that meant nothing then.
pub fn check_stat(data: &Value) -> Result<(), String> {
    let Value::Object(map) = data else { return Ok(()) };
    let d = Part { map, at: String::new() };
    d.good().and_then(|()| d.number("goal")).and_then(|_| d.word("chart", &["line", "bars"])).map(drop).map_err(|why| format!("stat card: {why}"))
}

fn trend(b: &Part) -> Result<(), String> {
    b.only(&["type", "value", "currency", "unit", "decimals", "good", "points", "prev", "ranges", "range", "chart", "goal", "goal_label", "note", "span"])?;
    b.figure()?;
    b.good()?;
    b.word("chart", &["line", "bars"])?;
    let goal = b.number("goal")?;
    if b.words("goal_label")?.is_some() && goal.is_none() {
        return Err("`goal_label` names `goal`, which is missing".into());
    }
    b.words("note")?;
    b.flag("span")?;
    let on = b.exact("range")?;
    let ranges = match b.get("ranges") {
        None => {
            if on.is_some() {
                return Err("`range` names one of `ranges`, which is missing".into());
            }
            if b.points("points", true)?.is_none() && b.number("prev")?.is_some() {
                return Err("`prev` is what the first of `points` came after: `points` is missing".into());
            }
            b.number("prev")?;
            return Ok(());
        }
        Some(Value::Object(ranges)) => ranges,
        Some(_) => return Err("`ranges` must be an object of ranges: {\"1M\": {\"points\": [...]}}".into()),
    };
    if let Some(both) = ["points", "prev"].into_iter().find(|key| b.get(key).is_some()) {
        return Err(format!("give `ranges` or `{both}`, not both: each range has its own"));
    }
    if ranges.is_empty() {
        return Err("`ranges` needs at least 1 range".into());
    }
    over("ranges", ranges.len(), RANGES_MOST)?;
    for (name, range) in ranges {
        let n = name.chars().count();
        if name.trim() != name || n == 0 || n > RANGE_NAME_MOST {
            return Err(format!("`ranges` names a range `{}`: a name is 1 to {RANGE_NAME_MOST} characters (1D, 1M, 1Y)", short(name)));
        }
        let at = format!("ranges.{name}");
        if let Value::Array(list) = range {
            line(list, &at, true)?;
            continue;
        }
        let r = Part::of(range, at)?;
        r.only(&["points", "prev"])?;
        r.number("prev")?;
        if r.points("points", true)?.is_none() {
            return Err(r.missing("points"));
        }
    }
    match on {
        Some(on) if !ranges.contains_key(on) => Err(format!("`range` is `{}`, which names none of `ranges`", short(on))),
        _ => Ok(()),
    }
}

fn metrics(b: &Part) -> Result<(), String> {
    b.only(&["type", "items"])?;
    b.each("items", METRICS_LEAST, METRICS_MOST, |m| {
        m.only(&["label", "value", "currency", "unit", "decimals", "delta", "good", "points"])?;
        m.need_words("label")?;
        m.figure()?;
        m.number("delta")?;
        m.good()?;
        m.points("points", false).map(drop)
    })
}

fn facts(b: &Part) -> Result<(), String> {
    b.only(&["type", "items"])?;
    b.each("items", 1, FACTS_MOST, |f| {
        f.only(&["label", "value", "note", "tone"])?;
        f.need_words("label")?;
        f.need_words("value")?;
        f.words("note")?;
        f.word("tone", &["up", "down"]).map(drop)
    })
}

fn options(b: &Part) -> Result<(), String> {
    b.only(&["type", "options", "fields", "best", "best_by", "best_dir", "best_label"])?;
    if b.words("best_label")?.is_some() && b.get("best").is_none() && b.get("best_by").is_none() {
        return Err("`best_label` names the pick: `best` or `best_by` is missing".into());
    }
    // Each option's name, and its values as written.
    let mut names: Vec<String> = Vec::new();
    let mut values: Vec<Vec<(&str, String)>> = Vec::new();
    b.each("options", OPTIONS_LEAST, OPTIONS_MOST, |o| {
        o.only(&["name", "values", "note"])?;
        names.push(o.need_words("name")?);
        o.words("note")?;
        let v = Part::of(o.get("values").ok_or_else(|| o.missing("values"))?, o.name("values"))?;
        if v.map.is_empty() {
            return Err(format!("`{}` needs at least 1 field", o.name("values")));
        }
        over(&o.name("values"), v.map.len(), FIELDS_MOST)?;
        let mut row = Vec::with_capacity(v.map.len());
        for field in v.map.keys() {
            capped(field, "a field's name")?;
            if field.trim().is_empty() {
                return Err(format!("`{}` has a field with no name", o.name("values")));
            }
            row.push((field.as_str(), v.words(field)?.unwrap_or_default()));
        }
        values.push(row);
        Ok(())
    })?;
    let has = |field: &str| values.iter().flatten().any(|(name, _)| *name == field);
    if let Some(fields) = b.get("fields") {
        let Value::Array(fields) = fields else { return Err("`fields` must be a list of field names".into()) };
        if fields.is_empty() {
            return Err("`fields` needs at least 1 name, or leave it out".into());
        }
        over("fields", fields.len(), FIELDS_MOST)?;
        for (at, field) in fields.iter().enumerate() {
            let Value::String(field) = field else { return Err(format!("`fields[{at}]` must be text")) };
            if !has(field) {
                return Err(format!("`fields[{at}]` is `{}`, which no option has in its `values`", short(field)));
            }
        }
    } else {
        let all: HashSet<&str> = values.iter().flatten().map(|(name, _)| *name).collect();
        if all.len() > FIELDS_MOST {
            return Err(format!("the options have {} fields together; at most {FIELDS_MOST} are shown: name those in `fields`", all.len()));
        }
    }
    let best = match b.get("best") {
        None => false,
        Some(Value::Number(n)) if n.as_u64().is_some_and(|n| (n as usize) < names.len()) => true,
        Some(Value::String(name)) if names.iter().any(|one| one == name.trim()) => true,
        Some(Value::Number(_) | Value::String(_)) => return Err(format!("`best` names no option: give its exact name, or its place from 0 to {}", names.len() - 1)),
        Some(_) => return Err("`best` must be an option's name or its place".into()),
    };
    let dir = b.word("best_dir", &["min", "max"])?;
    match b.get("best_by") {
        None if dir.is_some() => Err("`best_dir` says which way `best_by` is best: `best_by` is missing".into()),
        None => Ok(()),
        Some(Value::String(_)) if best => Err("give `best` or `best_by`, not both".into()),
        Some(Value::String(by)) => {
            // One read as no number would pick none, or the wrong one.
            let read: Vec<bool> = values.iter().flatten().filter(|(name, _)| name == by).map(|(_, shown)| loose_number(shown).is_some()).collect();
            if read.is_empty() {
                Err(format!("`best_by` is `{}`, which no option has in its `values`", short(by)))
            } else if read.contains(&false) {
                Err(format!("`best_by` is `{}`, whose values are not all numbers: name the pick with `best`", short(by)))
            } else {
                Ok(())
            }
        }
        Some(_) => Err("`best_by` must be a field's name".into()),
    }
}

fn parts(b: &Part) -> Result<(), String> {
    b.only(&["type", "items", "kind", "total", "total_label", "currency", "unit", "decimals"])?;
    b.word("kind", &["ring", "bar"])?;
    let total = b.number("total")?;
    if total.is_some_and(|total| total <= 0.0) {
        return Err("`total` must be above 0".into());
    }
    b.words("total_label")?;
    b.units()?;
    let mut sum = 0.0;
    b.each("items", 1, ITEMS_MOST, |p| {
        p.only(&["label", "value"])?;
        p.need_words("label")?;
        let value = p.need_number("value")?;
        if value < 0.0 {
            return Err(format!("`{}` must not be negative", p.name("value")));
        }
        sum += value;
        Ok(())
    })?;
    // Each is a number, but their sum may be past the largest there is, and a
    // share of it is none.
    if !sum.is_finite() {
        return Err("`items` add up to more than a number holds: give them in a larger unit".into());
    }
    if sum <= 0.0 {
        return Err("`items` needs a value above 0: there is nothing to split".into());
    }
    match total {
        Some(total) if (total - sum).abs() > total * (TOTAL_OFF_MOST + TOTAL_FLOAT_OFF) => {
            let mend = if total > sum { "add a part for the rest" } else { "correct it" };
            let told = |v: f64| money(v, None, (v.fract() == 0.0).then_some(0));
            Err(format!("`total` is {}, but the parts come to {}: {mend}, or leave `total` out", told(total), told(sum)))
        }
        _ => Ok(()),
    }
}

fn steps(b: &Part) -> Result<(), String> {
    b.only(&["type", "steps"])?;
    let mut now = false;
    b.each("steps", 1, EVENTS_MOST, |s| {
        s.only(&["when", "text", "note", "state"])?;
        s.words("when")?;
        s.need_words("text")?;
        s.words("note")?;
        if s.word("state", &["done", "now"])? == Some("now") && std::mem::replace(&mut now, true) {
            return Err(format!("`{}` is `now`, as one before it is: one step is", s.name("state")));
        }
        Ok(())
    })
}

fn items(b: &Part) -> Result<(), String> {
    b.only(&["type", "items"])?;
    let list = b.list("items", 1, ITEMS_MOST)?;
    for (at, item) in list.iter().enumerate() {
        let at = format!("items[{at}]");
        match item {
            Value::String(_) | Value::Number(_) => {
                shown(item, &at)?.ok_or_else(|| format!("`{at}` is empty"))?;
            }
            Value::Object(_) => {
                let i = Part::of(item, at)?;
                i.only(&["text", "done", "value", "note"])?;
                i.need_words("text")?;
                i.words("value")?;
                i.words("note")?;
                // Its being there makes the list a checklist, so here `null`
                // is not a field left out.
                if i.map.get("done").is_some_and(Value::is_null) {
                    return Err(format!("`{}` must be true or false", i.name("done")));
                }
                i.flag("done")?;
            }
            _ => return Err(format!("`{at}` must be text, or an object with its `text`")),
        }
    }
    Ok(())
}

fn route(b: &Part) -> Result<(), String> {
    b.only(&["type", "from", "to", "done", "via"])?;
    b.words("via")?;
    for end in ["from", "to"] {
        let stop = Part::of(b.get(end).ok_or_else(|| b.missing(end))?, end.to_owned())?;
        stop.only(&["code", "name", "time", "note"])?;
        let (code, name) = (stop.words("code")?, stop.words("name")?);
        stop.words("time")?;
        stop.words("note")?;
        if code.is_none() && name.is_none() {
            return Err(format!("`{end}` needs a `code` or a `name`"));
        }
    }
    match b.number("done")? {
        Some(done) if !(0.0..=1.0).contains(&done) => Err("`done` is how far along it is, from 0 to 1".into()),
        _ => Ok(()),
    }
}

fn choice(b: &Part) -> Result<(), String> {
    b.only(&["type", "options", "action", "picked"])?;
    if let Some(action) = b.get("action") {
        // A press goes by this name: held as a mini-app's are, and to the
        // card's own `actions` by [`presses_declared`].
        let Value::String(action) = action else { return Err("`action` must be a name".into()) };
        super::schema::names_ok(std::slice::from_ref(action)).map_err(|_| format!("`action` must be a name of 1 to {} of `[A-Za-z0-9._-]`", super::schema::ACTION_NAME_MOST))?;
    }
    let mut ids: Vec<String> = Vec::new();
    b.each("options", CHOICES_LEAST, CHOICES_MOST, |o| {
        o.only(&["id", "label", "votes", "note"])?;
        o.need_words("label")?;
        o.words("note")?;
        if o.number("votes")?.is_some_and(|votes| votes < 0.0 || votes.fract() != 0.0) {
            return Err(format!("`{}` must be a whole number, 0 or more", o.name("votes")));
        }
        // With none, its place is its id, as the app has it.
        let id = o.exact("id")?.map_or_else(|| ids.len().to_string(), str::to_owned);
        if ids.contains(&id) {
            return Err(format!("`{}` is `{}`, as another option's is", o.name("id"), short(&id)));
        }
        ids.push(id);
        Ok(())
    })?;
    match b.exact("picked")? {
        Some(picked) if !ids.iter().any(|id| id == picked) => Err(format!("`picked` is `{}`, which is no option's `id`", short(picked))),
        _ => Ok(()),
    }
}

// ------------------------------------------------------------------ reading

/// A caller's word in an error, held short.
fn short(word: &str) -> String {
    const MOST: usize = 40;
    match word.char_indices().nth(MOST) {
        Some((at, _)) => format!("{}…", &word[..at]),
        None => word.to_owned(),
    }
}

/// Text or a number as the app writes it, trimmed; empty text is none.
fn shown(value: &Value, what: &str) -> Result<Option<String>, String> {
    match value {
        Value::Null => Ok(None),
        Value::String(text) => {
            // Trimmed to be read, not to be kept: the card holds it as it was
            // given. What the app finds a thing by is read by [`Part::exact`].
            Ok(Some(capped(text, what)?.trim().to_owned()).filter(|text| !text.is_empty()))
        }
        Value::Number(n) => Ok(Some(n.to_string())),
        _ => Err(format!("`{what}` must be text or a number")),
    }
}

/// A line's points: every one a number, or every one `[time, number]` (where
/// `timed` ones may be) and no time before the last, as the app draws them in
/// the order given.
fn line(list: &[Value], at: &str, timed: bool) -> Result<(), String> {
    if list.len() < LINE_LEAST {
        return Err(format!("`{at}` needs at least {LINE_LEAST} points, got {}", list.len()));
    }
    if list.len() > POINTS_MOST {
        return Err(format!("`{at}` has {} points; at most {POINTS_MOST} are allowed", list.len()));
    }
    let pairs = timed && list[0].is_array();
    let mut last = f64::NEG_INFINITY;
    for (i, point) in list.iter().enumerate() {
        if !pairs {
            if !point.is_number() {
                return Err(format!("`{at}[{i}]` must be a number{}", if timed { ", or every point `[time, number]`" } else { "" }));
            }
            continue;
        }
        let time = match point.as_array().map(Vec::as_slice) {
            Some([time, value]) if value.is_number() => time.as_f64(),
            _ => None,
        };
        let time = time.ok_or_else(|| format!("`{at}[{i}]` must be `[time, number]`, as the first is"))?;
        if time < last {
            return Err(format!("`{at}[{i}]` is before the point it follows: give the oldest first"));
        }
        last = time;
    }
    Ok(())
}

/// An object of a block, read by key, saying where it is in errors
/// (`items[2].value`). `null` is a field left out.
struct Part<'a> {
    map: &'a Map<String, Value>,
    at: String,
}

impl<'a> Part<'a> {
    fn of(value: &'a Value, at: String) -> Result<Part<'a>, String> {
        match value {
            Value::Object(map) => Ok(Part { map, at }),
            _ => Err(format!("`{at}` must be an object")),
        }
    }

    fn name(&self, key: &str) -> String {
        if self.at.is_empty() {
            key.to_owned()
        } else {
            format!("{}.{key}", self.at)
        }
    }

    fn missing(&self, key: &str) -> String {
        format!("`{}` is missing", self.name(key))
    }

    fn get(&self, key: &str) -> Option<&'a Value> {
        self.map.get(key).filter(|value| !value.is_null())
    }

    /// No field but these: another would be dropped in silence.
    fn only(&self, takes: &[&str]) -> Result<(), String> {
        match self.map.keys().find(|key| !takes.contains(&key.as_str())) {
            Some(other) => Err(format!("it takes no `{}`: only {}", self.name(&short(other)), takes.iter().filter(|key| **key != "type").copied().collect::<Vec<_>>().join(", "))),
            None => Ok(()),
        }
    }

    fn words(&self, key: &str) -> Result<Option<String>, String> {
        self.get(key).map_or(Ok(None), |value| shown(value, &self.name(key)))
    }

    /// A name the app finds something by (a range, an answer), comparing it as
    /// it is: text alone, as `1.0` and `1` are one number there and two here,
    /// and with no space around it, which would be neither seen nor matched.
    fn exact(&self, key: &str) -> Result<Option<&'a str>, String> {
        match self.get(key) {
            None => Ok(None),
            Some(Value::String(name)) if !name.is_empty() && name.trim() == name => capped(name, &self.name(key)).map(Some),
            Some(_) => Err(format!("`{}` must be text with no space around it", self.name(key))),
        }
    }

    fn need_words(&self, key: &str) -> Result<String, String> {
        self.words(key)?.ok_or_else(|| self.missing(key))
    }

    /// A number, never text that reads as one: the app reads none.
    fn number(&self, key: &str) -> Result<Option<f64>, String> {
        match self.get(key) {
            None => Ok(None),
            Some(value) => value.as_f64().map(Some).ok_or_else(|| format!("`{}` must be a number", self.name(key))),
        }
    }

    fn need_number(&self, key: &str) -> Result<f64, String> {
        self.number(key)?.ok_or_else(|| self.missing(key))
    }

    fn flag(&self, key: &str) -> Result<(), String> {
        match self.get(key) {
            None | Some(Value::Bool(_)) => Ok(()),
            Some(_) => Err(format!("`{}` must be true or false", self.name(key))),
        }
    }

    /// One of a few words.
    fn word(&self, key: &str, of: &[&'static str]) -> Result<Option<&'static str>, String> {
        let Some(value) = self.get(key) else { return Ok(None) };
        let found = value.as_str().and_then(|word| of.iter().find(|one| **one == word));
        found.map(|one| Some(*one)).ok_or_else(|| format!("`{}` must be one of {}", self.name(key), of.join(", ")))
    }

    fn good(&self) -> Result<(), String> {
        self.word("good", &["up", "down", "none"]).map(drop)
    }

    /// What a figure is written with: `currency`, `unit`, `decimals`.
    fn units(&self) -> Result<(), String> {
        self.words("currency")?;
        self.words("unit")?;
        match self.get("decimals") {
            Some(n) if n.as_u64().is_none_or(|n| n > DECIMALS_MOST) => Err(format!("`{}` must be a whole number from 0 to {DECIMALS_MOST}", self.name("decimals"))),
            _ => Ok(()),
        }
    }

    /// A figure: its `value`, and what it is written with.
    fn figure(&self) -> Result<(), String> {
        self.need_number("value")?;
        self.units()
    }

    fn points(&self, key: &str, timed: bool) -> Result<Option<()>, String> {
        match self.get(key) {
            None => Ok(None),
            Some(Value::Array(list)) => line(list, &self.name(key), timed).map(Some),
            Some(_) => Err(format!("`{}` must be a list of points", self.name(key))),
        }
    }

    /// A list that must be there, of `least..=most`.
    fn list(&self, key: &str, least: usize, most: usize) -> Result<&'a [Value], String> {
        let list = match self.get(key) {
            None => return Err(self.missing(key)),
            Some(Value::Array(list)) => list,
            Some(_) => return Err(format!("`{}` must be a list", self.name(key))),
        };
        if list.len() < least {
            return Err(format!("`{}` needs at least {least}, got {}", self.name(key), list.len()));
        }
        over(&self.name(key), list.len(), most)?;
        Ok(list)
    }

    /// Each object of such a list.
    fn each(&self, key: &str, least: usize, most: usize, mut take: impl FnMut(&Part<'a>) -> Result<(), String>) -> Result<(), String> {
        self.list(key, least, most)?.iter().enumerate().try_for_each(|(at, one)| take(&Part::of(one, format!("{}[{at}]", self.name(key)))?))
    }
}

// ----------------------------------------------------------------- in words

/// A card's blocks in plain words, on one line: what an app from before
/// blocks shows, and its bubble's words. Never empty for a card [`check`]
/// takes, nor over [`WORDS_MOST`] characters.
pub fn words(data: &Value) -> String {
    let said: Vec<String> = data.get("blocks").and_then(Value::as_array).into_iter().flatten().map(say).filter(|said| !said.is_empty()).collect();
    let said = said.join(" \u{b7} ").split_whitespace().collect::<Vec<_>>().join(" ");
    match said.char_indices().nth(WORDS_MOST - 1) {
        Some((at, _)) if said[at..].chars().count() > 1 => format!("{}…", said[..at].trim_end()),
        _ => said,
    }
}

fn say(block: &Value) -> String {
    let text = |of: &Value, key: &str| of.get(key).and_then(|value| shown(value, key).ok().flatten()).unwrap_or_default();
    let joined = |parts: &[String], by: &str| parts.iter().filter(|part| !part.is_empty()).cloned().collect::<Vec<_>>().join(by);
    let figure = |of: &Value, units: &Value, key: &str| {
        let Some(value) = of.get(key).and_then(Value::as_f64) else { return String::new() };
        let (currency, unit) = (text(units, "currency"), text(units, "unit"));
        let decimals = units.get("decimals").and_then(Value::as_u64).filter(|n| *n <= DECIMALS_MOST).map(|n| n as usize).or_else(|| (value.fract() == 0.0).then_some(0));
        let shown = money(value, Some(currency.as_str()).filter(|c| !c.is_empty()), decimals);
        if unit == "%" { format!("{shown}%") } else { joined(&[shown, unit], " ") }
    };
    let each = |key: &str, one: &dyn Fn(&Value) -> String| joined(&block.get(key).and_then(Value::as_array).into_iter().flatten().map(one).collect::<Vec<_>>(), ", ");
    let stop = |key: &str| {
        let of = &block[key];
        let place = text(of, "name");
        joined(&[if place.is_empty() { text(of, "code") } else { place }, text(of, "time")], " ")
    };
    match block.get("type").and_then(Value::as_str).unwrap_or_default() {
        "trend" => joined(&[figure(block, block, "value"), text(block, "note")], ", "),
        "metrics" => each("items", &|m| joined(&[text(m, "label"), figure(m, m, "value")], " ")),
        "facts" => each("items", &|f| joined(&[text(f, "label"), text(f, "value")], " ")),
        "options" => each("options", &|o| text(o, "name")),
        "parts" => each("items", &|p| joined(&[text(p, "label"), figure(p, block, "value")], " ")),
        "steps" => each("steps", &|s| joined(&[text(s, "when"), text(s, "text")], " ")),
        "items" => each("items", &|i| if i.is_object() { joined(&[text(i, "text"), text(i, "value")], " ") } else { shown(i, "item").ok().flatten().unwrap_or_default() }),
        "route" => joined(&[stop("from"), stop("to")], " \u{2192} "),
        "choice" => each("options", &|o| text(o, "label")),
        "text" => text(block, "text"),
        _ => String::new(),
    }
}

// ------------------------------------------------------------------- offered

/// What `card_create`'s `data` says where blocks are not offered.
pub(super) const DATA_SAYS: &str = "Template fields (qcard spec keys).";

/// What `card_create` says of `html` on a hub that offers neither blocks nor
/// the card kit.
pub(super) const HTML_SAYS: &str = "Interactive page; files at `assets/<path>`; `pillCard.action(obj)` sends you JSON.";
/// The same where it offers both: what a page is for, and what is a block's.
const HTML_SAYS_BESIDE_BLOCKS: &str = "Calculator, game or tool (poll, list: `blocks`); files at `assets/<path>`; `pillCard.action(obj)` sends you JSON.";
/// What a page is given with `kit: 1` ([`super::app::KIT`]), beside its look.
const KIT_SAYS: &str = "Pill's look for `html`, and <pill-figure value currency unit>, <pill-tabs options='a,b'>, <pill-chart> (.series [{name,values}], .labels).";

/// Each kind, what it is for and what it takes: what an agent chooses by.
const KINDS_SAY: [(&str, &str); 10] = [
    ("trend", "Figure over time: value, points [n] or [[ms,n]], or ranges {1M:{points,prev}}; goal, chart line|bars, note"),
    ("metrics", "2-8 KPIs: items {label,value,delta %,points}"),
    ("facts", "Pairs: items {label,value,note,tone up|down}"),
    ("options", "Compare 2-6: options {name,values{},note}, fields, best or best_by+best_dir min|max"),
    ("parts", "Split of a whole: items {label,value}, kind ring|bar"),
    ("steps", "Timeline: steps {when,text,note,state done|now}"),
    ("items", "List; checklist with done: items {text,done,value,note}"),
    ("route", "Trip: from, to {code,name,time,note}, done 0-1, via"),
    ("choice", "Poll: options {id,label,votes,note}, picked, action"),
    ("text", "One short line: text"),
];

/// Puts `blocks` in `card_create`'s shown input: its place in `template`,
/// and what `data` then takes, with two worked examples; and the card kit
/// beside its page. A hub that does not offer them shows the input as it was
/// before there were any.
pub(super) fn offer(input: &mut Value) {
    if let Some(Value::Array(templates)) = input.pointer_mut("/properties/template/enum") {
        templates.push(json!(CardTemplate::Blocks.as_str()));
    }
    let kinds: Vec<Value> = KINDS_SAY.iter().map(|(kind, says)| json!({ "const": kind, "description": says })).collect();
    input["properties"]["data"] = json!({
        "type": "object",
        "description": "Template fields (qcard spec keys). `stat` also: good, goal, chart line|bars.",
        "properties": { "blocks": {
            "type": "array",
            "description": "For `blocks`, 1-12, the answer first. Figures: value (number), currency, unit, decimals, good up|down|none.",
            "items": { "type": "object", "properties": { "type": { "oneOf": kinds } }, "required": ["type"] },
            "examples": examples(),
        } },
    });
    input["properties"]["html"]["description"] = json!(HTML_SAYS_BESIDE_BLOCKS);
    offer_kit(input);
    input["properties"]["kit"]["description"] = json!(KIT_SAYS);
}

/// Puts `kit` in a card tool's shown input: `card_create` says what it is.
pub(super) fn offer_kit(input: &mut Value) {
    input["properties"]["kit"] = json!({ "const": CARD_KIT });
}

/// Two cards worth copying: a figure and what explains it, a poll.
fn examples() -> Value {
    json!([
        [{ "type": "trend", "value": 81.4, "unit": "kg", "good": "down", "points": [83.1, 82, 81.4] }, { "type": "facts", "items": [{ "label": "Lowest", "value": 81.2 }] }],
        [{ "type": "choice", "options": [{ "label": "Zuma" }, { "label": "Bait Maryam" }] }]
    ])
}

/// Takes `blocks` out of `card_create` again, and `kit` out of it and
/// `card_update`, for a hub that does not offer them
/// ([`crate::tools::Catalog::without_card_blocks`]): the tools as they were
/// before there were any.
pub(crate) fn unsaid(tool: &mut ToolSpec) {
    if tool.name == super::CREATE || tool.name == super::UPDATE {
        if let Some(properties) = tool.input["properties"].as_object_mut() {
            properties.remove("kit");
        }
    }
    if tool.name != super::CREATE {
        return;
    }
    if let Some(Value::Array(templates)) = tool.input.pointer_mut("/properties/template/enum") {
        templates.retain(|template| template != CardTemplate::Blocks.as_str());
    }
    tool.input["properties"]["data"] = json!({ "type": "object", "description": DATA_SAYS });
    tool.input["properties"]["html"]["description"] = json!(HTML_SAYS);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cases() -> Value {
        serde_json::from_str(pill_proto::cards::BLOCKS_CASES).unwrap()
    }

    /// A case's `data`: as written, or its `blocks` repeated.
    fn data_of(case: &Value) -> Value {
        case.get("data").cloned().unwrap_or_else(|| json!({ "blocks": case["blocks"] }))
    }

    /// The hub's half of the one set of cases the app's reader is held to as
    /// well (`client/app/test/cards-v2-parity.test.mjs`): what the app draws
    /// whole is taken, and what it would leave out, in part or in whole, is
    /// refused in one line that names the block and the field.
    #[test]
    fn the_shared_cases_are_taken_and_refused_as_they_say() {
        let cases = cases();
        let (valid, invalid) = (cases["valid"].as_array().unwrap(), cases["invalid"].as_array().unwrap());
        for case in valid {
            check(&data_of(case)).unwrap_or_else(|why| panic!("{}: {why}", case["name"]));
            let said = words(&data_of(case));
            assert!(!said.is_empty() && !said.contains('\n'), "{}: {said:?}", case["name"]);
        }
        for case in invalid {
            let why = check(&data_of(case)).expect_err(case["name"].as_str().unwrap());
            for part in case["says"].as_array().unwrap() {
                assert!(why.contains(part.as_str().unwrap()), "{}: {part} is not in {why:?}", case["name"]);
            }
            assert!(!why.contains('\n') && why.len() < 400, "{}: {why}", case["name"]);
        }
        // Every kind is in both, so none goes unchecked.
        for kind in KINDS {
            let of = |set: &[Value]| set.iter().any(|case| data_of(case)["blocks"].as_array().into_iter().flatten().any(|block| block["type"] == kind));
            assert!(of(valid) && of(invalid), "{kind} has a case of each");
        }
    }

    /// The caps are the hub's own, each tried at it and one past it.
    #[test]
    fn each_cap_holds_at_its_edge() {
        let one = |block: Value| check(&json!({ "blocks": [block] }));
        let of = |n: usize, item: Value| Value::Array(vec![item; n]);
        let many = |n: usize| check(&json!({ "blocks": of(n, json!({ "type": "text", "text": "a" })) }));
        assert!(many(0).is_err() && many(1).is_ok() && many(BLOCKS_MOST).is_ok() && many(BLOCKS_MOST + 1).is_err());
        let points = |n: usize| one(json!({ "type": "trend", "value": 1, "points": of(n, json!(1)) }));
        assert!(points(1).is_err() && points(2).is_ok() && points(POINTS_MOST).is_ok() && points(POINTS_MOST + 1).is_err());
        let metrics = |n: usize| one(json!({ "type": "metrics", "items": of(n, json!({ "label": "a", "value": 1 })) }));
        assert!(metrics(1).is_err() && metrics(METRICS_LEAST).is_ok() && metrics(METRICS_MOST).is_ok() && metrics(METRICS_MOST + 1).is_err());
        let facts = |n: usize| one(json!({ "type": "facts", "items": of(n, json!({ "label": "a", "value": 1 })) }));
        assert!(facts(0).is_err() && facts(FACTS_MOST).is_ok() && facts(FACTS_MOST + 1).is_err());
        let options = |n: usize| one(json!({ "type": "options", "options": of(n, json!({ "name": "a", "values": { "x": 1 } })) }));
        assert!(options(1).is_err() && options(OPTIONS_LEAST).is_ok() && options(OPTIONS_MOST).is_ok() && options(OPTIONS_MOST + 1).is_err());
        let parts = |n: usize| one(json!({ "type": "parts", "items": of(n, json!({ "label": "a", "value": 1 })) }));
        assert!(parts(0).is_err() && parts(ITEMS_MOST).is_ok() && parts(ITEMS_MOST + 1).is_err());
        let steps = |n: usize| one(json!({ "type": "steps", "steps": of(n, json!({ "text": "a" })) }));
        assert!(steps(0).is_err() && steps(EVENTS_MOST).is_ok() && steps(EVENTS_MOST + 1).is_err());
        let items = |n: usize| one(json!({ "type": "items", "items": of(n, json!("a")) }));
        assert!(items(0).is_err() && items(ITEMS_MOST).is_ok() && items(ITEMS_MOST + 1).is_err());
        let choice = |n: usize| one(json!({ "type": "choice", "options": of(n, json!({ "label": "a" })) }));
        assert!(choice(1).is_err() && choice(CHOICES_LEAST).is_ok() && choice(CHOICES_MOST).is_ok() && choice(CHOICES_MOST + 1).is_err());
        let ranges = |n: usize| one(json!({ "type": "trend", "value": 1, "ranges": (0..n).map(|i| (format!("{i}D"), json!([1, 2]))).collect::<Map<_, _>>() }));
        assert!(ranges(0).is_err() && ranges(RANGES_MOST).is_ok() && ranges(RANGES_MOST + 1).is_err());
        let text = |n: usize| one(json!({ "type": "text", "text": "\u{e9}".repeat(n) }));
        assert!(text(super::super::templates::TEXT_MOST).is_ok() && text(super::super::templates::TEXT_MOST + 1).is_err());
    }

    /// What an agent copies is taken, and what it is told names every kind
    /// and is said whole.
    #[test]
    fn what_is_offered_is_what_is_taken() {
        for example in examples().as_array().unwrap() {
            check(&json!({ "blocks": example })).unwrap();
        }
        assert_eq!(KINDS_SAY.map(|(kind, _)| kind), KINDS);
        for (kind, says) in KINDS_SAY {
            assert!(says.chars().count() <= crate::tools::FIELD_DESCRIPTION_CHARS, "{kind}");
        }
        let create = super::super::specs().into_iter().find(|tool| tool.name == super::super::CREATE).unwrap();
        let blocks = &create.input["properties"]["data"]["properties"]["blocks"];
        assert_eq!(blocks["items"]["properties"]["type"]["oneOf"].as_array().unwrap().len(), KINDS.len(), "each kind keeps its own words");
        assert!(!create.input.to_string().contains('…'), "nothing is cut: {}", create.input);
        for says in [HTML_SAYS_BESIDE_BLOCKS, KIT_SAYS] {
            assert!(says.chars().count() <= crate::tools::FIELD_DESCRIPTION_CHARS, "{says}");
        }
        assert_eq!(create.input["properties"]["kit"], json!({ "const": CARD_KIT, "description": KIT_SAYS }));
        // Each part it names is one the kit makes.
        for part in ["pill-figure", "pill-tabs", "pill-chart"] {
            assert!(KIT_SAYS.contains(&format!("<{part}")) && ['"', '`', '\''].iter().any(|q| super::super::app::KIT.contains(&format!("define({q}{part}{q}"))), "{part}");
        }
    }

    /// Off, `card_create` and `card_update` are what they were before there
    /// were blocks or a kit, to the byte; the other two never change.
    #[test]
    fn unsaid_the_tool_is_as_it_was() {
        for mut tool in super::super::specs() {
            let with = serde_json::to_string(&tool).unwrap();
            unsaid(&mut tool);
            let without = serde_json::to_string(&tool).unwrap();
            assert_eq!(with != without, [super::super::CREATE, super::super::UPDATE].contains(&tool.name.as_str()), "{}", tool.name);
            assert!(!without.contains("blocks") && !without.contains("kit") && !without.contains("pill-figure"), "{without}");
        }
        let mut tool = super::super::specs().into_iter().find(|tool| tool.name == super::super::CREATE).unwrap();
        unsaid(&mut tool);
        assert_eq!(tool.input["properties"]["template"], json!({ "type": "string", "enum": ["price", "stat", "compare", "list", "timeline", "breakdown"] }));
        assert_eq!(tool.input["properties"]["data"], json!({ "type": "object", "description": "Template fields (qcard spec keys)." }));
        assert_eq!(tool.input["properties"]["html"], json!({ "type": "string", "description": "Interactive page; files at `assets/<path>`; `pillCard.action(obj)` sends you JSON." }));
    }

    /// Parts that were rounded still make their total; ones that leave some
    /// of it out, or go past it, do not.
    #[test]
    fn a_total_is_what_its_parts_come_to() {
        let of = |total: Value, values: &[f64]| check(&json!({ "blocks": [{ "type": "parts", "total": total, "items": values.iter().map(|value| json!({ "label": "a", "value": value })).collect::<Vec<_>>() }] }));
        for (total, values) in [(json!(null), &[1.0][..]), (json!(0.3), &[0.1, 0.2][..]), (json!(100), &[33.3; 3][..]), (json!(100), &[33.0; 3][..]), (json!(1), &[0.33; 3][..]), (json!(0.01), &[0.0033; 3][..]), (json!(1e300), &[3.3e299; 3][..]), (json!(100), &[33.0, 34.0, 34.0][..])] {
            of(total.clone(), values).unwrap_or_else(|why| panic!("{total} of {values:?}: {why}"));
        }
        assert_eq!(of(json!(512), &[120.5]).unwrap_err(), "`blocks[0]` (parts): `total` is 512, but the parts come to 120.50: add a part for the rest, or leave `total` out");
        assert_eq!(of(json!(100), &[80.0, 40.0]).unwrap_err(), "`blocks[0]` (parts): `total` is 100, but the parts come to 120: correct it, or leave `total` out");
        for (total, values) in [(100, &[33.0, 65.0][..]), (100, &[34.0; 3][..]), (2, &[1.0][..]), (1, &[0.3299; 3][..])] {
            assert!(of(json!(total), values).is_err(), "{total} of {values:?}");
        }
        // Past the largest number there is, whatever total is given.
        for total in [json!(null), json!(1), json!(1e308)] {
            assert_eq!(of(total, &[1e308; 2]).unwrap_err(), "`blocks[0]` (parts): `items` add up to more than a number holds: give them in a larger unit");
        }
        of(json!(null), &[1e308, 1.0]).unwrap();
        for total in [json!(0), json!(-5), json!(-0.0)] {
            assert!(of(total, &[1.0]).unwrap_err().contains("`total` must be above 0"));
        }
    }

    /// A choice is held to the actions its card declares, by the name its
    /// press goes by; nothing else on the card is.
    #[test]
    fn a_choice_is_pressed_by_an_action_its_card_declares() {
        let options = json!([{ "label": "Yes" }, { "label": "No" }]);
        let named = json!({ "blocks": [{ "type": "items", "items": [{ "text": "Milk", "done": false }] }, { "type": "choice", "action": "vote", "options": options }] });
        let bare = json!({ "blocks": [{ "type": "choice", "action": null, "options": options }] });
        let of = |names: &[&str]| names.iter().map(|name| (*name).to_owned()).collect::<Vec<_>>();
        for data in [&named, &bare] {
            check(data).unwrap();
            presses_declared(data, &[]).unwrap();
        }
        presses_declared(&named, &of(&["check", "vote"])).unwrap();
        presses_declared(&bare, &of(&["choose"])).unwrap();
        assert_eq!(presses_declared(&named, &of(&["check"])).unwrap_err(), "`blocks[1]` (choice): its `action` is `vote`, which `actions` does not declare: add it there");
        assert_eq!(presses_declared(&bare, &of(&["vote"])).unwrap_err(), "`blocks[0]` (choice): give it an `action`, one of `actions`: with none it sends `choose`, which `actions` does not declare");
        presses_declared(&json!({ "blocks": [{ "type": "text", "text": "A" }] }), &of(&["vote"])).unwrap();
    }

    #[test]
    fn a_stats_new_fields_are_read_and_nothing_else_of_it_is() {
        for data in [json!({ "value": 1 }), json!({ "value": 1, "good": "down", "goal": 78, "chart": "bars" }), json!({ "good": null, "goal": null }), json!({ "value": 1, "anything": [] })] {
            check_stat(&data).unwrap();
        }
        for (data, field) in [(json!({ "good": "yes" }), "`good`"), (json!({ "goal": "78" }), "`goal`"), (json!({ "chart": "pie" }), "`chart`")] {
            let why = check_stat(&data).unwrap_err();
            assert!(why.starts_with("stat card: ") && why.contains(field), "{why}");
        }
    }

    #[test]
    fn a_card_is_told_in_words() {
        let said = words(&json!({ "blocks": [
            { "type": "trend", "value": 22.85, "currency": "AED", "points": [22, 22.85], "note": "past month" },
            { "type": "metrics", "items": [{ "label": "Orders", "value": 318 }, { "label": "Refunds", "value": 1.9, "unit": "%", "decimals": 1 }] },
            { "type": "route", "from": { "code": "DXB", "time": "14:20" }, "to": { "code": "LHR", "name": "London" } },
            { "type": "items", "items": ["Milk", { "text": "Dates", "value": "AED 32" }] },
        ] }));
        assert_eq!(said, "AED 22.85, past month \u{b7} Orders 318, Refunds 1.9% \u{b7} DXB 14:20 \u{2192} London \u{b7} Milk, Dates AED 32");
        // Held to a line, on a character's edge.
        let long = words(&json!({ "blocks": [{ "type": "text", "text": "\u{e9}\n".repeat(900) }] }));
        assert!(long.chars().count() <= WORDS_MOST && long.ends_with('…') && !long.contains('\n'));
        // One that was never checked is told as far as it reads.
        assert_eq!(words(&json!({ "blocks": [7, { "type": "trend" }, { "type": "later" }, { "type": "text", "text": "Here" }] })), "Here");
        assert_eq!(words(&json!(null)), "");
        // Nor are more decimals written than are ever taken.
        for decimals in [DECIMALS_MOST + 1, 1_000_000_000, u64::MAX] {
            assert_eq!(words(&json!({ "blocks": [{ "type": "trend", "value": 1.5, "decimals": decimals }, { "type": "parts", "decimals": decimals, "items": [{ "label": "Rent", "value": 2 }] }] })), "1.50 \u{b7} Rent 2");
        }
    }
}
