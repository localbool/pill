//! What a thread's harness session holds natively ([`InlineSpent`]: raw
//! bytes and PDF pages, a request carrying its history), by the frame each
//! part went with. A frame dropped with its connection is made again under
//! its own id ([`super::turn_frame_id`], [`crate::orders::frame_id`]), and a
//! node carries an id out once: counted by it, a file sent twice is held
//! once, and one a node never took is held not at all.

use std::collections::HashMap;

use pill_proto::wire::{PreviewMade, StagedAttachment};
use pill_proto::{AttachmentId, InlineSpent};

/// How a turn's frame ids begin, a steer's apart.
const TURN: &str = "turn:";

/// What one thread's session holds since it last started afresh or was
/// compacted. In memory: a hub restart starts it again at nothing.
#[derive(Debug, Default)]
pub struct SessionInline {
    /// Of frames their node took, no longer told apart.
    settled: InlineSpent,
    /// Of each frame sent since the last turn's, by its id.
    frames: HashMap<String, Counted>,
}

/// What one frame's files take.
#[derive(Debug, Default)]
struct Counted {
    bytes: u64,
    pdf_pages: u32,
    /// Of `bytes`, the most kept for each smaller copy the node may make
    /// ([`StagedAttachment::native_preview_max_bytes`]), until it says what
    /// it made.
    kept: Vec<(AttachmentId, u64)>,
    /// Its node took it: the session holds its files.
    taken: bool,
}

impl SessionInline {
    /// What the session holds beside what frame `id` itself brought, sent
    /// before or not: what that frame's files are judged against. No images
    /// yet of its message's.
    pub fn beside(&self, id: &str) -> InlineSpent {
        self.frames.iter().filter(|(frame, _)| *frame != id).fold(self.settled, |held, (_, counted)| add(held, counted))
    }

    /// Frame `id` goes with the files of `staged`, having brought what the
    /// session holds from `beside` ([`SessionInline::beside`]) to `now`: in
    /// place of whatever it took when it went before.
    pub fn sent(&mut self, id: &str, beside: InlineSpent, now: InlineSpent, staged: &[StagedAttachment]) {
        let (bytes, pdf_pages) = (now.bytes.saturating_sub(beside.bytes), now.pdf_pages.saturating_sub(beside.pdf_pages));
        if bytes == 0 && pdf_pages == 0 {
            self.frames.remove(id);
            return;
        }
        let kept = staged.iter().filter_map(|file| file.native_preview_max_bytes.map(|most| (file.id.clone(), most))).collect();
        self.frames.insert(id.to_owned(), Counted { bytes, pdf_pages, kept, taken: false });
    }

    /// Its node made these smaller copies of frame `id`'s files: each takes
    /// what it is, not the most kept for it.
    pub fn made(&mut self, id: &str, made: &[PreviewMade]) {
        let Some(counted) = self.frames.get_mut(id) else { return };
        for one in made {
            let Some(at) = counted.kept.iter().position(|(file, _)| *file == one.attachment) else { continue };
            let (_, most) = counted.kept.remove(at);
            counted.bytes = counted.bytes.saturating_sub(most.saturating_sub(one.size));
        }
    }

    /// Its node answered frame `id`: done, its files are the session's;
    /// not done, they never came into it.
    pub fn answered(&mut self, id: &str, done: bool) {
        if !done {
            self.frames.remove(id);
        } else if let Some(counted) = self.frames.get_mut(id) {
            counted.taken = true;
        }
    }

    /// A turn began on the thread's node: it took the turn's frame, whether
    /// or not its answer ever comes.
    pub fn begun(&mut self) {
        self.frames.iter_mut().filter(|(id, _)| id.starts_with(TURN)).for_each(|(_, counted)| counted.taken = true);
    }

    /// The turn of frame `id` is made. Of the frames before it, those taken
    /// need no telling apart any more; a turn's no node took never will be
    /// (its message goes in another), nor a steer's unless it still waits
    /// for its answer (`waits`).
    pub fn next_turn(&mut self, id: &str, waits: impl Fn(&str) -> bool) {
        let settled = &mut self.settled;
        self.frames.retain(|frame, counted| {
            if frame == id {
                return true;
            }
            if counted.taken {
                *settled = add(*settled, counted);
                return false;
            }
            !frame.starts_with(TURN) && waits(frame)
        });
    }

    /// The session was compacted: it holds nothing it was sent before, and
    /// what is still on its way comes after.
    pub fn compacted(&mut self) {
        self.settled = InlineSpent::default();
        self.frames.retain(|_, counted| !counted.taken);
    }
}

