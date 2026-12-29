//! Ids: a ULID with a prefix that says what kind of row it names.
//!
//! Each kind of id is its own Rust type, so an outcome's id cannot be passed
//! where an item's is wanted. A ULID sorts by the time it was made.

use std::borrow::Cow;
use std::fmt;
use std::str::FromStr;
use std::time::{Duration, SystemTime};

use ulid::Ulid;

use crate::echo::clipped_echo;

/// Times are UTC milliseconds.
pub type Millis = i64;

/// Why a text is no id: said with the text cut and made plain, kept whole.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum IdError {
    #[error("expected an id starting with `{expected}`, got `{}`", clipped_echo(.got))]
    Prefix { expected: &'static str, got: String },
    #[error("`{}` does not end in a ULID", clipped_echo(.0))]
    Ulid(String),
}

/// Whether `id` is a ULID alone, with no prefix: how a message a thread was
/// sent is named, where one the hub queued for a reason says it in its id.
pub fn is_ulid(id: &str) -> bool {
    Ulid::from_string(id).is_ok()
}

/// What every prefixed id can do.
pub trait TypedId: Sized + fmt::Display {
    const PREFIX: &'static str;
    fn from_ulid(ulid: Ulid) -> Self;
    fn as_str(&self) -> &str;
}

macro_rules! ids {
    ($( $(#[$meta:meta])* $name:ident => $prefix:literal ),* $(,)?) => {
        $(
            $(#[$meta])*
            #[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
            pub struct $name(String);

            impl $name {
                pub const PREFIX: &'static str = $prefix;

                pub fn parse(text: &str) -> Result<Self, IdError> {
                    let rest = text.strip_prefix($prefix).ok_or_else(|| IdError::Prefix {
                        expected: $prefix,
                        got: text.to_owned(),
                    })?;
                    // A ULID is 128 bits in 26 Crockford characters (130 bits), so its first is
                    // at most `7`: the `ulid` crate wraps a larger one instead of refusing it,
                    // which would read `8…` and `0…` as the same id.
                    if rest.len() != 26 || !matches!(rest.as_bytes()[0], b'0'..=b'7') {
                        return Err(IdError::Ulid(text.to_owned()));
                    }
                    let ulid = Ulid::from_string(rest).map_err(|_| IdError::Ulid(text.to_owned()))?;
                    Ok(Self(format!("{}{}", $prefix, ulid)))
                }

                pub fn as_str(&self) -> &str {
                    &self.0
                }

                /// The time the id was made, in UTC milliseconds.
                pub fn made_at(&self) -> Millis {
                    Ulid::from_string(&self.0[$prefix.len()..])
                        .map(|u| u.timestamp_ms() as Millis)
                        .unwrap_or(0)
                }
            }

            impl TypedId for $name {
                const PREFIX: &'static str = $prefix;
                fn from_ulid(ulid: Ulid) -> Self {
                    Self(format!("{}{}", $prefix, ulid))
                }
                fn as_str(&self) -> &str {
                    &self.0
                }
            }

            impl fmt::Display for $name {
                fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                    f.write_str(&self.0)
                }
            }

            impl FromStr for $name {
                type Err = IdError;
                fn from_str(s: &str) -> Result<Self, Self::Err> {
                    Self::parse(s)
                }
            }

            impl serde::Serialize for $name {
                fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                    s.serialize_str(&self.0)
                }
            }

            impl<'de> serde::Deserialize<'de> for $name {
                fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                    let text = <Cow<'de, str> as serde::Deserialize>::deserialize(d)?;
                    Self::parse(&text).map_err(serde::de::Error::custom)
                }
            }

            impl schemars::JsonSchema for $name {
                fn schema_name() -> Cow<'static, str> {
                    Cow::Borrowed(stringify!($name))
                }
                fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
                    schemars::json_schema!({
                        "type": "string",
                        "pattern": concat!("^", $prefix, "[0-9A-HJKMNP-TV-Z]{26}$"),
                    })
                }
            }
        )*

        /// Every id prefix, with the name of its type.
        pub const ID_PREFIXES: &[(&str, &str)] = &[ $( ($prefix, stringify!($name)), )* ];
    };
}

