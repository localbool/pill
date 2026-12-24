//! Claiming a line by a phrase the member texts to it: the shared pairing
//! of the iMessage plugins (Sendblue, Linq, Photon), whose providers have
//! no link to open.
//!
//! `pair_start` gives a fresh phrase, `pill-<word>-<word>-<four
//! consonants>` (`pill-amber-cove-krtv`): about 35 random bits from the
//! operating system's CSPRNG, and never a digit, so no provider takes it
//! for a one-time code and filters it (Photon filters those). The member
//! texts it to the line from their own phone. The plugin looks at each
//! message in before it passes it on ([`CodePairing::try_match`]):
//!
//! - the phrase in a 1:1, while it holds: the line is claimed for the
//!   sender, and the message is swallowed, never passed on and never
//!   answered. Nothing is ever sent back: the hub sends nothing of its own
//!   on a channel, and neither does pairing.
//! - the phrase in a group: the phrase is void at once and claims nothing,
//!   so no one who saw it there can claim the line with it; a `finish`
//!   waiting answers `voided` at once, saying why.
//! - anything else (another text, a phrase too late): nothing changes.
//!
//! `pair_finish` waits for the claim as Telegram's does
//! ([`CodePairing::finish`]); `pair_cancel` voids the phrase
//! ([`CodePairing::cancel`]).

use std::sync::Mutex;
use std::time::Duration;

use tokio::time::Instant;

use crate::protocol::{Paired, Pairing, Target, VOIDED_IN_GROUP};

/// How long a phrase holds unless the plugin says otherwise: as long as a
/// Telegram link.
pub const PAIR_TTL: Duration = Duration::from_secs(600);

