//! A project's icon: one of the glyphs every client draws, or a picture a
//! member uploaded, by where the hub keeps it. The record keeps where, its
//! type and its size, never the picture.
//!
//! Run with `cargo test -p pill-record --test projects icons::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;

const AT: &str = "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

fn set_icon(project: &ProjectId, icon: Option<Icon>) -> Command {
    Command::ProjectSetIcon(ProjectSetIcon {
        project: project.clone(),
        icon,
    })
}

fn glyph(name: &str) -> Option<Icon> {
    Some(Icon::Glyph { glyph: name.into() })
}

fn upload(at: &str, media_type: &str, size: u64) -> Command {
    Command::PictureUpload(PictureUpload {
        data: None,
        at: at.into(),
        media_type: media_type.into(),
        size,
    })
}

fn icon_of(w: &World, project: &ProjectId) -> Option<Icon> {
    w.store
        .find::<Project>(project.as_str())
        .unwrap()
        .unwrap()
        .icon
}

/// Every glyph the clients draw is taken, a capsule too, and nothing else; a project is
/// made with one too.
#[test]
fn a_projects_glyph_is_one_every_client_draws() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    for name in GLYPHS {
        w.ok(w.member(), set_icon(&launch, glyph(name)));
        assert_eq!(icon_of(&w, &launch), glyph(name));
    }
    assert_eq!(GLYPHS.len(), 22);
    for name in CAPSULES {
        w.ok(w.member(), set_icon(&launch, glyph(name)));
        assert_eq!(icon_of(&w, &launch), glyph(name));
    }
    for bad in ["rocket", "capsule_gold", "Anchor", " anchor", ""] {
        assert!(matches!(
            w.refused(w.member(), set_icon(&launch, glyph(bad))),
            Rejected::Invalid { .. }
        ));
    }
    w.ok(w.member(), set_icon(&launch, None));
    assert_eq!(icon_of(&w, &launch), None);

    let made: ProjectId = made(&w.ok(
        w.member(),
        Command::ProjectCreate(ProjectCreate {
            id: None,
            name: "The office move".into(),
            icon: glyph("box"),
            description: None,
            metadata: None,
            setup_thread: None,
            rank: None,
            hive: None,
            workhorse: None,
        }),
    ));
    assert_eq!(icon_of(&w, &made), glyph("box"));
    assert!(matches!(
        w.refused(
            w.member(),
            Command::ProjectCreate(ProjectCreate {
                id: None,
                name: "A third".into(),
                icon: glyph("rocket"),
                description: None,
                metadata: None,
                setup_thread: None,
                rank: None,
                hive: None,
                workhorse: None,
            }),
        ),
        Rejected::Invalid { .. }
    ));

    // The tools list them, as the one choice a glyph is.
    for tool in ["project.set_icon", "project.create"] {
        let spec = registry()
            .into_iter()
            .find(|spec| spec.name == tool)
            .unwrap();
        assert!(
            enums(&spec.args).contains(&GLYPHS.to_vec()),
            "{tool}: {}",
            spec.args
        );
    }
}

/// Every `enum` a schema holds, of strings.
fn enums(schema: &serde_json::Value) -> Vec<Vec<&str>> {
    let mut out = Vec::new();
    match schema {
        serde_json::Value::Object(map) => {
            for (key, value) in map {
                match (key.as_str(), value) {
                    ("enum", serde_json::Value::Array(names)) => {
                        out.push(names.iter().filter_map(|n| n.as_str()).collect())
                    }
                    _ => out.extend(enums(value)),
                }
            }
        }
        serde_json::Value::Array(values) => values.iter().for_each(|v| out.extend(enums(v))),
        _ => {}
    }
    out
}

/// A member uploads a picture: the record keeps where, its type and its
/// size, and an icon names it by where. Only pictures, at most 1 MiB, and
/// never the picture itself.
#[test]
fn a_picture_icon_is_named_by_where_the_hub_keeps_it() {
    let mut w = World::new();
    let launch = w.project("Spring launch");
    let worker = w.thread(Some(&launch), "Draw the logo");
    let kept = w.ok(w.member(), upload(AT, "image/png", 2_048));
    assert_eq!(kept.output, Output::Picture { at: AT.into() });
    let event = events_of(&kept.events, EventKind::PictureKept)[0];
    assert_eq!(event.detail["media_type"], "image/png");
    assert_eq!(event.detail["size"], 2_048);

    let mut with_data = PictureUpload {
        data: Some("iVBORw0KGgo=".into()),
        at: AT.into(),
        media_type: "image/png".into(),
        size: 8,
    };
    for bad in [
        Command::PictureUpload(with_data.clone()),
        upload("logo.png", "image/png", 2_048),
        upload(AT, "image/svg+xml", 2_048),
        upload(AT, "text/html", 2_048),
        upload(AT, "image/png", 0),
        upload(AT, "image/png", PICTURE_MOST + 1),
    ] {
        assert!(matches!(
            w.refused(w.member(), bad),
            Rejected::Invalid { .. }
        ));
    }
    with_data.data = None;
    w.ok(w.member(), Command::PictureUpload(with_data));
    // A thread's upload, once the hub kept its bytes, is kept at once: a
    // project's Hive sets its own icon with it, nothing is asked.
    assert_eq!(
        w.ok(World::agent(&worker), upload(AT, "image/png", 2_048)).output,
        Output::Picture { at: AT.into() }
    );

    let picture = Some(Icon::Picture { at: AT.into() });
    w.ok(w.member(), set_icon(&launch, picture.clone()));
    assert_eq!(icon_of(&w, &launch), picture);
    assert!(matches!(
        w.refused(
            w.member(),
            set_icon(
                &launch,
                Some(Icon::Picture {
                    at: "https://example.com/logo.png".into()
                })
            )
        ),
        Rejected::Invalid { .. }
    ));
}