ids! {
    ProjectId => "prj_",
    OutcomeId => "out_",
    ItemId => "itm_",
    ThingId => "thg_",
    AskId => "ask_",
    NoticeId => "ntc_",
    RuleId => "rul_",
    RoleId => "rol_",
    ThreadId => "thr_",
    WakeId => "wak_",
    PlaceId => "plc_",
    JobId => "job_",
    PageId => "pag_",
    NoteId => "not_",
    MemberId => "mem_",
    ContactId => "ctc_",
    DeviceId => "dev_",
    NodeId => "nod_",
    RoutineId => "rtn_",
    RunId => "run_",
    ConnectionId => "con_",
    ResourceId => "res_",
    HoldId => "hld_",
    PlaybookId => "pbk_",
    /// An account on a Git forge.
    GitAccountId => "gac_",
    /// A pull request tied to an item or a thread.
    PrLinkId => "prl_",
    /// A turn of a thread.
    TurnId => "trn_",
    /// A question asked of Memory, with its answer.
    RecallId => "rcl_",
    /// A channel of a project's message board.
    BoardChannelId => "bch_",
    /// A post on a project's message board, or a reply to one.
    BoardPostId => "bpo_",
    /// A compartment: a client's or a company's projects, kept apart.
    CompartmentId => "cmp_",
    /// A join or pairing token: only its digest is kept.
    EnrollmentId => "enr_",
    /// A sandbox provider: an on-demand pool of sandboxes.
    SandboxProviderId => "sbx_",
    /// A screen's request to pair with a link, waiting on a member's
    /// approval.
    PairingId => "prq_",
    /// A lease on a board task.
    BoardClaimId => "bcl_",
    /// A board schedule: a delayed or repeating post.
    BoardScheduleId => "bsc_",
    /// A thread's watch on a board.
    BoardWatchId => "bwt_",
    /// A grant on a board's channels.
    BoardGrantId => "bgr_",
    /// A page of a project's wiki.
    WikiPageId => "wk_",
    /// A picture a project's wiki keeps (a logo, a diagram), named in pages
    /// as `pill-wiki-asset://was_…`.
    WikiAssetId => "was_",
    /// Something a thread did outside the workspace that may come back
    /// (a charge, an email, a booking), with the ids a reply may carry.
    OutwardActionId => "oac_",
    /// A page an agent made for a project's sidebar or Home's.
    SidebarPageId => "spg_",
    /// One of a sidebar page's entries: a store key, a dataset, its
    /// diagnostics.
    SidebarPageEntryId => "spe_",
    /// Someone the assistant does not know wrote: held, waiting.
    RequestId => "arq_",
    /// Someone approved on one line before they write.
    PreapprovalId => "apv_",
    /// One change to the assistant's people, lines or rules.
    AuditId => "aud_",
    /// An agent-to-agent message.
    A2aId => "aam_",
    /// The owner's assistant watching something.
    SubscriptionId => "asb_",
    /// A stored file.
    AttachmentId => "att_",
    /// A skill the hub keeps for the workspace.
    SkillId => "skl_",
    /// An MCP server the hub keeps, run on its host node.
    McpServerId => "mcp_",
    /// An integration the member connected.
    IntegrationConnectionId => "icn_",
    /// A named profile of an integration.
    IntegrationProfileId => "ipf_",
    /// An "Allow once" grant one thread holds.
    IntegrationGrantId => "igr_",
    /// A thread's request for access to an integration.
    IntegrationRequestId => "irq_",
    /// A deliverable: a spreadsheet, document, deck, model or recording
    /// humans and agents co-author, whatever carries its bytes.
    DeliverableId => "del_",
    /// One immutable revision of a deliverable's lineage.
    DeliverableRevisionId => "rev_",
    /// A note anchored on a deliverable's revision.
    DeliverableNoteId => "dnt_",
    /// A decision a project's conversation settled: provisional, apart
    /// from its rules, and superseded or retracted cleanly.
    DecisionId => "dec_",
    /// A metered integration session the hub supervises: a cloud
    /// simulator, a cloud browser, an open vault.
    IntegrationSessionId => "ise_",
    /// A note the owner's assistant and the conversations that share its
    /// hive mind keep for one another (`r_assistant_note`).
    AssistantNoteId => "ano_",
    /// A prompt snippet the composer puts in (`r_snippet`).
    SnippetId => "snp_",
    /// A `pill.link` card or preview an agent shared (`crate::cards`).
    CardId => "crd_",
}

/// Makes ids that sort by the time given, and stay in order within one
/// millisecond.
pub struct IdGen {
    inner: ulid::Generator,
}

impl Default for IdGen {
    fn default() -> Self {
        Self::new()
    }
}

impl IdGen {
    pub fn new() -> Self {
        Self {
            inner: ulid::Generator::new(),
        }
    }