/// The words a phrase is made of: 512 (9 bits each), lowercase letters
/// only, none a word a provider's one-time-code filter looks for.
pub const WORDS: [&str; 512] = [
    "acorn", "acre", "actor", "adobe", "agate", "alder", "amber", "amble", "anchor", "angle", "ankle", "apple", "apron", "arbor", "arch", "arctic",
    "arena", "argon", "aroma", "arrow", "aspen", "atlas", "attic", "autumn", "avenue", "awning", "axis", "azure", "bacon", "badge", "bagel", "baker",
    "bamboo", "banjo", "barley", "barn", "basil", "basin", "basket", "batch", "bay", "beach", "beacon", "bead", "beaker", "beam", "bean", "bear",
    "beaver", "bell", "belt", "bench", "berry", "birch", "bison", "blade", "blaze", "blend", "bloom", "blossom", "bluff", "board", "boat", "bonnet",
    "boots", "bottle", "boulder", "bowl", "branch", "brass", "bread", "breeze", "brick", "bridge", "brook", "broom", "bubble", "bucket", "buckle",
    "bud", "bugle", "bundle", "bunny", "burrow", "butter", "button", "cabin", "cable", "cactus", "cake", "camel", "camera", "camp", "canal",
    "candle", "canoe", "canyon", "cape", "caramel", "cargo", "carpet", "carrot", "cart", "castle", "cedar", "cellar", "cello", "chalk", "chapel",
    "cherry", "chess", "chest", "chime", "chord", "cider", "cinema", "circle", "citrus", "clam", "clay", "cliff", "clock", "cloud", "clover",
    "coast", "cobalt", "cobble", "cocoa", "coconut", "comet", "copper", "coral", "cork", "cotton", "couch", "cove", "crab", "cradle", "crane",
    "crater", "crayon", "creek", "crest", "cricket", "crown", "crumb", "cup", "curtain", "cushion", "cymbal", "dahlia", "daisy", "dancer", "dawn",
    "deck", "delta", "denim", "desert", "dew", "diner", "dinghy", "dish", "dock", "dolphin", "dome", "door", "dove", "dragon", "drift", "drum",
    "dune", "dusk", "eagle", "easel", "echo", "eclipse", "elbow", "elk", "elm", "ember", "emerald", "engine", "envoy", "espresso", "estate", "fable",
    "falcon", "fawn", "feather", "fence", "fennel", "fern", "ferry", "fiddle", "field", "fig", "finch", "fjord", "flag", "flame", "flannel", "flask",
    "fleet", "flint", "flute", "foam", "fog", "forest", "forge", "fossil", "fountain", "fox", "frost", "fudge", "gable", "galaxy", "garden",
    "garland", "garnet", "gate", "gazebo", "gecko", "geyser", "ginger", "glacier", "glade", "glass", "globe", "glove", "goose", "gourd", "granite",
    "grape", "grass", "gravel", "grove", "guitar", "gull", "habit", "hammock", "harbor", "harp", "harvest", "hatch", "haven", "hazel", "hearth",
    "heron", "hickory", "hill", "hive", "holly", "honey", "hoop", "horizon", "hornet", "horse", "hut", "iceberg", "igloo", "inlet", "iris", "island",
    "ivory", "ivy", "jacket", "jade", "jaguar", "jasmine", "jelly", "jetty", "jewel", "jigsaw", "jungle", "juniper", "kayak", "kelp", "kettle",
    "kitten", "kiwi", "knoll", "koala", "ladder", "ladle", "lagoon", "lake", "lamp", "lantern", "larch", "lark", "lasso", "latch", "lava", "lawn",
    "leaf", "ledge", "lemon", "lentil", "lilac", "lily", "lime", "linen", "lion", "lizard", "llama", "lobster", "locket", "lodge", "loft", "lotus",
    "lunar", "lute", "magnet", "magpie", "mallow", "mango", "maple", "marble", "marsh", "meadow", "melon", "meteor", "mint", "mitten", "moat",
    "mocha", "monk", "moose", "moss", "moth", "mound", "mountain", "muffin", "mural", "mussel", "nectar", "needle", "nest", "nickel", "noodle",
    "nook", "north", "nugget", "nutmeg", "oak", "oasis", "oat", "ocean", "olive", "onion", "opal", "orbit", "orchard", "orchid", "otter", "oven",
    "owl", "oyster", "paddle", "pagoda", "palm", "panda", "pansy", "papaya", "parade", "parcel", "parrot", "pasta", "pastel", "patio", "peach",
    "peak", "peanut", "pear", "pebble", "pecan", "pelican", "pepper", "perch", "pewter", "piano", "pickle", "pier", "pigeon", "pillow", "pixel",
    "planet", "plaza", "plum", "pond", "pony", "poplar", "poppy", "porch", "potato", "pottery", "prairie", "prism", "puffin", "pumice", "pumpkin",
    "puppet", "quail", "quarry", "quartz", "quill", "quilt", "rabbit", "raccoon", "radar", "radish", "raft", "rain", "raisin", "ramp", "ranch",
    "rattan", "raven", "reed", "reef", "ribbon", "ridge", "river", "robin", "rocket", "rose", "ruby", "rug", "saddle", "saffron", "sage", "sail",
    "salmon", "sand", "sapphire", "satin", "saucer", "scarf", "scone", "seal", "seashell", "sequoia", "shadow", "shore", "shrub", "silk", "silver",
    "sketch", "sled", "slope", "snail", "sonnet", "sorrel", "sparrow", "spice", "spoon", "spruce", "squash", "squid", "stable", "star", "stone",
    "stork", "stream", "summit", "sun", "swan", "sweater", "table", "tablet", "tango", "teacup", "teal", "temple", "tent", "thistle", "thunder",
    "tiger", "timber", "toast", "tomato", "topaz", "torch", "tower", "trail", "trellis", "tulip", "tundra", "turnip", "turtle", "twig", "umber",
    "urchin", "valley", "vanilla", "velvet", "viola", "violet", "voyage", "wagon", "walnut", "walrus", "water", "wave", "wicker", "willow", "window",
    "winter", "wren", "yacht", "yak", "yarn",
];

/// The letters of a phrase's tail: lowercase consonants, never a vowel
/// (no words) and never `y`.
pub const CONSONANTS: &[u8; 20] = b"bcdfghjklmnpqrstvwxz";

/// How long a swallowed claim's handle is remembered, in ms: as long as a
/// phrase holds, which covers every re-read window (a restart's overlap, a
/// backfill's) a claim can be read again in.
pub const SWALLOWED_HOLDS_MS: i64 = PAIR_TTL.as_millis() as i64;

/// The most swallowed handles a channel remembers.
pub const SWALLOWED_MOST: usize = 64;

