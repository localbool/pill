//! A system message's summary: what a thread's list shows of a message the
//! hub or the record wrote while it is collapsed.
//!
//! Read from the message's words alone, by the templates the hub and the
//! record write them from. A summary is one of the fixed phrases here, so it
//! never carries an id, a title or anything else the words held.

/// The summary of a message the hub or the record wrote, by its words:
/// `"Ask was answered"`, `"Thread was resumed after restart"`, ... A
/// message with no template this knows is a `"System message"`.
///
/// The table is the client's (`client/app/src/thread/systemMessage.ts`),
/// one for one: the same words read the same, here or there.
pub fn system_summary(text: &str) -> String {
    let text = text.trim_start();
    if let Some(rest) = text.strip_prefix(WHAT_HAPPENED) {
        return what_happened(rest);
    }
    if text.starts_with(FAILED) {
        return failed_turn(text).to_owned();
    }
    let first = text.lines().next().unwrap_or_default();
    let said = PREFIXES.iter().find(|(prefix, _)| text.starts_with(prefix)).map(|(_, said)| *said);
    let said = said.or_else(|| first.contains(BOARD_WAKE).then_some("Board wake received"));
    said.unwrap_or(UNKNOWN).to_owned()
}

/// How the record starts what it tells a thread (`queue_told`), each thing
/// on a line of its own starting `- `.
const WHAT_HAPPENED: &str = "What happened:";

/// What follows a member's or an agent's handle in a board wake.
const BOARD_WAKE: &str = " asked for you on the board: #";

/// The failed-turn template's start: the causes it was shipped with are
/// told apart by the clause after it ([`failed_turn`]).
const FAILED: &str = "Your last turn failed before it finished:";

/// The summary of a message no template here knows: one that is not the
/// hub's own words.
const UNKNOWN: &str = "System message";

/// The summary of a thing under "What happened:" no template here knows.
const UNKNOWN_THING: &str = "System update";

/// How deep lines told on from archived check-ins are read through before
/// one is only a "System update": words that repeat the start can never
/// recurse without end.
const CARRIED_DEPTH: usize = 4;

/// Messages of the hub's and the record's own, by how they start. The
/// failed-turn template is read on its own ([`failed_turn`]).
const PREFIXES: &[(&str, &str)] = &[
    // The recovery prompt a thread is picked up with after a crash or a
    // restart (HC-R2); the carry-on before it still reads in old lists.
    ("Continue where you left off.", "Thread was resumed after restart"),
    ("Your last turn was cut short:", "Thread was resumed after restart"),
    ("Your last turn stopped at a usage or rate limit", "Thread was resumed after rate limit"),
    ("Nothing new has been seen from this turn for a while.", "Quiet check-in sent"),
    ("Hourly check-in: your thread registration is over an hour old", "Hourly check-in"),
    ("Reminder: this project thread is not registered yet.", "Thread registration reminder"),
    ("Your board watch ", "Board watch matched"),
    ("Your scheduled follow-up in #", "Scheduled follow-up"),
    ("Your scheduled wake ", "Scheduled follow-up"),
    ("Your wake ", "Scheduled wake fired"),
    ("The hub started you as ", "Task dispatched"),
    // A new project's setup discussion opens on this (`project.create`).
    ("Project setup started for ", "Project setup started"),
    ("Dispatched by ", "Task dispatched"),
    ("Dispatched via ", "Task dispatched"),
    ("Targeted wiki refresh of ", "Wiki review started"),
    ("Hive Review of ", "Wiki review started"),
    ("Your change to the pinned wiki page ", "Wiki change was not applied"),
    ("Your request about the wiki page ", "Wiki change was not applied"),
    ("Your move of the wiki pages ", "Wiki move was not applied"),
    ("Your change to the role ", "Role change was not applied"),
    ("Your change to a role ", "Role change was not applied"),
    ("Your change to the programs of the routine ", "Routine change was not applied"),
    ("Your change to a routine ", "Routine change was not applied"),
    // The hub's session rotation nudge (`session_rotation::NUDGE_MARK`).
    ("[pill.dev session rotation]", "Session rotation nudge"),
];

/// Why a failed turn was taken up again: by the exact clause each shipped
/// wording says after the template's start, then, for a wording this does
/// not know, only a sign-in said to be refreshed reads as one. Anything
/// else is an error.
fn failed_turn(text: &str) -> &'static str {
    let why = text[FAILED.len()..].trim_start();
    if why.starts_with("its harness was refused a sign-in") {
        return "Thread was resumed after sign-in refresh";
    }
    if why.starts_with("its model's provider hit a passing error") {
        return "Thread was resumed after provider error";
    }
    if says_sign_in_refreshed(why) {
        return "Thread was resumed after sign-in refresh";
    }
    "Thread was resumed after error"
}

