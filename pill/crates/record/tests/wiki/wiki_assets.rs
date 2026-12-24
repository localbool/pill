//! The pictures a project's wiki keeps, as the record knows them: an asset
//! per project and bytes (the hub keeps the bytes and says where, what and
//! how large), the same bytes in one wiki the asset it has, and every read
//! and write held to a project the caller may see, as the wiki's pages are:
//! a thread its own project's alone, so nothing crosses a sealed
//! compartment, and another project's asset refused as one that is not
//! there.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::RecordStore;
use serde_json::Value;

const PNG_AT: &str = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SVG_AT: &str = "sha256:2222222222222222222222222222222222222222222222222222222222222222";

/// An upload as the hub hands it on: the bytes kept, and where.
fn upload(project: Option<&ProjectId>, at: &str, media_type: &str, filename: &str) -> Command {
    Command::WikiAssetUpload(WikiAssetUpload {
        project: project.cloned(),
        filename: Some(filename.into()),
        at: at.into(),
        media_type: media_type.into(),
        size: 1_234,
        ..Default::default()
    })
}

fn kept(applied: &Applied) -> (WikiAssetId, bool) {
    match &applied.output {
        Output::WikiAsset { id, existing, .. } => (id.clone(), *existing),
        other => panic!("no asset: {other:?}"),
    }
}

fn listed(w: &World, who: &Actor, project: Option<&ProjectId>) -> Result<Vec<String>, String> {
    w.store
        .wiki_asset_list(who, &WikiAssetListArgs { project: project.cloned(), ..Default::default() })
        .map(|v: Value| v["assets"].as_array().unwrap().iter().map(|a| a["id"].as_str().unwrap().to_owned()).collect())
        .map_err(|e| e.to_string())
}

fn meta(w: &World, who: &Actor, project: Option<&ProjectId>, asset: &str) -> Result<WikiAsset, String> {
    w.store.wiki_asset(who, &WikiAssetReadArgs { project: project.cloned(), asset: asset.into(), ..Default::default() }).map_err(|e| e.to_string())
}