/// The provider's handles of the claims a plugin swallowed, with when (ms
/// since 1970): kept beside its cursor and saved with it, so a claim read
/// again after a restart (a poll's overlap, a stream's catch-up, a
/// backfill) is never passed on. Pruned past [`SWALLOWED_HOLDS_MS`].
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(transparent)]
pub struct Swallowed(Vec<(String, i64)>);

impl Swallowed {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Remembers a handle swallowed at `now`; the oldest go past the most.
    pub fn insert(&mut self, handle: &str, now: i64) {
        if handle.is_empty() || self.0.iter().any(|(kept, _)| kept == handle) {
            return;
        }
        self.0.push((handle.to_owned(), now));
        if self.0.len() > SWALLOWED_MOST {
            let extra = self.0.len() - SWALLOWED_MOST;
            self.0.drain(..extra);
        }
    }

    /// Whether a handle was swallowed and is still remembered at `now`.
    pub fn contains(&self, handle: &str, now: i64) -> bool {
        !handle.is_empty() && self.0.iter().any(|(kept, at)| kept == handle && now.saturating_sub(*at) <= SWALLOWED_HOLDS_MS)
    }

    /// Forgets what is older than [`SWALLOWED_HOLDS_MS`]. Whether anything went.
    pub fn prune(&mut self, now: i64) -> bool {
        let before = self.0.len();
        self.0.retain(|(_, at)| now.saturating_sub(*at) <= SWALLOWED_HOLDS_MS);
        self.0.len() != before
    }
}

/// What a message in came to, for pairing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MatchOutcome {
    /// Not the phrase, or none holds: pass the message on as ever.
    NotClaim,
    /// The phrase in a 1:1: the line is claimed for the sender. Swallow the
    /// message: never pass it on, never answer it.
    Claimed,
    /// The phrase in a group: it is void and claimed nothing.
    VoidedInGroup,
}

struct Pending {
    phrase: String,
    expires_at: Instant,
}

#[derive(Default)]
struct State {
    pending: Option<Pending>,
    /// A claim made and not yet taken by `finish`.
    claimed: Option<Paired>,
}

/// One channel's pairing by phrase.
#[derive(Default)]
pub struct CodePairing {
    state: Mutex<State>,
    claimed: tokio::sync::Notify,
}

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Bytes from the operating system's CSPRNG, through `ring`.
fn random<const N: usize>() -> Result<[u8; N], String> {
    let provider = tokio_rustls::rustls::crypto::ring::default_provider();
    let mut bytes = [0u8; N];
    tokio_rustls::rustls::crypto::SecureRandom::fill(provider.secure_random, &mut bytes).map_err(|_| "this machine gave no secure randomness".to_owned())?;
    Ok(bytes)
}

/// A fresh phrase: `pill-<word>-<word>-<4 consonants>`, each part drawn
/// uniformly.
pub fn phrase() -> Result<String, String> {
    let words = random::<4>()?;
    let first = usize::from(u16::from_be_bytes([words[0], words[1]]) % 512);
    let second = usize::from(u16::from_be_bytes([words[2], words[3]]) % 512);
    let mut tail = String::with_capacity(4);
    while tail.len() < 4 {
        for byte in random::<8>()? {
            // 240 is 12 times 20: bytes past it are drawn again, so each
            // consonant is as likely as the next.
            if byte < 240 && tail.len() < 4 {
                tail.push(char::from(CONSONANTS[usize::from(byte % 20)]));
            }
        }
    }
    Ok(format!("pill-{}-{}-{tail}", WORDS[first], WORDS[second]))
}

/// A message's words as a phrase is compared: lowercase, without the
/// spaces and punctuation around it, and with any run of spaces, dashes or
/// underscores inside it one `-` (a phone may turn a hyphen into a dash).
pub fn normalized(text: &str) -> String {
    let trimmed = text.trim_matches(|c: char| c.is_whitespace() || (c.is_ascii_punctuation() && c != '-') || matches!(c, '“' | '”' | '‘' | '’' | '«' | '»'));
    let mut out = String::with_capacity(trimmed.len());
    let mut joint = false;
    for c in trimmed.chars().flat_map(char::to_lowercase) {
        if c.is_whitespace() || matches!(c, '-' | '_' | '‐' | '‑' | '‒' | '–' | '—' | '―') {
            joint = true;
            continue;
        }
        if joint && !out.is_empty() {
            out.push('-');
        }
        joint = false;
        out.push(c);
    }
    out
}