/// Whether the words say a sign-in was refreshed, in any case: the
/// client's `/\bsign-in (?:was )?refreshed\b|\bsign-in refresh\b/i`.
fn says_sign_in_refreshed(why: &str) -> bool {
    let why = why.to_ascii_lowercase();
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let ends_word = |rest: &str| rest.chars().next().is_none_or(|c| !word(c));
    why.match_indices("sign-in ").any(|(at, head)| {
        if why[..at].chars().next_back().is_some_and(word) {
            return false;
        }
        let rest = &why[at + head.len()..];
        ["refreshed", "was refreshed", "refresh"].iter().any(|said| rest.strip_prefix(*said).is_some_and(ends_word))
    })
}

/// The summary of what the record told a thread under "What happened:": the
/// first thing, and how many more there are.
fn what_happened(rest: &str) -> String {
    // Each thing starts a line with `- `; the lines of one thing after its
    // first are indented, its own list (an ask's answers) among them.
    let things: Vec<&str> = rest.lines().filter_map(|line| line.strip_prefix("- ")).collect();
    let Some(first) = things.first() else { return UNKNOWN_THING.into() };
    let said = happened(first, 0);
    match things.len() - 1 {
        0 => said.to_owned(),
        more => format!("{said} and {more} more"),
    }
}

/// One thing the record told a thread, by the first line it said it in.
fn happened(line: &str, depth: usize) -> &'static str {
    let line = line.trim();
    if line.starts_with("Your ask \u{201c}") && line.contains("\u{201d} is answered by a rule") {
        return "Ask was answered by rule";
    }
    if line.starts_with("Hive answered ") {
        return "Ask was answered by Hive";
    }
    // A `computer_use` part its machine's report answered.
    if line.starts_with("The member answered ") || line.starts_with("The machine answered ") {
        return "Ask was answered";
    }
    if line.starts_with("The member took back ") {
        return "Ask answer was taken back";
    }
    if line.starts_with("A new answer changed your ask ") {
        return "Ask answer was updated";
    }
    if line.starts_with("Your ask \u{201c}") && line.contains(" was withdrawn:") {
        return "Ask was withdrawn";
    }
    if line.starts_with("The ask \u{201c}") && line.contains(" raised to you ") {
        return "Ask updated";
    }
    if line.starts_with("Your change (") && line.contains(" was not made:") {
        return "Approved change failed";
    }
    // What a check-in archived before it took it was told, told on to a
    // later one: by what it was told, a bounded number of times deep.
    if depth < CARRIED_DEPTH {
        if let Some(rest) = line.strip_prefix(CARRIED_FROM) {
            if let Some(at) = rest.find(CARRIED_SAID) {
                return happened(&rest[at + CARRIED_SAID.len()..], depth + 1);
            }
        }
    }
    if line.starts_with("An answer came for an earlier check-in") {
        return "Ask was answered";
    }
    if line.starts_with("An answer was taken back for an earlier check-in") {
        return "Ask answer was taken back";
    }
    if line.starts_with("Your helper ") && line.contains(" ended while you waited") {
        return "Helper finished";
    }
    if line.starts_with("The job") && line.contains("did not start") {
        return "Approved job failed to start";
    }
    if line.starts_with("The job") && line.contains(" started as `") {
        return "Approved job started";
    }
    if line.starts_with("A message in \"") && line.contains(" was edited") {
        return "Thread message was edited";
    }
    if let Some((_, said)) = HAPPENED.iter().find(|(prefix, _)| line.starts_with(prefix)) {
        return said;
    }
    // A routine's failures are named by the routine: last, so a task's
    // title that reads the same is never taken for one.
    if line.contains(" failed ") && line.ends_with(" runs in a row") {
        return "Routine failed repeatedly";
    }
    UNKNOWN_THING
}

/// How a line told on from a check-in archived before it took it starts,
/// then the check-in's id, then [`CARRIED_SAID`], then what it was told.
const CARRIED_FROM: &str = "Told to an earlier check-in (";

/// What follows the archived check-in's id in a line told on from it.
const CARRIED_SAID: &str = ") that stopped before it took it: ";