    pub fn ulid(&mut self, now: Millis) -> Ulid {
        let at = SystemTime::UNIX_EPOCH + Duration::from_millis(now.max(0) as u64);
        match self.inner.generate_from_datetime(at) {
            Ok(ulid) => ulid,
            // The random part overflowed inside one millisecond. Start a new
            // generator; the next id is still made for the same time.
            Err(_) => {
                self.inner = ulid::Generator::new();
                self.inner
                    .generate_from_datetime(at)
                    .unwrap_or_else(|_| Ulid::from_datetime(at))
            }
        }
    }

    pub fn id<T: TypedId>(&mut self, now: Millis) -> T {
        T::from_ulid(self.ulid(now))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_id_keeps_its_prefix_and_round_trips() {
        let mut ids = IdGen::new();
        let item: ItemId = ids.id(1_700_000_000_000);
        assert!(item.as_str().starts_with("itm_"));
        assert_eq!(item.as_str().len(), 4 + 26);
        let json = serde_json::to_string(&item).unwrap();
        let back: ItemId = serde_json::from_str(&json).unwrap();
        assert_eq!(item, back);
        assert_eq!(item.made_at(), 1_700_000_000_000);
    }

    #[test]
    fn an_id_of_another_kind_is_refused() {
        let mut ids = IdGen::new();
        let item: ItemId = ids.id(5);
        assert!(OutcomeId::parse(item.as_str()).is_err());
        assert!(serde_json::from_str::<OutcomeId>(&format!("\"{item}\"")).is_err());
        assert!(ItemId::parse("itm_not-a-ulid").is_err());
    }

    #[test]
    fn a_ulid_past_128_bits_is_refused_not_wrapped() {
        let tail = "1M97EWDP5QCEZDEZM20FGYDE0";
        for first in ['8', '9', 'A', 'H', 'Z', 'a', 'z', 'I', 'L', 'O'] {
            let text = format!("itm_{first}{tail}");
            assert_eq!(ItemId::parse(&text), Err(IdError::Ulid(text.clone())), "{text}");
            assert!(serde_json::from_str::<ItemId>(&format!("\"{text}\"")).is_err(), "{text}");
        }
        for first in '0'..='7' {
            let text = format!("itm_{first}{tail}");
            let id = ItemId::parse(&text).unwrap();
            assert_eq!(id.as_str(), text);
            assert_eq!(ItemId::parse(id.as_str()).unwrap(), id);
        }
        // Too short or too long, even with a good first character.
        assert!(ItemId::parse("itm_01M97EWDP5QCEZDEZM20FGYDE").is_err());
        assert!(ItemId::parse("itm_01M97EWDP5QCEZDEZM20FGYDE00").is_err());
        assert!(ItemId::parse("itm_").is_err());
        // The rest is still read case-blind and kept in canonical form.
        let lower = ItemId::parse("itm_01m97ewdp5qcezdezm20fgyde0").unwrap();
        assert_eq!(lower.as_str(), "itm_01M97EWDP5QCEZDEZM20FGYDE0");
    }

    #[test]
    fn ids_made_in_one_millisecond_stay_in_order() {
        let mut ids = IdGen::new();
        let mut last: ItemId = ids.id(42);
        for _ in 0..1000 {
            let next: ItemId = ids.id(42);
            assert!(next > last);
            last = next;
        }
    }

    #[test]
    fn every_prefix_in_the_record_is_present_once() {
        let wanted = [
            "prj_", "out_", "itm_", "thg_", "ask_", "ntc_", "rul_", "rol_", "thr_", "wak_", "plc_",
            "job_", "pag_", "not_", "mem_", "ctc_", "dev_", "nod_", "rtn_", "run_", "con_", "res_",
            "hld_", "pbk_", "gac_", "prl_", "trn_", "rcl_", "bch_", "bpo_", "cmp_",
            "enr_", "sbx_", "prq_", "bcl_", "bsc_", "bwt_", "bgr_", "wk_", "was_", "oac_", "spg_", "spe_", "arq_", "apv_", "aud_", "aam_", "asb_", "att_", "skl_", "mcp_",
            "icn_", "ipf_", "igr_", "irq_", "del_", "rev_", "dnt_", "dec_", "ise_", "ano_", "snp_", "crd_",
        ];
        let have: Vec<&str> = ID_PREFIXES.iter().map(|(p, _)| *p).collect();
        assert_eq!(have, wanted);
    }
}