impl CodePairing {
    pub fn new() -> CodePairing {
        CodePairing::default()
    }

    /// A fresh phrase that holds for `ttl`, in place of any given out
    /// before (and of a claim not yet taken). `to`: the line the member
    /// texts it to, where the plugin knows it.
    pub fn start(&self, to: Option<String>, ttl: Duration) -> Result<Pairing, String> {
        let phrase = phrase()?;
        {
            let mut state = locked(&self.state);
            state.pending = Some(Pending { phrase: phrase.clone(), expires_at: Instant::now() + ttl });
            state.claimed = None;
        }
        // A `finish` waiting on the phrase before hears that it changed.
        self.claimed.notify_waiters();
        Ok(Pairing { kind: "code".into(), value: phrase.clone(), code: Some(phrase), to: to.filter(|to| !to.trim().is_empty()) })
    }

    /// Whether a phrase is given out and still holds.
    pub fn pending(&self) -> bool {
        let state = locked(&self.state);
        state.pending.as_ref().is_some_and(|pending| Instant::now() < pending.expires_at)
    }

    /// A message in, looked at before it is passed on. `from`: its sender;
    /// `own_address`: the line it came to, where it is known; `label`: the
    /// sender's name as the provider gives it.
    pub fn try_match(&self, text: &str, is_group: bool, from: Target, own_address: Option<Target>, label: Option<String>) -> MatchOutcome {
        // Never longer than a phrase with some spaces around it: a long
        // message is never one, and is not lowered whole.
        if text.len() > 160 {
            return MatchOutcome::NotClaim;
        }
        let said = normalized(text);
        {
            let mut state = locked(&self.state);
            let Some(pending) = state.pending.as_ref() else { return MatchOutcome::NotClaim };
            if Instant::now() >= pending.expires_at {
                state.pending = None;
                return MatchOutcome::NotClaim;
            }
            if !crate::same(said.as_bytes(), pending.phrase.as_bytes()) {
                return MatchOutcome::NotClaim;
            }
            state.pending = None;
            if is_group {
                // Said to a `finish` waiting, so the member hears why.
                state.claimed = Some(Paired { voided: true, reason: Some(VOIDED_IN_GROUP.to_owned()), ..Paired::default() });
            } else {
                state.claimed = Some(Paired { paired: true, member_address: Some(from), own_address, label: label.filter(|label| !label.trim().is_empty()), ..Paired::default() });
            }
        }
        self.claimed.notify_waiters();
        if is_group {
            MatchOutcome::VoidedInGroup
        } else {
            MatchOutcome::Claimed
        }
    }

    /// Waits, at most `wait`, for the phrase to be texted while it holds:
    /// the claim, else not paired. Nothing given out: not paired at once.
    pub async fn finish(&self, wait: Duration) -> Paired {
        let deadline = Instant::now() + wait;
        loop {
            let notified = self.claimed.notified();
            tokio::pin!(notified);
            let _ = notified.as_mut().enable();
            let until = {
                let mut state = locked(&self.state);
                if let Some(paired) = state.claimed.take() {
                    return paired;
                }
                match state.pending.as_ref().map(|pending| pending.expires_at) {
                    None => return Paired::default(),
                    Some(expires_at) if Instant::now() >= expires_at => {
                        state.pending = None;
                        return Paired::default();
                    }
                    Some(expires_at) => expires_at.min(deadline),
                }
            };
            if Instant::now() >= deadline {
                return Paired::default();
            }
            tokio::select! {
                _ = &mut notified => {}
                _ = tokio::time::sleep_until(until) => {}
            }
        }
    }