#[test]
fn an_asset_is_kept_once_a_project_and_read_within_it_alone() {
    let mut w = World::new();
    let brand = w.project("Brand");
    let other = w.project("Other");
    let sealed_project = w.project("Client A");
    let compartment = made::<CompartmentId>(&w.ok(w.member(), Command::CompartmentCreate(CompartmentCreate { id: None, name: "A".into(), sealed: true })));
    w.ok(w.member(), Command::ProjectSetCompartment(ProjectSetCompartment { project: sealed_project.clone(), compartment: Some(compartment) }));
    let me = w.member();

    let first = w.ok(me.clone(), upload(Some(&brand), PNG_AT, "image/png", "pixel.png"));
    let (id, existing) = kept(&first);
    assert!(!existing);
    assert_eq!(events_of(&first.events, EventKind::WikiAssetUploaded).len(), 1);
    match &first.output {
        Output::WikiAsset { uri, markdown, sha256, filename, size, .. } => {
            assert_eq!(uri, &format!("pill-wiki-asset://{id}"));
            assert_eq!(markdown, &format!("![pixel.png](pill-wiki-asset://{id})"));
            assert_eq!((sha256.as_str(), filename.as_str(), *size), (&PNG_AT[7..], "pixel.png", 1_234));
        }
        _ => unreachable!(),
    }
    let row: WikiAsset = w.store.find(id.as_str()).unwrap().unwrap();
    assert_eq!((row.project.clone(), row.created_by.clone()), (Some(brand.clone()), me.clone()));

    // The same bytes again in the same wiki: the asset it has, nothing new.
    let again = w.ok(me.clone(), upload(Some(&brand), PNG_AT, "image/png", "other-name.png"));
    assert_eq!(kept(&again), (id.clone(), true));
    assert!(events_of(&again.events, EventKind::WikiAssetUploaded).is_empty());
    // In another project's wiki: an asset of its own.
    let (theirs, existing) = kept(&w.ok(me.clone(), upload(Some(&other), PNG_AT, "image/png", "pixel.png")));
    assert!(!existing && theirs != id);
    let (secret, _) = kept(&w.ok(me.clone(), upload(Some(&sealed_project), SVG_AT, WIKI_ASSET_SVG, "logo.svg")));

    // A thread of the project uploads to its own wiki, and only to it.
    let agent = w.thread(Some(&brand), "Designer");
    let (logo, _) = kept(&w.ok(World::agent(&agent), upload(None, SVG_AT, WIKI_ASSET_SVG, "logo.svg")));
    assert_eq!(w.store.find::<WikiAsset>(logo.as_str()).unwrap().unwrap().project.as_ref(), Some(&brand));
    let no = w.refused(World::agent(&agent), upload(Some(&other), SVG_AT, WIKI_ASSET_SVG, "logo.svg"));
    assert!(no.to_string().contains("own project's wiki"), "{no}");
    let outside = w.thread(None, "Outside projects");
    assert!(w.refused(World::agent(&outside), upload(None, SVG_AT, WIKI_ASSET_SVG, "logo.svg")).to_string().contains("no wiki"));
    // The member names the project.
    assert!(w.refused(me.clone(), upload(None, SVG_AT, WIKI_ASSET_SVG, "logo.svg")).to_string().contains("project"));

    // What the hub did not fill, or what no picture is, is refused.
    let upper = PNG_AT.to_uppercase().replace("SHA256", "sha256");
    for (at, media, name, why) in [
        ("", "image/png", "x.png", "send the picture itself"),
        ("sha256:abc", "image/png", "x.png", "send the picture itself"),
        (upper.as_str(), "image/png", "x.png", "send the picture itself"),
        (PNG_AT, "text/html", "x.html", "send the picture itself"),
        (PNG_AT, "image/svg+xml", "x.png", "`.svg`"),
        (PNG_AT, "image/png", "a/b.png", "no folders"),
        (PNG_AT, "image/png", "", "filename"),
    ] {
        let no = w.refused(me.clone(), upload(Some(&brand), at, media, name));
        assert!(no.to_string().contains(why), "{at} {media} {name}: {no}");
    }
    let mut large = upload(Some(&brand), SVG_AT, WIKI_ASSET_SVG, "big.svg");
    if let Command::WikiAssetUpload(a) = &mut large {
        a.size = WIKI_ASSET_SVG_MOST + 1;
    }
    assert!(w.refused(me.clone(), large).to_string().contains("2 MiB"));

    // Listed newest first, a thread its own project's alone.
    assert_eq!(listed(&w, &World::agent(&agent), None).unwrap(), [logo.to_string(), id.to_string()]);
    assert!(listed(&w, &World::agent(&agent), Some(&other)).is_err());
    assert!(listed(&w, &World::agent(&agent), Some(&sealed_project)).is_err());
    assert_eq!(listed(&w, &me, Some(&other)).unwrap(), [theirs.to_string()]);
    let inside = w.thread(Some(&sealed_project), "Inside");
    assert_eq!(listed(&w, &World::agent(&inside), None).unwrap(), [secret.to_string()]);

    // One asset: another project's, a sealed one's and none are refused
    // alike.
    let who = World::agent(&agent);
    assert_eq!(meta(&w, &who, None, &format!("pill-wiki-asset://{logo}")).unwrap().id, logo);
    let nowhere = format!("was_{}", "0".repeat(26));
    let none = meta(&w, &who, None, &nowhere).unwrap_err().replace(&nowhere, "<x>");
    assert!(none.contains("keeps no asset"), "{none}");
    for asset in [theirs.to_string(), secret.to_string(), format!("pill-wiki-asset://{theirs}")] {
        assert_eq!(meta(&w, &who, None, &asset).unwrap_err().replace(&asset, "<x>"), none, "{asset}");
    }
    assert_eq!(meta(&w, &World::agent(&inside), None, id.as_str()).unwrap_err().replace(id.as_str(), "<x>").replace("Client A", "Brand"), none);
    // The member reads any, or, naming a project, that project's alone.
    assert_eq!(meta(&w, &me, None, secret.as_str()).unwrap().id, secret);
    assert_eq!(meta(&w, &me, Some(&brand), theirs.as_str()).unwrap_err().replace(theirs.as_str(), "<x>"), none);
    assert!(meta(&w, &me, None, &nowhere).is_err());
}

fn at_of(n: usize) -> String {
    format!("sha256:{n:064x}")
}

