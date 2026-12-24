//! The bounded ring of a child's last events.
//!
//! Events are numbered from 1 and kept in order. When the bytes held pass
//! the ring's size the oldest go first, but the newest event always stays
//! (so the exit is never dropped). A reader asks for what came after the
//! last seq it has; when the ring has already dropped some of those, it is
//! told so with the exact range lost, never silently.

use std::collections::VecDeque;

use crate::proto::{b64, Event, EventKind};

/// What each event costs beside its bytes, so a child writing one byte at a
/// time cannot grow the ring without bound.
const EVENT_OVERHEAD: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Stored {
    pub seq: u64,
    pub kind: EventKind,
    pub data: Vec<u8>,
    pub at_ms: u64,
    pub code: Option<i32>,
    pub signal: Option<i32>,
}

impl Stored {
    pub fn event(&self) -> Event {
        Event { seq: self.seq, kind: self.kind, data_b64: b64(&self.data), at_ms: self.at_ms, code: self.code, signal: self.signal }
    }

    fn cost(&self) -> usize {
        self.data.len() + EVENT_OVERHEAD
    }
}

#[derive(Debug)]
pub struct Ring {
    cap: usize,
    events: VecDeque<Stored>,
    bytes: usize,
    next_seq: u64,
}

impl Ring {
    pub fn new(cap: usize) -> Ring {
        Ring { cap: cap.max(1), events: VecDeque::new(), bytes: 0, next_seq: 1 }
    }

    /// Adds an event and returns its seq.
    pub fn push(&mut self, kind: EventKind, data: Vec<u8>, at_ms: u64, code: Option<i32>, signal: Option<i32>) -> u64 {
        let seq = self.next_seq;
        self.next_seq += 1;
        let stored = Stored { seq, kind, data, at_ms, code, signal };
        self.bytes += stored.cost();
        self.events.push_back(stored);
        while self.bytes > self.cap && self.events.len() > 1 {
            if let Some(old) = self.events.pop_front() {
                self.bytes -= old.cost();
            }
        }
        seq
    }

    /// The newest seq, 0 before the first.
    pub fn last_seq(&self) -> u64 {
        self.next_seq - 1
    }

    /// The oldest seq held, or `last_seq + 1` when none is.
    pub fn oldest_seq(&self) -> u64 {
        self.events.front().map_or(self.next_seq, |e| e.seq)
    }

    pub fn bytes(&self) -> usize {
        self.bytes
    }

    /// What came after `from` (at most `max` events), and the range the
    /// ring lost between `from` and what it still holds.
    pub fn after(&self, from: u64, max: usize) -> (Option<(u64, u64)>, Vec<Stored>) {
        let oldest = self.oldest_seq();
        let (gap, start) = if from + 1 < oldest { (Some((from + 1, oldest - 1)), oldest) } else { (None, from + 1) };
        let skip = (start - oldest) as usize;
        let events = self.events.iter().skip(skip).take(max).cloned().collect();
        (gap, events)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reader_gets_what_came_after_its_seq() {
        let mut ring = Ring::new(1 << 20);
        for i in 0..5u8 {
            ring.push(EventKind::Out, vec![i], 0, None, None);
        }
        assert_eq!((ring.oldest_seq(), ring.last_seq()), (1, 5));
        let (gap, events) = ring.after(2, 100);
        assert_eq!(gap, None);
        assert_eq!(events.iter().map(|e| e.seq).collect::<Vec<_>>(), [3, 4, 5]);
        assert!(ring.after(5, 100).1.is_empty());
        assert!(ring.after(9, 100).1.is_empty());
        assert_eq!(ring.after(0, 2).1.iter().map(|e| e.seq).collect::<Vec<_>>(), [1, 2]);
    }

    #[test]
    fn the_ring_drops_the_oldest_and_says_so() {
        let mut ring = Ring::new(3 * (10 + EVENT_OVERHEAD));
        for _ in 0..10 {
            ring.push(EventKind::Out, vec![b'x'; 10], 0, None, None);
        }
        assert_eq!((ring.oldest_seq(), ring.last_seq()), (8, 10));
        assert!(ring.bytes() <= 3 * (10 + EVENT_OVERHEAD));
        let (gap, events) = ring.after(0, 100);
        assert_eq!(gap, Some((1, 7)));
        assert_eq!(events.iter().map(|e| e.seq).collect::<Vec<_>>(), [8, 9, 10]);
        let (gap, events) = ring.after(8, 100);
        assert_eq!(gap, None);
        assert_eq!(events.len(), 2);
    }

    #[test]
    fn the_newest_event_always_stays() {
        let mut ring = Ring::new(16);
        ring.push(EventKind::Out, vec![0; 1000], 0, None, None);
        ring.push(EventKind::Exit, Vec::new(), 0, Some(3), None);
        assert_eq!((ring.oldest_seq(), ring.last_seq()), (2, 2));
        let (gap, events) = ring.after(0, 10);
        assert_eq!(gap, Some((1, 1)));
        assert_eq!(events[0].kind, EventKind::Exit);
    }
}