    /// The phrase given out is void: it claims nothing from now on, a claim
    /// not yet taken is dropped, and a `finish` waiting hears so at once.
    pub fn cancel(&self) {
        {
            let mut state = locked(&self.state);
            state.pending = None;
            state.claimed = None;
        }
        self.claimed.notify_waiters();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::Address;

    fn phone(number: &str) -> Target {
        Target { kind: Address::Phone, address: number.into() }
    }

    #[test]
    fn a_phrase_is_words_and_consonants_and_never_a_digit_or_a_code_word() {
        let mut seen = std::collections::BTreeSet::new();
        for _ in 0..500 {
            let phrase = phrase().unwrap();
            let parts: Vec<&str> = phrase.split('-').collect();
            assert_eq!(parts.len(), 4, "{phrase}");
            assert_eq!(parts[0], "pill");
            assert!(WORDS.contains(&parts[1]) && WORDS.contains(&parts[2]), "{phrase}");
            assert!(parts[3].len() == 4 && parts[3].bytes().all(|b| CONSONANTS.contains(&b)), "{phrase}");
            assert!(!phrase.chars().any(|c| c.is_ascii_digit()), "{phrase}");
            seen.insert(phrase);
        }
        assert!(seen.len() > 490, "fresh each time");
    }

    #[test]
    fn the_word_list_is_unique_plain_and_free_of_one_time_code_words() {
        let unique: std::collections::BTreeSet<_> = WORDS.iter().collect();
        assert_eq!(unique.len(), 512);
        for word in WORDS {
            assert!(word.len() >= 3 && word.bytes().all(|b| b.is_ascii_lowercase()), "{word}");
            for banned in ["code", "otp", "pin", "pass", "key", "auth", "verif", "login", "secur", "token"] {
                assert!(!word.contains(banned), "{word}");
            }
        }
        // 9 bits a word, twice, and 4 consonants of 20: at least 34 bits.
        let bits = 2.0 * (WORDS.len() as f64).log2() + 4.0 * (CONSONANTS.len() as f64).log2();
        assert!(bits >= 34.0, "{bits}");
    }

    #[test]
    fn a_swallowed_handle_is_remembered_for_as_long_as_a_phrase_holds_and_saved_plainly() {
        let mut swallowed = Swallowed::default();
        assert!(swallowed.is_empty());
        swallowed.insert("m-1", 1_000);
        swallowed.insert("m-1", 2_000);
        swallowed.insert("", 1_000);
        assert!(swallowed.contains("m-1", 1_000 + SWALLOWED_HOLDS_MS) && !swallowed.contains("m-2", 1_000) && !swallowed.contains("", 1_000));
        assert!(!swallowed.contains("m-1", 1_001 + SWALLOWED_HOLDS_MS), "past the hold");
        // Saved as a plain list, and read back the same.
        let saved = serde_json::to_value(&swallowed).unwrap();
        assert_eq!(saved, serde_json::json!([["m-1", 1_000]]));
        assert_eq!(serde_json::from_value::<Swallowed>(saved).unwrap(), swallowed);
        assert!(!swallowed.prune(1_000 + SWALLOWED_HOLDS_MS) && swallowed.prune(1_001 + SWALLOWED_HOLDS_MS) && swallowed.is_empty());
        for n in 0..(SWALLOWED_MOST + 5) {
            swallowed.insert(&format!("m-{n}"), 5_000);
        }
        assert!(!swallowed.contains("m-0", 5_000) && swallowed.contains(&format!("m-{}", SWALLOWED_MOST + 4), 5_000), "the oldest go past the most");
    }

    #[test]
    fn a_phrase_is_known_whatever_its_case_spaces_or_dashes() {
        for said in ["pill-amber-cove-krtv", "  PILL-Amber-Cove-KRTV.  ", "pill amber cove krtv", "pill—amber–cove-krtv!", "\"pill-amber-cove-krtv\"", "pill_amber__cove krtv"] {
            assert_eq!(normalized(said), "pill-amber-cove-krtv", "{said:?}");
        }
        assert_ne!(normalized("my phrase is pill-amber-cove-krtv"), "pill-amber-cove-krtv");
    }

    #[tokio::test]
    async fn the_phrase_in_a_one_to_one_claims_the_line_once_for_its_sender() {
        let pairing = CodePairing::new();
        let shown = pairing.start(Some("+15550000002".into()), PAIR_TTL).unwrap();
        assert_eq!((shown.kind.as_str(), shown.code.as_deref(), shown.to.as_deref()), ("code", Some(shown.value.as_str()), Some("+15550000002")));
        assert!(pairing.pending());
        // Another text claims nothing and leaves the phrase as it was.
        assert_eq!(pairing.try_match("hello", false, phone("+15550000001"), None, None), MatchOutcome::NotClaim);
        assert_eq!(pairing.try_match("pill-amber-cove-zzzz", false, phone("+15550000001"), None, None), MatchOutcome::NotClaim);
        assert!(pairing.pending());
        let said = format!("  {}  ", shown.value.to_uppercase());
        assert_eq!(pairing.try_match(&said, false, phone("+15550000001"), Some(phone("+15550000002")), Some("Ana".into())), MatchOutcome::Claimed);
        // Used up: the same phrase again claims nothing.
        assert_eq!(pairing.try_match(&shown.value, false, phone("+15550000003"), None, None), MatchOutcome::NotClaim);
        let paired = pairing.finish(Duration::from_secs(1)).await;
        assert!(paired.paired);
        assert_eq!(paired.member_address, Some(phone("+15550000001")));
        assert_eq!(paired.own_address, Some(phone("+15550000002")));
        assert_eq!(paired.label.as_deref(), Some("Ana"));
        // Taken: the next finish finds nothing given out.
        assert!(!pairing.finish(Duration::from_secs(1)).await.paired);
    }

    #[tokio::test]
    async fn the_phrase_in_a_group_is_void_and_claims_nothing() {
        let pairing = CodePairing::new();
        let shown = pairing.start(None, PAIR_TTL).unwrap();
        assert_eq!(shown.to, None);
        assert_eq!(pairing.try_match(&shown.value, true, phone("+15550000001"), None, None), MatchOutcome::VoidedInGroup);
        assert!(!pairing.pending());
        // Seen there, it claims nothing in private after.
        assert_eq!(pairing.try_match(&shown.value, false, phone("+15550000001"), None, None), MatchOutcome::NotClaim);
        let voided = pairing.finish(Duration::from_secs(1)).await;
        assert!(!voided.paired && voided.voided && voided.member_address.is_none(), "{voided:?}");
        assert_eq!(voided.reason.as_deref(), Some(VOIDED_IN_GROUP));
        // Said once: the next finish finds nothing given out.
        let after = pairing.finish(Duration::from_secs(1)).await;
        assert!(!after.paired && !after.voided);
    }

    #[tokio::test(start_paused = true)]
    async fn a_phrase_runs_out_and_a_waiting_finish_hears_a_claim_or_a_cancel_at_once() {
        let pairing = std::sync::Arc::new(CodePairing::new());
        let shown = pairing.start(None, Duration::from_secs(60)).unwrap();
        // A claim wakes a finish waiting on it.
        let waiting = tokio::spawn({
            let pairing = pairing.clone();
            async move { pairing.finish(Duration::from_secs(290)).await }
        });
        tokio::task::yield_now().await;
        assert_eq!(pairing.try_match(&shown.value, false, phone("+15550000001"), None, None), MatchOutcome::Claimed);
        assert!(waiting.await.unwrap().paired);
        // A cancel wakes one at once, not paired, and voids the phrase.
        let shown = pairing.start(None, Duration::from_secs(60)).unwrap();
        let waiting = tokio::spawn({
            let pairing = pairing.clone();
            async move { pairing.finish(Duration::from_secs(290)).await }
        });
        tokio::task::yield_now().await;
        pairing.cancel();
        assert!(!waiting.await.unwrap().paired);
        assert_eq!(pairing.try_match(&shown.value, false, phone("+15550000001"), None, None), MatchOutcome::NotClaim);
        // Run out: a finish answers not paired when it does, and the phrase
        // claims nothing after.
        let shown = pairing.start(None, Duration::from_secs(60)).unwrap();
        let before = Instant::now();
        assert!(!pairing.finish(Duration::from_secs(290)).await.paired);
        assert!(before.elapsed() >= Duration::from_secs(60));
        assert_eq!(pairing.try_match(&shown.value, false, phone("+15550000001"), None, None), MatchOutcome::NotClaim);
        // A fresh phrase replaces the last: the old one claims nothing.
        let old = pairing.start(None, PAIR_TTL).unwrap();
        let new = pairing.start(None, PAIR_TTL).unwrap();
        assert_eq!(pairing.try_match(&old.value, false, phone("+15550000001"), None, None), MatchOutcome::NotClaim);
        assert_eq!(pairing.try_match(&new.value, false, phone("+15550000001"), None, None), MatchOutcome::Claimed);
    }
}