/// A page at a time, newest first, from where the last one stopped: never
/// one skipped or given twice, every one of a full wiki reachable; held to
/// what a file name, alt text or caption holds; and the cap counted by
/// rows, the bytes a wiki has already never refused by it.
#[test]
fn a_wikis_pictures_are_listed_a_page_at_a_time_and_found_by_their_words() {
    let mut w = World::new();
    let brand = w.project("Brand");
    let me = w.member();
    let mut made = Vec::new();
    for n in 0..120 {
        let mut add = upload(Some(&brand), &at_of(n), "image/png", &format!("shot-{n:03}.png"));
        if let Command::WikiAssetUpload(a) = &mut add {
            a.alt = (n % 10 == 0).then(|| format!("The Brand Mark, take {n}"));
        }
        made.push(kept(&w.ok(me.clone(), add)).0.to_string());
    }
    made.reverse();
    let page = |w: &World, args: WikiAssetListArgs| w.store.wiki_asset_list(&me, &WikiAssetListArgs { project: Some(brand.clone()), ..args }).unwrap();
    let ids = |v: &Value| v["assets"].as_array().unwrap().iter().map(|a| a["id"].as_str().unwrap().to_owned()).collect::<Vec<_>>();
    // 50 by default, then from where it stopped, never more than 200.
    let first = page(&w, WikiAssetListArgs::default());
    assert_eq!((ids(&first), first["total"].as_u64()), (made[..50].to_vec(), Some(120)));
    let mut seen = ids(&first);
    let mut next = first["next_before"].as_str().map(|s| WikiAssetId::parse(s).unwrap());
    while let Some(before) = next {
        let more = page(&w, WikiAssetListArgs { before: Some(before), limit: Some(30), ..Default::default() });
        seen.extend(ids(&more));
        next = more["next_before"].as_str().map(|s| WikiAssetId::parse(s).unwrap());
    }
    assert_eq!(seen, made, "every one, once, newest first");
    assert_eq!(ids(&page(&w, WikiAssetListArgs { limit: Some(1_000), ..Default::default() })).len(), 120);
    assert!(page(&w, WikiAssetListArgs { limit: Some(1_000), ..Default::default() }).get("next_before").is_none());
    let one = page(&w, WikiAssetListArgs { limit: Some(0), ..Default::default() });
    assert_eq!(ids(&one).len(), 1, "at least one");
    // By their words, any case: the twelve with alt text.
    let found = page(&w, WikiAssetListArgs { query: Some("brand MARK".into()), ..Default::default() });
    assert_eq!(found["total"], 12);
    assert_eq!(ids(&found), made.iter().enumerate().filter(|(i, _)| (119 - i) % 10 == 0).map(|(_, id)| id.clone()).collect::<Vec<_>>());
    assert_eq!(page(&w, WikiAssetListArgs { query: Some("shot-007".into()), ..Default::default() })["total"], 1);
    assert_eq!(page(&w, WikiAssetListArgs { query: Some("nothing like it".into()), ..Default::default() })["assets"], serde_json::json!([]));

    // The bytes a wiki has already, uploaded with words of their own: the
    // asset it has, pictured with those words.
    let mut again = upload(Some(&brand), &at_of(0), "image/png", "renamed.png");
    if let Command::WikiAssetUpload(a) = &mut again {
        a.alt = Some("A fresh caption".into());
    }
    match w.ok(me.clone(), again).output {
        Output::WikiAsset { id, markdown, filename, existing, .. } => {
            assert!(existing && id.to_string() == made[119] && filename == "shot-000.png");
            assert_eq!(markdown, format!("![A fresh caption](pill-wiki-asset://{id})"));
        }
        other => panic!("{other:?}"),
    }
}

/// A wiki's pictures are kept and read on demand, never synced: no
/// collection a client holds (Core least of all, sent whole before a first
/// screen) gives one, from its rows as they are or its changes from
/// revision zero, while the list and the asset itself still read them.
#[test]
fn a_wikis_pictures_are_read_on_demand_and_never_synced_in_core() {
    let mut w = World::new();
    let brand = w.project("Brand");
    let me = w.member();
    let (png, _) = kept(&w.ok(me.clone(), upload(Some(&brand), PNG_AT, "image/png", "pixel.png")));
    let (svg, _) = kept(&w.ok(me.clone(), upload(Some(&brand), SVG_AT, WIKI_ASSET_SVG, "logo.svg")));

    for collection in SyncCollection::ALL {
        let (_, rows) = w.store.rows_in(collection).unwrap();
        assert!(!rows.is_empty() || collection != SyncCollection::Core, "Core holds the project at least");
        assert!(rows.iter().all(|row| row.row_ref().kind != RowKind::WikiAsset), "{collection:?} holds no picture");
        let changes = w.store.changes_since(collection, Revision::ZERO).unwrap();
        assert!(changes.iter().all(|change| change.row_ref().kind != RowKind::WikiAsset), "{collection:?} changes carry no picture");
    }

    assert_eq!(listed(&w, &me, Some(&brand)).unwrap(), [svg.to_string(), png.to_string()]);
    assert_eq!(meta(&w, &me, Some(&brand), png.as_str()).unwrap().id, png);
}