fn add(held: InlineSpent, counted: &Counted) -> InlineSpent {
    InlineSpent { bytes: held.bytes.saturating_add(counted.bytes), pdf_pages: held.pdf_pages.saturating_add(counted.pdf_pages), ..held }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::IdGen;

    fn spent(bytes: u64, pdf_pages: u32) -> InlineSpent {
        InlineSpent { images: 0, bytes, pdf_pages }
    }

    /// Frame `id` sent with files that take this much.
    fn send(held: &mut SessionInline, id: &str, bytes: u64, pdf_pages: u32, staged: &[StagedAttachment]) {
        let beside = held.beside(id);
        held.sent(id, beside, spent(beside.bytes + bytes, beside.pdf_pages + pdf_pages), staged);
    }

    fn may_make(id: &AttachmentId, most: u64) -> StagedAttachment {
        serde_json::from_value(serde_json::json!({ "id": id, "name": "PTT.ogg", "mime": "audio/ogg", "sha256": "ab", "size": 4, "hub_path": "/u/PTT.ogg", "native_preview_max_bytes": most })).unwrap()
    }

    #[test]
    fn a_frame_sent_again_is_counted_once_and_one_refused_not_at_all() {
        let mut held = SessionInline::default();
        send(&mut held, "turn:t:1:m", 12, 60, &[]);
        assert_eq!(held.beside("turn:t:1:m"), spent(0, 0), "made again, judged as the first time");
        send(&mut held, "turn:t:1:m", 12, 60, &[]);
        assert_eq!(held.beside("steer:s"), spent(12, 60));
        held.answered("turn:t:1:m", true);
        // Even taken already (its answer lost with the line): held once.
        send(&mut held, "turn:t:1:m", 12, 60, &[]);
        held.answered("turn:t:1:m", true);
        send(&mut held, "steer:s", 5, 10, &[]);
        assert_eq!(held.beside("next"), spent(17, 70));
        held.answered("steer:s", false);
        assert_eq!(held.beside("next"), spent(12, 60));
        // Made again with nothing native (an older node): nothing held.
        send(&mut held, "steer:u", 5, 10, &[]);
        send(&mut held, "steer:u", 0, 0, &[]);
        assert_eq!(held.beside("next"), spent(12, 60));
    }

    #[test]
    fn the_next_turn_keeps_what_was_taken_and_what_may_yet_be() {
        let mut held = SessionInline::default();
        // Begun, its answer never heard; and one no node ever began.
        send(&mut held, "turn:t:1:a", 1, 0, &[]);
        held.begun();
        send(&mut held, "steer:gone", 10, 0, &[]);
        send(&mut held, "steer:waits", 100, 0, &[]);
        held.next_turn("turn:t:2:b", |id| id == "steer:waits");
        send(&mut held, "turn:t:2:b", 1_000, 0, &[]);
        assert_eq!(held.beside("next"), spent(1_101, 0));
        held.next_turn("turn:t:3:c", |_| false);
        assert_eq!(held.beside("next"), spent(1, 0), "never begun, never taken");
    }

    #[test]
    fn compacted_it_holds_only_what_is_still_on_its_way() {
        let mut held = SessionInline::default();
        send(&mut held, "turn:t:1:a", 1, 1, &[]);
        held.answered("turn:t:1:a", true);
        held.next_turn("turn:t:2:b", |_| false);
        send(&mut held, "turn:t:2:b", 10, 10, &[]);
        held.answered("turn:t:2:b", true);
        send(&mut held, "steer:s", 100, 100, &[]);
        held.compacted();
        assert_eq!(held.beside("next"), spent(100, 100));
    }

    /// The most kept for each copy a node may make goes back to what it
    /// made: nothing where it made none; never more than was kept; each
    /// once; and only for a frame and a file it was kept for.
    #[test]
    fn what_was_kept_for_a_copy_settles_to_what_was_made() {
        let mut ids = IdGen::new();
        let (a, b, other): (AttachmentId, AttachmentId, AttachmentId) = (ids.id(1), ids.id(2), ids.id(3));
        let files = [may_make(&a, 9), may_make(&b, 9)];
        let mut held = SessionInline::default();
        send(&mut held, "turn:t:1:m", 20, 3, &files);
        let made = |attachment: &AttachmentId, size: u64| PreviewMade { attachment: attachment.clone(), size };
        held.made("turn:t:9:m", &[made(&a, 0)]);
        held.made("turn:t:1:m", &[made(&other, 0)]);
        assert_eq!(held.beside("next"), spent(20, 3));
        held.made("turn:t:1:m", &[made(&a, 4), made(&b, 0)]);
        assert_eq!(held.beside("next"), spent(6, 3), "2 of its own files, and the 4 made");
        held.made("turn:t:1:m", &[made(&a, 0), made(&b, 0)]);
        assert_eq!(held.beside("next"), spent(6, 3), "said again: nothing more");
        // More than was kept is never counted past it.
        send(&mut held, "steer:s", 9, 0, &files[..1]);
        held.made("steer:s", &[made(&a, 50)]);
        assert_eq!(held.beside("next"), spent(15, 3));
    }
}