/// The things the record tells a thread that are known by how they start.
const HAPPENED: &[(&str, &str)] = &[
    ("Check-in:", "Hive check-in"),
    ("Dispatch: ", "Hive dispatch"),
    ("React: ", "Hive check-in"),
    ("Micro check-in: ", "Hive micro check-in"),
    ("Micro check-in digest, ", "Hive micro check-in"),
    ("Work came while a check-in ran", "Pending check-in work"),
    ("The hub could not start ", "Task could not be dispatched"),
    ("Stuck: ", "Task marked stuck"),
    ("Woken: ", "Task was woken"),
    ("A lease lapsed: ", "Task lease lapsed"),
    ("Closed: ", "Task closed"),
    ("Sent back: ", "Task sent back"),
    ("A wait resolved: ", "Wait resolved"),
    ("A report joined: ", "Report joined task"),
    ("Ready, and nobody has it: ", "Task ready to claim"),
    ("More room in `", "Role capacity opened"),
    ("A question from ", "Question from thread"),
    ("A message on ", "Message received on channel"),
    ("Nudge: ", "Claim idle nudge"),
    ("A stalled claim was taken back: ", "Stalled claim reclaimed"),
    ("Handed on, for Hive to place: ", "Task handed to Hive"),
    ("An ask is waiting, raised by ", "Ask waiting for review"),
    ("A notice was posted by ", "Notice posted"),
    ("A new sender is waiting", "New sender waiting"),
];

#[cfg(test)]
mod tests {
    use super::system_summary;

    fn told(line: &str) -> String {
        system_summary(&format!("What happened:\n- {line}"))
    }

    #[test]
    fn what_the_record_told_a_thread_is_summed_up_by_its_first_thing() {
        let cases = [
            ("Your ask \u{201c}Ship it?\u{201d} is answered by a rule the member added: \u{201c}Always ship\u{201d}. Go on as it says; raise a new ask if you still need something.", "Ask was answered by rule"),
            ("The member answered your ask \u{201c}Ship it?\u{201d}:\n  - Yes\n  If you still need something from them, raise a new ask.", "Ask was answered"),
            ("The member answered more of your ask \u{201c}Ship it?\u{201d}:\n  - Yes", "Ask was answered"),
            ("The machine answered your ask \u{201c}Turn on computer use\u{201d}:\n  - Computer use: Use Safari: ready", "Ask was answered"),
            ("Hive answered your ask \u{201c}Ship it?\u{201d}:\n  - Yes", "Ask was answered by Hive"),
            ("The member took back an answer to your ask \u{201c}Ship it?\u{201d}, which is open again:\n  - Yes\n  Do not act on it; wait for their new answer.", "Ask answer was taken back"),
            ("The member took back answers to your ask \u{201c}Ship it?\u{201d}, which is open again:\n  - Yes\n  - No", "Ask answer was taken back"),
            ("The job you asked the member for (`cargo test`) started as `job_01ARZ3NDEKTSV4RRFFQ69G5FAV`: you are woken once when it ends; `job_output` with that id reads what it prints. Do not sleep or poll for it.", "Approved job started"),
            ("The job `job_01ARZ3NDEKTSV4RRFFQ69G5FAV` you asked the member for (`cargo test`) did not start: the member's yes came too late. Do not wait on its output; call `job_start` again once you have fixed what stopped it.", "Approved job failed to start"),
            ("The job you asked the member for (`cargo test`) did not start: the member's yes came too late. The id you were told for it is another job's: do not read it.", "Approved job failed to start"),
            ("Check-in: place ready, unclaimed items in roles with free room (`at_once`); look over running work. If nothing needs you, end the turn.", "Hive check-in"),
            ("Stuck: Wire the gateway", "Task marked stuck"),
            ("Woken: Wire the gateway", "Task was woken"),
            ("A lease lapsed: Wire the gateway", "Task lease lapsed"),
            ("Closed: Wire the gateway", "Task closed"),
            ("Sent back: Wire the gateway", "Task sent back"),
            ("A wait resolved: Wire the gateway", "Wait resolved"),
            ("A report joined: Wire the gateway", "Report joined task"),
            ("Ready, and nobody has it: Wire the gateway (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`)", "Task ready to claim"),
            ("More room in `workhorse` (2 of 3): 4 ready, unclaimed items held for it", "Role capacity opened"),
            ("A question from Fix the build", "Question from thread"),
            ("A message in \"Fix the build\" was edited and it runs again from there as version 2. Its tasks and outcomes are as they were: keep or close them.", "Thread message was edited"),
            ("A message on Telegram", "Message received on channel"),
            ("Nightly backup failed 3 runs in a row", "Routine failed repeatedly"),
            ("Stuck: Backup failed 3 runs in a row", "Task marked stuck"),
            ("A new answer changed your ask \u{201c}Ship it?\u{201d}: these answers no longer hold, so do not act on them:\n  - Yes", "Ask answer was updated"),
            ("A new answer changed your ask \u{201c}Ship it?\u{201d}.", "Ask answer was updated"),
            ("An answer came for an earlier check-in (thr_01ARZ3NDEKTSV4RRFFQ69G5FAV): The member answered your ask \u{201c}Ship it?\u{201d}:", "Ask was answered"),
            ("An answer was taken back for an earlier check-in (thr_01ARZ3NDEKTSV4RRFFQ69G5FAV): The member took back an answer", "Ask answer was taken back"),
            ("Told to an earlier check-in (thr_01ARZ3NDEKTSV4RRFFQ69G5FAV) that stopped before it took it: Closed: Wire the gateway", "Task closed"),
            ("Told to an earlier check-in (thr_01ARZ3NDEKTSV4RRFFQ69G5FAV) that stopped before it took it: Told to an earlier check-in (thr_01ARZ3NDEKTSV4RRFFQ69G5FAW) that stopped before it took it: Stuck: x", "Task marked stuck"),
            ("Told to an earlier check-in (thr_01ARZ3NDEKTSV4RRFFQ69G5FAV) that stopped before it took it: Something new", "System update"),
            ("Your helper \u{201c}Fix it\u{201d} (thr_01ARZ3NDEKTSV4RRFFQ69G5FAV) ended while you waited for \u{201c}GPU\u{201d}. Its answer is in its thread: go on with it.", "Helper finished"),
            ("Something new the record says", "System update"),
        ];
        for (line, said) in cases {
            assert_eq!(told(line), said, "{line}");
        }
    }

