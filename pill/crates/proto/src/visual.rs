//! Pictures the hub draws for an agent (`render.image`): a table, decision
//! cards, a brief or a chart, laid out by the hub itself, turned into a PNG the hub
//! keeps as an attachment, ready for `channel_send(attachments)` or to show
//! in the app (`pill-att://att_...`).
//!
//! Plain data: the hub draws (`pill-hub`'s `visual_render`).

use schemars::JsonSchema;
use serde::{Deserialize, Deserializer, Serialize};

/// What to draw.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RenderKind {
    /// `columns` and `rows`.
    #[default]
    Table,
    /// 2 to 4 options side by side (`cards`).
    Cards,
    /// `metrics` and `sections`: a digest, a status report, an itinerary.
    Brief,
    /// `chart_type`, `labels`, `series`.
    Chart,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RenderTheme {
    #[default]
    Light,
    Dark,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RenderAlign {
    #[default]
    Left,
    Center,
    Right,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ChartType {
    #[default]
    Bar,
    Hbar,
    Line,
    /// One bar per label, 0 to 100, from the first series.
    Progress,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct RenderColumn {
    #[serde(deserialize_with = "lenient")]
    #[schemars(with = "String")]
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<RenderAlign>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct RenderField {
    #[serde(deserialize_with = "lenient")]
    #[schemars(with = "String")]
    pub label: String,
    #[serde(deserialize_with = "lenient")]
    #[schemars(with = "String")]
    pub value: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct RenderCard {
    #[serde(deserialize_with = "lenient")]
    #[schemars(with = "String")]
    pub heading: String,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient_some")]
    #[schemars(with = "Option<String>")]
    pub badge: Option<String>,
    #[serde(default)]
    pub recommended: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<RenderField>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", deserialize_with = "lenient_list")]
    #[schemars(with = "Vec<String>")]
    pub bullets: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct RenderMetric {
    #[serde(deserialize_with = "lenient")]
    #[schemars(with = "String")]
    pub label: String,
    #[serde(deserialize_with = "lenient")]
    #[schemars(with = "String")]
    pub value: String,
    /// `+12%` is drawn as a rise, `-3` as a fall.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient_some")]
    #[schemars(with = "Option<String>")]
    pub delta: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct RenderSection {
    #[serde(deserialize_with = "lenient")]
    #[schemars(with = "String")]
    pub heading: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<RenderField>,
    #[serde(default, skip_serializing_if = "Vec::is_empty", deserialize_with = "lenient_list")]
    #[schemars(with = "Vec<String>")]
    pub bullets: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ChartSeries {
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient_some")]
    #[schemars(with = "Option<String>")]
    pub name: Option<String>,
    pub values: Vec<f64>,
}

/// `render.image`'s arguments: `kind`, the words around it, and the fields
/// of that kind.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct RenderImageArgs {
    pub kind: RenderKind,
    /// Required.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub footer: Option<String>,
    /// `light` when left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme: Option<RenderTheme>,
    /// Pixels, 600 to 1600; 1040 when left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    /// `table`: at most 12.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub columns: Vec<RenderColumn>,
    /// `table`: at most 50, each a cell per column.
    #[serde(default, skip_serializing_if = "Vec::is_empty", deserialize_with = "lenient_rows")]
    #[schemars(with = "Vec<Vec<String>>")]
    pub rows: Vec<Vec<String>>,
    /// `table`: rows to mark, from 0 (at most 50).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub highlight_rows: Vec<u32>,
    /// `cards`: 2 to 4 reads best, at most 8.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cards: Vec<RenderCard>,
    /// `brief`: at most 8 figures across the top.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub metrics: Vec<RenderMetric>,
    /// `brief`: at most 12.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sections: Vec<RenderSection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chart_type: Option<ChartType>,
    /// `chart`: one per point or bar, at most 60.
    #[serde(default, skip_serializing_if = "Vec::is_empty", deserialize_with = "lenient_list")]
    #[schemars(with = "Vec<String>")]
    pub labels: Vec<String>,
    /// `chart`: at most 6, each a value per label.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub series: Vec<ChartSeries>,
    /// `chart`: `%`, `$`, `ms`...
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
}

/// `attachment.picture`: a picture the hub keeps, by its id, for the app to
/// show (`pill-att://att_...`). The member's.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct AttachmentPictureArgs {
    pub attachment: crate::AttachmentId,
    /// The thread it is shown in: only a file that thread may send. A
    /// thread's own call is always held to itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<crate::ThreadId>,
    /// A PNG thumbnail at most this many pixels a side (16 to 2048), for a
    /// larger PNG; anything else as kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_px: Option<u32>,
    /// How a thumbnail fits `max_px`: `contain` (default) whole, `cover` a
    /// square cut from its middle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit: Option<PictureFit>,
}

/// How a thumbnail fills its size (`attachment.picture` `fit`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum PictureFit {
    /// The whole picture, no wider or taller than asked.
    #[default]
    Contain,
    /// A square, cut from its middle: for a place that crops.
    Cover,
}

/// `attachment.file`: any file the hub keeps, by its id, for the app to
/// open or save, whole or in pieces. The member's.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct AttachmentFileArgs {
    pub attachment: crate::AttachmentId,
    /// The thread it is opened in: then only a file that thread may send
    /// is opened, as `attachment.picture` shows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<crate::ThreadId>,
    /// Where the piece begins, in bytes. With `length`, or alone (from
    /// there, one piece), a file of any size is read; both left out, the
    /// whole file, at most 25 MiB.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<u64>,
    /// How many bytes, at most 4 MiB.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub length: Option<u64>,
}

/// The most bytes one piece of `attachment.file` holds: 4 MiB.
pub const ATTACHMENT_PIECE_MOST: u64 = 4 << 20;

/// A cell, a label or a value: words, or a number or a yes/no said as
/// words. Null is empty.
fn text_of(value: serde_json::Value) -> Result<String, String> {
    match value {
        serde_json::Value::String(text) => Ok(text),
        serde_json::Value::Number(number) => Ok(number.to_string()),
        serde_json::Value::Bool(yes) => Ok(if yes { "yes" } else { "no" }.to_owned()),
        serde_json::Value::Null => Ok(String::new()),
        other => Err(format!("expected words, found {other}")),
    }
}

fn lenient<'de, D: Deserializer<'de>>(de: D) -> Result<String, D::Error> {
    text_of(serde_json::Value::deserialize(de)?).map_err(serde::de::Error::custom)
}

fn lenient_some<'de, D: Deserializer<'de>>(de: D) -> Result<Option<String>, D::Error> {
    match serde_json::Value::deserialize(de)? {
        serde_json::Value::Null => Ok(None),
        value => text_of(value).map(Some).map_err(serde::de::Error::custom),
    }
}

fn lenient_list<'de, D: Deserializer<'de>>(de: D) -> Result<Vec<String>, D::Error> {
    let values: Vec<serde_json::Value> = Vec::deserialize(de)?;
    values.into_iter().map(text_of).collect::<Result<_, _>>().map_err(serde::de::Error::custom)
}

fn lenient_rows<'de, D: Deserializer<'de>>(de: D) -> Result<Vec<Vec<String>>, D::Error> {
    let rows: Vec<Vec<serde_json::Value>> = Vec::deserialize(de)?;
    rows.into_iter().map(|row| row.into_iter().map(text_of).collect::<Result<Vec<_>, _>>()).collect::<Result<_, _>>().map_err(serde::de::Error::custom)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cells_take_numbers_and_yes_or_no_as_words() {
        let args: RenderImageArgs = serde_json::from_value(serde_json::json!({
            "kind": "table",
            "title": "Plans",
            "columns": [{ "label": "Plan" }, { "label": 2026, "align": "right" }],
            "rows": [["Pro", 12.5], ["Team", true], ["Free", null]],
            "labels": [1, "b"],
        }))
        .unwrap();
        assert_eq!(args.rows, vec![vec!["Pro".to_owned(), "12.5".into()], vec!["Team".into(), "yes".into()], vec!["Free".into(), String::new()]]);
        assert_eq!(args.columns[1].label, "2026");
        assert_eq!(args.columns[1].align, Some(RenderAlign::Right));
        assert_eq!(args.labels, ["1", "b"]);
        // Badges, bullets and series' names take numbers too.
        let args: RenderImageArgs = serde_json::from_value(serde_json::json!({
            "kind": "cards",
            "cards": [{ "heading": "A", "badge": 2, "bullets": [3, "four", true] }],
            "sections": [{ "heading": "B", "bullets": [5] }],
            "series": [{ "name": 2026, "values": [1] }],
        }))
        .unwrap();
        assert_eq!(args.cards[0].badge.as_deref(), Some("2"));
        assert_eq!(args.cards[0].bullets, ["3", "four", "yes"]);
        assert_eq!(args.sections[0].bullets, ["5"]);
        assert_eq!(args.series[0].name.as_deref(), Some("2026"));
        assert!(serde_json::from_value::<RenderImageArgs>(serde_json::json!({ "kind": "table", "rows": [[{ "a": 1 }]] })).is_err());
        // A drawing of the caller's own is no kind: the hub lays out every picture itself.
        let svg = serde_json::from_value::<RenderImageArgs>(serde_json::json!({ "kind": "svg", "title": "x", "svg": "<svg/>" })).unwrap_err().to_string();
        assert!(svg.contains("unknown variant `svg`") && svg.contains("table") && svg.contains("chart"), "{svg}");
    }
}

#[cfg(test)]
mod args_tests {
    use super::*;

    /// `attachment.picture` advertises no pieces it would ignore;
    /// `attachment.file` reads in pieces.
    #[test]
    fn only_a_files_read_takes_pieces() {
        let picture = serde_json::to_string(&schemars::schema_for!(AttachmentPictureArgs)).unwrap();
        assert!(!picture.contains("offset") && !picture.contains("length"), "{picture}");
        let file = serde_json::to_string(&schemars::schema_for!(AttachmentFileArgs)).unwrap();
        assert!(file.contains("offset") && file.contains("length"), "{file}");
    }

    /// A picture's size, asked or not: left out, nothing changes on the
    /// wire, and a hub without it reads the picture as it is kept.
    #[test]
    fn a_pictures_size_is_asked_only_when_named() {
        let plain: AttachmentPictureArgs = serde_json::from_value(serde_json::json!({ "attachment": "att_01JD0000000000000000000001" })).unwrap();
        assert_eq!(plain.max_px, None);
        assert_eq!(serde_json::to_value(&plain).unwrap(), serde_json::json!({ "attachment": "att_01JD0000000000000000000001" }));
        let small: AttachmentPictureArgs = serde_json::from_value(serde_json::json!({ "attachment": "att_01JD0000000000000000000001", "max_px": 96 })).unwrap();
        assert_eq!(small.max_px, Some(96));
        assert!(serde_json::from_value::<AttachmentPictureArgs>(serde_json::json!({ "attachment": "att_01JD0000000000000000000001", "max_px": -1 })).is_err());
        assert_eq!(plain.fit, None);
        let cover: AttachmentPictureArgs = serde_json::from_value(serde_json::json!({ "attachment": "att_01JD0000000000000000000001", "max_px": 96, "fit": "cover" })).unwrap();
        assert_eq!(cover.fit, Some(PictureFit::Cover));
        assert_eq!(serde_json::to_value(&cover).unwrap()["fit"], "cover");
        let contain: AttachmentPictureArgs = serde_json::from_value(serde_json::json!({ "attachment": "att_01JD0000000000000000000001", "fit": "contain" })).unwrap();
        assert_eq!(contain.fit, Some(PictureFit::Contain));
        assert!(serde_json::from_value::<AttachmentPictureArgs>(serde_json::json!({ "attachment": "att_01JD0000000000000000000001", "fit": "stretch" })).is_err());
    }
}
