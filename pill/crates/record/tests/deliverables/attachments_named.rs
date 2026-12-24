//! What the record names of a set of kept files, for the hub's sweep of
//! the files an ask stopped showing: any row naming one, by its id
//! anywhere in it, as of one revision; then only the rows written after
//! that revision.
//!
//! Run with `cargo test -p pill-record --test deliverables attachments_named::`.

use crate::common;

use common::*;
use pill_proto::*;

#[test]
fn the_record_names_kept_files_as_of_a_revision_then_only_what_came_after() {
    let mut w = World::new();
    let (a, b, c): (AttachmentId, AttachmentId, AttachmentId) =
        ("att_01ARZ3NDEKTSV4RRFFQ69G5FA1".parse().unwrap(), "att_01ARZ3NDEKTSV4RRFFQ69G5FA2".parse().unwrap(), "att_01ARZ3NDEKTSV4RRFFQ69G5FA3".parse().unwrap());
    let among = [a.clone(), b.clone(), c.clone()];
    w.project(&format!("Brand {a}"));
    let first = w.store.attachments_named(&among).unwrap();
    assert_eq!(first.named, std::slice::from_ref(&a));
    assert!(first.rev > Revision::ZERO);
    assert!(first.content_files.is_empty());
    assert!(w.store.attachments_named_since(&among, &first).unwrap().named.is_empty(), "nothing written since");

    // Written after: only that is read.
    w.project(&format!("Studio {b}"));
    let since = w.store.attachments_named_since(&among, &first).unwrap();
    assert_eq!(since.named, std::slice::from_ref(&b), "only what came after");
    assert!(since.rev > first.rev);
    let whole = w.store.attachments_named(&among).unwrap();
    assert_eq!(whole.named.len(), 2);
    assert!(whole.named.contains(&a) && whole.named.contains(&b) && !whole.named.contains(&c));
    assert!(w.store.attachments_named(&[]).unwrap().named.is_empty());
}

#[test]
fn a_text_names_kept_files_by_their_ids_each_once() {
    let (a, b): (AttachmentId, AttachmentId) = ("att_01ARZ3NDEKTSV4RRFFQ69G5FA1".parse().unwrap(), "att_01ARZ3NDEKTSV4RRFFQ69G5FA2".parse().unwrap());
    let mut named = Vec::new();
    pill_record::attachments_named_in(&format!("pill-att://{a} and {a} and att_short and {b}"), std::slice::from_ref(&a), &mut named);
    assert_eq!(named, std::slice::from_ref(&a), "only those asked of, each once");
    pill_record::attachments_named_in(&format!("{b}"), &[a.clone(), b.clone()], &mut named);
    assert_eq!(named, [a, b]);
}