    #[test]
    fn more_than_one_thing_says_how_many_more() {
        let text = "What happened:\n- Stuck: One\n- Closed: Two\n- Hive answered your ask \u{201c}x\u{201d}:\n  - Yes\n  - No\n- Woken: Three";
        assert_eq!(system_summary(text), "Task marked stuck and 3 more");
        assert_eq!(system_summary("What happened:\n- Closed: One\n- Closed: Two"), "Task closed and 1 more");
        // An answer's own list is not counted as things.
        assert_eq!(system_summary("What happened:\n- The member answered your ask \u{201c}x\u{201d}:\n  - Yes\n  - No"), "Ask was answered");
        assert_eq!(system_summary("What happened:\n"), "System update");
    }

    #[test]
    fn the_hubs_own_messages_are_summed_up_by_how_they_start() {
        let cases = [
            ("Your last turn was cut short: the harness or the machine it ran on went down. Carry on from where it stopped.", "Thread was resumed after restart"),
            ("Continue where you left off. If you were editing local files or drafts, check what is already saved before continuing. If you were in the middle of an outside or irreversible action, double-check whether it already completed before repeating it.", "Thread was resumed after restart"),
            ("Your last turn failed before it finished: its harness was refused a sign-in, and it now runs on a fresh process.", "Thread was resumed after sign-in refresh"),
            ("Your last turn failed before it finished: its model's provider hit a passing error, and it now runs on a fresh process.", "Thread was resumed after provider error"),
            ("Your last turn failed before it finished: something new went wrong.", "Thread was resumed after error"),
            ("Your last turn stopped at a usage or rate limit before it finished, and capacity is back.", "Thread was resumed after rate limit"),
            ("Nothing new has been seen from this turn for a while. Say where things stand, or carry on.", "Quiet check-in sent"),
            ("Hourly check-in: your thread registration is over an hour old (`Fix` \u{2014} `Fixing`). Call `thread_register`.", "Hourly check-in"),
            ("Reminder: this project thread is not registered yet. Call `thread_register` with a title.", "Thread registration reminder"),
            ("Your board watch bwt_01ARZ3NDEKTSV4RRFFQ69G5FAV on #ops matched (reply on #ops by hive). Read what matched since: `pill board read`", "Board watch matched"),
            ("Your scheduled follow-up in #waves/active fired (#769): check the build", "Scheduled follow-up"),
            ("Your scheduled wake bsc_01ARZ3NDEKTSV4RRFFQ69G5FAV fired: check the build", "Scheduled follow-up"),
            ("hive asked for you on the board: #769 in #waves/active. Read it: `pill board read 769`", "Board wake received"),
            ("Targeted wiki refresh of the pill wiki. This is not a full Hive Review.", "Wiki review started"),
            ("Hive Review of the pill wiki. Go through the project's wiki.", "Wiki review started"),
            ("Your change to the pinned wiki page \"Rules\" was not made: the page changed after you proposed it.", "Wiki change was not applied"),
            ("Something the hub never said before", "System message"),
            ("", "System message"),
        ];
        for (text, said) in cases {
            assert_eq!(system_summary(text), said, "{text}");
        }
    }

