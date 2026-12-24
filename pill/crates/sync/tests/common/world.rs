//! A workspace of a given size, filled by the record's own commands, and
//! transcripts of a given length. The measurements and the stand-in hub
//! build the same one.

use pill_proto::command::*;
use pill_proto::*;

use super::*;

pub const WORDS: &[&str] = &[
    "north", "river", "plan", "ledger", "window", "signal", "harbour", "paper", "garden", "bridge", "morning",
    "letter", "stone", "market", "field", "lantern", "answer", "season", "measure", "corner", "outline", "review",
    "draft", "notice", "summary", "account", "harvest", "journey", "second", "quiet", "early", "open",
];

/// A few plain words, the same for the same seed.
pub fn words(seed: u64, count: usize) -> String {
    let mut x = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1;
    let mut out = String::new();
    for n in 0..count {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        if n > 0 {
            out.push(' ');
        }
        out.push_str(WORDS[(x >> 33) as usize % WORDS.len()]);
    }
    out
}

pub struct World {
    pub record: Record,
    pub projects: Vec<ProjectId>,
    pub outcomes: Vec<OutcomeId>,
    pub threads: Vec<ThreadId>,
    pub items: Vec<ItemId>,
    pub asks: Vec<AskId>,
}

/// Many commands, five hundred to a commit.
pub fn bulk(record: &Record, commands: Vec<Command>) -> Vec<Applied> {
    let mut out = Vec::with_capacity(commands.len());
    let mut commands = commands.into_iter().peekable();
    while commands.peek().is_some() {
        let chunk: Vec<Command> = commands.by_ref().take(500).collect();
        for result in record.send_all(record.owner(), chunk) {
            out.push(result.expect("the command applies"));
        }
    }
    out
}

/// A workspace with twenty projects, each with its Hive, filled by
/// the record's own commands.
pub fn world(threads: usize, items: usize, outcomes: usize, asks: usize) -> World {
    world_of(threads, items, outcomes, asks, false)
}

/// The same, with titles from a few plain words, or `patternless`: titles
/// of the same length that deflate to nearly their own size, which is as
/// badly as the text of a row can pack.
pub fn world_of(threads: usize, items: usize, outcomes: usize, asks: usize, patternless: bool) -> World {
    let words = move |seed: u64, count: usize| match patternless {
        true => noise(seed, count * 6),
        false => words(seed, count),
    };
    let record = Record::in_memory();
    let projects: Vec<ProjectId> = (0..20).map(|n| record.project(&format!("Project {n}"))).collect();
    let outcomes: Vec<OutcomeId> = bulk(
        &record,
        (0..outcomes)
            .map(|n| {
                Command::OutcomeCreate(OutcomeCreate {
                    id: None,
                    project: projects[n % projects.len()].clone(),
                    parent: None,
                    title: words(n as u64, 6),
                    rank: None,
                })
            })
            .collect(),
    )
    .iter()
    .map(made)
    .collect();
    let mut all: Vec<ThreadId> =
        projects.iter().enumerate().map(|(n, project)| record.hive(project, &words(900_000 + n as u64, 4))).collect();
    let more = bulk(
        &record,
        (all.len()..threads)
            .map(|n| Command::ThreadCreate(new_thread(Some(&projects[n % projects.len()]), &words(n as u64, 5))))
            .collect(),
    );
    all.extend(more.iter().map(made::<ThreadId>));
    let items: Vec<ItemId> = bulk(
        &record,
        (0..items)
            .map(|n| Command::ItemFile(item_under(&outcomes[n % outcomes.len()], &words(500_000 + n as u64, 7))))
            .collect(),
    )
    .iter()
    .map(|applied| match &applied.output {
        Output::Filed { item, .. } => item.clone(),
        other => panic!("filing gave {other:?}"),
    })
    .collect();
    // The latest asks are those of the first threads.
    let asks: Vec<AskId> = (0..asks).rev().map(|n| record.ask(&all[n], None, &words(700_000 + n as u64, 6))).collect();
    // The owner has looked at two hundred threads.
    for thread in all.iter().skip(1_000).take(200) {
        record.seen(&record.owner, thread);
    }
    World { record, projects, outcomes, threads: all, items, asks }
}

/// A transcript: turns of a start, eight blocks of text in twenty-five
/// pieces each, and an end.
pub fn transcript(store: &Store, thread: &ThreadId, pieces: u64) {
    let mut block = 1;
    while store.last(thread) < pieces {
        store.mark(thread, block, false);
        block += 1;
        for _ in 0..8 {
            for n in 0..25 {
                let seq = store.last(thread);
                store.say(thread, block, n < 24, &format!("{} ", words(seq, 6)));
            }
            block += 1;
        }
        store.mark(thread, block, true);
        block += 1;
    }
}