    /// The client's table (`systemMessage.ts`), case for case: the same
    /// words read the same here as in its `system-messages.test.mjs`.
    #[test]
    fn the_table_is_the_clients_one_for_one() {
        let told_cases = [
            ("Dispatch: claim or hand the ready, unclaimed items to roles with free room (`at_once`) now; a gated item gets its ask raised. Then end the turn.", "Hive dispatch"),
            ("React: re-place, advance or settle the work named here if it needs you (a playbook's next step, a sent-back, stuck or lapsed item, an agent's question); claim or hand ready, unclaimed items to roles with free room (`at_once`). If nothing needs you, end the turn.", "Hive check-in"),
            ("Micro check-in: act only on what the digest above names (place, unblock, reclaim, answer or route it) within the rules, in one batch where you can; leave everything else to the periodic check-in. Then end the turn.", "Hive micro check-in"),
            ("Micro check-in digest, counted by the hub for one event (decide from it; the periodic check-in covers the rest):", "Hive micro check-in"),
            ("Micro check-in digest weekly failed 3 runs in a row", "Routine failed repeatedly"),
            ("Work came while a check-in ran or just after one", "Pending check-in work"),
            ("The hub could not start Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`): no role has room", "Task could not be dispatched"),
            ("Nudge: you hold `itm_01ARZ3NDEKTSV4RRFFQ69G5FAV` (Ship) and have done nothing on it for 5 hours. Carry on and renew the claim (`item_renew`), say why it is stuck (`item_stuck`), or let it go (`item_release`).", "Claim idle nudge"),
            ("A stalled claim was taken back: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`): idle past the limit", "Stalled claim reclaimed"),
            ("Handed on, for Hive to place: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`): no role fits", "Task handed to Hive"),
            ("An ask is waiting, raised by Fix the build: \u{201c}Ship it?\u{201d} (ask ask_01ARZ3NDEKTSV4RRFFQ69G5FAV).", "Ask waiting for review"),
            ("A notice was posted by Hive (notice 4): \u{201c}Deploy at noon\u{201d}\n  It was not sent to any channel. Share it with the owner yourself with `channel_send` if they should hear of it, or clear it with `notice_dismiss`.", "Notice posted"),
            ("Your ask \u{201c}Ship it?\u{201d} (ask_01ARZ3NDEKTSV4RRFFQ69G5FAV) was withdrawn: its Hive thread ended, and no Hive thread could take it. Hive had answered part of it, so it could not go to the member as it was: raise what you still need again with `ask_raise`.", "Ask was withdrawn"),
            ("The ask \u{201c}Ship it?\u{201d} (ask_01ARZ3NDEKTSV4RRFFQ69G5FAV) raised to you is open again: the member took back an answer. Answer it again (`ask_answer`), or pass it on to the member (`ask_escalate`).", "Ask updated"),
            ("Your change (`role.update`) was not made: the member's yes came too late. Do not count on it; ask again once you have fixed what stopped it.", "Approved change failed"),
            ("A new sender is waiting, held and not answered: Sam on iMessage.", "New sender waiting"),
            ("Your ask \u{201c}Is CI still waiting?\u{201d} was closed unanswered by a rule the member added: \u{201c}Never ask about CI\u{201d}. It is about CI. Nothing in it was answered: raise a new ask if you still need an answer.", "System update"),
            ("Dispatched: Ship", "System update"),
            ("Routine Nightly ran", "System update"),
        ];
        for (line, said) in told_cases {
            assert_eq!(told(line), said, "{line}");
        }
        let cases = [
            ("Your last turn failed before it finished: the gateway said: token refresh failed upstream", "Thread was resumed after error"),
            ("Your last turn failed before it finished: its sign-in was refreshed, so carry on.", "Thread was resumed after sign-in refresh"),
            ("Your last turn failed before it finished:   its harness was refused a sign-in, again.", "Thread was resumed after sign-in refresh"),
            ("Your last turn failed before it finished: Sign-In Refreshed by the hub.", "Thread was resumed after sign-in refresh"),
            ("Your last turn failed before it finished: a sign-in refresh ran.", "Thread was resumed after sign-in refresh"),
            ("Your last turn failed before it finished: a sign-in refreshing loop.", "Thread was resumed after error"),
            ("Your last turn failed before it finished: resign-in refreshed.", "Thread was resumed after error"),
            ("Your wake wak_01ARZ3NDEKTSV4RRFFQ69G5FAV fired: the event `ci.passed` arrived on `PR 635` (pr_1).", "Scheduled wake fired"),
            ("Your wake up call is booked for 6am", "Scheduled wake fired"),
            ("The hub started you as `workhorse` on this task and claimed it for you: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`).", "Task dispatched"),
            ("Dispatched by Hive (`thr_01ARZ3NDEKTSV4RRFFQ69G5FAV`) via `item_batch` as `workhorse` on this task and claimed it for you: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`).", "Task dispatched"),
            ("Dispatched by the member via `item_batch` as `workhorse` on this task and claimed it for you: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`).", "Task dispatched"),
            ("Project setup started for Books. It was made by Home, on the member's behalf.\n\nThis discussion is where the member sets it up with you.", "Project setup started"),
            ("Dispatched via `item_batch` as `workhorse` on this task and claimed it for you: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`).", "Task dispatched"),
            ("Your request about the wiki page \"rules\" was not carried out: the page you asked about is no longer at that slug (it was moved or replaced after you asked). Find it with `wiki_index`, read it again and ask anew if it still applies.", "Wiki change was not applied"),
            ("Your move of the wiki pages at \"ops\" to \"infra\" was not made: the wiki changed after you proposed it (a page moved). Read `wiki_index` again and propose the move anew if it still applies.", "Wiki move was not applied"),
            ("Your change to the role \"Review\" was not made: the role changed after you proposed it. Read the role again and, if your change still applies, propose it anew with role_update.", "Role change was not applied"),
            ("Your change to a role was not made: the role was removed after you proposed it.", "Role change was not applied"),
            ("Your change to the programs of the routine \"Nightly\" was not made: they changed after you proposed it. Read the routine again and, if your change still applies, propose it anew with routine_update.", "Routine change was not applied"),
            ("Your change to a routine was not made: the routine was removed after you proposed it.", "Routine change was not applied"),
            ("What happened: the Uber never came", "System update"),
        ];
        for (text, said) in cases {
            assert_eq!(system_summary(text), said, "{text}");
        }
    }

    #[test]
    fn lines_carried_on_are_read_through_only_so_deep() {
        let carried = |depth: usize, said: &str| {
            let mut line = said.to_owned();
            for n in 0..depth {
                line = format!("Told to an earlier check-in (thr_{n:026}) that stopped before it took it: {line}");
            }
            line
        };
        assert_eq!(told(&carried(4, "Closed: Ship")), "Task closed");
        assert_eq!(told(&carried(5, "Closed: Ship")), "System update");
        // Words that repeat the start without end never overflow the stack.
        let deep = "Told to an earlier check-in (x) that stopped before it took it: ".repeat(200_000);
        assert_eq!(told(&deep), "System update");
    }

    #[test]
    fn a_summary_never_carries_an_id() {
        for text in [
            "What happened:\n- Ready, and nobody has it: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`)",
            "Your scheduled wake bsc_01ARZ3NDEKTSV4RRFFQ69G5FAV fired: x",
            "Your board watch bwt_01ARZ3NDEKTSV4RRFFQ69G5FAV on #ops matched",
            "Your wake rtn_01ARZ3NDEKTSV4RRFFQ69G5FAV fired",
            "The hub started you as `x` on this task: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`)",
            "Dispatched by Hive (`thr_01ARZ3NDEKTSV4RRFFQ69G5FAV`) via `item_batch` as `x` on this task and claimed it for you: Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`).",
            "What happened:\n- The hub could not start Ship (`itm_01ARZ3NDEKTSV4RRFFQ69G5FAV`): no room",
            "What happened:\n- Your ask \u{201c}thr_01ARZ3NDEKTSV4RRFFQ69G5FAV\u{201d} (ask_01ARZ3NDEKTSV4RRFFQ69G5FAV) was withdrawn: x",
            "Your last turn failed before it finished: thr_01ARZ3NDEKTSV4RRFFQ69G5FAV broke",
        ] {
            let said = system_summary(text);
            assert!(!said.contains("_01"), "{said}");
        }
    }
}
