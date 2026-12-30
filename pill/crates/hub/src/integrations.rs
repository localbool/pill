//! Integrations run through the hub (`architecture/integrations` §2.1.4,
//! §5, §7; Wave A3): a thread on any machine, in a cloud sandbox or in an
//! Isolated VM uses an integration another machine keeps, and the owner
//! walks an extension's live setup on the machine whose browser it is.
//!
//! - **Layer-2 tools** ([`TOOLS`]), lazy: found with `tool_find`, never in a
//!   tier's core list; `integration_catalog` and `integration_exec` are
//!   listed beside it to a thread that may run a command-line one
//!   ([`has_usable_cli`], `tools::CLI_INTEGRATIONS_LISTED`).
//!   `integration_catalog` lists what the catalog has and what this thread
//!   may use from where it runs; `integration_suggest` names the ones a
//!   task fits; `integration_exec` runs one; `integration_request_access`
//!   asks the owner for one its place lacks
//!   (`hub.integration_request_access`), and says, rather than asks, when
//!   no grant could let it reach one.
//! - **Held to the thread's access first** ([`exec`]): a runtime the record
//!   knows ([`RUNTIME_UNKNOWN`] otherwise), the record's answer for the
//!   thread where it runs (`pill_record::resolve_integration_access_for_thread`
//!   with `access_policy::runtime_of`: its place's grant within its runtime
//!   scope, or an Allow once), a profile it may use (no other is ever
//!   named to it), its capability tier (the manifest's
//!   `runtime.tier_subcommands`, read strictly:
//!   [`pill_proto::integrations_exec::tier_allows`]), the manifest's
//!   blocked subcommands (the plugin runner's own matcher) and blocked
//!   flags, and whether it may be reached from another machine at all
//!   ([`hosting_node`]: only when the owner opted its connection in
//!   (`proxy_allowed`, Rulings 36 and 42), or, the owner saying nothing, a
//!   manifest that says `"proxy_allowed": true` outright, which only those
//!   audited for it do (the pure-SaaS CLIs of `#14665`).
//! - **Then sent to the machine that keeps it** over its line
//!   ([`crate::files::Files::integration`]), as one argument vector and the
//!   names of the variables its secrets go in: no credential leaves that
//!   machine, and what comes back is scrubbed there. A caller elsewhere is
//!   marked `proxied`: the host holds its run in an empty folder of its own
//!   and refuses any word naming a path out of it. So is every run given
//!   files (`input_files`), one from the host itself too: what a program
//!   reads there can be code it runs.
//! - **Extension setup** ([`extension_pair_step`]): the owner's alone.
//!   Making a pairing link and opening a store page also need a screen on
//!   the machine the profile names ([`pair_gate`], Ruling 44), which the
//!   hub works out itself, never from a flag a client sends: the screen
//!   shows the hosting node's own host proof (a token only a process on
//!   that machine can read; the node never serves that file through a
//!   remote file read, by path or link), and the node checks it. The node
//!   puts the one-time pairing link on its own clipboard; only when it
//!   cannot does the link come back, to that screen and nowhere else: never
//!   kept, never logged. A store page is the manifest's own (`stores[]`),
//!   never an address a client sends. A screen sends each step as the
//!   owner's `integration.extension_pair` command ([`pair_command`],
//!   through the feed's held-aside lane), and reads the checklist with the
//!   member read of that name ([`client_extension_pair`], `poll` alone).

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use pill_plugin::integration::{AuthField, ExecutionLocality, FieldType, IntegrationManifest, IntegrationTier, ProfileIsolationStrategy, RunFolderRule, RuntimeMode, TierPins};
use pill_plugin::integration::ConfigDirScope;
use pill_proto::integrations_exec::{
    arg_id_check, blocked_arg_prefix, blocked_arg_prefix_reason, blocked_subcommand_reason, starts_with_flag, blocked_arg_substring, blocked_arg_substring_reason, allowed_above_reason, blocked_flag, blocked_flag_value_substring, blocked_flag_value_substring_reason, blocked_flag_value_suffix, blocked_flag_value_suffix_reason, flag_value_off_hosts, flag_value_off_hosts_reason, normalized_blocked_flag, argparse_blocked_flag, argparse_blocked_flag_reason, argparse_tail_reason, dotted_flag, dotted_flag_reason, empty_env_ref_reason, escape_reason, proxied_empty_env_ref, proxied_escaping_word_with, spec_empty_env_vars, EscapeOptions, INVALID_ARG, blocked_flag_reason, check_argv, env_name_ok, env_reserved, program_check, read_only_unlisted, tier_allows_offered, BlockedFlagRule, ExtensionPairSpec, HostProof, IntegrationOp, IntegrationResult, IntegrationRunSpec, RunFolder,
    IntegrationTierRules, DEFAULT_PROFILE, EXEC_OUTPUT_ASKED_MOST, EXEC_OUTPUT_DEFAULT, EXEC_OUTPUT_FILE_DEFAULT, EXEC_OUTPUT_FILE_INLINE_MOST, EXEC_OUTPUT_FILE_MOST, EXEC_OUTPUT_MOST, EXEC_OUTPUT_PIECE_MOST, OutputSpool, ExecInputFile, ExecInputPaths, exec_input_allowed, exec_input_rel_path_check, input_spool_token_check, EXEC_INPUT_DEPTH_MOST, EXEC_INPUT_ENTRIES_MOST, EXEC_INPUT_INLINE_MOST, EXEC_INPUT_PIECE_MOST, EXEC_INPUT_STAGE_MOST_MS, EXEC_INPUT_TOTAL_MOST, output_spool_token_check, refused_after_start, refused_for_restart, EXEC_STDIN_MOST, EXEC_TIMEOUT_DEFAULT_MS, EXEC_TIMEOUT_MOST_MS, ISOLATED_ENV, ISOLATED_HOME, LINK_PATTERN_MOST, PAIR_STEP_MS,
    PROFILE_DIR, SHARED_DIR, TELEMETRY_BASELINE, baseline_equivalent, exec_helper_check, expect_json_check, http_probe_check, owner_step_code_check, owner_step_code_slot, SecretString, mcp_probe_tool_check, network_cidr_check, network_host_check, NETWORK_CIDRS_MOST, output_redaction_check, profile_file_check, profile_subdir_check, ArgBinding, HttpProbe, HttpProbeAlsoOk, HttpProbeHeader, HttpProbeMethod, InstallOrder, InstallStep, McpProbe, ReleaseAsset, SecretMap,
    INSTALL_DIR, normalize_github_api_endpoint, is_interpreter, is_shell, pinned_len, pins_script, secret_config_flag_override, secret_config_flag_override_normalized, secret_config_flag_override_argparse, secret_config_spec_check, SecretConfigFileSpec, oauth_device_run_check, OauthDeviceRun, AWS_SSO_CREDENTIAL_ENVS, AwsSsoRun, aws_sso_run_check,
    TelegramAuthRun, TELEGRAM_API_HASH_ENV, TELEGRAM_API_ID_ENV, TELEGRAM_SESSION_STRING_ENV,
};
pub use pill_proto::integrations_exec::OwnerStep;
use pill_proto::wire::ToolSpec;
use pill_proto::{
    clamp_to_offered, format_offered_tiers, highest_offered_tier, offered_tiers_normalize, tier_offered, Actor, CapabilityTier, Command, EffectiveIntegrationAccess, EffectiveRuntime, IntegrationAccessRequestRow,
    IntegrationConnectionRow, IntegrationProfileRow, IntegrationRequestAccess, IntegrationRequestState, Member, MemberRole, NodeId, Rejected, Thread, ThreadId,
};
use pill_record::SqliteStore;
use serde_json::{json, Value};

use crate::jobs::{check_feature_or_away, FeatureGate};
use crate::projection::{json_bytes, AGENT_READ_BYTE_CAP};
use crate::reads::built_on_heap;
use crate::way_in::WayIn;

pub mod appdrop;
pub mod git_forge;
pub mod health;
pub mod oauth_broker;
pub mod oauth_pkce;
pub mod media_render;
pub mod local_signin;
mod owner_step;
pub mod profile_import;
pub mod reconcile;
pub mod outward_email_cal;
pub mod run_cloud_guard;
pub mod stripe_link;
pub mod web_deploy;
pub mod sessions;
pub mod subscriptions;
pub(crate) mod used_places;
pub mod vault_lease;
pub mod preflight;
pub mod docusign_envelopes;
mod planning;
mod suggest;
mod tools;
pub(crate) use owner_step::Lost;
pub use owner_step::{OwnerStepRegistry, OWNER_STEP_POLL_WAIT_DEFAULT_MS, OWNER_STEP_REGISTRY_MOST};
pub use stripe_link::WALLET_LIST_READ;
pub use planning::{
    app_named, effective_tier, hosting_node, mcp_probe, owner_step, owner_step_args, pair_checked,
    plan_owner_step, plan_owner_step_for, plan_probe, plan_probe_with_provider, plan_profile,
    plan_profile_with_provider, plan_run, plan_run_for_tier, plan_setup, probe, proxy_granted, site_probe,
};
pub(crate) use planning::{
    bound_args, github_git_blocked_stderr, proxied_github_git_check, proxied_path_check,
    proxied_path_check_for_os, runs_offline, GITHUB_GIT_BLOCKED_HINT,
};
use planning::{
    flags_pass_at, manifest_cidrs, manifest_hosts, pin_level, pinned_split, plan_run_held, plugin_tier,
    profiles_add_no_host, proto_tier, proxy_clamp_said, signing_way, PASTED_CODE_IS_THE_OWNERS,
    PASTED_CODE_NEEDS_A_NEWER_SCREEN, SITE_CHECKS,
};
pub use suggest::{
    agent_managed_node, agent_managed_node_marker, catalog_note, fit, fit_words, guidance, matches_query,
    rank, rank_offered, raw_words, stem, task_words, Asked, CATEGORY_WEIGHT, FIT_LEAST, Fit, IDENTITY_BOOST,
    NAME_WEIGHT, SHORT_NAME_MOST, TAG_WEIGHT, TEXT_WEIGHT,
};
use suggest::{
    is_task_word, law_places, numbered, same_number, says, stemmed_veto, stop_word, NUMBERED_UNITS,
    PROGRAM_WORDS, STEMMED_VETO_LEAST,
};
pub use tools::{
    call, catalog_drift, default_request_tier, described, effective_runtime_for_opening, exec, exec_folder,
    exec_input_files, exec_max_output_bytes, exec_output_file, exec_output_file_bytes, exec_plan, exec_stdin,
    has_usable_cli, has_usable_events, hosts_of, migrate_proxy_default, migrate_proxy_default_lazy,
    open_reach_ask, opening_integrations, proxy_changed_at, proxy_default_notice, proxy_default_turned_on,
    reachable_from, refused_reach, sync_catalog, sync_catalog_lazy, usable_clis, CatalogSync,
    InputEntry, MIGRATE_PROXY_DEFAULT_ID, OpeningIntegrations, PROXY_DEFAULT_NOTICE_KEY, ProxyDefaultMove,
    RUNTIME_UNKNOWN, SYNC_CATALOG_ID, UsableCli,
};
pub(crate) use tools::{
    exec_claiming, exec_for_media_render, held_browser_gate, run_folder_update, run_profile,
};
// `integration_exec`'s own, in `tools.rs`; elsewhere in the crate only tests
// (`mcp_proxy.rs`) use `spend_when_ready`. All kept at the paths they had.
#[allow(unused_imports)]
pub(crate) use tools::{
    spend_when_ready, AGENT_BROWSER_CLOUD_ELSEWHERE_HINT, AGENT_BROWSER_ELSEWHERE_HINT,
    AGENT_BROWSER_HERE_ALONE_HINT,
};
use tools::{
    asked_for, catalog_rank, described_for, display_name, fit_rows, index_row, is_named, kind, live, pick,
    record_tier, rows_of, text_arg, usable, FitRow, ACCESS_UNREADABLE,
};

/// What the catalog and this thread's use of it are.
pub const CATALOG_TOOL: &str = "integration_catalog";
/// Runs one, on the machine that keeps it.
pub const EXEC_TOOL: &str = "integration_exec";
/// The ones a task fits.
pub const SUGGEST_TOOL: &str = "integration_suggest";
/// Asks the owner for one this thread's place lacks.
pub const REQUEST_ACCESS_TOOL: &str = "integration_request_access";
/// Reads one of the owner's plugin files on a machine: what it would add.
pub const PLUGIN_CHECK_TOOL: &str = "integration_plugin_check";
/// The host's check of a profile's sign-in.
pub const PROFILE_TEST_TOOL: &str = "integration_profile_test";
/// One of the manifest's own setup commands (`login`, `probe`, `logout`).
pub const OWNER_STEP_TOOL: &str = "integration_owner_step";
/// A live sign-in session started on the profile's machine.
pub const OWNER_STEP_START_TOOL: &str = "integration_owner_step_start";
/// What a live sign-in session printed since, and how it stands.
pub const OWNER_STEP_POLL_TOOL: &str = "integration_owner_step_poll";
/// A live sign-in session called off.
pub const OWNER_STEP_CANCEL_TOOL: &str = "integration_owner_step_cancel";
/// What a live sign-in session asked for, answered ([`owner_step`]).
pub const OWNER_STEP_INPUT_TOOL: &str = "integration_owner_step_input";
/// A step of an extension's setup, or its checklist.
pub const EXTENSION_PAIR_TOOL: &str = "integration_extension_pair";
/// A hosted MCP server's sign-in, or a program's own the hub runs
/// ([`oauth_pkce`]), started for the owner: its address to hand on, and a
/// `flow_id` to poll (TP-4).
pub const REMOTE_MCP_OAUTH_START_TOOL: &str = "integration_remote_mcp_oauth_start";
/// How a sign-in this thread started stands; ends it once the owner's
/// browser came back to the hub.
pub const REMOTE_MCP_OAUTH_POLL_TOOL: &str = "integration_remote_mcp_oauth_poll";
/// A sign-in this thread started, called off.
pub const REMOTE_MCP_OAUTH_CANCEL_TOOL: &str = "integration_remote_mcp_oauth_cancel";
/// The owner's setup steps a thread runs for him unasked
/// (`architecture/mcp-tool-parity` Wave 1): probes, checks and interactive
/// sign-ins that change nothing a thread could not undo, each run as the
/// owner on the machine it names, only for a thread that writes, outside
/// any sealed compartment, never a contact's nor in an Isolated VM
/// ([`setup_thread_owner`]). Those
/// that change what runs or what is kept (an install, a profile's secrets,
/// his plugins) are typed commands the record asks him about instead
/// (`pill_proto::INTEGRATION_SETUP_ASKED`).
/// A sign-in the hub runs itself (TP-4: a hosted MCP server's, a program's
/// `oauth_pkce`) is three of them: started, polled and called off, never
/// finished from a thread (its return carries the vendor's code:
/// `crate::remote_mcp_oauth::THREAD_FINISH_REFUSED`).
pub const SETUP_TOOLS: [&str; 11] = [
    PLUGIN_CHECK_TOOL,
    PROFILE_TEST_TOOL,
    OWNER_STEP_TOOL,
    OWNER_STEP_START_TOOL,
    OWNER_STEP_POLL_TOOL,
    OWNER_STEP_CANCEL_TOOL,
    OWNER_STEP_INPUT_TOOL,
    EXTENSION_PAIR_TOOL,
    REMOTE_MCP_OAUTH_START_TOOL,
    REMOTE_MCP_OAUTH_POLL_TOOL,
    REMOTE_MCP_OAUTH_CANCEL_TOOL,
];
/// The hub's Layer-2 integration tools, metered renders' among them
/// ([`media_render::TOOLS`], NI-W7).
pub const TOOLS: [&str; 29] = [
    CATALOG_TOOL,
    EXEC_TOOL,
    SUGGEST_TOOL,
    REQUEST_ACCESS_TOOL,
    SETUP_TOOLS[0],
    SETUP_TOOLS[1],
    SETUP_TOOLS[2],
    SETUP_TOOLS[3],
    SETUP_TOOLS[4],
    SETUP_TOOLS[5],
    SETUP_TOOLS[6],
    SETUP_TOOLS[7],
    SETUP_TOOLS[8],
    SETUP_TOOLS[9],
    SETUP_TOOLS[10],
    appdrop::TOOLS[0],
    appdrop::TOOLS[1],
    appdrop::TOOLS[2],
    media_render::TOOLS[0],
    media_render::TOOLS[1],
    media_render::TOOLS[2],
    media_render::TOOLS[3],
    media_render::TOOLS[4],
    git_forge::TOOLS[0],
    git_forge::TOOLS[1],
    // NI-W5: an email or invite the member approved in Inbox, sent once.
    outward_email_cal::OUTWARD_SEND_TOOL,
    subscriptions::TOOLS[0],
    subscriptions::TOOLS[1],
    subscriptions::TOOLS[2],
];
/// What the catalog lists at most in one answer.
pub const CATALOG_MOST: usize = 40;
/// The most integrations a query may match and still be told how to use each
/// ([`usage_hints`]): past it, or with no query, the listing stays compact.
pub const CATALOG_NARROW_MOST: usize = 3;
/// What a suggestion names at most.
pub const SUGGEST_MOST: usize = 5;
/// How long past a run's own timeout the hub waits for its machine.
pub const ANSWER_GRACE: Duration = Duration::from_secs(15);
/// How long a machine has to wipe a removed profile
/// ([`IntegrationOp::ProfileWipe`]). Before anything is deleted it may wait
/// 20 s for WhatsApp's sync to stop, 3 s more for what else runs of the
/// profile, and first for a run of it still being prepared (10 s): one that
/// takes all of them is not said to have failed while it goes on.
pub(crate) const WIPE_WAIT: Duration = Duration::from_millis(PAIR_STEP_MS).saturating_add(ANSWER_GRACE);
/// How long a machine has to give back one piece of a large output.
const PIECE_WAIT: Duration = Duration::from_secs(30);
/// How long a machine has to keep one piece of a run's files.
const INPUT_PIECE_WAIT: Duration = Duration::from_secs(30);
/// The most folders gone into for one call's `input_files`: far more than
/// [`EXEC_INPUT_FILES_MOST`] files need, and an end to a tree of empty ones.
const INPUT_FOLDERS_MOST: usize = 1_024;
/// How long a machine that went away part way through one has to come back
/// before the output is given up on.
const PIECE_RECONNECT_WAIT: Duration = Duration::from_secs(15);
/// How long it has to let go of one given up on, which it does by itself in
/// a few minutes.
const RELEASE_WAIT: Duration = Duration::from_secs(5);
const _: () = assert!(EXEC_OUTPUT_FILE_MOST as u64 <= crate::file_save::SAVE_FILE_MOST, "an output file is at most what the hub saves");
const _: () = assert!(EXEC_OUTPUT_PIECE_MOST <= pill_proto::node_files::STAGE_CHUNK_MOST, "a piece read is staged as one chunk");
/// How much longer a run's answer is waited for where its machine looks up a
/// cloud browser's live view after it: 3 s for the session's daemon to say
/// its browser, 4 s for Browser Use to list them, and 1 s over.
const LIVE_VIEW_GRACE: Duration = Duration::from_secs(8);
/// The folder of the built-in integrations, under the plugins folder.
pub const FOLDER: &str = "integrations";

// ------------------------------------------------------------------ catalog

/// A manifest as written, kept as its text alone and read when asked: the
/// few fields read from here are read seldom, and every built-in's kept
/// read was most of what the catalog held. A built-in's text is the
/// program's own, never copied.
#[derive(Clone, Debug)]
pub struct RawManifest(std::borrow::Cow<'static, str>);

impl RawManifest {
    pub fn new(text: impl Into<std::borrow::Cow<'static, str>>) -> RawManifest {
        RawManifest(text.into())
    }

    /// Its text, exactly.
    pub fn text(&self) -> &str {
        &self.0
    }

    /// All of it; `null` where it does not read.
    pub fn read(&self) -> Value {
        serde_json::from_str(&self.0).unwrap_or(Value::Null)
    }

    /// One of its own fields, as [`RawManifest::read`] has it (the last of
    /// two of one name), the rest passed over and never kept.
    pub fn get(&self, key: &str) -> Option<Value> {
        struct Field<'a>(&'a str);
        impl<'de> serde::de::Visitor<'de> for Field<'_> {
            type Value = Option<Value>;

            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a manifest")
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<Option<Value>, A::Error> {
                let mut found = None;
                while let Some(name) = map.next_key::<String>()? {
                    if name == self.0 {
                        found = Some(map.next_value()?);
                    } else {
                        map.next_value::<serde::de::IgnoredAny>()?;
                    }
                }
                Ok(found)
            }
        }
        serde::Deserializer::deserialize_map(&mut serde_json::Deserializer::from_str(&self.0), Field(key)).ok().flatten()
    }

    /// Writes it anew with `change` made.
    pub fn edit(&mut self, change: impl FnOnce(&mut Value)) {
        let mut raw = self.read();
        change(&mut raw);
        *self = raw.into();
    }
}

impl From<Value> for RawManifest {
    fn from(raw: Value) -> RawManifest {
        RawManifest::new(raw.to_string())
    }
}

/// One integration of the catalog.
#[derive(Clone, Debug)]
pub struct Entry {
    /// The catalog's id, as the record names it: `github`, `docker`.
    pub id: String,
    pub manifest: IntegrationManifest,
    /// The manifest as written: what a newer schema adds (an
    /// `extension_pair` sign-in's steps) is read from here.
    pub raw: RawManifest,
    /// A custom plugin's package folder on the machine that keeps it (its
    /// `pill-plugin.json`'s folder, [`crate::custom_plugins::StoredCustomPlugin::entry`]):
    /// where an interpreter's pinned `./script` is, sent with every run of
    /// it ([`IntegrationRunSpec::package_dir`]). None for a built-in.
    pub package_dir: Option<String>,
}

impl Entry {
    /// What a person calls it.
    pub fn name(&self) -> &str {
        &self.manifest.name
    }

    /// The way in a kept profile signs in with: the one it names, else,
    /// for a profile kept from before the manifest's ways in were given,
    /// the manifest's `auth.legacy_provider` (AWS's access keys). None for
    /// no profile, or for an integration with one way in.
    pub fn provider_of<'a>(&'a self, row: Option<&'a IntegrationProfileRow>) -> Option<&'a str> {
        let row = row?;
        row.provider.as_deref().or(self.manifest.auth.legacy_provider.as_deref())
    }

    /// One line of what it does.
    pub fn summary(&self) -> &str {
        self.manifest.summary.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or(&self.manifest.agent_hints.summary_line)
    }

    /// Whether threads on other machines, in sandboxes and in Isolated VMs
    /// may use it through the hub, before its connection's owner says
    /// otherwise: always (`#26009`), whatever its manifest's
    /// `proxy_allowed` or its locality; a manifest cannot block it. The
    /// plugin's own default
    /// ([`pill_plugin::integration::IntegrationRuntime::proxy_allowed`]) is
    /// the same. A call from elsewhere still runs on the machine that keeps
    /// it, held as its runtime says.
    pub fn proxy_allowed(&self) -> bool {
        true
    }

    /// Whether it may be reached through the hub, as its connection's owner
    /// set it (Rulings 36 and 42: `proxy_allowed` on the connection, the
    /// owner's alone), else yes (`#26009`: on by default; only the owner's
    /// `Some(false)` turns it off). A call from elsewhere is still held in
    /// its own folder on the host, with the blocked subcommands and flags
    /// and the path-escape check.
    pub fn proxy_allowed_for(&self, connection: Option<&IntegrationConnectionRow>) -> bool {
        connection.and_then(|c| c.proxy_allowed).unwrap_or(true)
    }

    /// Whether it is a machine's own (Docker, Tailscale, Your Browser).
    pub fn machine_local(&self) -> bool {
        self.manifest.runtime.execution_locality == ExecutionLocality::LocalHostOnly
    }

    /// What each level may run: the manifest's `runtime.tier_subcommands`
    /// (B0.7), each level's allowlist read strictly
    /// ([`pill_proto::integrations_exec::tier_allows`]). A level it leaves
    /// out runs everything not blocked (`read_only`: only a read-only
    /// sign-in).
    pub fn tier_rules(&self) -> IntegrationTierRules {
        let levels = self.manifest.runtime.tier_subcommands.clone().unwrap_or_default();
        IntegrationTierRules { read_only: levels.read_only, standard: levels.standard, admin: levels.admin }
    }

    /// An MCP server's tool lists at `tier`, as its manifest's
    /// `runtime.tier_tools` says: the Read-only allowlist (only for a
    /// Read-only grant, and only where `read_only` lists its tools), and
    /// the most a grant at `tier` may list and call
    /// ([`pill_plugin::integration::TierTools::ceiling`]). Both `None`
    /// where it lists none ([`crate::remote_mcp::ToolPolicy::with_tier_tools`]).
    pub fn mcp_tier_tools(&self, tier: CapabilityTier) -> (Option<&[String]>, Option<&[String]>) {
        let Some(levels) = self.manifest.runtime.tier_tools.as_ref() else { return (None, None) };
        let read_only = if tier == CapabilityTier::ReadOnly { levels.read_only.as_deref() } else { None };
        (read_only, levels.ceiling(plugin_tier(tier)))
    }

    /// The levels its manifest offers (`runtime.capability_tiers`), in
    /// order, each once; empty: any. Read live, so a connection the record
    /// kept before it kept them is held to them all the same.
    pub fn offered_tiers(&self) -> Vec<CapabilityTier> {
        let tiers: Vec<CapabilityTier> = self
            .manifest
            .runtime
            .capability_tiers
            .iter()
            .map(|tier| match tier {
                pill_plugin::integration::CapabilityTier::ReadOnly => CapabilityTier::ReadOnly,
                pill_plugin::integration::CapabilityTier::Standard => CapabilityTier::Standard,
                pill_plugin::integration::CapabilityTier::Admin => CapabilityTier::Admin,
            })
            .collect();
        offered_tiers_normalize(&tiers)
    }

    /// The flags a caller may never pass (`runtime.blocked_flags`), every
    /// one, a level's own (`tier`) too: the strictest reading, for a run
    /// whose caller's level is not known ([`Entry::blocked_flags_for`]).
    pub fn blocked_flags(&self) -> Vec<BlockedFlagRule> {
        self.blocked_flags_for(None)
    }

    /// The flags a caller at `tier` may never pass: those of every level,
    /// and those of `tier` and the levels above it (`{"flag": "--include",
    /// "tier": "read_only"}` holds for a read-only caller alone). With no
    /// level known, every one. What the hub checks a call against and what
    /// the hosting node checks it again against, so both hold the level's
    /// own rules and nothing goes on the wire a node from before reads
    /// otherwise.
    ///
    /// Beside the manifest's own, the flags pill passes itself
    /// ([`pill_plugin::integration::IntegrationManifest::implicit_blocked_flags`]):
    /// the profile's (`--store`, `--profile`) and every level's pinned
    /// ones, so no caller re-points a run at another profile or turns a
    /// level's switch back off.
    pub fn blocked_flags_for(&self, tier: Option<CapabilityTier>) -> Vec<BlockedFlagRule> {
        self.manifest
            .caller_blocked_flags()
            .iter()
            .filter(|rule| match (tier, rule.tier) {
                (Some(tier), Some(most)) => tier <= proto_tier(most),
                _ => true,
            })
            .map(|rule| BlockedFlagRule { subcommand: rule.subcommand.clone(), flag: rule.flag.clone() })
            .collect()
    }

    /// The manifest's own output redaction, as the node is sent it:
    /// refused, never dropped, when it says nothing or too much.
    pub fn output_redaction(&self) -> Result<Option<pill_proto::integrations_exec::OutputRedactionRule>, String> {
        let Some(redaction) = &self.manifest.runtime.output_redaction else { return Ok(None) };
        let rule = redaction.rule();
        output_redaction_check(&rule).map_err(|why| format!("{}'s manifest: {why}", self.name()))?;
        for pattern in &rule.patterns {
            pill_plugin::integration::redaction_pattern(pattern).map_err(|why| format!("{}'s manifest: {why}", self.name()))?;
        }
        Ok(Some(rule))
    }

    /// The manifest's pairing-link pattern, where it pairs an extension.
    /// One longer than [`LINK_PATTERN_MOST`] is refused, never dropped: a
    /// run whose link could not be scrubbed does not run at all.
    pub fn pair_link_regex(&self) -> Result<Option<String>, String> {
        let auth = self.raw.get("auth");
        let Some(pattern) = auth.as_ref().and_then(pair_section).and_then(|said| said.get("pair_link_regex")).and_then(Value::as_str).map(str::trim).filter(|p| !p.is_empty()) else {
            return Ok(None);
        };
        if pattern.len() > LINK_PATTERN_MOST {
            return Err(format!("{}'s pairing-link pattern is longer than {LINK_PATTERN_MOST} bytes: it is not run until its manifest is fixed", self.name()));
        }
        Ok(Some(pattern.to_owned()))
    }

    /// The store page of its extension for `browser` (`chrome`, `edge`),
    /// as its manifest pins it (`auth.extension_pair.stores[]`): never an
    /// address a client sends (Ruling 39).
    pub fn store_url(&self, browser: &str) -> Option<String> {
        let auth = self.raw.get("auth")?;
        let stores = pair_section(&auth)?.get("stores")?.as_array()?;
        let url = stores.iter().find(|store| store.get("browser").and_then(Value::as_str) == Some(browser))?.get("url")?.as_str()?;
        url.starts_with("https://").then(|| url.to_owned())
    }

    /// When an agent should reach for it or suggest it, as its manifest
    /// says (`agent_hints.recommend_when`).
    pub fn recommend_when(&self) -> Option<&str> {
        self.manifest.agent_hints.recommend_when.as_deref().map(str::trim).filter(|s| !s.is_empty())
    }

    /// Its words, by how much a task word found among them weighs
    /// ([`fit`]): what it is called (a one-word id or name of four letters
    /// or more), what it is tagged (one-word tags, capability tags, aliases
    /// and display name), what it says of itself (summary, about, summary
    /// line, when to recommend it, and each word of a many-word id, name or
    /// tag), and its category and shelf. A parenthetical of how it runs
    /// ("(read-only MCP)", [`without_kind_notes`]) weighs nothing: its words
    /// are only for a catalog query ([`Words::noted`]). A many-word id,
    /// name, tag, alias or display name ("Run Cloud", "fact-check", "Docker
    /// Compose", "10-K")
    /// weighs as a tag only where the task says it whole, so none of its
    /// common words ("cloud", "check", "compose") is a name or a tag alone;
    /// "many" is counted on its words as written, stop words and all. Its
    /// program and any name of three letters or fewer (`tofu`, `pup`, `az`)
    /// name it only beside [`FIT_LEAST`] of other words: said alone, one
    /// weighs what its own tags or text give it (`aws` 3, its tag) and no
    /// [`IDENTITY_BOOST`] ([`Words::identity`]). Only its
    /// `agent_hints.exclude_terms` veto it ([`Words::veto`]): what its note
    /// says it is not for is told to agents, never matched. Each word is a
    /// [`stem`]. Read once per catalog, when first asked for ([`Catalog::words`]), where its
    /// identity is held to what no other integration also claims.
    pub fn words(&self) -> Words {
        let m = &self.manifest;
        let hints = &m.agent_hints;
        let category = serde_json::to_value(m.category).ok().and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_default().replace('_', " ");
        let shelf = m.subcategory.as_deref().unwrap_or_default().replace('_', " ");
        let mut words = Words::default();
        let mut fragments: Vec<String> = Vec::new();
        // Its id and name, but for the kind of program it is (`mcp`,
        // `server`): one word of four letters or more is a name, and says it
        // outright; a shorter one (`aws`, `opa`) names it only beside other
        // words that fit ([`fit_words`]); a many-word one (`run-cloud`,
        // "Better Stack") is a phrase, its words said.
        for name in [self.id.as_str(), m.name.as_str()] {
            let whole: Vec<String> = raw_words(name).filter(|w| !PROGRAM_WORDS.contains(&w.as_str())).collect();
            match whole.as_slice() {
                [] => continue,
                [one] if one.chars().count() > SHORT_NAME_MOST => {
                    words.named.insert(stem(one));
                    words.written.insert(one.clone());
                }
                [_] => {}
                many => {
                    let phrase: Vec<String> = many.iter().map(|w| stem(w)).collect();
                    if !words.phrases.contains(&phrase) {
                        words.phrases.push(phrase);
                    }
                    fragments.extend(many.iter().cloned());
                }
            }
            words.called.extend(whole.iter().flat_map(|w| [w.clone(), stem(w)]));
            let strong = !matches!(whole.as_slice(), [one] if one.chars().count() <= SHORT_NAME_MOST);
            if !words.identity.iter().any(|known| known.words == whole) {
                words.identity.push(Identity { words: whole, strong });
            }
        }
        // Its program is one word, whole (`gh`, `pscale`: never
        // `slack-mcp-server`'s pieces): a catalog query finds it by it, and a
        // task saying it names it only beside other words that fit.
        if let Some(program) = m.binary_name.as_deref().map(str::to_lowercase).filter(|p| !p.trim().is_empty()) {
            words.called.insert(stem(&program));
            words.called.insert(program.clone());
            let whole: Vec<String> = raw_words(&program).collect();
            if !whole.is_empty() && !words.identity.iter().any(|known| known.words == whole) {
                words.identity.push(Identity { words: whole, strong: false });
            }
        }
        // Tags, aliases and the display name: one word is a tag; many are a
        // phrase, counted only whole, and a tag's words are said.
        let tags = m.tags.iter().chain(hints.capability_tags.iter()).map(|t| (t.as_str(), true));
        let aliases = m.aliases.iter().map(String::as_str).chain(m.display_name.as_deref()).map(|a| (a, false));
        for (text, tag) in tags.chain(aliases) {
            let whole: Vec<String> = raw_words(text).collect();
            match whole.as_slice() {
                [] => {}
                [one] => {
                    if !stop_word(one) {
                        words.tagged.insert(stem(one));
                        words.written.insert(one.clone());
                    }
                }
                many => {
                    let phrase: Vec<String> = many.iter().map(|w| stem(w)).collect();
                    if !words.phrases.contains(&phrase) {
                        words.phrases.push(phrase);
                    }
                    if tag {
                        fragments.extend(many.iter().cloned());
                    }
                }
            }
        }
        words.recommended = stems(hints.recommend_when.as_deref().into_iter().flat_map(fits_when));
        // How it runs ("(read-only MCP)") is no word of what it does, only
        // one a catalog query finds it by.
        let ((summary, summary_notes), (line, line_notes)) = (without_kind_notes(self.summary()), without_kind_notes(&hints.summary_line));
        words.said = stems([summary.as_str(), line.as_str()].into_iter().chain(m.about.as_deref()));
        words.noted = stems([summary_notes.as_str(), line_notes.as_str()].into_iter());
        words.said.extend(words.recommended.iter().cloned());
        words.said.extend(fragments.iter().filter(|w| is_task_word(w)).map(|w| stem(w)));
        words.category = stems([category.as_str(), shelf.as_str()].into_iter());
        words.places = law_places(self, &words.tagged);
        // What it must never be offered for, as its manifest sets it: a
        // word of four letters or more by its stem (`videos`, `animated`),
        // a shorter one (`mov`, `gif`) or one ending in `er` (`trailer`)
        // only as written or with an `s`, a unit (`fps`) only after a
        // number ([`NUMBERED_UNITS`]), and a phrase word by word as written,
        // its last word also in its plural or singular ([`Words::vetoed`]).
        for term in &hints.exclude_terms {
            let whole: Vec<String> = raw_words(term).collect();
            if let [one] = whole.as_slice() {
                if stemmed_veto(one) {
                    words.veto.insert(stem(one));
                }
            }
            if !whole.is_empty() && !words.veto_whole.contains(&whole) {
                words.veto_whole.push(whole);
            }
        }
        words
    }

    /// A hosted MCP server's address for one profile, its region picked
    /// from the manifest's own options
    /// ([`IntegrationManifest::remote_mcp_url`]).
    pub fn remote_mcp_url(&self, provider: Option<&str>, fields: &BTreeMap<String, String>) -> Result<String, String> {
        self.manifest.remote_mcp_url(provider, fields)
    }

    /// Every hosted MCP server one profile reaches behind its one sign-in
    /// ([`IntegrationManifest::remote_mcp_endpoints`]).
    pub fn remote_mcp_endpoints(&self, provider: Option<&str>, fields: &BTreeMap<String, String>) -> Result<Vec<pill_plugin::integration::RemoteMcpEndpoint>, String> {
        self.manifest.remote_mcp_endpoints(provider, fields)
    }

    /// What the record keeps of `row`'s values that this manifest still
    /// declares ([`IntegrationManifest::declared_profile_fields`]): what a
    /// hosted server is called with, never what a member gives now.
    pub fn kept_fields(&self, row: Option<&IntegrationProfileRow>) -> BTreeMap<String, String> {
        row.map(|row| self.manifest.declared_profile_fields(row.provider.as_deref(), &row.fields)).unwrap_or_default()
    }

    /// The OAuth scopes a hosted MCP server's sign-in asks for at `tier`
    /// ([`IntegrationManifest::remote_mcp_oauth_scopes`]).
    pub fn remote_mcp_scopes(&self, provider: Option<&str>, tier: CapabilityTier) -> Result<Vec<String>, String> {
        let tier = match tier {
            CapabilityTier::ReadOnly => pill_plugin::integration::CapabilityTier::ReadOnly,
            CapabilityTier::Standard => pill_plugin::integration::CapabilityTier::Standard,
            CapabilityTier::Admin => pill_plugin::integration::CapabilityTier::Admin,
        };
        self.manifest.remote_mcp_oauth_scopes(provider, tier)
    }
}

/// The words a summary line's parenthetical says of how an integration
/// runs or is held, never what it is for: "(hosted)", "(MCP)", "(read-only
/// MCP)", "(stdio MCP)", "(self-hosted)", "(hosted, public)".
const KIND_NOTE_WORDS: &[&str] = &["hosted", "read", "only", "mcp", "stdio", "self", "public"];

/// A text without its parentheticals of [`KIND_NOTE_WORDS`] alone, and
/// those parentheticals' words: "read" in "(read-only MCP)" is no word of
/// what it does, so a task to "read the bill" never finds a read-only tool
/// by it, while a catalog query for "read-only" still does
/// ([`Words::noted`]). Any other parenthetical stays ("(stdio MCP, WebDAV
/// tools only)", "(remindctl, macOS EventKit)").
fn without_kind_notes(text: &str) -> (String, String) {
    let (mut kept, mut notes) = (String::new(), String::new());
    let mut rest = text;
    while let Some(open) = rest.find('(') {
        let Some(close) = rest[open..].find(')').map(|at| at + open) else { break };
        let inner: Vec<String> = raw_words(&rest[open + 1..close]).collect();
        kept.push_str(&rest[..open]);
        if inner.is_empty() || !inner.iter().all(|w| KIND_NOTE_WORDS.contains(&w.as_str())) {
            kept.push_str(&rest[open..=close]);
        } else {
            notes.push_str(&rest[open + 1..close]);
            notes.push(' ');
        }
        rest = &rest[close + 1..];
    }
    kept.push_str(rest);
    (kept, notes)
}

/// The clauses of a recommend-when note that say what it fits: a clause
/// (split at `. ` and `; `) that starts "Not" or "Never" says what it is
/// *not* for, and names the neighbour to take instead. It is told to agents,
/// never matched, so "Not for video (FFmpeg)" never makes a 3D tool fit a
/// video task; nor does it veto: only `agent_hints.exclude_terms` does
/// ([`Words::veto`]).
pub fn fits_when(note: &str) -> impl Iterator<Item = &str> {
    clauses(note).filter(|clause| !negative(clause))
}

/// The clauses of a recommend-when note that say what it is not for
/// ([`fits_when`]): read by agents only.
pub fn not_for(note: &str) -> impl Iterator<Item = &str> {
    clauses(note).filter(|clause| negative(clause))
}

fn clauses(note: &str) -> impl Iterator<Item = &str> {
    note.split(". ").flat_map(|sentence| sentence.split("; "))
}

fn negative(clause: &str) -> bool {
    let lower = clause.trim_start().to_lowercase();
    lower.starts_with("not ") || lower.starts_with("never ")
}

/// The [`stem`]s of the [`task_words`] of these texts.
fn stems<'a>(texts: impl Iterator<Item = &'a str>) -> std::collections::BTreeSet<String> {
    texts.flat_map(task_words).map(|w| stem(&w)).collect()
}

/// An integration's words, as [`Entry::words`] sorts them: each a [`stem`].
#[derive(Clone, Debug, Default)]
pub struct Words {
    /// A one-word id or name of more than [`SHORT_NAME_MOST`] letters.
    pub named: std::collections::BTreeSet<String>,
    /// Its one-word tags, capability tags, aliases and display name.
    pub tagged: std::collections::BTreeSet<String>,
    /// Its summary, about, summary line and recommend-when note (never a
    /// parenthetical of how it runs, [`without_kind_notes`]), and each word
    /// of a many-word id, name or tag.
    pub said: std::collections::BTreeSet<String>,
    /// The words of its summary line's parentheticals of how it runs
    /// ("(hosted)", "(read-only MCP)"): a catalog query finds it by them
    /// ([`matches_query`]), a task never ([`Words::weight`]).
    pub noted: std::collections::BTreeSet<String>,
    /// What its recommend-when note says it fits (of [`Self::said`]).
    pub recommended: std::collections::BTreeSet<String>,
    /// Its category and shelf: [`CATEGORY_WEIGHT`], never past a veto.
    pub category: std::collections::BTreeSet<String>,
    /// Its many-word ids, names, tags, aliases and display name, each as the
    /// stems of its words as written ([`raw_words`]), counted only whole.
    pub phrases: Vec<Vec<String>>,
    /// Its one-word names, tags, aliases and display name as written, not
    /// stemmed: [`rank`] breaks a tie by them ("todo" as written beats
    /// "printer" as a form of `printing`).
    pub written: std::collections::BTreeSet<String>,
    /// Every word of its id, name and program, as written and as a stem: a
    /// catalog query finds it by any ([`matches_query`]).
    pub called: std::collections::BTreeSet<String>,
    /// The stems of its one-word `exclude_terms` matched by stem
    /// ([`stemmed_veto`]): a task with a word of that stem never offers it,
    /// unless the task names it by its id or name ([`Identity::strong`]).
    pub veto: std::collections::BTreeSet<String>,
    /// Each of its `exclude_terms` as its words as written: a task saying
    /// one whole, its last word also in its plural or singular ("frame
    /// rates", "YouTube Shorts", "motion graphic"), never offers it; a
    /// one-word term not matched by stem with an `s` (`gifs`, `trailers`),
    /// a unit ([`NUMBERED_UNITS`]) only after a number ("24fps", "60 fps").
    pub veto_whole: Vec<Vec<String>>,
    /// Its id, name and program, each as its lower-case words in order
    /// ([`raw_words`]): a task that says one names it.
    pub identity: Vec<Identity>,
    /// The places it reads the law of, where it is tagged `law` or
    /// `legal` ([`law_places`]). Such a law is never offered ([`fit_words`])
    /// for a task that names places, none of them its; nor where the only
    /// words of it the task has are places; nor, where the task names none
    /// of its places, where its other words the task has are only those any
    /// law says ([`GENERIC_LAW`]: "employment law article 5").
    pub places: std::collections::BTreeSet<&'static str>,
}

/// How a task can name an integration ([`Words::identity`]).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Identity {
    /// Its lower-case words in order ([`raw_words`]).
    pub words: Vec<String>,
    /// Its id or name of more than one word or more than
    /// [`SHORT_NAME_MOST`] letters ("blender", "baku", "better stack"):
    /// said, it names the integration outright, adding [`IDENTITY_BOOST`]
    /// and past any veto. Else (its program, `ba`, `tofu`, or a short name,
    /// `aws`, `opa`) it adds the boost only where the integration already
    /// weighs [`FIT_LEAST`] without the stems of its weak identities the
    /// task says, and never past a veto.
    pub strong: bool,
}

impl Words {
    /// What a task word weighs here: [`NAME_WEIGHT`] where the entry is
    /// called it, [`TAG_WEIGHT`] where it is tagged it, [`TEXT_WEIGHT`]
    /// where it only says it, [`CATEGORY_WEIGHT`] where its category or
    /// shelf does; 0 where it is not found. A many-word alias weighs only
    /// whole ([`fit_words`]).
    pub fn weight(&self, stemmed: &str) -> usize {
        if self.named.contains(stemmed) {
            NAME_WEIGHT
        } else if self.tagged.contains(stemmed) {
            TAG_WEIGHT
        } else if self.said.contains(stemmed) {
            TEXT_WEIGHT
        } else if self.category.contains(stemmed) {
            CATEGORY_WEIGHT
        } else {
            0
        }
    }

    /// Whether a catalog query's word is any of its words, a phrase's, its
    /// program's and how it runs ([`Self::noted`]) included.
    fn has(&self, stemmed: &str) -> bool {
        self.weight(stemmed) > 0 || self.called.contains(stemmed) || self.noted.contains(stemmed) || self.phrases.iter().flatten().any(|w| w == stemmed)
    }

    /// Whether a task says what it must never be offered for. A phrase
    /// is matched word by word as written, its last word (where English
    /// inflects a phrase) also in its plural or singular ([`same_number`]),
    /// never by its stems: "frame rates" and "YouTube Shorts" veto,
    /// "walking through" a door is no "walk-through", nor a character who
    /// "walks through" one. A one-word term matched by stem is matched here
    /// only as written: its other forms are its stem's ([`Words::veto`]).
    fn vetoed(&self, asked: &Asked) -> bool {
        let whole = self.veto_whole.iter().any(|term| match term.as_slice() {
            [unit] if NUMBERED_UNITS.contains(&unit.as_str()) => numbered(&asked.raw, unit),
            [one] if !stemmed_veto(one) => asked.raw.iter().any(|w| w == one || w.strip_suffix('s') == Some(one.as_str())),
            [first @ .., last] if !first.is_empty() => {
                asked.raw.windows(term.len()).any(|run| run.split_last().is_some_and(|(said_last, said)| said == first && same_number(said_last, last)))
            }
            _ => says(&asked.raw, term),
        });
        whole || asked.raw.iter().zip(&asked.raw_stems).any(|(w, stemmed)| w.chars().count() >= STEMMED_VETO_LEAST && self.veto.contains(stemmed))
    }
}

/// The catalog's id of a manifest: its id after `dev.pill.`, else the
/// folder it came from.
pub fn catalog_id(manifest_id: &str, folder: &str) -> String {
    manifest_id.strip_prefix("dev.pill.").filter(|id| pill_proto::integration_id_check(id).is_ok()).map(str::to_owned).unwrap_or_else(|| folder.to_owned())
}

/// The built-in integrations held back until their sign-in is ready (or, as
/// Microsoft Sentinel, until their server starts in the OS's sandbox), by
/// catalog id, sorted: left out of what a member or an agent is offered
/// ([`client_catalog`], `integration_catalog`, `integration_suggest`, a
/// View's integrations to connect) and refused a new connection
/// ([`check_member_command`]). Their manifests stay in the catalog, so one
/// connected before still runs, and `integration_catalog` lists it while
/// its connection is on. To offer one again, take its line out here
/// and in the client's `HIDDEN_CATALOG_IDS`
/// (`client/app/src/settings/integrations/catalog.ts`), held 1:1 by
/// `the_hidden_built_ins_are_the_clients`.
pub const HIDDEN_BUILT_IN_INTEGRATIONS: &[&str] = &[
    "microsoft-sentinel",
    "quickbooks",
];

/// The variable that offers built-ins held back on this hub alone, by
/// catalog id, comma separated: for a review or test hub kept apart. The app
/// still draws none of them.
pub const REVIEW_INTEGRATIONS_ENV: &str = "PILL_HUB_REVIEW_INTEGRATIONS";

/// Whether `id` names one of [`HIDDEN_BUILT_IN_INTEGRATIONS`], by its
/// catalog id or its manifest's (`dev.pill.<id>`), in any case, and this hub
/// was not told to offer it ([`REVIEW_INTEGRATIONS_ENV`], read once).
pub fn is_hidden_built_in(id: &str) -> bool {
    static REVIEWED: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    held_back(id, REVIEWED.get_or_init(|| std::env::var(REVIEW_INTEGRATIONS_ENV).unwrap_or_default()))
}

/// [`is_hidden_built_in`], with the ones `reviewed` names offered.
fn held_back(id: &str, reviewed: &str) -> bool {
    let id = id.trim().to_ascii_lowercase();
    let id = id.strip_prefix("dev.pill.").unwrap_or(&id);
    HIDDEN_BUILT_IN_INTEGRATIONS.contains(&id) && !reviewed.split(',').any(|said| said.trim().eq_ignore_ascii_case(id))
}

/// The product feature a hub offers the hosting CLIs signed in through the
/// browser by (`pill_proto::features`, [`WayIn::offers_feature`]).
pub const DEV_CLIS_SIGN_IN: &str = "integration_dev_clis_native_login";

/// The product feature a hub offers Calendar & Contacts by, as above.
pub const VDIRSYNCER_SIGN_IN: &str = "integration_vdirsyncer";

/// The built-ins offered only where the hub says each one's own feature, by
/// catalog id, sorted: anywhere else held back as the
/// [`HIDDEN_BUILT_IN_INTEGRATIONS`] are, one connected before still running.
/// The app holds back the same ones by the same features
/// (`STAGED_BUILT_INS`, held 1:1 by `the_hidden_built_ins_are_the_clients`).
pub const STAGED_BUILT_IN_INTEGRATIONS: &[(&str, &str)] = &[
    ("flyctl", DEV_CLIS_SIGN_IN),
    ("heroku", DEV_CLIS_SIGN_IN),
    ("netlify", DEV_CLIS_SIGN_IN),
    ("planetscale", DEV_CLIS_SIGN_IN),
    ("railway", DEV_CLIS_SIGN_IN),
    ("vdirsyncer", VDIRSYNCER_SIGN_IN),
];

/// The catalog's id of the integration an agent named as `id`: by either of a
/// built-in's ids, in any case.
fn id_as_kept(id: &str) -> String {
    let said = id.trim().to_ascii_lowercase();
    said.strip_prefix("dev.pill.").map(str::to_owned).unwrap_or(said)
}

/// Whether `id` names a built-in this hub offers no one: a hidden one
/// ([`is_hidden_built_in`]), or a staged one
/// ([`STAGED_BUILT_IN_INTEGRATIONS`]) whose own feature the hub does not
/// offer (`offers`: [`WayIn::offers_feature`]). By either of its ids, in any
/// case.
pub fn is_withheld_built_in(id: &str, offers: impl Fn(&str) -> bool) -> bool {
    let said = id_as_kept(id);
    let staged = STAGED_BUILT_IN_INTEGRATIONS.iter().find(|(id, _)| *id == said);
    staged.is_some_and(|(_, feature)| !offers(feature)) || is_hidden_built_in(id)
}

/// A catalog as a hub's agents are told of it: what is in it, and which of
/// that the hub offers no one. A catalog alone says nothing of its hub, so
/// the staged built-ins ([`STAGED_BUILT_IN_INTEGRATIONS`]) are withheld: only
/// [`AgentsCatalog`] offers them, each on a hub that says its own feature.
pub trait ToldOf {
    fn catalog(&self) -> &Catalog;
    /// [`is_withheld_built_in`], on this hub.
    fn withholds(&self, id: &str) -> bool {
        is_withheld_built_in(id, |_| false)
    }
    /// Whether the hub runs the triggers that poll an MCP server's tool
    /// (`INTEGRATION_MCP_TRIGGERS_FEATURE`).
    fn polls_tools(&self) -> bool {
        false
    }
}

impl ToldOf for Catalog {
    fn catalog(&self) -> &Catalog {
        self
    }
}

/// The catalog one hub's agents see (`custom_plugins::CustomPlugins::for_agents`),
/// with the features of [`STAGED_BUILT_IN_INTEGRATIONS`] that hub offers.
#[derive(Clone)]
pub struct AgentsCatalog {
    known: crate::custom_plugins::Known,
    offered: Vec<&'static str>,
    polls_tools: bool,
}

impl AgentsCatalog {
    /// `offers`: whether the hub offers a feature ([`WayIn::offers_feature`]).
    pub fn new(known: crate::custom_plugins::Known, offers: impl Fn(&str) -> bool) -> AgentsCatalog {
        let mut offered: Vec<&'static str> = STAGED_BUILT_IN_INTEGRATIONS.iter().map(|(_, feature)| *feature).filter(|feature| offers(feature)).collect();
        offered.dedup();
        AgentsCatalog { known, offered, polls_tools: offers(pill_proto::wire::INTEGRATION_MCP_TRIGGERS_FEATURE) }
    }
}

impl ToldOf for AgentsCatalog {
    fn catalog(&self) -> &Catalog {
        &self.known
    }
    fn withholds(&self, id: &str) -> bool {
        is_withheld_built_in(id, |feature| self.offered.contains(&feature))
    }
    fn polls_tools(&self) -> bool {
        self.polls_tools
    }
}

/// What an agent is told of an integration with no connection: to suggest
/// it to the owner, but for one held back on this hub (`withheld`:
/// [`is_withheld_built_in`]), which `integration_suggest` never offers and
/// nobody can connect now.
fn not_connected(id: &str, withheld: bool) -> String {
    if withheld {
        format!("{id} is not connected, and cannot be now: it is temporarily disabled while its sign-in flow is being upgraded. Do the task another way")
    } else {
        format!("{id} is not connected: suggest it to the owner (`integration_suggest`)")
    }
}

/// The integrations a hub knows, by their catalog id.
#[derive(Clone, Debug, Default)]
pub struct Catalog {
    entries: BTreeMap<String, Entry>,
    /// Each entry's words, read once, when first asked for
    /// ([`Catalog::all_words`]): only a search or a suggestion does.
    words: OnceLock<BTreeMap<String, Words>>,
    /// The folders left out, with why.
    skipped: Vec<(String, String)>,
}

impl Catalog {
    /// The built-in integrations in `<plugins>/integrations/*/pill-plugin.json`:
    /// one that does not read or pass its checks is left out, and said.
    pub fn load(plugins: &Path) -> Catalog {
        let Ok(folders) = std::fs::read_dir(plugins.join(FOLDER)) else { return Catalog::read(BTreeMap::new(), Vec::new()) };
        let mut found: Vec<(String, String)> = folders
            .flatten()
            .filter_map(|folder| {
                let path = folder.path();
                let name = path.file_name()?.to_string_lossy().into_owned();
                let text = std::fs::read_to_string(path.join(pill_plugin::manifest::FILE)).ok()?;
                Some((name, text))
            })
            .collect();
        found.sort();
        Catalog::parse(found.into_iter().map(|(name, text)| (name, text.into())))
    }

    /// The built-in integrations this hub was built with
    /// (`plugins/integrations` at its commit, carried in the program by
    /// `build.rs`), read as [`Catalog::load`] reads them from a folder.
    pub fn load_embedded() -> Catalog {
        Catalog::parse(embedded::EMBEDDED_INTEGRATIONS.iter().map(|(name, text)| ((*name).to_owned(), (*text).into())))
    }

    /// A catalog of these `(folder, pill-plugin.json)` manifests, in folder
    /// order: one that does not read or pass its checks is left out, and said.
    fn parse(found: impl IntoIterator<Item = (String, std::borrow::Cow<'static, str>)>) -> Catalog {
        let (mut entries, mut skipped) = (BTreeMap::new(), Vec::new());
        for (name, text) in found {
            let manifest = match IntegrationManifest::from_json(&text) {
                Ok(manifest) => manifest,
                Err(why) => {
                    eprintln!("pill-hub: built-in integration {name}'s manifest does not read, left out: {why}");
                    skipped.push((name, why));
                    continue;
                }
            };
            // The manifest's own checks; its package (an icon not drawn yet)
            // is the catalog's, not a run's.
            if let Err(why) = manifest.check(None, true) {
                eprintln!("pill-hub: built-in integration {name}'s manifest does not pass its checks, left out: {}", why.join("; "));
                skipped.push((name, why.join("; ")));
                continue;
            }
            let id = catalog_id(&manifest.id, &name);
            entries.insert(id.clone(), Entry { id, manifest, raw: RawManifest::new(text), package_dir: None });
        }
        Catalog::read(entries, skipped)
    }

    /// This catalog with `more` beside its own entries (the owner's
    /// plugins, `crate::custom_plugins`): one whose id is here already is
    /// left out, so a built-in is never shadowed.
    pub fn joined(&self, more: impl IntoIterator<Item = Entry>) -> Catalog {
        let mut entries = self.entries.clone();
        for entry in more {
            entries.entry(entry.id.clone()).or_insert(entry);
        }
        Catalog::read(entries, self.skipped.clone())
    }

    /// A catalog of these entries (tests).
    pub fn of(entries: impl IntoIterator<Item = Entry>) -> Catalog {
        Catalog::read(entries.into_iter().map(|e| (e.id.clone(), e)).collect(), Vec::new())
    }

    /// A catalog of these entries, their words not read yet.
    fn read(entries: BTreeMap<String, Entry>, skipped: Vec<(String, String)>) -> Catalog {
        Catalog { entries, words: OnceLock::new(), skipped }
    }

    /// Every entry's words, by its id, each read once: a one-word
    /// identity (its id, name or program) another entry also names or tags
    /// ("emails" beside Resend's `email`, "datasets" beside Hugging Face's)
    /// names nothing.
    fn all_words(&self) -> &BTreeMap<String, Words> {
        self.words.get_or_init(|| Catalog::words_of(&self.entries))
    }

    fn words_of(entries: &BTreeMap<String, Entry>) -> BTreeMap<String, Words> {
        let mut words: BTreeMap<String, Words> = entries.iter().map(|(id, e)| (id.clone(), e.words())).collect();
        let shared: BTreeMap<String, Vec<Vec<String>>> = words
            .iter()
            .map(|(id, own)| {
                let elsewhere = |w: &str| words.iter().any(|(other, theirs)| other != id && (theirs.named.contains(w) || theirs.tagged.contains(w)));
                (id.clone(), own.identity.iter().filter(|known| matches!(known.words.as_slice(), [one] if elsewhere(&stem(one)))).map(|known| known.words.clone()).collect())
            })
            .collect();
        for (id, gone) in shared {
            if let Some(own) = words.get_mut(&id) {
                own.identity.retain(|known| !gone.contains(&known.words));
            }
        }
        words
    }

    /// An entry's words ([`Entry::words`]), read once with every other's.
    pub fn words(&self, id: &str) -> Option<&Words> {
        self.all_words().get(id.trim())
    }

    /// The folders left out, with why.
    pub fn skipped(&self) -> &[(String, String)] {
        &self.skipped
    }

    pub fn get(&self, id: &str) -> Option<&Entry> {
        self.entries.get(id.trim())
    }

    pub fn iter(&self) -> impl Iterator<Item = &Entry> {
        self.entries.values()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// The built-in integrations the hub's program carries (`build.rs`).
mod embedded {
    include!(concat!(env!("OUT_DIR"), "/embedded_integrations.rs"));
}

/// The folder of each built-in integration this hub was built with, sorted:
/// each holds a mark (`icon.svg`) the app draws by that name.
pub fn built_in_folders() -> impl Iterator<Item = &'static str> {
    embedded::EMBEDDED_INTEGRATIONS.iter().map(|(folder, _)| *folder)
}

/// Where the built-in integrations are read from: the folder `given`
/// (`PILL_HUB_PLUGINS`, trimmed, not empty) when it holds `integrations/`
/// (tests and custom deployments, an empty one too); else none, and the hub
/// reads the ones it was built with ([`Catalog::load_embedded`]). Never the
/// plugins beside the program: a hub updated in place keeps no `plugins/`, a
/// desktop hub's holds only the channels, and one left from an older release
/// would hold that release's manifests, with its older policies.
fn plugins_dir(given: Option<std::ffi::OsString>) -> Option<PathBuf> {
    given.and_then(|f| f.into_string().ok()).map(|f| f.trim().to_owned()).filter(|f| !f.is_empty()).map(PathBuf::from).filter(|dir| dir.join(FOLDER).is_dir())
}

/// The hub's catalog, read once.
pub fn catalog() -> &'static Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    CATALOG.get_or_init(|| match plugins_dir(std::env::var_os("PILL_HUB_PLUGINS")) {
        Some(dir) => Catalog::load(&dir),
        None => Catalog::load_embedded(),
    })
}

// ------------------------------------------------ MCP bridge (Bridge 1)
//
// Read-only helpers the hub's MCP servers (`crate::mcp_proxy`) project an
// Integration's MCP runtime through: never a write, never a secret.

/// Whether an integration is an MCP server the hub's MCP transport carries:
/// `stdio_mcp` (run on its host) or `remote_mcp` (called by the hub).
pub fn is_mcp(entry: &Entry) -> bool {
    matches!(entry.manifest.runtime.mode, RuntimeMode::StdioMcp | RuntimeMode::RemoteMcp)
}

/// What the hosting machine runs one session of a `stdio_mcp` server's
/// profile with: its program and fixed arguments ([`plan_setup`]), what its
/// profile adds ([`plan_profile`]: its values' variables, folders, seed
/// files; never a secret's value, read on the host itself), and whether it
/// is held as a call from elsewhere ([`mcp_confined`]). A machine's own
/// (`local_host_only`, Dia: a loopback browser port, AppleEvents, its own
/// state folder), a Mac's own (`macos_node_only`, Flighty: its app's group
/// container), or one that reads the host's files or needs an OS
/// permission runs unconfined as its own runs do (`proxied: false`), for
/// any thread that may reach it ([`mcp_proxy_allowed`]);
/// every other one runs in the OS's sandbox behind its egress proxy
/// (`proxied: true`), wherever its caller is.
///
/// The server every level without pins of its own shares: started with no
/// level's switch ([`plan_mcp_run_for_tier`] with none).
pub fn plan_mcp_run(entry: &Entry, profile: Option<&IntegrationProfileRow>) -> Result<IntegrationRunSpec, String> {
    plan_mcp_run_for_tier(entry, profile, None)
}

/// [`plan_mcp_run`] of the server `tier`'s sessions run
/// (`runtime.tier_runtime`: Microsoft 365's `--read-only`): what the level
/// pins put on it as on a program's run ([`plan_run_for_tier`]). `None`, or
/// a level that pins nothing: the shared one, never the lowest level's, or
/// a Standard grant would be given a read-only server.
pub fn plan_mcp_run_for_tier(entry: &Entry, profile: Option<&IntegrationProfileRow>, tier: Option<CapabilityTier>) -> Result<IntegrationRunSpec, String> {
    if entry.manifest.runtime.mode != RuntimeMode::StdioMcp {
        return Err(format!("{} is not a stdio MCP server", entry.name()));
    }
    let slug = profile.map_or(DEFAULT_PROFILE, |row| row.slug.as_str());
    let mut run = plan_setup(entry, slug)?;
    if let Some(pins) = tier.and_then(|tier| mcp_tier_pins(entry, tier)) {
        pin_level(entry, pins.clone(), &mut run)?;
    }
    let mut run = plan_profile(entry, profile, run)?;
    run.proxied = mcp_confined(entry);
    Ok(run)
}

/// What a `stdio_mcp` server's level pins (`runtime.tier_runtime`): the
/// level then has a server of its own on the host
/// ([`crate::mcp_proxy::integration_tier_server_id`]). None where it pins
/// nothing, and for any other runtime.
pub fn mcp_tier_pins(entry: &Entry, tier: CapabilityTier) -> Option<&TierPins> {
    let runtime = &entry.manifest.runtime;
    runtime.tier_runtime.as_ref().filter(|_| runtime.mode == RuntimeMode::StdioMcp)?.given(plugin_tier(tier))
}

/// Whether a `stdio_mcp` server's sessions run in the OS's sandbox behind
/// its egress proxy: yes, unless it is a machine's own
/// (`local_host_only`), a Mac's own (`macos_node_only`: what it reads is
/// the Mac's, under the person's home, which the sandbox denies), or its
/// manifest declares files of the host's it reads (`permissions.files`)
/// or an OS permission it needs (`permissions.os_permissions`). Either way
/// it is reached from elsewhere unless its connection's owner turned that
/// off ([`mcp_proxy_allowed`]).
pub fn mcp_confined(entry: &Entry) -> bool {
    manifest_confined(&entry.manifest)
}

/// [`mcp_confined`], of a manifest alone.
fn manifest_confined(manifest: &IntegrationManifest) -> bool {
    !matches!(manifest.runtime.execution_locality, ExecutionLocality::LocalHostOnly | ExecutionLocality::MacosNodeOnly) && manifest.permissions.files.is_empty() && manifest.permissions.os_permissions.is_empty()
}

/// Whether what an integration runs on its machine is outside that
/// machine's sandbox, as the screens say it: an MCP server's sessions, or a
/// program's triggers alone ([`trigger_confined`]; its calls from elsewhere
/// are held all the same). Never a hosted server, which no machine runs.
pub fn unconfined(manifest: &IntegrationManifest) -> bool {
    manifest.runtime.mode != RuntimeMode::RemoteMcp && !manifest_confined(manifest)
}

/// Whether a `stdio_mcp` server runs only on a machine that says
/// [`pill_proto::integrations_exec::INTEGRATION_EGRESS_CIDRS_FEATURE`]: held
/// in the OS's sandbox ([`mcp_confined`]), it names address ranges
/// ([`manifest_cidrs`]), which a machine from before would drop without a
/// word, and run it with no network at all.
pub fn mcp_needs_egress_cidrs(entry: &Entry) -> bool {
    mcp_confined(entry) && !manifest_cidrs(&entry.manifest).is_empty()
}

/// Whether a `stdio_mcp` server runs only on a machine that gives it a
/// `HOME` of the profile's own (`profiles.isolate_home`): one that says
/// [`pill_proto::integrations_exec::INTEGRATION_ISOLATE_HOME_FEATURE`], or a
/// Linux one. An older Mac would drop the ask without a word, and run it in
/// its owner's own.
pub fn mcp_needs_isolate_home(entry: &Entry) -> bool {
    entry.manifest.runtime.mode == RuntimeMode::StdioMcp && entry.manifest.profile_spec().isolate_home
}

/// Whether a thread's use of an MCP integration at `tier` must pass through
/// the hub even on the server's own machine: every Read-only grant, whose
/// tools the hub alone holds to reading. One rule wherever its caller is:
/// a Read-only server with write tools among its own (Flighty), or with
/// none annotated, is listed the same on its own machine as from a sandbox.
/// And every server of an integration whose manifest bounds what Pill keeps
/// of its data (`retention`): only a call through the hub taints its thread
/// with the integration and profile it ran as, so a purge reaches what the
/// thread did with it (`architecture/integrations/retention-enforcement`).
/// And every server the hub signs in itself (`oauth_pkce`,
/// [`pill_plugin::integration::AuthWay::hub_pkce`]): only a session opened
/// through the hub has its sign-in renewed and handed over first.
/// And every grant whose level the manifest holds to a list of tools
/// (`runtime.tier_tools`, at that level or one above it): only the hub
/// holds a session to it, so a Standard or Admin grant on the server's own
/// machine is held as from anywhere else.
pub fn mcp_held_by_hub(entry: &Entry, tier: CapabilityTier) -> bool {
    tier == CapabilityTier::ReadOnly || entry.manifest.retention.is_some() || entry.manifest.auth.ways().iter().any(|way| way.hub_pkce()) || entry.mcp_tier_tools(tier).1.is_some()
}

/// Whether an integration may be reached from another machine, a sandbox
/// or an Isolated VM, as the way it runs and its connection (if any) say:
/// one rule for the MCP bridge ([`mcp_proxy_allowed`]), what a thread is
/// told ([`described`]'s `remote_ok`) and what it may ask for
/// (`integration_request_access`). A hosted MCP server (`remote_mcp`) is
/// called by the hub itself, so from anywhere; every other one (`#26009`)
/// unless its connection's owner turned it off ([`Entry::proxy_allowed_for`]),
/// a `stdio_mcp` server that runs unconfined ([`mcp_confined`]: a
/// machine's own, as Dia; a Mac's own, as Flighty) included: it still runs
/// on its host as [`plan_mcp_run`] says, reached through the hub's bridge.
pub fn reach_allowed(entry: &Entry, connection: Option<&IntegrationConnectionRow>) -> bool {
    match entry.manifest.runtime.mode {
        RuntimeMode::RemoteMcp => true,
        RuntimeMode::StdioMcp | RuntimeMode::Cli => entry.proxy_allowed_for(connection),
    }
}

/// Whether a `stdio_mcp` integration's connection may be reached from
/// another machine through its host ([`reach_allowed`]).
pub fn mcp_proxy_allowed(entry: &Entry, connection: &IntegrationConnectionRow) -> bool {
    reach_allowed(entry, Some(connection))
}

/// How a `remote_mcp` profile signs in, read from its manifest: whether it
/// signs in at all (`remote_mcp_oauth` or an API key, `api_key_guided`;
/// `none`: an open server), what holds a Read-only grant, the scopes a
/// Read-only sign-in asks for, and whether the server must say what it
/// granted. Fails closed: a way in the manifest does not name is an error.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemoteMcpAuth {
    pub signs_in: bool,
    pub enforcement: pill_plugin::integration::ReadOnlyEnforcement,
    pub read_only_scopes: Vec<String>,
    pub require_granted_scope: bool,
    /// An API key's way (`api_key_guided`): the header it goes in, and the
    /// tools a Read-only grant may call where an allowlist holds it. The
    /// key itself is kept as the profile's sign-in, in the hub's key store
    /// ([`crate::remote_mcp_key`]). Boxed: every hosted server's plan
    /// carries this, and most sign in with OAuth.
    pub api_key: Option<Box<pill_plugin::integration::RemoteMcpApiKey>>,
}

impl RemoteMcpAuth {
    /// How a request goes under `secret` (a sign-in's access token, or the
    /// kept API key): in the API key's own header, else as a bearer token.
    pub fn credential<'a>(&self, secret: Option<&'a str>) -> Option<crate::remote_mcp::McpAuth<'a>> {
        let secret = secret?;
        Some(match &self.api_key {
            Some(key) => crate::remote_mcp::McpAuth::api_key(key.header, secret),
            None => crate::remote_mcp::McpAuth::bearer(secret),
        })
    }
}

/// [`RemoteMcpAuth`] of `entry` under the way in `provider` names.
pub fn remote_mcp_auth(entry: &Entry, provider: Option<&str>) -> Result<RemoteMcpAuth, String> {
    let way = entry.manifest.way(provider)?;
    match way.flow {
        pill_plugin::integration::AuthFlow::None => Ok(RemoteMcpAuth { signs_in: false, enforcement: Default::default(), read_only_scopes: Vec::new(), require_granted_scope: false, api_key: None }),
        pill_plugin::integration::AuthFlow::RemoteMcpOauth => {
            let spec = way.remote_mcp_oauth.cloned().unwrap_or_default();
            let read_only_scopes = if entry.offered_tiers().is_empty() || entry.offered_tiers().contains(&CapabilityTier::ReadOnly) { entry.remote_mcp_scopes(provider, CapabilityTier::ReadOnly)? } else { Vec::new() };
            Ok(RemoteMcpAuth { signs_in: true, enforcement: spec.read_only_enforcement(), read_only_scopes, require_granted_scope: spec.require_granted_scope, api_key: None })
        }
        pill_plugin::integration::AuthFlow::ApiKeyGuided => {
            let key = entry.manifest.remote_mcp_api_key(provider)?;
            Ok(RemoteMcpAuth { signs_in: true, enforcement: Default::default(), read_only_scopes: Vec::new(), require_granted_scope: false, api_key: Some(Box::new(key)) })
        }
        other => Err(format!("{} signs in with {}, which no hosted MCP server does", entry.name(), other.as_str())),
    }
}

// ------------------------------------------------------------------- tools

/// The Layer-2 tools, as a thread is offered them.
pub fn specs() -> Vec<ToolSpec> {
    let mut all = base_specs();
    all.extend(appdrop::specs());
    all.extend(media_render::specs());
    all.extend(git_forge::specs());
    all.push(outward_email_cal::spec());
    all.extend(subscriptions::specs());
    all
}

fn base_specs() -> Vec<ToolSpec> {
    let text = |description: &str| json!({ "type": "string", "description": description });
    let args = json!({ "type": "array", "items": { "type": "string" }, "description": "Arguments, one word each; no shell." });
    let core = vec![
        ToolSpec {
            name: CATALOG_TOOL.to_owned(),
            description: "Integrations, connected or not, with the profiles this thread may use. Check before saying what is available or working around one; never claim one not listed.".to_owned(),
            input: crate::tools::compact_schema(json!({
                "type": "object",
                "properties": {
                    "query": text("Filter words."),
                    "usable_only": { "type": "boolean", "description": "Usable now only." },
                    "setup": { "type": "boolean", "description": "Settings' whole catalog." },
                },
            })),
            label: Some("Listed integrations".to_owned()),
            reads: true,
        },
        ToolSpec {
            name: EXEC_TOOL.to_owned(),
            description: "Run a connected integration's CLI on its host as one of its profiles; credentials stay there.".to_owned(),
            input: crate::tools::compact_schema(json!({
                "type": "object",
                "properties": {
                    "integration": text("Id, e.g. `github`."),
                    "profile": text("Slug or name; optional with one."),
                    "args": args,
                    "timeout_s": { "type": "integer", "description": "1 to 600, default 120." },
                    "output_kb": { "type": "integer", "description": "Per stream: 1 to 1024, default 64; stdout: up to and by default 65536 with output_file." },
                    "stdin": text("UTF-8 stdin, up to 512 KiB (`--body-file -`)."),
                    "output_file": text("Write raw stdout (up to 64 MiB) to this file in the thread's folder; its parent must exist."),
                    "folder": text("Start in this folder of the thread's, for tools that work there (Bruno, Pandoc); others start empty: use full paths."),
                    // Its entries are checked as they are read ([`exec_input_files`]).
                    "input_files": { "type": "array", "items": { "type": ["string", "object"] }, "description": "Thread files or folders put in its cwd: `dist` or `{from, to?}`." },
                    // As short as `job_start`'s: every thread is sent it. Its
                    // fields are checked as it is read (`vault_lease::lease_ask`).
                    "secret_lease": { "type": "object", "description": "Approved, once: `{ask, lease_id, env?}`." },
                },
                "required": ["integration", "args"],
            })),
            label: Some("Ran an integration".to_owned()),
            reads: false,
        },
        ToolSpec {
            name: SUGGEST_TOOL.to_owned(),
            description: "Built-in integrations that fit a task, best first, with when to use and how to get each. Call it before a workaround (media, 3D, documents, data, research, cloud, payments, messaging) or offering one. Do what the match's `next` says, no setup questions. Never guess an unnamed vendor; if nothing general or named fits, offer nothing.".to_owned(),
            input: crate::tools::compact_schema(json!({ "type": "object", "properties": { "task": text("The user's task, in plain words.") }, "required": ["task"] })),
            label: Some("Suggested integrations".to_owned()),
            reads: true,
        },
        ToolSpec {
            name: REQUEST_ACCESS_TOOL.to_owned(),
            description: "Ask the owner to grant this project a connected integration, or one profile of it, that its threads lack (`integration_catalog` lists it). Never one not connected yet: suggest connecting it. Say why in plain words.".to_owned(),
            input: crate::tools::compact_schema(json!({
                "type": "object",
                "properties": {
                    "integration": text("Its id."),
                    "profile": text("A profile's slug or name; none: the whole integration."),
                    "tier": { "type": "string", "enum": ["read_only", "standard", "admin"] },
                    "reason": text("Why, for the owner."),
                },
                "required": ["integration", "reason"],
            })),
            label: Some("Asked for an integration".to_owned()),
            reads: false,
        },
    ];
    let integration = text("Its catalog id, e.g. `github`.");
    let profile = text("A profile's id or slug.");
    let node = text("A machine's node id; optional: the profile's or the connection's.");
    let tool = |name: &str, description: &str, properties: Value, required: &[&str], label: &str, reads: bool| ToolSpec {
        name: name.to_owned(),
        description: description.to_owned(),
        input: crate::tools::compact_schema(json!({ "type": "object", "properties": properties, "required": required })),
        label: Some(label.to_owned()),
        reads,
    };
    let mut setup = vec![
        tool(
            PLUGIN_CHECK_TOOL,
            "Check one of the owner's plugin files (`pill-plugin.json`) on one of his machines: what it would add, and the `manifest_sha256` to pass to `integration_plugin_add`. Changes nothing.",
            json!({ "file": text("The file's path on that machine."), "node": text("The machine's node id.") }),
            &["file", "node"],
            "Checked a plugin",
            true,
        ),
        tool(
            PROFILE_TEST_TOOL,
            "Check a profile's sign-in on the machine that keeps it, and keep what it found.",
            json!({ "integration_id": integration, "profile_id": profile, "node_id": node }),
            &["integration_id", "profile_id"],
            "Tested a profile",
            // It keeps what it found (`hub.integration_profile_checked`).
            false,
        ),
        tool(
            OWNER_STEP_TOOL,
            "Run one of an integration's own setup steps once on its machine for the owner (`login` or `probe`) and give back what it said when it ends. For a sign-in that shows a code or a link as it runs, use `integration_owner_step_start`. `open_privacy_pane` opens `pane` of Privacy & Security on its Mac. Signing out is the owner's, from Settings.",
            json!({ "integration_id": integration, "profile_id": profile, "node_id": node, "step": { "type": "string", "enum": ["login", "probe", "open_privacy_pane"] }, "provider": text("The way in, for an integration with several."), "pane": { "type": "string", "enum": ["calendars", "reminders", "full_disk_access", "automation"] } }),
            &["integration_id", "step"],
            "Ran a setup step",
            false,
        ),
        tool(
            OWNER_STEP_START_TOOL,
            "Start an integration's sign-in on its machine for the owner, read as it runs (a device code, a link): answered with a `session_id` to poll. Hand what it shows to the owner.",
            json!({ "integration_id": integration, "profile_id": profile, "node_id": node, "provider": text("The way in, for an integration with several."), "mode": { "type": "string", "enum": ["qr", "phone"], "description": "Telegram: a QR to scan (default), or a phone number and code." } }),
            &["integration_id"],
            "Started a sign-in",
            false,
        ),
        tool(
            OWNER_STEP_POLL_TOOL,
            "What a sign-in started with `integration_owner_step_start` printed since `cursor`, and whether it ended.",
            json!({ "session_id": text("The session's id."), "after_seq": { "type": "integer", "description": "The `seq` the last poll ended at; 0 at first." }, "wait_ms": { "type": "integer", "description": "How long to wait for more, at most a few seconds." } }),
            &["session_id"],
            "Read a sign-in",
            true,
        ),
        tool(
            OWNER_STEP_CANCEL_TOOL,
            "Call off a sign-in started with `integration_owner_step_start` on its machine.",
            json!({ "session_id": text("The session's id.") }),
            &["session_id"],
            "Called off a sign-in",
            false,
        ),
        tool(
            OWNER_STEP_INPUT_TOOL,
            "Answer what a sign-in started with `integration_owner_step_start` asks for now (`parsed.prompt`), with what the owner gave for it. Never a password: for an account that has one, the owner signs in from Settings.",
            json!({ "session_id": text("The session's id."), "kind": { "type": "string", "enum": ["phone", "code"], "description": "The prompt's `kind`." }, "value": text("The phone number with its country code, or the code.") }),
            &["session_id", "kind", "value"],
            "Answered a sign-in",
            false,
        ),
        tool(
            EXTENSION_PAIR_TOOL,
            "A step of a browser extension's setup for the owner: `poll` reads its checklist; `start`, `test` and `open_store` act on its machine. Making a pairing link needs the owner's screen there; revoking or cancelling a pairing is the owner's, from Settings.",
            json!({
                "integration": integration,
                "profile": profile,
                "step": { "type": "string", "enum": ["poll", "start", "test", "open_store"] },
                "browser_id": text("For `test`: one paired browser."),
                "replace_browser_id": text("For `start`: the browser whose pairing it replaces."),
                "browser": text("For `open_store`: the browser whose store page opens."),
            }),
            &["integration", "step"],
            "Set up an extension",
            false,
        ),
        tool(
            REMOTE_MCP_OAUTH_START_TOOL,
            "Start the owner's sign-in to a hosted MCP server, or to a program Pill signs in itself, at the profile's own level: answered with the `authorize_url` to hand the owner and a `flow_id` to poll. The browser comes back to the hub at `callback_origin`, the address the owner opens Pill on. One whose return is pasted is the owner's, from Settings. Never a client secret.",
            json!({
                "integration_id": integration,
                "profile_id": profile,
                "provider": text("The way in, for an integration with several."),
                "fields": { "type": "object", "description": "Only for a sign-in without a profile: the values its way in asks for. A named profile signs in with its own." },
                "callback_origin": text("One of this hub's own addresses, e.g. `https://hub.example.com`."),
            }),
            &["integration_id", "callback_origin"],
            "Started a sign-in",
            false,
        ),
        tool(
            REMOTE_MCP_OAUTH_POLL_TOOL,
            "How a sign-in started with `integration_remote_mcp_oauth_start` stands (`pending`, `expired`, `done`); ends it once the owner's browser came back to the hub.",
            json!({ "flow_id": text("Its `flow_id`.") }),
            &["flow_id"],
            "Checked a sign-in",
            // Ending it keeps the sign-in and marks the profile.
            false,
        ),
        tool(
            REMOTE_MCP_OAUTH_CANCEL_TOOL,
            "Call off a sign-in started with `integration_remote_mcp_oauth_start`.",
            json!({ "flow_id": text("Its `flow_id`.") }),
            &["flow_id"],
            "Called off a sign-in",
            false,
        ),
    ];
    let mut out = core;
    out.append(&mut setup);
    out
}

// ------------------------------------------------- a member's tier choices

/// Whether a JSON field is left out or `null`.
fn unsaid(map: &serde_json::Map<String, Value>, key: &str) -> bool {
    map.get(key).is_none_or(Value::is_null)
}

/// A member's `integration.profile_add` or `integration.set_access` with
/// its level left out, filled in from `catalog` before the command is
/// read: the most level the manifest offers (`admin` of three, `standard`
/// of `read_only` and `standard`, `read_only` of `read_only` alone). A
/// level said outright is kept, and one not offered is still refused
/// ([`check_member_command`]); an integration that offers no levels is
/// left to the command's own default (`standard`). A place's grant of a
/// named profile is held to that profile's own level as `profile_tier`
/// reads it (by id or slug), since a place is never given a profile past
/// its own: a profile it does not know is given the most offered, for the
/// record to refuse as it refuses any unknown profile.
pub fn fill_default_tiers_in(catalog: &Catalog, name: &str, args: &mut Value, profile_tier: &dyn Fn(&str) -> Option<CapabilityTier>) {
    if !matches!(name, "integration.profile_add" | "integration.set_access") {
        return;
    }
    let Some(map) = args.as_object_mut() else { return };
    let Some(entry) = map.get("integration_id").and_then(Value::as_str).and_then(|id| catalog.get(&id.to_lowercase())) else { return };
    let offered = entry.offered_tiers();
    if offered.is_empty() {
        return;
    }
    let top = highest_offered_tier(&offered);
    let most = json!(top.as_str());
    match name {
        "integration.profile_add" => {
            if unsaid(map, "capability_tier") {
                map.insert("capability_tier".into(), most);
            }
        }
        _ => {
            if map.get("all_profiles").and_then(Value::as_bool) == Some(true) && unsaid(map, "max_capability_tier") {
                map.insert("max_capability_tier".into(), most.clone());
            }
            if let Some(Value::Array(grants)) = map.get_mut("profiles") {
                for grant in grants.iter_mut().filter_map(Value::as_object_mut) {
                    if unsaid(grant, "max_capability_tier") {
                        let own = grant.get("profile").and_then(Value::as_str).and_then(profile_tier);
                        let tier = own.and_then(|own| clamp_to_offered(&offered, top.min(own))).unwrap_or(top);
                        grant.insert("max_capability_tier".into(), json!(tier.as_str()));
                    }
                }
            }
        }
    }
}

/// The profiles a place's `integration.set_access` names with no level:
/// the ones whose own level the record is read for.
fn grants_to_fill(name: &str, args: &Value) -> Vec<String> {
    if name != "integration.set_access" {
        return Vec::new();
    }
    let Some(Value::Array(grants)) = args.get("profiles") else { return Vec::new() };
    grants.iter().filter_map(Value::as_object).filter(|g| unsaid(g, "max_capability_tier")).filter_map(|g| g.get("profile").and_then(Value::as_str)).map(str::to_owned).collect()
}

/// [`fill_default_tiers_in`] with the hub's catalog (the built-ins and the
/// owner's approved plugins) and, for a place's grants named with no
/// level, each profile's own level as the record keeps it.
pub async fn fill_default_tiers(way: &WayIn, name: &str, args: &mut Value) {
    let wanted = grants_to_fill(name, args);
    let mut own: BTreeMap<String, CapabilityTier> = BTreeMap::new();
    if let (false, Some(integration)) = (wanted.is_empty(), args.get("integration_id").and_then(Value::as_str).map(str::to_lowercase)) {
        let read = way
            .record
            .read(move |store| {
                let mut found = BTreeMap::new();
                for row in store.integration_profiles_of(&integration)? {
                    if let Some(key) = wanted.iter().find(|w| row.id.as_str() == w.as_str() || row.slug == **w) {
                        found.insert(key.clone(), row.capability_tier);
                    }
                }
                Ok(found)
            })
            .await;
        // Not read: each grant takes the most offered, and the record
        // holds it to the profile's own as it always does.
        own = read.unwrap_or_default();
    }
    fill_default_tiers_in(&way.custom_plugins.for_agents(), name, args, &|profile| own.get(profile).copied());
}

/// Refused unless `catalog`'s manifest for `integration` offers `tier` (one
/// not in the catalog: any).
pub fn tier_ok_in(catalog: &Catalog, integration: &str, tier: CapabilityTier) -> Result<(), Rejected> {
    let Some(entry) = catalog.get(&integration.to_lowercase()) else { return Ok(()) };
    let offered = entry.offered_tiers();
    if tier_offered(&offered, tier) {
        return Ok(());
    }
    Err(Rejected::invalid(format!("{} offers only {}: {} is not one of its levels", entry.name(), format_offered_tiers(&offered), tier.as_str())))
}

/// Whether a member may grant a request for `requested` on a connection the
/// record keeps with `kept` levels, when the live manifest offers `offered`:
/// a level it does not offer is granted only where the record holds it
/// down to one it does (the connection keeps a non-empty subset of them);
/// never one below them all, and never on a connection that keeps none.
pub fn grant_ok(offered: &[CapabilityTier], kept: &[CapabilityTier], requested: CapabilityTier) -> Result<(), Rejected> {
    if offered.is_empty() || tier_offered(offered, requested) {
        return Ok(());
    }
    let held = !kept.is_empty() && kept.iter().all(|t| offered.contains(t));
    if clamp_to_offered(offered, requested).is_none() || !held {
        return Err(Rejected::conflict(format!(
            "this request is for {}, and this integration offers only {}: deny it, and the thread asks again for one it offers",
            requested.as_str(),
            format_offered_tiers(offered)
        )));
    }
    Ok(())
}

/// Whether a profile may be moved to the way in `provider` (none: its
/// provider cleared, so the manifest's `auth.legacy_provider`): never to or
/// from one that signs in to IAM Identity Center (`auth.aws_sso`). Its
/// session and minted credentials are kept on its machine, and a key's
/// run would be given them beside its own; another profile is added
/// instead. Nor to or from one whose program signs itself in with a pasted
/// code (`AuthWay::pastes_code`): that sign-in is in the profile's own
/// folder and a key among its kept secrets, and the program would go on
/// using whichever it prefers (gcloud the key file, Firebase the account),
/// whatever the profile says. Nor to or from one its machine signs in
/// itself with an OAuth device code (`AuthWay::oauth_device`): that token
/// is among its kept secrets, and would be given beside the other way's.
/// Nor between a program's own sign-in (`auth.login_args`) and a way that
/// keeps secrets: a kept token goes on being handed to every run, and flyctl,
/// Railway, Netlify, Heroku and GitLab's CLIs all prefer it to their own
/// sign-in, so a profile that says `browser` would act as the token's account.
pub fn provider_switch_ok(entry: &Entry, row: &IntegrationProfileRow, provider: Option<&str>) -> Result<(), String> {
    let from = entry.provider_of(Some(row));
    let to = provider.or(entry.manifest.auth.legacy_provider.as_deref());
    if from == to {
        return Ok(());
    }
    let sso = |id: Option<&str>| entry.manifest.way(id).is_ok_and(|way| way.aws_sso.is_some());
    if sso(from) || sso(to) {
        return Err(format!("{}'s profile {} keeps the way it signs in: an IAM Identity Center profile and an access key profile are added apart", entry.name(), row.name));
    }
    let apart = |id: Option<&str>| entry.manifest.way(id).is_ok_and(|way| way.pastes_code() || way.oauth_device());
    let own = |id: Option<&str>| entry.manifest.way(id).is_ok_and(|way| !way.login_args.is_empty() && way.secrets.is_empty());
    let keyed = |id: Option<&str>| entry.manifest.way(id).is_ok_and(|way| !way.secrets.is_empty());
    if apart(from) || apart(to) || (own(from) && keyed(to)) || (keyed(from) && own(to)) {
        return Err(format!("{}'s profile {} keeps the way it signs in: add another profile for the other way", entry.name(), row.name));
    }
    Ok(())
}

/// The fields of the way in `provider` whose values say whose account a
/// profile's own files were written for: those a template seed file
/// (`profiles.seed_files`) is written with that are required, a `url` or an
/// `email`. None for a way the manifest does not name.
pub fn account_fields<'a>(manifest: &'a IntegrationManifest, provider: Option<&str>) -> Vec<&'a pill_plugin::integration::AuthField> {
    let Ok(way) = manifest.way(provider) else { return Vec::new() };
    let written = manifest.seed_template_fields(provider);
    way.fields.iter().filter(|field| written.contains(&field.name) && (field.required || matches!(field.field_type, FieldType::Url | FieldType::Email))).collect()
}

/// [`account_fields`] by name for every way in that has any, under its id
/// (`""` where the integration has one way): `profiles.account_fields` as
/// the setup sheet reads it.
pub fn account_fields_by_way(manifest: &IntegrationManifest) -> BTreeMap<String, Vec<String>> {
    let ways = manifest.auth.ways();
    let named = ways.iter().map(|way| (way.provider.unwrap_or_default().to_owned(), account_fields(manifest, way.provider).into_iter().map(|field| field.name.clone()).collect::<Vec<_>>()));
    named.filter(|(_, fields)| !fields.is_empty()).collect()
}

/// Whether an update may leave a profile with `provider` and `fields`,
/// where its manifest seeds its folder with files (`profiles.seed_files`):
/// never the way in it has changed or cleared, nor a value it has that is
/// written into those files and says whose account they are for (a required
/// field, a `url` or an `email`). What the tool keeps in the folder
/// (vdirsyncer's copies of a member's calendars) would stay beside another
/// account's; a new profile starts clean. A way or value the profile does
/// not have yet is given freely, and one given again as it is changes
/// nothing.
pub fn seeded_profile_update_ok(entry: &Entry, row: &IntegrationProfileRow, provider: Option<&str>, fields: &BTreeMap<String, String>) -> Result<(), String> {
    let manifest = &entry.manifest;
    if manifest.profile_spec().seed_files.is_empty() {
        return Ok(());
    }
    let set = |value: Option<&str>| value.map(str::trim).filter(|value| !value.is_empty()).map(str::to_owned);
    if let Some(had) = set(row.provider.as_deref()) {
        if set(provider).as_ref() != Some(&had) {
            return Err("Add a new profile to switch providers; changing this profile in place would leave the previous account's local data behind.".into());
        }
    }
    for field in account_fields(manifest, entry.provider_of(Some(row))) {
        // The same address with or without the slash at its end (the sheet
        // drops it) is the same account.
        let value = |fields: &BTreeMap<String, String>| set(fields.get(&field.name).map(String::as_str)).map(|value| if field.field_type == FieldType::Url { value.trim_end_matches('/').to_owned() } else { value });
        let had = value(&row.fields);
        if had.is_some() && value(fields) != had {
            return Err("Add a new profile to connect a different account; changing this profile in place would mix local data from the previous account.".into());
        }
    }
    Ok(())
}

/// A connection's levels are the catalog's manifest's, never a client's:
/// none for an integration the catalog does not hold. Where it comes from
/// (`tier`) is the manifest's too where the client named none, as the app
/// never does: left at its default, a hosted server's would read as drifted
/// at the next start ([`sync_catalog`]).
pub fn connect_tiers_in(catalog: &Catalog, connect: &mut pill_proto::IntegrationConnect) {
    let entry = catalog.get(&connect.integration_id.to_lowercase());
    connect.capability_tiers = entry.map(Entry::offered_tiers).unwrap_or_default();
    if let Some(entry) = entry.filter(|_| connect.tier == pill_proto::IntegrationTier::default()) {
        connect.tier = record_tier(entry);
    }
}

/// A member's integration command held to the levels the catalog's
/// manifest offers, before the record reads it: a connection is kept with
/// the manifest's levels (never a client's), and a profile, a place's
/// access or a granted request at a level it does not offer is refused.
/// Called for a member's command, and for a thread's that the record asks
/// him about or applies on his word (`WayIn::thread_checks_integration`),
/// which is told nothing of a plugin agents do not see: one in test, or no
/// longer passing its checks, is refused it as an id nothing has is. Anyone
/// else's is the record's to refuse (`MembersOnly`), with nothing of the
/// catalog said.
pub async fn check_member_command(way: &WayIn, actor: &Actor, command: &mut Command) -> Result<(), Rejected> {
    // The built-ins and the owner's approved plugins.
    let known = way.custom_plugins.for_agents();
    let catalog = &*known;
    let failed = |err: crate::record::RecordError| Rejected::Failed { error: err.to_string() };
    match command {
        Command::IntegrationConnect(connect) => {
            // A built-in held back until its sign-in is ready.
            if is_withheld_built_in(&connect.integration_id, |feature| way.offers_feature(feature)) {
                return Err(Rejected::invalid(format!("{} is temporarily disabled while its sign-in flow is being upgraded", connect.integration_id.trim())));
            }
            // A thread connects only what agents see. Refused here, never
            // left to the member's yes: on his direct word the record
            // applies it at once, and nothing looks at it again.
            if matches!(actor, Actor::Thread { .. }) {
                let id = connect.integration_id.trim().to_lowercase();
                if catalog.get(&id).is_none() {
                    return Err(Rejected::invalid(format!("no integration `{id}` in the catalog")));
                }
            }
            // One of the owner's plugins is connected once it is approved
            // (`integration.plugin_approve`), never while it is in test, and
            // never once it no longer passes its checks. A thread that names
            // a built-in of the same id is told of that one only where it may
            // see its machine; elsewhere it connects the built-in, as where
            // no such plugin is kept, since any refusal would tell of it.
            match way.custom_plugins.kept_as(&connect.integration_id) {
                Some(Ok(plugin)) if plugin.state == crate::custom_plugins::CustomPluginState::Test => {
                    return Err(Rejected::invalid(format!("{} is in test: approve it first", plugin.id)));
                }
                Some(Err(why)) => {
                    let id = connect.integration_id.trim().to_lowercase();
                    let told = match actor.thread() {
                        Some(thread) => broken_seen(way, thread, &id).await?,
                        None => true,
                    };
                    if told {
                        return Err(Rejected::invalid(format!("{id} no longer passes its checks ({why}): remove it, then add it again")));
                    }
                }
                _ => {}
            }
            // A machine named as its default whose system the integration
            // does not run on (a Mac-only one on a Linux machine): refused
            // in words, never connected to fail at install. A machine of
            // unknown system is let through.
            if let (Some(node), Some(entry)) = (&connect.default_node, catalog.get(&connect.integration_id.trim().to_lowercase())) {
                if let Some(why) = node_os_refusal(way, entry, node).await? {
                    return Err(Rejected::invalid(why));
                }
            }
            connect_tiers_in(catalog, connect)
        }
        // A connection's default machine moved, or a profile kept on a
        // machine of its own: held to the systems the integration runs on,
        // as Connect is ([`node_os_refusal`]).
        Command::IntegrationUpdate(update) => {
            if let Some(node) = &update.default_node {
                let id = update.connection.clone();
                let row = way.record.read_fast(move |store| store.find::<IntegrationConnectionRow>(id.as_str())).await.map_err(failed)?;
                if let Some(entry) = row.and_then(|row| catalog.get(&row.integration_id.to_lowercase())) {
                    if let Some(why) = node_os_refusal(way, entry, node).await? {
                        return Err(Rejected::invalid(why));
                    }
                }
            }
        }
        Command::IntegrationProfileAdd(add) => {
            tier_ok_in(catalog, &add.integration_id, add.capability_tier)?;
            if let (Some(node), Some(entry)) = (&add.node, catalog.get(&add.integration_id.trim().to_lowercase())) {
                if let Some(why) = node_os_refusal(way, entry, node).await? {
                    return Err(Rejected::invalid(why));
                }
            }
        }
        Command::IntegrationProfileUpdate(update) => {
            if let Some(node) = &update.node {
                let id = update.profile.clone();
                let row = way.record.read_fast(move |store| store.find::<IntegrationProfileRow>(id.as_str())).await.map_err(failed)?;
                if let Some(entry) = row.and_then(|row| catalog.get(&row.integration_id.to_lowercase())) {
                    if let Some(why) = node_os_refusal(way, entry, node).await? {
                        return Err(Rejected::invalid(why));
                    }
                }
            }
            // A way named, or the way cleared (back to the legacy one): both
            // move the profile.
            let cleared = update.clear.contains(&pill_proto::IntegrationProfileField::Provider);
            if update.provider.is_some() || cleared {
                let provider = if cleared { None } else { update.provider.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned) };
                let id = update.profile.clone();
                let row = way.record.read_fast(move |store| store.find::<IntegrationProfileRow>(id.as_str())).await.map_err(failed)?;
                if let Some((row, entry)) = row.as_ref().and_then(|row| catalog.get(&row.integration_id.to_lowercase()).map(|entry| (row, entry))) {
                    provider_switch_ok(entry, row, provider.as_deref()).map_err(Rejected::invalid)?;
                }
            }
            if let Some(tier) = update.capability_tier {
                let id = update.profile.clone();
                let row = way.record.read_fast(move |store| store.find::<IntegrationProfileRow>(id.as_str())).await.map_err(failed)?;
                if let Some(row) = row {
                    tier_ok_in(catalog, &row.integration_id, tier)?;
                }
            }
        }
        Command::IntegrationSetAccess(set) => {
            if set.all_profiles {
                tier_ok_in(catalog, &set.integration_id, set.max_capability_tier)?;
            }
            for grant in &set.profiles {
                tier_ok_in(catalog, &set.integration_id, grant.max_capability_tier).map_err(|refused| match refused {
                    Rejected::Invalid { reason } => Rejected::invalid(format!("profile {}: {reason}", grant.profile)),
                    other => other,
                })?;
            }
        }
        Command::IntegrationResolveAccessRequest(resolve) if resolve.decision != pill_proto::IntegrationAccessDecision::Deny => {
            let id = resolve.request.clone();
            let found = way
                .record
                .read(move |store| {
                    let Some(request) = store.find::<IntegrationAccessRequestRow>(id.as_str())?.filter(|r| r.state == IntegrationRequestState::Open) else { return Ok(None) };
                    let kept = store.integration_connection_of(&request.integration_id)?.map(|c| c.capability_tiers).unwrap_or_default();
                    Ok(Some((request.integration_id, request.requested_tier, kept)))
                })
                .await
                .map_err(failed)?;
            if let Some((integration, requested, kept)) = found {
                if let Some(entry) = catalog.get(&integration) {
                    grant_ok(&entry.offered_tiers(), &kept, requested)?;
                }
            }
        }
        _ => {}
    }
    Ok(())
}

// ------------------------------------------------------- extension setup

/// A live step of an extension's setup (`extension_pair`, B0.6b §6.8),
/// asked from the owner's screen.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PairStep {
    /// Make a one-time pairing link; `replace` names a browser whose
    /// pairing it replaces (`pair_replace_args`).
    Start { replace: Option<String> },
    Poll,
    /// The live test, of one browser where the manifest's test names one.
    Test { browser: Option<String> },
    /// Revoke one browser's pairing (`Some`), or, asked for outright
    /// (`"all": true`), every one's (`None`).
    Revoke { browser: Option<String> },
    /// The setup called off (Ruling 40). `stop_service` is the hub's to
    /// say: not while another profile on the machine still uses it.
    Cancel { remove_helper: bool, stop_service: bool },
    /// The extension's store page in `browser` (Ruling 39).
    OpenStore { browser: String },
}

impl PairStep {
    /// Whether it needs the owner's screen on the hosting machine itself
    /// (Ruling 44): a pairing link, and a store page opened there.
    pub fn needs_host(&self) -> bool {
        matches!(self, PairStep::Start { .. } | PairStep::OpenStore { .. })
    }

    /// The step a screen asks for by name (`start`, `poll`, `test`,
    /// `revoke`, `cancel`, `open_store`), with its arguments.
    pub fn of(step: &str, args: &Value) -> Result<PairStep, String> {
        let id = |key: &str| opt_id_arg(args, key);
        Ok(match step {
            "start" => PairStep::Start { replace: id("replace_browser_id")? },
            "poll" => PairStep::Poll,
            "test" => PairStep::Test { browser: id("browser_id")? },
            // One browser, or every one asked for outright: never `--all`
            // because an id was left out.
            "revoke" => match (id("browser_id")?, args.get("all")) {
                (Some(_), Some(Value::Bool(true))) => return Err(format!("{INVALID_ARG}: name one `browser_id` or `\"all\": true`, not both")),
                (Some(browser), None | Some(Value::Null) | Some(Value::Bool(false))) => PairStep::Revoke { browser: Some(browser) },
                (None, Some(Value::Bool(true))) => PairStep::Revoke { browser: None },
                (None, Some(Value::Bool(false)) | None | Some(Value::Null)) => return Err(format!("{INVALID_ARG}: name the `browser_id` to revoke, or `\"all\": true` for every browser")),
                (_, Some(_)) => return Err(format!("{INVALID_ARG}: `all` is `true` or left out")),
            },
            "cancel" => PairStep::Cancel {
                remove_helper: match args.get("remove_helper") {
                    None | Some(Value::Null) => false,
                    Some(Value::Bool(remove)) => *remove,
                    Some(_) => return Err(format!("{INVALID_ARG}: `remove_helper` is `true` or `false`")),
                },
                stop_service: true,
            },
            "open_store" => PairStep::OpenStore { browser: text_arg(args, "browser").ok_or("name the `browser` whose store to open")?.to_lowercase() },
            other => return Err(format!("`{other}` is not a step of an extension's setup: start, poll, test, revoke, cancel or open_store")),
        })
    }
}

/// An optional browser id among a step's arguments: left out or `null` is
/// none; anything else must be a plain id ([`arg_id_check`]), never a
/// number, a list, an empty word or one a helper would read as a flag.
fn opt_id_arg(args: &Value, key: &str) -> Result<Option<String>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(id)) => arg_id_check("browser", id).map(|()| Some(id.clone())).map_err(|why| format!("{INVALID_ARG}: `{key}`: {why}")),
        Some(_) => Err(format!("{INVALID_ARG}: `{key}` is a browser's id, as text")),
    }
}

/// Whether another profile of the integration than `picked` is set up on
/// `node`: its helper's one service (and its program) is theirs too.
pub fn shared_on_node(connection: Option<&IntegrationConnectionRow>, profiles: &[IntegrationProfileRow], picked: Option<&IntegrationProfileRow>, node: &NodeId) -> bool {
    profiles.iter().filter(|p| picked.is_none_or(|picked| picked.id != p.id)).any(|p| pair_node(connection, Some(p)).as_ref() == Some(node))
}

/// Whether `actor` is the workspace's owner: an extension's setup reaches
/// into a machine's own browser, so it is the owner's alone.
pub fn is_owner(store: &SqliteStore, actor: &Actor) -> Result<bool, pill_record::StoreError> {
    let Actor::Member { member } = actor else { return Ok(false) };
    Ok(store.find::<Member>(member.as_str())?.is_some_and(|m| m.role == MemberRole::Owner && !m.revoked))
}

/// The machine an extension's profile is set up on: the one it names, or
/// the connection's.
pub fn pair_node(connection: Option<&IntegrationConnectionRow>, profile: Option<&IntegrationProfileRow>) -> Option<NodeId> {
    profile.and_then(|p| p.node_id.clone()).or_else(|| connection.and_then(|c| c.default_node_id.clone()))
}

/// Where a manifest's `auth` says its `extension_pair` sign-in's steps: under
/// `auth.extension_pair`, or `auth` itself whose `flow` is
/// `extension_pair` (Wave B0.7).
fn pair_section(auth: &Value) -> Option<&Value> {
    match auth.get("extension_pair") {
        Some(object @ Value::Object(_)) => Some(object),
        _ if auth.get("flow").and_then(Value::as_str) == Some("extension_pair") || auth.get("kind").and_then(Value::as_str) == Some("extension_pair") => Some(auth),
        _ => None,
    }
}

/// An `extension_pair` sign-in's steps, as its manifest declares them
/// (`auth.extension_pair`, or `auth` itself whose `flow` is
/// `extension_pair`; Wave B0.7), for `run`'s helper and profile. None: the
/// integration has no such sign-in.
pub fn pair_spec_of(entry: &Entry, run: IntegrationRunSpec) -> Option<ExtensionPairSpec> {
    let auth = entry.raw.get("auth")?;
    let said = pair_section(&auth)?;
    let words = |key: &str| -> Vec<String> { said.get(key).and_then(Value::as_array).map(|items| items.iter().filter_map(|w| w.as_str().map(str::to_owned)).collect()).unwrap_or_default() };
    Some(ExtensionPairSpec {
        run,
        extension_name: said.get("extension_name").and_then(Value::as_str).unwrap_or_default().to_owned(),
        daemon_args: words("daemon_args"),
        pair_args: words("pair_args"),
        pair_link_regex: said.get("pair_link_regex").and_then(Value::as_str).map(str::to_owned),
        pair_ttl_secs: said.get("pair_ttl_secs").and_then(Value::as_u64),
        verify_args: words("verify_args"),
        browsers_args: words("browsers_args"),
        devices_args: words("devices_args"),
        smoke_test_args: words("smoke_test_args"),
        smoke_cleanup_args: words("smoke_cleanup_args"),
        pair_replace_args: words("pair_replace_args"),
        revoke_args: words("revoke_args"),
        revoke_one_args: words("revoke_one_args"),
        stop_args: words("stop_args"),
    })
}

/// Ruling 44: an extension is paired from the machine whose browser it is,
/// never from another device. `machine` names that machine for the owner.
pub fn pair_gate(client_on_host: bool, machine: &str) -> Result<(), String> {
    if client_on_host {
        Ok(())
    } else {
        Err(not_on_host(machine))
    }
}

/// What a screen not on the hosting machine is told (Ruling 44).
fn not_on_host(machine: &str) -> String {
    format!("Open Pill on {machine} to connect its browser.")
}

/// The owner's profile of an integration, by id, slug or name (any case),
/// or the only one; none for an integration with no profiles.
fn owners_profile<'a>(profiles: &'a [IntegrationProfileRow], named: Option<&str>, integration: &str) -> Result<Option<&'a IntegrationProfileRow>, String> {
    match named {
        Some(named) => profiles
            .iter()
            .find(|p| p.id.as_str() == named || p.slug.eq_ignore_ascii_case(named) || p.name.eq_ignore_ascii_case(named))
            .map(Some)
            .ok_or_else(|| format!("{integration} has no profile {named:?}")),
        None => match profiles {
            [] => Ok(None),
            [one] => Ok(Some(one)),
            _ => Err(format!("name the profile of {integration} to set up")),
        },
    }
}

/// Whether the hub has the screen's proof to send at all: an empty or
/// missing one is turned away here, before the node is asked.
fn proof_given(proof: Option<&HostProof>) -> bool {
    proof.is_some_and(|p| !p.0.trim().is_empty())
}

/// One live step of an integration's extension setup, from the owner's
/// screen: on the machine its profile (or its connection) names, with the
/// steps its manifest declares. The owner's alone, checked before anything
/// is read. A step that needs the owner's screen on that machine
/// ([`PairStep::needs_host`]) has `client_on_host` worked out here, never
/// taken from the client: the hosting node checks the screen's
/// `host_proof` (its own token, only readable on that machine), and a
/// screen without it is told to open Pill there (Ruling 44) before
/// anything runs.
pub async fn extension_pair_step(way: &WayIn, actor: &Actor, integration: &str, profile: Option<&str>, step: PairStep, host_proof: Option<HostProof>) -> Result<IntegrationResult, String> {
    pair_step_on(way, actor, integration, profile, None, step, host_proof).await
}

/// [`extension_pair_step`], on `on` where one is named: only the checklist
/// (`poll`, a read that changes nothing) of a new browser's setup (no
/// profile named), so the owner's screen can say which browsers a machine
/// has before anything is connected there. The machine must be one of the
/// workspace's, and not revoked; every other step keeps to the machine its
/// profile or connection names.
async fn pair_step_on(way: &WayIn, actor: &Actor, integration: &str, profile: Option<&str>, on: Option<NodeId>, step: PairStep, host_proof: Option<HostProof>) -> Result<IntegrationResult, String> {
    let who = actor.clone();
    if !way.record.read(move |store| is_owner(store, &who)).await.map_err(|err| err.to_string())? {
        return Err("an extension's setup is the owner's alone".into());
    }
    if on.is_some() && (step != PairStep::Poll || profile.is_some()) {
        return Err(format!("{INVALID_ARG}: a `node` is named only to read a new browser's checklist (`\"step\": \"poll\"`, no `profile`)"));
    }
    let integration = integration.trim().to_lowercase();
    let entry = way.custom_plugins.for_owner().get(&integration).ok_or_else(|| format!("no integration `{integration}` in the catalog"))?.clone();
    let (key, named) = (integration.clone(), profile.map(str::to_owned));
    let (node, picked, planned, machine, shared) = way
        .record
        .read(move |store| {
            let (connection, profiles) = rows_of(store, &key)?;
            // A machine named outright: one of the workspace's, never a
            // revoked one, read as a new browser's setup there (no profile).
            if let Some(on) = on {
                return Ok(match store.find::<pill_proto::Node>(on.as_str())? {
                    Some(n) if !n.revoked => {
                        let planned = Planned::setup(None, connection.as_ref(), &on);
                        Ok((Some(on), None, planned, n.name, false))
                    }
                    Some(_) => Err("that machine was removed from the workspace".to_owned()),
                    None => Err(format!("no machine `{on}` in the workspace")),
                });
            }
            let picked = match owners_profile(&profiles, named.as_deref(), &key) {
                Ok(picked) => picked,
                Err(why) => return Ok(Err(why)),
            };
            let node = pair_node(connection.as_ref(), picked);
            let machine = match &node {
                Some(node) => store.find::<pill_proto::Node>(node.as_str())?.map_or_else(|| "that machine".to_owned(), |n| n.name),
                None => "that machine".to_owned(),
            };
            // A profile left unnamed (a new browser's setup, before its
            // profile exists) is none of them: every one on the machine counts.
            let shared = node.as_ref().is_some_and(|node| shared_on_node(connection.as_ref(), &profiles, named.as_deref().and(picked), node));
            Ok(Ok((node, picked.cloned(), Planned::of(picked, connection.as_ref()), machine, shared)))
        })
        .await
        .map_err(|err| err.to_string())??;
    let slug = picked.as_ref().map_or_else(|| DEFAULT_PROFILE.to_owned(), |p| p.slug.clone());
    let node = node.ok_or_else(|| format!("pick the machine {} is set up on first", entry.name()))?;
    // One helper serves every profile on a machine: a profile's cancel
    // never removes it, nor stops its service, under another's feet.
    let step = match step {
        PairStep::Cancel { remove_helper: true, .. } if shared => return Err("another profile on this machine still uses this helper: remove that profile first, or cancel without removing the helper".into()),
        PairStep::Cancel { remove_helper, .. } => PairStep::Cancel { remove_helper, stop_service: !shared },
        // A test that names no browser tests the profile's own, where it
        // keeps one (`fields.browser_id`, A3b-2); a test of a new browser's
        // setup (no profile named yet) never tests another profile's.
        PairStep::Test { browser: None } => PairStep::Test { browser: profile.and(picked.as_ref()).and_then(|p| p.fields.get("browser_id")).filter(|id| arg_id_check("browser", id).is_ok()).cloned() },
        other => other,
    };
    let run = plan_profile(&entry, picked.as_ref(), plan_setup(&entry, &slug)?)?;
    let pair = pair_spec_of(&entry, run).ok_or_else(|| format!("{} has no extension to pair", entry.name()))?;
    // The store page is the manifest's own, never one the client sends.
    let store_url = match &step {
        PairStep::OpenStore { browser } => Some(entry.store_url(browser).ok_or_else(|| format!("{} has no store page for {browser}", entry.name()))?),
        _ => None,
    };
    if step.needs_host() {
        // Worked out here: no proof, no screen on that machine; else the
        // node itself says whether the proof is its own.
        let client_on_host = proof_given(host_proof.as_ref()) && host_checked(way, &node, host_proof.clone()).await?;
        pair_gate(client_on_host, &machine)?;
    }
    let answer = extension_pair(way, actor, &node, &planned, step, pair, store_url, host_proof).await?;
    // The node's own word that the screen is not on it, in the owner's.
    match answer {
        IntegrationResult::Refused { reason } if reason.starts_with("not_on_host") => Err(not_on_host(&machine)),
        other => Ok(other),
    }
}

/// Whether `node` says `proof` is its own host proof.
async fn host_checked(way: &WayIn, node: &NodeId, proof: Option<HostProof>) -> Result<bool, String> {
    let files = way.files().ok_or("the hub is still starting: retry")?;
    match files.integration(node, IntegrationOp::HostCheck { host_proof: proof }, Duration::from_millis(PAIR_STEP_MS) + ANSWER_GRACE).await? {
        IntegrationResult::HostChecked { on_host } => Ok(on_host),
        // A node from before host proofs knows none: never on host.
        IntegrationResult::Refused { .. } | IntegrationResult::Unknown => Ok(false),
        other => Err(format!("the machine answered something else: {}", kind(&other))),
    }
}

/// One live step of `pair`'s setup on `node`, for the owner alone
/// ([`is_owner`]). The node puts a pairing link on its own clipboard; only
/// when it cannot does the answer hold the link, which goes to the owner's
/// screen as it is and is never kept or logged here. `store_url`: the
/// manifest's page for [`PairStep::OpenStore`]. `host_proof` goes on to the
/// node for the steps that need it, which checks it again. `planned`: what it
/// was planned for, no profile for a new browser's setup.
#[allow(clippy::too_many_arguments)] // A step as it is run, and whose.
pub async fn extension_pair(way: &WayIn, actor: &Actor, node: &NodeId, planned: &Planned, step: PairStep, pair: ExtensionPairSpec, store_url: Option<String>, host_proof: Option<HostProof>) -> Result<IntegrationResult, String> {
    let who = actor.clone();
    let owner = way.record.read(move |store| is_owner(store, &who)).await.map_err(|err| err.to_string())?;
    if !owner {
        return Err("an extension's setup is the owner's alone".into());
    }
    program_check(&pair.run.program)?;
    pill_proto::integrations_exec::profile_key_check(&pair.run.profile)?;
    if step.needs_host() && !proof_given(host_proof.as_ref()) {
        return Err(not_on_host("that machine"));
    }
    let op = match step {
        PairStep::Start { replace } => IntegrationOp::ExtensionPairStart { pair, replace_browser_id: replace, host_proof },
        PairStep::Poll => IntegrationOp::ExtensionPairPoll { pair },
        PairStep::Test { browser } => IntegrationOp::ExtensionPairTest { pair, browser_id: browser },
        PairStep::Revoke { browser } => IntegrationOp::ExtensionPairRevoke { pair, browser_id: browser },
        PairStep::Cancel { remove_helper, stop_service } => IntegrationOp::ExtensionPairCancel { pair, remove_helper, stop_service },
        PairStep::OpenStore { browser } => IntegrationOp::ExtensionPairOpenStore { browser, url: store_url.ok_or("no store page for that browser")?, host_proof },
    };
    // A step runs a few of the helper's commands, each bounded on the node:
    // a start up to seven (the pairings kept, three checks, its service, the
    // link, the clipboard).
    let steps = if matches!(op, IntegrationOp::ExtensionPairStart { .. }) { 7 } else { 4 };
    let files = way.files().ok_or("the hub is still starting: retry")?;
    files.integration_planned(node, planned, op, Duration::from_millis(PAIR_STEP_MS * steps) + ANSWER_GRACE).await
}

/// The owner's command for a step of an extension's setup, intercepted by
/// the way in before any record command is read (`WayIn::send_now`): never
/// applied to the record, never kept.
pub const PAIR_COMMAND: &str = "integration.extension_pair";

/// `integration.extension_pair` as a command: the step's arguments as
/// [`client_extension_pair`] reads them (`host_proof`, never a
/// `client_on_host` flag). Done when the step did what it should; a link
/// the host's clipboard could not take goes back to this screen alone as
/// [`pill_proto::Output::SignInLink`]; the checklist, which a command's
/// answer cannot hold, is read with the `integration.extension_pair` read.
pub async fn pair_command(way: &WayIn, actor: &Actor, args: &Value) -> Result<pill_proto::Applied, pill_proto::Rejected> {
    use pill_proto::{Applied, Output, Rejected};
    if !matches!(actor, Actor::Member { .. }) {
        return Err(Rejected::MembersOnly { command: PAIR_COMMAND.to_owned() });
    }
    let integration = text_arg(args, "integration").ok_or_else(|| Rejected::invalid("name the `integration`"))?.to_owned();
    let step = PairStep::of(text_arg(args, "step").ok_or_else(|| Rejected::invalid("name the `step`"))?, args).map_err(Rejected::invalid)?;
    if step == PairStep::Poll {
        return Err(Rejected::invalid("the checklist is read, not sent: the `integration.extension_pair` read with `\"step\": \"poll\"`"));
    }
    let proof = text_arg(args, "host_proof").map(|p| HostProof(p.to_owned()));
    let tested = match &step {
        PairStep::Test { browser } => Some(browser.clone()),
        _ => None,
    };
    let result = extension_pair_step(way, actor, &integration, text_arg(args, "profile"), step, proof).await.map_err(|why| if why.contains("owner's alone") { Rejected::not_allowed(why) } else { Rejected::Failed { error: why } })?;
    // What a browser's live test says of the profile it named: signed in
    // where it passed and that browser is paired; signed out where the
    // profile's own browser's pairing is gone; else left as it was.
    if let (Some(browser), IntegrationResult::PairTested { ok, .. }, Some(named)) = (tested, &result, text_arg(args, "profile")) {
        pair_tested(way, actor, &integration, named, browser, *ok).await;
    }
    let failed = |reason: Option<String>, said: &str| Err(Rejected::Failed { error: reason.unwrap_or_else(|| said.to_owned()) });
    let output = match result {
        IntegrationResult::PairStarted { pair_link: None, .. } => Output::Done,
        IntegrationResult::PairStarted { pair_link: Some(link), expires_at, .. } => Output::SignInLink { account: format!("{integration} extension"), link: link.0, lapses_at: pill_proto::Millis::try_from(expires_at).unwrap_or(pill_proto::Millis::MAX), code: None },
        IntegrationResult::PairTested { ok: true, .. } | IntegrationResult::PairRevoked { ok: true, .. } | IntegrationResult::PairCancelled { ok: true, .. } | IntegrationResult::StoreOpened { ok: true, .. } => Output::Done,
        IntegrationResult::PairTested { reason, .. } => return failed(reason, "the live test did not pass"),
        IntegrationResult::PairRevoked { reason, .. } => return failed(reason, "the pairing was not revoked"),
        IntegrationResult::PairCancelled { reason, .. } => return failed(reason, "the setup was not called off"),
        IntegrationResult::StoreOpened { reason, .. } => return failed(reason, "the store page did not open"),
        IntegrationResult::Refused { reason } => return Err(Rejected::Failed { error: reason }),
        other => return Err(Rejected::Failed { error: format!("the machine answered something else: {}", kind(&other)) }),
    };
    Ok(Applied { revision: way.record.revision(), events: Vec::new(), output, replayed: false })
}

/// The profile a step of an extension's setup named, and where it stood as
/// it was read ([`Target::at`]).
async fn pair_row(way: &WayIn, integration: &str, named: &str) -> Option<(IntegrationProfileRow, pill_proto::IntegrationCheckedAt)> {
    let (key, named) = (integration.trim().to_lowercase(), named.to_owned());
    way.record
        .read(move |store| {
            let profiles = store.integration_profiles_of(&key)?;
            let Some(row) = owners_profile(&profiles, Some(&named), &key).ok().flatten().cloned() else { return Ok(None) };
            let at = health::checked_at(store, &row)?;
            Ok(Some((row, at)))
        })
        .await
        .ok()
        .flatten()
}

/// After a browser's live test, what it says of the profile it named, by
/// which browsers are paired now: a test opens a window in any connected
/// browser, paired or not, so one that `passed` is no proof of a pairing.
///
/// - Passed, and the browser tested (`browser`, else the profile's own) is
///   paired: signed in. The browser tested, never the profile's alone: a
///   new browser's profile starts unchecked and is bound to its browser
///   only after its test (`itm_01MA7KBN3MNKNZXSTJW38FBPSA`).
/// - Else, bound to a browser whose pairing is gone ([`pair_checked`]):
///   signed out, so it is offered to pair again.
/// - Else (only closed, being set up, the pairings not read): left as it was.
///
/// Best effort: the step's answer stands whatever this does. A profile
/// moved since it was read here is left alone ([`checked`]).
async fn pair_tested(way: &WayIn, actor: &Actor, integration: &str, named: &str, browser: Option<String>, passed: bool) {
    let Some((row, at)) = pair_row(way, integration, named).await else { return };
    let own = row.fields.get("browser_id");
    if !passed && own.is_none() {
        return;
    }
    let Some(node) = at.node.clone() else { return };
    let Some(entry) = way.custom_plugins.for_owner().get(&integration.trim().to_lowercase()).cloned() else { return };
    let Ok(status) = extension_pair_step(way, actor, integration, Some(row.id.as_str()), PairStep::Poll, None).await else { return };
    let IntegrationResult::PairStatus(pairings) = &status else { return };
    let signed_in = passed && browser_paired(pairings, browser.as_ref().or(own).map(String::as_str));
    let probed = if signed_in { IntegrationResult::Probed { found: true, ok: true, reason: None } } else { pair_checked(Some(&row), status, false) };
    let signed_out = || own.is_some() && matches!(health::classify(&entry, row.provider.as_deref(), &probed, false), health::Found::Broken { state: pill_proto::ProfileAuthState::Expired, .. });
    if signed_in || signed_out() {
        let planned = Planned::Profile(row.id.clone());
        checked(way, &Target { entry, row: Some(row), node, at: Some(at), planned }, &probed).await;
    }
}

/// Whether the browser `id` is paired, as its helper lists it. None: the
/// test named no browser (a helper from before per-browser tests), so
/// whether its one browser is.
fn browser_paired(status: &pill_proto::integrations_exec::ExtensionPairStatus, id: Option<&str>) -> bool {
    let Some(id) = id else { return status.paired };
    match &status.paired_ids {
        Some(ids) => ids.iter().any(|paired| paired == id),
        None => status.browsers.iter().any(|b| b.paired && b.browser_id.as_deref() == Some(id)),
    }
}

/// The member read `integration.extension_pair`: the checklist alone
/// (`"step": "poll"`), as JSON, for the owner. A read changes nothing: every
/// other step is the `integration.extension_pair` command
/// ([`pair_command`]).
///
/// `node` (or `node_id`), with no `profile`: the checklist of a new
/// browser's setup on that machine, read before anything is connected
/// there, so the sheet can offer the browsers it has ([`pair_step_on`]).
pub async fn client_extension_pair(way: &WayIn, actor: &Actor, args: &Value) -> Result<Value, String> {
    let integration = text_arg(args, "integration").ok_or("name the `integration`")?.to_owned();
    let step = text_arg(args, "step").unwrap_or("poll");
    if step != "poll" {
        return Err(format!("the `integration.extension_pair` read only reads the checklist (`\"step\": \"poll\"`): send `{step}` as the `{PAIR_COMMAND}` command"));
    }
    let on = match text_arg(args, "node").or_else(|| text_arg(args, "node_id")) {
        Some(node) => Some(node.parse::<NodeId>().map_err(|_| format!("{INVALID_ARG}: `node` is not a machine's id"))?),
        None => None,
    };
    let result = pair_step_on(way, actor, &integration, text_arg(args, "profile"), on, PairStep::Poll, None).await?;
    serde_json::to_value(&result).map_err(|err| err.to_string())
}

// ------------------------------------------------- Wave B: the owner's setup

/// The member read `integration.catalog`: every integration the hub knows,
/// sorted by id, as Settings draws it, and what each machine of the
/// workspace can do with one.
pub const CATALOG_READ: &str = "integration.catalog";
/// What a screen that draws Telegram's sign-in in the app (a QR or a phone
/// number and code) names in the read's `draws`. One from before says
/// nothing: it cannot draw that way in, so it is served the one it knows
/// ([`before_in_app_login`]), whatever this hub offers.
pub const CATALOG_DRAWS_TELEGRAM_AUTH: &str = "telegram_auth";
/// What a screen that shows the redirect address of a client the member made by
/// how it is connected names in the read's `draws`. One from before says
/// nothing, and is served the one address it can show
/// ([`before_connected_redirect`]).
pub const CATALOG_DRAWS_CONNECTED_REDIRECT: &str = "connected_redirect";

/// Whether `args` name `what` among what their screen `draws`.
fn draws(args: &Value, what: &str) -> bool {
    args.get("draws").and_then(Value::as_array).is_some_and(|named| named.iter().any(|one| one == what))
}
/// The owner's read `integration.profile_secrets_status`: which of a
/// profile's secrets its machine keeps, never their values.
pub const SECRETS_STATUS_READ: &str = "integration.profile_secrets_status";
/// Installs an integration's program on a machine, as its manifest pins it.
pub const INSTALL_COMMAND: &str = "integration.install";
/// Keeps a profile's secrets on its machine.
pub const SECRET_SET_COMMAND: &str = "integration.profile_secret_set";
/// Forgets a profile's secrets on its machine.
pub const SECRET_CLEAR_COMMAND: &str = "integration.profile_secret_clear";
/// The host's check of a profile's sign-in.
pub const TEST_COMMAND: &str = "integration.profile_test";
/// A profile's one secret read by its machine from an app signed in there
/// (a built-in way's `local_secret_import`), never crossing the wire.
pub const SECRET_IMPORT_COMMAND: &str = pill_proto::integrations_exec::PROFILE_SECRET_IMPORT_COMMAND;
/// A sign-in a built-in's own CLI or app keeps on a machine, looked for;
/// used for a profile; and that canceled ([`local_signin`]).
pub const LOCAL_SIGNIN_DETECT_COMMAND: &str = pill_proto::integrations_exec::LOCAL_SIGNIN_DETECT_COMMAND;
pub const LOCAL_SIGNIN_ADOPT_COMMAND: &str = pill_proto::integrations_exec::PROFILE_LOCAL_SIGNIN_ADOPT_COMMAND;
pub const LOCAL_SIGNIN_CANCEL_COMMAND: &str = pill_proto::integrations_exec::PROFILE_LOCAL_SIGNIN_CANCEL_COMMAND;
/// Opens one pane of Privacy & Security on a Mac of the owner's.
pub const OPEN_PRIVACY_PANE_COMMAND: &str = pill_proto::integrations_exec::OPEN_PRIVACY_PANE_COMMAND;
/// One of the manifest's own setup commands (`login`, `probe`).
pub const OWNER_STEP_COMMAND: &str = pill_proto::integrations_exec::OWNER_STEP_COMMAND;
/// A live sign-in session started (§15.3, [`owner_step`]).
pub const OWNER_STEP_START_COMMAND: &str = pill_proto::integrations_exec::OWNER_STEP_START_COMMAND;
/// What a live sign-in session printed since, and how it stands.
pub const OWNER_STEP_POLL_COMMAND: &str = pill_proto::integrations_exec::OWNER_STEP_POLL_COMMAND;
/// A live sign-in session called off on its machine.
pub const OWNER_STEP_CANCEL_COMMAND: &str = pill_proto::integrations_exec::OWNER_STEP_CANCEL_COMMAND;
/// What a live sign-in session asked for, answered by its owner; or the code
/// its page showed him.
pub const OWNER_STEP_INPUT_COMMAND: &str = pill_proto::integrations_exec::OWNER_STEP_INPUT_COMMAND;
/// The hub's own commands a screen sends that are no record command: each
/// the owner's alone, held on the way in, never written, never kept for a
/// replay and never logged with its arguments ([`unrecorded`]). The list the
/// feed holds them aside by, from `pill-proto`, so the two never drift.
pub const UNRECORDED_COMMANDS: [&str; pill_proto::integrations_exec::UNRECORDED_INTEGRATION_COMMANDS.len()] = pill_proto::integrations_exec::UNRECORDED_INTEGRATION_COMMANDS;
/// Reads one of the owner's plugin files on a machine: what it would add.
pub const PLUGIN_CHECK_COMMAND: &str = pill_proto::integrations_exec::UNRECORDED_PLUGIN_COMMANDS[0];
/// Keeps one of the owner's plugins, in test.
pub const PLUGIN_ADD_COMMAND: &str = pill_proto::integrations_exec::UNRECORDED_PLUGIN_COMMANDS[1];
/// Lets agents use one of the owner's plugins, where the owner gives it.
pub const PLUGIN_APPROVE_COMMAND: &str = pill_proto::integrations_exec::UNRECORDED_PLUGIN_COMMANDS[2];
/// Forgets one of the owner's plugins, and its connection; its files stay.
pub const PLUGIN_REMOVE_COMMAND: &str = pill_proto::integrations_exec::UNRECORDED_PLUGIN_COMMANDS[3];
/// Puts one of the owner's approved plugins in force as its file says now,
/// all that is kept under it left as it is.
pub const PLUGIN_UPDATE_COMMAND: &str = pill_proto::integrations_exec::UNRECORDED_PLUGIN_COMMANDS[4];
/// How long an install may take on its machine: the node's own 15 minutes
/// (a download or a package manager), and room for the unpack or `uv tool
/// list` after it.
pub const INSTALL_WAIT: Duration = Duration::from_secs(17 * 60);

/// One integration as the catalog read gives it: the manifest's own words
/// for Settings (its way in in full, never a secret's value: a manifest
/// holds none), each secret's `key` its keystore name.
pub fn catalog_entry(entry: &Entry) -> Value {
    let raw = &entry.raw.read();
    let at = |key: &str| raw.get(key).cloned().unwrap_or(Value::Null);
    let runtime = raw.get("runtime").cloned().unwrap_or(Value::Null);
    let hints = raw.get("agent_hints").cloned().unwrap_or(Value::Null);
    let mut auth = at("auth");
    // Each secret's `key` (its `name`), under `auth` and each provider.
    fn keyed(secrets: Option<&mut Value>) {
        if let Some(Value::Array(secrets)) = secrets {
            for secret in secrets.iter_mut() {
                if let Some(name) = secret.get("name").cloned() {
                    secret["key"] = name;
                }
            }
        }
    }
    keyed(auth.get_mut("secrets"));
    if let Some(Value::Array(providers)) = auth.get_mut("providers") {
        for provider in providers.iter_mut() {
            keyed(provider.get_mut("secrets"));
        }
    }
    let manifest = &entry.manifest;
    // Which values name a profile's account, worked out here: the sheet
    // makes a new profile for another account rather than changing one the
    // hub would refuse ([`seeded_profile_update_ok`]).
    let mut profiles = at("profiles");
    let account = account_fields_by_way(manifest);
    if let Some(profiles) = profiles.as_object_mut() {
        // How its runs are held is Pill's own, and nothing a screen shows.
        profiles.remove("isolate_home");
        if !account.is_empty() {
            profiles.insert("account_fields".into(), json!(account));
        }
    }
    json!({
        "id": entry.id,
        "manifest_id": manifest.id,
        "name": manifest.name,
        "display_name": at("display_name"),
        "summary_line": entry.summary(),
        "category": at("category"),
        "subcategory": at("subcategory"),
        "aliases": raw.get("aliases").cloned().unwrap_or_else(|| json!([])),
        "tags": raw.get("tags").cloned().unwrap_or_else(|| json!([])),
        "about": at("about"),
        "instead": at("instead"),
        "auth": auth,
        "install": at("install"),
        "runtime": {
            "mode": runtime.get("mode").cloned().unwrap_or(Value::Null),
            "command": runtime.get("command").cloned().unwrap_or(Value::Null),
            "proxy_allowed": entry.proxy_allowed(),
            "tiers": runtime.get("capability_tiers").cloned().unwrap_or(Value::Null),
            "os_support": runtime.get("os_support").cloned().unwrap_or_else(|| json!([])),
            "local_host_only": entry.machine_local(),
            "unconfined": unconfined(manifest),
            "per_machine": entry.manifest.runtime.per_machine(),
            "proxy_opt_in": entry.manifest.runtime.proxy_allowed(),
            // Read beside `sandboxes_offline_integrations` of the machine
            // that keeps it (`node_capabilities`).
            "offline": runs_offline(manifest),
        },
        "profiles": profiles,
        "triggers": at("triggers"),
        "quick_examples": hints.get("quick_examples").cloned().unwrap_or_else(|| json!([])),
        "official_remote_mcp": runtime.get("remote_mcp_url").or_else(|| runtime.pointer("/remote_mcp_servers/0/url")).cloned().unwrap_or(Value::Null),
        "retention": at("retention"),
        "agent_managed_node": hints.get("agent_managed_node").cloned().unwrap_or(Value::Null),
        "is_builtin": raw.get("built_in").and_then(Value::as_bool).unwrap_or(false),
        "program": manifest.binary_name.clone().or_else(|| manifest.runtime.command.clone()),
        "tier": at("tier"),
        "license": at("license"),
        "upstream_repo": at("upstream_repo"),
        "icon": at("icon"),
        "setup_url": at("setup_url"),
        "setup_label": at("setup_label"),
        "setup_note": at("setup_note"),
        "setup_steps": at("setup_steps"),
    })
}

/// Telegram's sign-in in the app, as the product features name it
/// ([`WayIn::offers_feature`]).
pub const IN_APP_LOGIN: &str = "telegram_in_app_login";
/// The product feature a hub offers sign-in with a pasted code by
/// (`pill_proto::features`): where it is not said, the app lists nothing that
/// signs in no other way, and an agent is not told of it ([`told_of`]).
pub const CODE_SIGN_IN: &str = "integration_code_sign_in";
/// Why it is refused on a hub that does not offer it ([`IN_APP_LOGIN`]).
pub const TELEGRAM_LOGIN_NOT_OFFERED: &str = "this Pill does not offer Telegram's sign-in by QR code or phone yet: paste a session string instead";

/// The program that makes a Telegram session string, run by hand: how the step
/// that gives its command is told from the others ([`before_in_app_login`]).
const TELEGRAM_SESSION_COMMAND: &str = "telegram-mcp-generate-session";

/// Whether this hub lets a profile of `entry` sign in with `provider`: no
/// for Telegram's sign-in in the app, unless the hub offers it.
pub fn way_offered(telegram_in_app_login: bool, entry: &Entry, provider: Option<&str>) -> Result<(), String> {
    if !telegram_in_app_login && entry.manifest.way(provider).is_ok_and(|way| way.telegram_auth.is_some()) {
        return Err(TELEGRAM_LOGIN_NOT_OFFERED.to_owned());
    }
    Ok(())
}

/// Telegram's catalog entry as it was before its sign-in in the app, for a
/// hub that does not offer that ([`IN_APP_LOGIN`])
/// and so for any screen of it, an older one too: its legacy way in alone,
/// written as an integration with one way in writes it, and the steps that
/// way takes. Any other entry is left as it is. The manifest itself keeps
/// both ways, so a profile of either still runs.
pub fn before_in_app_login(entry: &Entry) -> std::borrow::Cow<'_, Entry> {
    use std::borrow::Cow;
    let auth = &entry.manifest.auth;
    let Some(legacy) = auth.legacy_provider.as_deref().filter(|_| auth.providers.iter().any(|way| way.telegram_auth.is_some())) else { return Cow::Borrowed(entry) };
    let raw = entry.raw.read();
    let way = raw.pointer("/auth/providers").and_then(Value::as_array).and_then(|ways| ways.iter().find(|way| way["id"] == legacy));
    let mut way = way.and_then(Value::as_object).cloned().unwrap_or_default();
    for of_a_choice in ["id", "name", "note"] {
        way.remove(of_a_choice);
    }
    let mut now = raw.clone();
    now["auth"] = Value::Object(way);
    now["setup_note"] = json!("Create a Telegram app for its API ID and hash, then make a session string by signing in once. Installing needs git on this machine. Connect checks the session by reading your own profile.");
    // The one step that gives the pinned command, as the manifest has it: in
    // its `copy`, or in its words. Left out, never sent empty, where no step
    // does.
    let gives = |step: &&Value| ["copy", "text"].iter().any(|part| step[*part].as_str().is_some_and(|said| said.contains(TELEGRAM_SESSION_COMMAND)));
    let makes = raw["setup_steps"].as_array().into_iter().flatten().find(gives).cloned().map(|mut step| {
        if let Some(rest) = step["text"].as_str().and_then(|text| text.strip_prefix("Then, on ")) {
            step["text"] = json!(format!("On {rest}"));
        }
        step
    });
    let first = json!({ "text": "Sign in at my.telegram.org, open API development tools and create an app. Copy its api_id and api_hash." });
    let last = json!({ "text": "Paste the API ID, the API hash and the session string it prints. Connect reads your own profile once to check them." });
    now["setup_steps"] = std::iter::once(first).chain(makes).chain([last]).collect();
    Cow::Owned(Entry { raw: now.into(), ..entry.clone() })
}

/// An entry whose member's own client comes back by how the screen is connected
/// (`auth.remote_mcp_oauth.fallback_redirect_uri`), as it was before that, for
/// an app that cannot show it ([`CATALOG_DRAWS_CONNECTED_REDIRECT`]): its
/// fallback is the address it pins, written into its steps and into a page
/// that makes the app with it (Slack's link). The sign-in such an app starts
/// is sent that very address
/// ([`crate::remote_mcp_oauth::shows_connected_redirect`]). Any other entry is
/// left as it is.
pub fn before_connected_redirect(entry: std::borrow::Cow<'_, Entry>) -> std::borrow::Cow<'_, Entry> {
    use std::borrow::Cow;
    const PUT: &str = "{redirect_uri}";
    const PUT_IN_A_LINK: &str = "%7Bredirect_uri%7D";
    fn filled(value: &mut Value, uri: &str, in_a_link: &str) {
        match value {
            Value::String(text) if text.contains(PUT) || text.contains(PUT_IN_A_LINK) => *text = text.replace(PUT_IN_A_LINK, in_a_link).replace(PUT, uri),
            Value::Array(all) => all.iter_mut().for_each(|one| filled(one, uri, in_a_link)),
            Value::Object(all) => all.values_mut().for_each(|one| filled(one, uri, in_a_link)),
            _ => {}
        }
    }
    let Some(uri) = entry.manifest.auth.remote_mcp_oauth.as_ref().and_then(|spec| spec.fallback_redirect_uri.clone()) else { return entry };
    let in_a_link = crate::file_downloads::percent_encode(&uri);
    let mut now = entry.raw.read();
    for part in ["auth", "setup_steps", "setup_note", "setup_url"] {
        if let Some(value) = now.get_mut(part) {
            filled(value, &uri, &in_a_link);
        }
    }
    if let Some(spec) = now.pointer_mut("/auth/remote_mcp_oauth").and_then(Value::as_object_mut) {
        spec.remove("fallback_redirect_uri");
        spec.insert("redirect_uri".into(), json!(uri));
    }
    Cow::Owned(Entry { raw: now.into(), ..entry.into_owned() })
}

/// The member read `integration.catalog` ([`CATALOG_READ`]): `entries`,
/// sorted by id ([`catalog_entry`]), the built-ins alone; `plugins`, always
/// said (`[]` for none): for the owner every plugin the hub keeps, in test,
/// approved or no longer passing its checks (`error`), for anyone else the
/// approved ones with no file path ([`crate::custom_plugins::CustomPlugins::rows`]);
/// and `node_capabilities`, for every
/// machine paired and not revoked (of a thread's, those its work reaches,
/// [`crate::targets::machines_reached`]): whether it holds a call from elsewhere
/// in its sandbox, whether it runs what Wave A3b-2 and B add, its system,
/// and whether it is connected now.
///
/// With `only: "node_capabilities"` it answers `node_capabilities` alone
/// (for a member, with `pinned_installs`, which a machine coming up moves too),
/// and says so (`only` given back): what a screen that already holds the
/// catalog asks again when a machine comes up or the line opens again, never
/// every manifest and plugin anew. Any other `only` is read as nothing and
/// answered in full, as a hub from before answers it.
///
/// `draws` names what the screen can draw that an older one cannot
/// ([`CATALOG_DRAWS_TELEGRAM_AUTH`], [`CATALOG_DRAWS_CONNECTED_REDIRECT`]); a
/// hub from before reads nothing of it.
/// A thread is given what the hub offers whether or not it says so.
pub async fn client_catalog(way: &WayIn, actor: &Actor, args: &Value) -> Result<Value, String> {
    let capabilities = node_capabilities(way, actor).await?;
    if args.get("only").and_then(Value::as_str) == Some(CATALOG_ONLY_CAPABILITIES) {
        let mut answer = json!({ "only": CATALOG_ONLY_CAPABILITIES, "node_capabilities": capabilities });
        with_pinned_installs(way, actor, &mut answer);
        return Ok(answer);
    }
    // A thread draws nothing: it starts the sign-in with its own tools
    // (`integration_owner_step_start`), and learns its way's id here.
    let in_app_login = way.offers_feature(IN_APP_LOGIN) && (matches!(actor, Actor::Thread { .. }) || draws(args, CATALOG_DRAWS_TELEGRAM_AUTH));
    let connected = matches!(actor, Actor::Thread { .. }) || draws(args, CATALOG_DRAWS_CONNECTED_REDIRECT);
    let entries: Vec<Value> = catalog()
        .iter()
        .filter(|e| !is_withheld_built_in(&e.id, |feature| way.offers_feature(feature)))
        .map(|entry| if in_app_login { std::borrow::Cow::Borrowed(entry) } else { before_in_app_login(entry) })
        .map(|entry| {
            let entry = if connected { entry } else { before_connected_redirect(entry) };
            catalog_entry(&entry)
        })
        .collect();
    // The owner reads every plugin kept, and where each file is; anyone else
    // the approved ones alone.
    let who = actor.clone();
    let owner = matches!(actor, Actor::Member { .. }) && way.record.read(move |store| is_owner(store, &who)).await.map_err(|err| err.to_string())?;
    let mut plugins = way.custom_plugins.rows(owner);
    if owner {
        // A custom-tier connection whose plugin the hub keeps nothing of is
        // listed too, so it (and its access) can be removed.
        let connections = way.record.read(|store| store.all::<IntegrationConnectionRow>()).await.map_err(|err| err.to_string())?;
        for connection in connections.iter().filter(|connection| orphaned(way, connection)) {
            let id = connection.integration_id.to_lowercase();
            if plugins.iter().all(|row| row["id"] != id.as_str()) {
                plugins.push(crate::custom_plugins::orphan_row(&id, connection.default_node_id.as_ref()));
            }
        }
    }
    let mut answer = json!({ "entries": entries, "plugins": plugins, "node_capabilities": capabilities });
    with_pinned_installs(way, actor, &mut answer);
    Ok(answer)
}

/// `integration.catalog`'s `pinned_installs`, where the hub keeps
/// connected built-ins at their pins: one row per machine and plugin folder
/// ([`reconcile::PinStatus`]), sorted, for Settings to show installed
/// against pinned. Left out where the reconciler is off (or not this hub's),
/// so a screen reads nothing of it, as from a hub from before.
///
/// A member's alone: a row says which built-ins are connected and which
/// machines their profiles name, which [`crate::reads`] keeps from a thread
/// in a sealed compartment, and from any thread past a moved profile's reach.
fn with_pinned_installs(way: &WayIn, actor: &Actor, answer: &mut Value) {
    if !matches!(actor, Actor::Member { .. }) {
        return;
    }
    if let Some(status) = way.pinned_installs() {
        answer["pinned_installs"] = serde_json::to_value(status).unwrap_or_else(|_| json!([]));
    }
}

/// `integration.catalog`'s `only` that asks for `node_capabilities` alone.
pub const CATALOG_ONLY_CAPABILITIES: &str = "node_capabilities";

/// What each machine paired and not revoked can do with an integration, by
/// its id: `integration.catalog`'s `node_capabilities`, of those `actor` is
/// told of.
async fn node_capabilities(way: &WayIn, actor: &Actor) -> Result<serde_json::Map<String, Value>, String> {
    let told = crate::targets::machines_told(&way.record, actor).await?;
    let nodes = way.record.read(|store| store.all::<pill_proto::Node>()).await.map_err(|err| err.to_string())?;
    let files = way.files();
    let mut capabilities = serde_json::Map::new();
    for node in nodes.into_iter().filter(|node| !node.revoked && told.as_ref().is_none_or(|told| told.contains(&node.id))) {
        let (sandboxes, egress, profiles_v2, online) = files.map_or((false, false, false, false), |files| (files.sandboxes_integrations(&node.id), files.confines_integration_egress(&node.id), files.runs_integration_profiles_v2(&node.id), files.node_online(&node.id)));
        // Whether it lets in, from elsewhere, a tool that reaches no network
        // (`runtime.offline`): all Windows holds without its administrator
        // setup.
        let sandboxes_offline = files.is_some_and(|files| files.lets_tool_in(&node.id, true));
        let custom_plugins = files.is_some_and(|files| files.reads_custom_plugins(&node.id));
        // Read alone (`#17876` N5): which tier holds a call from elsewhere's
        // network there, and whether it runs a manifest's helper programs and
        // reaches its declared ports.
        let exec_helpers = files.is_some_and(|files| files.runs_integration_exec_helpers(&node.id));
        let egress_ports = files.is_some_and(|files| files.reaches_integration_egress_ports(&node.id));
        let tier = files.and_then(|files| files.integration_confinement_tier(&node.id));
        // Whether a Telegram sign-in can run there: its Pill signs in itself
        // (one from before is to be updated), and holds Pill's own app (a
        // build from source holds none).
        let telegram_auth = files.is_some_and(|files| files.signs_in_telegram(&node.id));
        let telegram_app = files.is_some_and(|files| files.holds_telegram_app(&node.id));
        // Whether it looks for a sign-in already there: a sheet asks no other.
        let local_signin = files.is_some_and(|files| files.adopts_local_signins(&node.id));
        capabilities.insert(node.id.to_string(), json!({ "sandboxes_integrations": sandboxes, "sandboxes_offline_integrations": sandboxes_offline, "egress_confinement": egress, "exec_helpers": exec_helpers, "egress_ports": egress_ports, "confinement_tier": tier, "profiles_v2": profiles_v2, "custom_plugins": custom_plugins, "telegram_auth": telegram_auth, "telegram_default_app": telegram_app, "local_signin_adopt": local_signin, "os": node.os, "online": online }));
    }
    Ok(capabilities)
}

/// The secrets a profile of `entry` keeps, by the manifest's name, with the
/// variable each goes in: its way in's (`provider`'s, or every way's where
/// none is chosen yet), and those `auth.secrets` names beside its
/// providers.
pub fn secret_names(entry: &Entry, provider: Option<&str>) -> BTreeMap<String, String> {
    let manifest = &entry.manifest;
    let ways = match manifest.way(provider) {
        Ok(way) => vec![way],
        Err(_) => manifest.auth.ways(),
    };
    ways.iter().flat_map(|way| way.secrets.iter()).chain(manifest.auth.secrets.iter()).map(|secret| (secret.name.clone(), secret.env.clone())).collect()
}

/// What an owner's setup step is about: the integration, the profile it
/// names (by id or slug), and the machine it runs on (the one named, else
/// the profile's or the connection's).
struct Target {
    entry: Entry,
    row: Option<IntegrationProfileRow>,
    node: NodeId,
    /// Where `row` stood as it was read, for a check of it.
    at: Option<pill_proto::IntegrationCheckedAt>,
    /// What an order of this step is planned for.
    planned: Planned,
}

/// A text argument, trimmed, or none.
pub(crate) fn opt_text(args: &Value, key: &str) -> Result<Option<String>, pill_proto::Rejected> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) if text.trim().is_empty() => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.trim().to_owned())),
        Some(_) => Err(pill_proto::Rejected::invalid(format!("`{key}` is text"))),
    }
}

/// The owner's alone ([`is_owner`]), checked before anything is read.
pub(crate) async fn owner_only(way: &WayIn, actor: &Actor, command: &str) -> Result<(), pill_proto::Rejected> {
    if !matches!(actor, Actor::Member { .. }) {
        return Err(pill_proto::Rejected::MembersOnly { command: command.to_owned() });
    }
    let who = actor.clone();
    if !way.record.read(move |store| is_owner(store, &who)).await.map_err(|err| pill_proto::Rejected::Failed { error: err.to_string() })? {
        return Err(pill_proto::Rejected::not_allowed("an integration's setup is the owner's alone"));
    }
    Ok(())
}

/// [`Target`] from a command's or a read's arguments: `integration_id`,
/// `profile_id` (an id or a slug; `required`: it must be named), `node_id`.
/// The owner's: every profile, whatever its reach.
async fn target_of(way: &WayIn, args: &Value, required: bool) -> Result<Target, pill_proto::Rejected> {
    target_in(way, args, required, None).await
}

/// [`target_of`] for a thread's setup tool or ask: a profile the thread
/// does not see ([`crate::reads::thread_sees_integration_profile`]: a
/// Git-moved one past its account's reach as it was) is told as one that
/// is not there, before its machine is weighed; so is one of the owner's
/// plugins still in test, as an integration that is not there.
async fn target_for(way: &WayIn, thread: &ThreadId, args: &Value, required: bool) -> Result<Target, pill_proto::Rejected> {
    target_in(way, args, required, Some(thread)).await
}

async fn target_in(way: &WayIn, args: &Value, required: bool, by: Option<&ThreadId>) -> Result<Target, pill_proto::Rejected> {
    use pill_proto::Rejected;
    let integration = opt_text(args, "integration_id")?.ok_or_else(|| Rejected::invalid("name the `integration_id`"))?.to_lowercase();
    // The owner's own setup: the built-ins and every plugin of the owner's,
    // in test or approved; for a thread, those approved alone.
    let entry = crate::remote_mcp_oauth::known_to(way, by).get(&integration).ok_or_else(|| Rejected::invalid(format!("no integration `{integration}` in the catalog")))?.clone();
    let named = opt_text(args, "profile_id")?;
    if required && named.is_none() {
        return Err(Rejected::invalid("name the `profile_id`"));
    }
    let asked = match opt_text(args, "node_id")? {
        Some(node) => Some(node.parse::<NodeId>().map_err(|_| Rejected::invalid(format!("{INVALID_ARG}: `node_id` is not a machine's id")))?),
        None => None,
    };
    let key = entry.id.clone();
    let by = by.cloned();
    let (row, connection) = way
        .record
        .read(move |store| {
            // Its own alone: another integration's that does not read never
            // refuses this one's step.
            let connection = store.integration_connection_of(&key)?;
            let profiles = store.integration_profiles_of(&key)?;
            let mut row = named.as_deref().map(|named| profiles.into_iter().find(|p| p.id.as_str() == named || p.slug == named));
            if let (Some(thread), Some(Some(found))) = (by.as_ref(), row.as_ref()) {
                if !crate::reads::thread_sees_integration_profile(store, thread, found)? {
                    row = Some(None);
                }
            }
            Ok((row, connection))
        })
        .await
        .map_err(|err| Rejected::Failed { error: err.to_string() })?;
    let row = match row {
        Some(Some(row)) => Some(row),
        Some(None) => return Err(Rejected::invalid(format!("{} has no profile {:?}", entry.name(), opt_text(args, "profile_id")?.unwrap_or_default()))),
        None => None,
    };
    let kept = pair_node(connection.as_ref(), row.as_ref());
    let at = row.as_ref().map(|row| pill_proto::IntegrationCheckedAt::of(connection.as_ref(), row));
    let node = match (asked, kept) {
        // A profile's secrets and sign-in are on its own machine (its own,
        // or the connection's it inherits): never another's.
        (Some(asked), Some(kept)) if row.is_some() && asked != kept => {
            return Err(Rejected::invalid("that profile is kept on another machine: name its own, or none"));
        }
        (Some(asked), _) => asked,
        (None, Some(kept)) => kept,
        (None, None) => return Err(Rejected::invalid(format!("pick the machine {} is set up on first", entry.name()))),
    };
    let planned = Planned::setup(row.as_ref(), connection.as_ref(), &node);
    Ok(Target { entry, row, node, at, planned })
}

/// The machine of the profile kept under [`DEFAULT_PROFILE`], for a step that
/// named none and so runs in its folder: `Some(None)` where it names no
/// machine, none where there is no such profile, or one was named.
async fn default_kept(way: &WayIn, target: &Target) -> Result<Option<Option<NodeId>>, pill_proto::Rejected> {
    if target.row.is_some() {
        return Ok(None);
    }
    let key = target.entry.id.clone();
    way.record
        .read(move |store| {
            let Some(row) = store.integration_profiles_of(&key)?.into_iter().find(|p| p.slug == DEFAULT_PROFILE) else { return Ok(None) };
            let connection = store.integration_connection_of(&row.integration_id)?;
            Ok(Some(pair_node(connection.as_ref(), Some(&row))))
        })
        .await
        .map_err(|err| pill_proto::Rejected::Failed { error: err.to_string() })
}

/// `args`, naming the profile [`DEFAULT_PROFILE`].
fn naming_default(args: &Value) -> Value {
    let mut named = args.clone();
    named["profile_id"] = json!(DEFAULT_PROFILE);
    named
}

/// The target of a sign-in: one that names no profile signs in, on the machine
/// that keeps the profile `default`, that very profile. It is held to that
/// one's own way in, and refused once it is removed, never put back for the
/// next of that name to find. On any other machine it is a setup of its own, as
/// it was.
async fn signs_in_default(way: &WayIn, args: &Value, target: Target) -> Result<Target, pill_proto::Rejected> {
    match default_kept(way, &target).await? {
        Some(kept) if kept.as_ref().is_none_or(|kept| *kept == target.node) => target_of(way, &naming_default(args), true).await,
        _ => Ok(target),
    }
}

/// The profile's slug on its machine.
fn slug_of(row: Option<&IntegrationProfileRow>) -> String {
    row.map_or_else(|| DEFAULT_PROFILE.to_owned(), |row| row.slug.clone())
}

/// The owner's read `integration.profile_secrets_status`
/// ([`SECRETS_STATUS_READ`]): `{ "keys": { <name>: <kept> } }` for every
/// secret the profile's way in asks for, read from its machine; never a
/// value.
pub async fn client_secrets_status(way: &WayIn, actor: &Actor, args: &Value) -> Result<Value, String> {
    owner_only(way, actor, SECRETS_STATUS_READ).await.map_err(|why| why.to_string())?;
    if let Some(status) = crate::remote_mcp_key::secrets_status(way, args).await? {
        return Ok(status);
    }
    let target = target_of(way, args, true).await.map_err(|why| why.to_string())?;
    let names = secret_names(&target.entry, target.entry.provider_of(target.row.as_ref()));
    let files = way.files().ok_or("the hub is still starting: retry")?;
    let op = IntegrationOp::ProfileSecretsStatus { integration_id: target.entry.id.clone(), profile: slug_of(target.row.as_ref()) };
    let present = match files.integration_planned(&target.node, &target.planned, op, Duration::from_millis(PAIR_STEP_MS) + ANSWER_GRACE).await? {
        IntegrationResult::SecretsStatus { present } => present,
        IntegrationResult::Refused { reason } => return Err(reason),
        other => return Err(format!("the machine answered something else: {}", kind(&other))),
    };
    let keys: serde_json::Map<String, Value> = names.into_iter().map(|(name, env)| (name, Value::Bool(present.contains(&env)))).collect();
    Ok(json!({ "keys": keys }))
}

/// What a machine is ordered to install for `entry`, planned from its
/// manifest's pinned `install` with the plugin's own planner
/// (`pill_plugin::installer`): a package manager's words with the
/// version's folder left for the machine to fill ([`INSTALL_DIR`]), or a
/// release's artifact for each platform it ships, its program's path in
/// the archive filled in for that platform. A custom manifest never runs
/// install scripts.
///
/// The folder it goes in ([`install_folder`]): `<plugin>/<version>`, the
/// version keyed after a `+` by what else decides what is installed
/// ([`pill_plugin::installer::install_key`]: a commit-pinned git source's
/// `<rev12>`, a uv install's `c-<digest12>` constraints, `e-<digest12>`
/// extras and `w-<digest12>` packages installed beside it (`with`), `s`
/// for npm or uv install scripts with no commit pinned, and every uv
/// install's Python last, `py<minor>`), and a
/// built-in sharing its program and `install` with other built-ins in the
/// folder of the first of them by manifest id.
pub fn plan_install(entry: &Entry) -> Result<InstallOrder, String> {
    plan_install_in(entry, catalog())
}

/// The program an entry runs, as an install links it: its `binary_name`,
/// else its `runtime.command`, a bare name ([`program_check`]).
fn install_program(manifest: &IntegrationManifest) -> Option<String> {
    manifest.binary_name.clone().or_else(|| manifest.runtime.command.clone()).filter(|program| program_check(program).is_ok())
}

/// A program's name as Pill's own installs (`<data>/integrations/bin`) hold
/// it, for telling two apart: lower case (a Mac's disk is blind to case, so
/// a link `GH` replaces `gh`), without `.exe`, and without trailing dots
/// (Windows drops them, so `gh.` is written as `gh`, and `gh.exe.` as
/// `gh.exe`, which a spawn of `gh` tries first).
fn bin_key(name: &str) -> String {
    let lower = name.trim().to_ascii_lowercase();
    let lower = lower.trim_end_matches('.');
    lower.strip_suffix(".exe").unwrap_or(lower).trim_end_matches('.').to_owned()
}

/// The end of every refusal [`bin_collision`] gives, for telling it (a
/// plugin's own fault) from a hub that failed to keep it.
pub const BIN_COLLISION_FIX: &str = "give your plugin's program a name of its own (binary_name)";

/// Whether `manifest`'s install links its program into Pill's own installs
/// (`bin/<program>`): a release always, an npm, uv or cargo install from
/// its own folder's `bin`. A system binary, Homebrew or a hosted server
/// links nothing there.
fn links_into_bin(manifest: &IntegrationManifest) -> bool {
    use pill_plugin::installer::InstallStrategy;
    manifest.install.as_ref().is_some_and(|install| matches!(install.strategy, InstallStrategy::GithubRelease | InstallStrategy::Npm | InstallStrategy::Uv | InstallStrategy::Cargo))
}

/// The names `manifest`'s programs are looked for by in Pill's own
/// installs, which a node searches before the `PATH` (and where a
/// built-in's pinned `-jar` JAR is found): its install's program
/// ([`install_program`]), its `runtime.command`, a system binary's
/// `package_spec`, and its `runtime.exec_helpers` (a call from elsewhere's
/// helpers, found in `bin/` first and let into the run's sandbox), each a
/// bare name, as [`bin_key`]s. One that names Pill's own `pill-printenv` holds
/// the system's `printenv` too: a machine from before Pill's own is sent that
/// name in its place
/// ([`pill_proto::integrations_exec::IntegrationRunSpec::lower_secret_env_helper`]),
/// and finds it in `bin/` first.
fn bin_names(manifest: &IntegrationManifest) -> BTreeSet<String> {
    use pill_plugin::installer::InstallStrategy;
    use pill_proto::integrations_exec::{is_secret_env_helper_name, SYSTEM_SECRET_ENV_HELPER};
    let system = manifest.install.as_ref().filter(|install| install.strategy == InstallStrategy::SystemBinary).and_then(|install| install.package_spec.clone());
    install_program(manifest)
        .into_iter()
        .chain(manifest.runtime.command.clone())
        .chain(system)
        .chain(manifest.runtime.exec_helpers.iter().cloned())
        .chain(manifest.runtime.exec_helpers.iter().any(|helper| is_secret_env_helper_name(helper)).then(|| SYSTEM_SECRET_ENV_HELPER.to_owned()))
        .filter(|name| program_check(name).is_ok())
        .map(|name| bin_key(&name))
        .collect()
}

/// `itm_01MA85Y23D7AG8RQ3F2D99Z2J1` (N1, #33296): why `manifest`, a plugin
/// of the owner's, may not install its program, if it may not. Pill's own
/// installs are one flat `bin/` folder for every integration, and a run
/// finds its program there by name alone, so a plugin whose install links
/// `bin/<name>` for a name one of `others` runs (`gh`, a built-in's pinned
/// JAR) would re-point that integration at the plugin's file, run with
/// the other's profile and secrets. `others` are the built-ins, or the
/// owner's other plugins; one of the same id is the plugin itself. None:
/// it links nothing, or nothing another runs.
pub fn bin_collision<'a>(manifest: &IntegrationManifest, others: impl IntoIterator<Item = &'a Entry>) -> Option<String> {
    let (program, other) = bin_taken_by(manifest, others)?;
    Some(format!("{program} is a program {} looks for in Pill's installs: {BIN_COLLISION_FIX}", other.name()))
}

/// [`bin_collision`] among the owner's own plugins, where what is said may
/// reach a thread: that another of them has the name, never which.
pub fn bin_collision_unnamed<'a>(manifest: &IntegrationManifest, others: impl IntoIterator<Item = &'a Entry>) -> Option<String> {
    let (program, _) = bin_taken_by(manifest, others)?;
    Some(format!("{program} is a program another of the owner's plugins looks for in Pill's installs: {BIN_COLLISION_FIX}"))
}

/// The program `manifest`'s install links that one of `others` runs, and
/// that one ([`bin_collision`]).
fn bin_taken_by<'a>(manifest: &IntegrationManifest, others: impl IntoIterator<Item = &'a Entry>) -> Option<(String, &'a Entry)> {
    if !links_into_bin(manifest) {
        return None;
    }
    let program = install_program(manifest)?;
    let mine = bin_key(&program);
    let own = manifest.id.trim().to_ascii_lowercase();
    others
        .into_iter()
        .filter(|other| other.manifest.id.trim().to_ascii_lowercase() != own && other.id.trim().to_ascii_lowercase() != own)
        .find(|other| bin_names(&other.manifest).contains(&mine))
        .map(|other| (program, other))
}

/// Where `entry`'s pinned install goes on a machine, as
/// `<data>/integrations/installs/<plugin>/<version>`'s two names:
///
/// - `<version>`: [`pill_plugin::installer::install_key`], the version, then
///   after a `+`, joined by `.` in this order: a commit-pinned git source's
///   `<rev12>`; a `uv` install's `constraints` as `c-<digest12>`; its
///   `package_spec`'s extras as `e-<digest12>` (the normalized set); its
///   `with` pins as `w-<digest12>`; `s` for an npm or uv install with
///   `allow_scripts` and no commit pinned; and last, for a uv install, the
///   Python it is made with as `py<minor>` (`py312`)
///   (`<version>+<rev12>.c-<digest12>.e-<digest12>.w-<digest12>.py312` with
///   all but `s`). So a new commit, a tightened dependency bound, another
///   set of extras, another pin beside it, scripts turned on or another
///   Python at the same version is installed anew, never found "there
///   already". At most 128 bytes in all, as is the plugin id
///   (`pill_proto::integrations_exec::INSTALL_COMPONENT_MAX_LEN`), as a
///   node takes; [`plan_install_in`] refuses a longer one;
/// - `<plugin>`: its manifest's id, but for a built-in (one of `built_ins`,
///   as written there, never `custom`) whose program other built-ins run
///   from an identical `install` (`nextcloud-files`, `nextcloud-talk`):
///   the least of their manifest ids, so each installs and links one
///   folder, and a second Connect finds the first's in place instead of
///   installing again and turning the program's link to its own. A custom
///   plugin, or a built-in pinned differently, keeps its own folder.
fn install_folder(entry: &Entry, built_ins: &Catalog) -> (String, Option<String>) {
    let manifest = &entry.manifest;
    let version = manifest.install.as_ref().and_then(pill_plugin::installer::install_key);
    let own = manifest.id.clone();
    let (Some(install), Some(program)) = (&manifest.install, install_program(manifest)) else { return (own, version) };
    let built_in = |other: &Entry| other.manifest.tier != IntegrationTier::Custom;
    if manifest.tier == IntegrationTier::Custom || !built_ins.get(&entry.id).is_some_and(|known| built_in(known) && known.manifest == *manifest) {
        return (own, version);
    }
    let shared = built_ins
        .iter()
        .filter(|other| built_in(other) && other.manifest.install.as_ref() == Some(install) && install_program(&other.manifest).as_deref() == Some(program.as_str()))
        .map(|other| other.manifest.id.as_str())
        .min()
        .map_or(own, str::to_owned);
    (shared, version)
}

/// [`plan_install`] with the built-ins `built_ins` ([`install_folder`]).
fn plan_install_in(entry: &Entry, built_ins: &Catalog) -> Result<InstallOrder, String> {
    use pill_plugin::installer::{build_package_install_argv, InstallPlan, InstallStrategy, PlatformTarget, VersionCheck};
    let manifest = &entry.manifest;
    let program = install_program(manifest);
    let Some(spec) = &manifest.install else {
        return if manifest.runtime.mode == RuntimeMode::RemoteMcp {
            Ok(InstallOrder { integration_id: entry.id.clone(), plugin_id: manifest.id.clone(), program: None, version: None, step: InstallStep::Remote, os_support: os_support_of(manifest) })
        } else {
            Err(format!("{} names no install", entry.name()))
        };
    };
    if spec.allow_scripts && manifest.tier == pill_plugin::integration::IntegrationTier::Custom {
        return Err("allow_scripts is only for audited packages pill ships: a custom manifest installs with scripts off".into());
    }
    // A release's own caps (Lean's toolchain is past a machine's 512 MiB /
    // 1 GiB): an audited built-in's alone, never a custom manifest's.
    if spec.overrides_release_caps() && (!manifest.built_in || manifest.tier == pill_plugin::integration::IntegrationTier::Custom) {
        return Err(pill_plugin::installer::RELEASE_CAPS_BUILT_IN_ONLY.into());
    }
    // Packages installed beside it (`install.with`): an audited built-in's
    // alone, never a custom manifest's.
    if spec.installs_with() && (!manifest.built_in || manifest.tier == pill_plugin::integration::IntegrationTier::Custom) {
        return Err(pill_plugin::installer::UV_WITH_BUILT_IN_ONLY.into());
    }
    // Pill's own namespace (`dev.pill`, `dev.pill.*`): a built-in's alone,
    // so a custom manifest never plans into a built-in's folder.
    if pill_proto::integrations_exec::is_reserved_built_in_id(&manifest.id) && (!manifest.built_in || manifest.tier == pill_plugin::integration::IntegrationTier::Custom) {
        return Err(pill_proto::integrations_exec::reserved_id_refused());
    }
    // N1 (#33296): never a built-in's program in Pill's installs, again
    // here however the plugin's entry was made ([`bin_collision`]).
    if manifest.tier == pill_plugin::integration::IntegrationTier::Custom {
        if let Some(why) = bin_collision(manifest, built_ins.iter().filter(|other| other.manifest.tier != pill_plugin::integration::IntegrationTier::Custom)) {
            return Err(why);
        }
    }
    let dir = Path::new(PLANNED_DIR);
    let relative = |path: Option<PathBuf>| path.and_then(|path| path.strip_prefix(dir).ok().map(|rest| rest.to_string_lossy().replace('\\', "/"))).filter(|rest| !rest.is_empty());
    let step = if spec.strategy == InstallStrategy::GithubRelease {
        let mut assets = BTreeMap::new();
        for target in PlatformTarget::ALL {
            if !spec.download_urls.contains_key(&target) {
                continue;
            }
            if let InstallPlan::Download { url, sha256, asset_pattern, .. } = build_package_install_argv(spec, target, dir).map_err(|why| why.to_string())? {
                assets.insert(target.as_str().to_owned(), ReleaseAsset { url, sha256, asset_path: asset_pattern });
            }
        }
        if assets.is_empty() {
            return Err(format!("{} pins no release for any platform", entry.name()));
        }
        InstallStep::Download { assets, max_download_bytes: spec.max_download_bytes, max_unpacked_bytes: spec.max_unpacked_bytes }
    } else {
        let target = PlatformTarget::current().unwrap_or(PlatformTarget::LinuxX86_64);
        match build_package_install_argv(spec, target, dir).map_err(|why| why.to_string())? {
            InstallPlan::Command { argv, env, expected_version, version_check, bin_dir, files, .. } => {
                let argv = argv.into_iter().map(|word| on_the_wire(word, PLANNED_DIR)).collect::<Result<Vec<_>, _>>()?;
                let env = env.into_iter().map(|(name, value)| Ok((name, on_the_wire(value, PLANNED_DIR)?))).collect::<Result<BTreeMap<_, _>, String>>()?;
                let (uv_package, npm_package) = match version_check {
                    VersionCheck::UvToolList { package, .. } => (Some(package), None),
                    VersionCheck::NpmPackageJson { package } => (None, Some(package)),
                    VersionCheck::Program => (None, None),
                };
                // A uv install's `constraints.txt`, by its path in the
                // version's folder, for the machine to write there first.
                let mut kept = BTreeMap::new();
                for (path, content) in files {
                    let at = relative(Some(path.clone())).ok_or_else(|| format!("{}'s install writes {} outside its own folder", entry.name(), path.display()))?;
                    kept.insert(at, content);
                }
                InstallStep::Command { argv, env, expected_version, uv_package, npm_package, bin_dir: relative(bin_dir), files: kept }
            }
            InstallPlan::PathCheck { program: named, expected_version } => {
                let looked = named.or_else(|| program.clone());
                // An interpreter its manifest runs with a pinned script or
                // module (`node ./server.js`) is looked for with those
                // words, which the node checks again; never installed.
                let command = manifest.runtime.command();
                let fixed_args = if looked.as_deref() == Some(command) && is_interpreter(command) { manifest.runtime.args.clone() } else { Vec::new() };
                InstallStep::PathCheck { program: looked, expected_version, fixed_args }
            }
            InstallPlan::Remote => InstallStep::Remote,
            InstallPlan::Download { .. } => return Err(format!("{}'s install is not a release", entry.name())),
        }
    };
    let (plugin_id, version) = install_folder(entry, built_ins);
    // Never an order a node refuses for its folder's names (a manifest
    // checked before the cap, or made some other way): #33009 M2.
    let most = pill_proto::integrations_exec::INSTALL_COMPONENT_MAX_LEN;
    if plugin_id.len() > most {
        return Err(format!("{}'s plugin id is {} bytes: at most {most}", entry.name(), plugin_id.len()));
    }
    if let Some(version) = version.as_ref().filter(|version| version.len() > most) {
        return Err(format!("{}'s install folder name (its version and what else pins it) is {} bytes: at most {most}", entry.name(), version.len()));
    }
    Ok(InstallOrder { integration_id: entry.id.clone(), plugin_id, program, version, step, os_support: os_support_of(manifest) })
}

/// The folder an install is planned in, standing for the machine's own: an
/// absolute path where this hub runs, as the planner asks of any folder.
/// [`INSTALL_DIR`] is one on Unix; on Windows a path is absolute only with
/// its drive. Never on the wire: [`on_the_wire`] puts [`INSTALL_DIR`] back.
#[cfg(windows)]
const PLANNED_DIR: &str = r"C:\{install_dir}";
#[cfg(not(windows))]
const PLANNED_DIR: &str = INSTALL_DIR;

/// A word of an install planned in `planned`, as every machine reads it:
/// [`INSTALL_DIR`] in its place and `/` between the parts after it, the same
/// from a hub on any system. One that names `planned` anywhere but at its
/// start, as a folder, is refused: no machine would fill it in.
fn on_the_wire(word: String, planned: &str) -> Result<String, String> {
    if planned == INSTALL_DIR {
        return Ok(word);
    }
    match word.strip_prefix(planned) {
        Some(rest) if (rest.is_empty() || rest.starts_with(['/', '\\'])) && !rest.contains(planned) => Ok(format!("{INSTALL_DIR}{}", rest.replace('\\', "/"))),
        None if !word.contains(planned) => Ok(word),
        _ => Err(format!("the install names its folder inside a word: {word:?}")),
    }
}

/// A manifest's `runtime.os_support` as the wire names it (`macos`,
/// `linux`, `windows`).
fn os_support_of(manifest: &IntegrationManifest) -> Vec<String> {
    use pill_plugin::integration::OsKind;
    manifest
        .runtime
        .os_support
        .iter()
        .map(|os| match os {
            OsKind::Macos => "macos",
            OsKind::Linux => "linux",
            OsKind::Windows => "windows",
        })
        .map(str::to_owned)
        .collect()
}

/// Why `entry` does not run on a machine that names its own system `os`
/// (`macOS 27`, `Ubuntu 24.04`): "Runs on Macs only" for a Mac-only
/// integration on a Linux machine. None where it runs there, or where the
/// machine's system is not known for sure
/// ([`pill_proto::integrations_exec::os_kind_of`]): a machine is never
/// refused on a guess.
pub fn os_refusal(entry: &Entry, os: &str) -> Option<String> {
    let kind = pill_proto::integrations_exec::os_kind_of(os)?;
    pill_proto::integrations_exec::os_support_refusal(&os_support_of(&entry.manifest), kind)
}

/// [`os_refusal`] for a paired machine, by its id, in the words a member
/// reads: "Apple Notes runs on Macs only: Box is a Linux machine". None for
/// a machine the record does not hold, or one of unknown system.
async fn node_os_refusal(way: &WayIn, entry: &Entry, node: &NodeId) -> Result<Option<String>, pill_proto::Rejected> {
    let id = node.clone();
    let row = way.record.read_fast(move |store| store.find::<pill_proto::Node>(id.as_str())).await.map_err(|err| pill_proto::Rejected::Failed { error: err.to_string() })?;
    let Some(row) = row else { return Ok(None) };
    let Some(why) = os_refusal(entry, &row.os) else { return Ok(None) };
    let system = match pill_proto::integrations_exec::os_kind_of(&row.os) {
        Some("macos") => "a Mac",
        Some("windows") => "a Windows machine",
        _ => "a Linux machine",
    };
    let runs = why.strip_prefix("Runs").map_or_else(|| why.clone(), |rest| format!("runs{rest}"));
    Ok(Some(format!("{} {runs}: {} is {system}", entry.name(), row.name)))
}

/// The secrets a command names, each a secret the profile's way in asks
/// for ([`secret_names`]), as (name, variable).
fn named_secrets(entry: &Entry, provider: Option<&str>, keys: impl IntoIterator<Item = String>) -> Result<Vec<(String, String)>, pill_proto::Rejected> {
    let names = secret_names(entry, provider);
    keys.into_iter()
        .map(|key| match names.get(&key) {
            Some(env) => Ok((key, env.clone())),
            None => Err(pill_proto::Rejected::invalid(format!("{key:?} is not a secret {} keeps", entry.name()))),
        })
        .collect()
}

/// One of the owner's unrecorded integration commands
/// ([`UNRECORDED_COMMANDS`]), held on the way in before any record command
/// is read; none for any other name. Never written, never logged with its
/// arguments: a secret given goes to the profile's machine once, over its
/// line, and nowhere else.
pub async fn unrecorded(way: &WayIn, actor: &Actor, name: &str, args: &Value) -> Option<Result<pill_proto::Applied, pill_proto::Rejected>> {
    // A profile's secrets cleared, a plugin removed or a profile signed out,
    // by whichever way it came (his own screen's call by name, his yes to a
    // thread's ask, his direct word): what it bounds of its data goes once
    // it is done, its scope read before (a removed plugin's entry is gone
    // after). Not read, it is refused with nothing changed: done, that data
    // would stay with nobody told of it. On the heap: held across the step's
    // await.
    let letting_go = match crate::retention::setup_letting_go(name, args) {
        Some(command) => match built_on_heap(|| crate::retention::bound_scope(way, command)).await {
            Ok(bound) => bound,
            Err(err) => {
                // Told to the owner alone, as the step itself would.
                if let Err(refused) = owner_only(way, actor, name).await {
                    return Some(Err(refused));
                }
                eprintln!("pill-hub: `{name}` was refused, as what it lets go of could not be read: {err}");
                return Some(Err(pill_proto::Rejected::Failed { error: err.to_string() }));
            }
        },
        None => None,
    };
    let done = built_on_heap(|| unrecorded_step(way, actor, name, args)).await?;
    if let (Ok(applied), Some(bound)) = (&done, letting_go) {
        if crate::retention::setup_let_go(&applied.output) {
            let (scope, entry) = *bound;
            crate::retention::on_disconnect(way, scope, entry);
        }
    }
    Some(done)
}

async fn unrecorded_step(way: &WayIn, actor: &Actor, name: &str, args: &Value) -> Option<Result<pill_proto::Applied, pill_proto::Rejected>> {
    let done = match name {
        PAIR_COMMAND => built_on_heap(|| pair_command(way, actor, args)).await,
        INSTALL_COMMAND | SECRET_SET_COMMAND | SECRET_CLEAR_COMMAND | SECRET_IMPORT_COMMAND | TEST_COMMAND | OWNER_STEP_COMMAND => built_on_heap(|| setup_command(way, actor, name, args)).await,
        LOCAL_SIGNIN_DETECT_COMMAND | LOCAL_SIGNIN_ADOPT_COMMAND | LOCAL_SIGNIN_CANCEL_COMMAND => built_on_heap(|| local_signin::command(way, actor, name, args)).await,
        OPEN_PRIVACY_PANE_COMMAND => built_on_heap(|| open_privacy_pane(way, actor, args)).await,
        // A profile's secrets set up from another built-in's profile.
        profile_import::PROFILE_IMPORT_COMMAND => built_on_heap(|| profile_import::command(way, actor, args)).await,
        OWNER_STEP_START_COMMAND | OWNER_STEP_POLL_COMMAND | OWNER_STEP_CANCEL_COMMAND | OWNER_STEP_INPUT_COMMAND => built_on_heap(|| owner_step::command(way, actor, name, args)).await,
        pill_proto::integrations_exec::WALLET_UPDATE_COMMAND | pill_proto::integrations_exec::SPEND_CHECK_COMMAND => return built_on_heap(|| stripe_link::command(way, actor, name, args)).await,
        // A pull request's card refreshed or acted on by the member (NI-W2).
        pill_proto::integrations_exec::PR_REFRESH_COMMAND | pill_proto::integrations_exec::PR_ACTION_COMMAND => return built_on_heap(|| git_forge::command(way, actor, name, args)).await,
        pill_proto::integrations_exec::WEB_DEPLOY_PROMOTE_ASK_COMMAND | pill_proto::integrations_exec::WEB_DEPLOY_ROLLBACK_COMMAND => return built_on_heap(|| web_deploy::command(way, actor, name, args)).await,
        // A lease's vault unlocked or locked, or a lease revoked (NI-P3).
        pill_proto::integrations_exec::SECRET_LEASE_UNLOCK_COMMAND | pill_proto::integrations_exec::SECRET_LEASE_LOCK_COMMAND | pill_proto::integrations_exec::SECRET_LEASE_REVOKE_COMMAND => {
            return built_on_heap(|| crate::secret_leases::command(way, actor, name, args)).await
        }
        PLUGIN_CHECK_COMMAND | PLUGIN_ADD_COMMAND | PLUGIN_APPROVE_COMMAND | PLUGIN_REMOVE_COMMAND | PLUGIN_UPDATE_COMMAND => plugin_command(way, actor, name, args).await,
        // A hosted MCP server's sign-in, run by the hub itself (Bridge 2).
        pill_proto::integrations_exec::REMOTE_MCP_OAUTH_START_COMMAND | pill_proto::integrations_exec::REMOTE_MCP_OAUTH_POLL_COMMAND | pill_proto::integrations_exec::REMOTE_MCP_OAUTH_FINISH_COMMAND | pill_proto::integrations_exec::REMOTE_MCP_OAUTH_CANCEL_COMMAND => {
            crate::remote_mcp_oauth::command(way, actor, name, args).await
        }
        // A metered render's Approve, Cancel and the member's own upsert
        // (NI-W7): the hub's renders, never the record's.
        render if pill_proto::media_render::MEDIA_RENDER_COMMANDS.contains(&render) => return built_on_heap(|| media_render::command(way, actor, name, args)).await,
        _ => return None,
    };
    Some(done)
}

// ------------------------------------------------- the owner's own plugins

/// The longest `from` or `written_by` a screen may say of a plugin.
const PLUGIN_FROM_MOST: usize = 80;

/// One of the owner's plugin files, as its machine read it and the hub
/// checked it again ([`crate::custom_plugins::custom_entry`]).
struct PluginRead {
    entry: Entry,
    manifest_json: String,
    canonical_file: String,
    /// The SVG its `icon` names, as its machine read it and the hub
    /// checked it again; None when it names none.
    icon_svg: Option<String>,
    node: NodeId,
}

/// A short line a screen says of a plugin (`from`, `written_by`): one line
/// of plain text, at most [`PLUGIN_FROM_MOST`] characters.
fn plugin_said(args: &Value, key: &str) -> Result<Option<String>, pill_proto::Rejected> {
    let Some(said) = opt_text(args, key)? else { return Ok(None) };
    if said.chars().count() > PLUGIN_FROM_MOST || said.chars().any(char::is_control) {
        return Err(pill_proto::Rejected::invalid(format!("`{key}` is one short line")));
    }
    Ok(Some(said))
}

/// The `manifest_sha256` `integration.plugin_check` answered, where a screen
/// passes it back to `integration.plugin_add` or `.plugin_update`:
/// `sha256:` and 64 hex characters (or the 64 alone).
fn plugin_pin(args: &Value) -> Result<Option<String>, pill_proto::Rejected> {
    let Some(pinned) = opt_text(args, "manifest_sha256")? else { return Ok(None) };
    let hex = pinned.trim().to_ascii_lowercase();
    let hex = hex.strip_prefix("sha256:").unwrap_or(&hex);
    if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(pill_proto::Rejected::invalid("`manifest_sha256` is the hash `integration.plugin_check` answered"));
    }
    Ok(Some(pinned))
}

/// A connection of the custom tier whose plugin the hub keeps nothing of
/// (not a built-in's, not one of the owner's kept, passing or not): left by
/// a plugins file lost or unreadable as a whole. Listed to the owner and
/// removable ([`crate::custom_plugins::orphan_row`]). Never a forge's: another
/// forge's Git account is on a custom-tier `git` connection with no plugin
/// behind it ([`pill_proto::git_integration_tier`]), listed as its account,
/// and no plugin can have that id (a plugin's is reverse-DNS).
fn orphaned(way: &WayIn, connection: &IntegrationConnectionRow) -> bool {
    let id = connection.integration_id.trim().to_lowercase();
    let built_in = catalog().get(&id).is_some() || catalog().iter().any(|entry| entry.manifest.id == id);
    let forge = pill_proto::git_forge_of(&id).is_some();
    connection.tier == pill_proto::IntegrationTier::Custom && !built_in && !forge && way.custom_plugins.kept_as(&id).is_none()
}

/// Reads the plugin file a command names (`file`, on `node`) on its
/// machine, and checks it again here in full: refused for a machine that
/// is not paired, is away or runs a pill.dev from before plugins of one's
/// own, and for a file that machine or the hub refuses. `of`: the plugin it
/// must be the file of (an update's). `by`: the thread it is read for, held
/// to the folders it may use there and to the walls of sealed compartments,
/// as `files_read_from_node` is ([`crate::files::Files::file_held`]); none
/// for the owner's own. `shown`: where the file led as a thread asked for it
/// to be added, read again on the owner's yes or his direct word, whose
/// answer that thread may be given: led elsewhere now, nothing is said of it,
/// nor which other plugin has its program's name.
async fn plugin_read(way: &WayIn, args: &Value, of: Option<&str>, by: Option<&ThreadId>, shown: Option<&str>) -> Result<PluginRead, pill_proto::Rejected> {
    use crate::custom_plugins::ClashTold;
    use pill_proto::integrations_exec::plugin_path_check;
    use pill_proto::Rejected;
    let file = opt_text(args, "file")?.ok_or_else(|| Rejected::invalid("name the plugin's `file`"))?;
    plugin_path_check(&file).map_err(Rejected::invalid)?;
    let named = match opt_text(args, "node")? {
        Some(node) => node,
        None => opt_text(args, "node_id")?.ok_or_else(|| Rejected::invalid("name the `node` the file is on"))?,
    };
    let node = named.parse::<NodeId>().map_err(|_| Rejected::invalid(format!("{INVALID_ARG}: `node` is not a machine's id")))?;
    let id = node.clone();
    let row = way.record.read(move |store| store.find::<pill_proto::Node>(id.as_str())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
    match row {
        None => return Err(Rejected::invalid(format!("no machine is paired as {node}"))),
        Some(row) if row.revoked => return Err(Rejected::invalid(format!("{} is no longer paired", row.name))),
        // A cloud sandbox holds none of the owner's files, and a plugin is
        // kept on a machine of the owner's own.
        Some(row) if row.sandbox.is_some() => return Err(Rejected::invalid(format!("{} is a cloud sandbox: add a plugin from one of your own machines", row.name))),
        Some(_) => {}
    }
    let files = way.files().ok_or_else(|| Rejected::Failed { error: "the hub is still starting: retry".into() })?;
    // Before the machine is asked what the file is, so nothing it says of one
    // outside the thread's folders is told, by a link in them either.
    let held = match by {
        Some(thread) => built_on_heap(|| files.file_held(&way.record, thread, &node, &file, None)).await.map_err(Rejected::invalid)?,
        None => false,
    };
    let op = IntegrationOp::PluginCheck { file: file.clone() };
    let (manifest_json, canonical_file, icon_svg) = match files.integration(&node, op, Duration::from_millis(PAIR_STEP_MS) + ANSWER_GRACE).await.map_err(Rejected::invalid)? {
        IntegrationResult::PluginChecked { manifest_json, canonical_file, icon_svg } => (manifest_json, canonical_file, icon_svg),
        // Its words may quote the file (its icon's name), and say nothing of
        // where it led: a link pointed elsewhere since it was looked at would
        // tell of one outside the thread's folders. So what a file must be is
        // said instead, whatever was wrong with this one.
        IntegrationResult::Refused { .. } if held || shown.is_some() => return Err(Rejected::invalid(plugin_file_rules(&file))),
        IntegrationResult::Refused { reason } => return Err(Rejected::invalid(reason)),
        other => return Err(Rejected::invalid(format!("the machine answered something else: {}", kind(&other)))),
    };
    // What the machine answered is held to the same rules again.
    plugin_path_check(&canonical_file).map_err(|_| Rejected::invalid("the machine read a file not named pill-plugin.json"))?;
    // Nor another folder's than the ask showed, the same text or not: the
    // scripts it runs are the ones beside its file.
    if shown.is_some_and(|shown| shown != canonical_file) {
        return Err(Rejected::conflict(format!("{file} leads to another file now, not the one asked about: check it again, then add it")));
    }
    // And the very file it read is one the thread may read: of one a link
    // was pointed at since it was looked at, neither what it holds nor where
    // it is gets told.
    if let Some(thread) = by {
        built_on_heap(|| files.file_held(&way.record, thread, &node, &file, Some(&canonical_file))).await.map_err(Rejected::invalid)?;
    }
    let entry = crate::custom_plugins::custom_entry(&manifest_json, catalog()).map_err(Rejected::invalid)?;
    if let Some(id) = of.filter(|id| *id != entry.id) {
        return Err(Rejected::invalid(format!("{canonical_file} is the file of {} now, not {id}: add it as a plugin of its own", entry.id)));
    }
    // Nor another kept plugin's program in Pill's installs (N1): said at
    // the check already, never first when it is added (M2 #41958); to a
    // thread, of an approved one alone, and as its add runs, of none by name.
    let told = match by {
        Some(_) => ClashTold::Thread,
        None => ClashTold::of_add(shown.is_some()),
    };
    if let Some(why) = way.custom_plugins.program_taken(&entry.manifest, told) {
        return Err(Rejected::invalid(why));
    }
    // Its icon, only when its manifest names one, held to the hub's own
    // check: a stale or compromised machine never stores anything else.
    let icon_svg = icon_svg.filter(|_| entry.manifest.icon.as_deref().is_some_and(|icon| !icon.trim().is_empty()));
    if let Some(svg) = &icon_svg {
        pill_proto::integrations_exec::plugin_icon_svg_check(svg).map_err(|why| Rejected::invalid(format!("the plugin's icon: {why}")))?;
    }
    Ok(PluginRead { entry, manifest_json, canonical_file, icon_svg, node })
}

/// What a plugin's file must be, in place of what its machine said was wrong
/// with `file`, where that may tell of a file the thread may not read.
fn plugin_file_rules(file: &str) -> String {
    use pill_proto::integrations_exec::{MAX_PLUGIN_MANIFEST_BYTES, PLUGIN_FILE};
    format!(
        "{file} did not pass its machine's checks: it must be a regular file named {PLUGIN_FILE} of at most {} KiB, a JSON object whose `kind` is \"integration\", with an `id` of your own, no `built_in`, and an `icon` only where it names an SVG file in its folder",
        MAX_PLUGIN_MANIFEST_BYTES / 1024
    )
}

/// The plugin a command names (`plugin`, by its id).
/// Kept passing its checks (`Ok`), or kept but no longer passing them
/// (`Err`, its id and why): removable, never approved.
fn plugin_named(way: &WayIn, args: &Value) -> Result<Result<crate::custom_plugins::StoredCustomPlugin, (String, String)>, pill_proto::Rejected> {
    let id = opt_text(args, "plugin")?.ok_or_else(|| pill_proto::Rejected::invalid("name the `plugin`, by its id"))?.to_lowercase();
    match way.custom_plugins.kept_as(&id) {
        Some(Ok(plugin)) => Ok(Ok(plugin)),
        Some(Err(why)) => Ok(Err((id, why))),
        None => Err(pill_proto::Rejected::invalid(format!("no plugin `{id}` is added"))),
    }
}

/// Refuses a plugin that cannot be added: one of its id kept already, or a
/// connection of that id left from before (a plugin removed half-way, or
/// one connected by hand), which is never taken over: its profiles and
/// access were given to something else.
async fn not_added_yet(way: &WayIn, entry: &Entry) -> Result<(), pill_proto::Rejected> {
    if way.custom_plugins.kept_as(&entry.id).is_some() {
        return Err(pill_proto::Rejected::conflict(format!("{} is already added", entry.name())));
    }
    if connection_for(way, &entry.id).await?.is_some() {
        return Err(pill_proto::Rejected::conflict(format!("{} is connected already: disconnect the existing connection first", entry.id)));
    }
    Ok(())
}

/// The connection the record keeps for `integration`, if any.
async fn connection_for(way: &WayIn, integration: &str) -> Result<Option<IntegrationConnectionRow>, pill_proto::Rejected> {
    let key = integration.to_owned();
    way.record
        .read(move |store| store.integration_connection_of(&key))
        .await
        .map_err(|err| pill_proto::Rejected::Failed { error: err.to_string() })
}

/// The owner's own plugins (§5.3, §7.3): `integration.plugin_check`,
/// `.plugin_add`, `.plugin_approve`, `.plugin_update` ([`plugin_update`])
/// and `.plugin_remove`, the owner's alone and never written to the record.
/// A plugin is added in test (no agent may use it); approved, it is
/// connected on its machine (custom tier, the levels its manifest offers) so
/// access can be given at once; removed, its connection goes with every
/// profile, access and grant of it, and its files stay on its machine.
///
/// A boxed future of a named type, never an opaque one: approving and
/// removing send `integration.connect` and `.disconnect` on the way in
/// ([`WayIn::send_now`]), which holds these very commands, and an opaque
/// future there would need its own `Send` to know its own.
type PluginStep<'a> = std::pin::Pin<Box<dyn std::future::Future<Output = Result<pill_proto::Applied, pill_proto::Rejected>> + Send + 'a>>;

fn plugin_command<'a>(way: &'a WayIn, actor: &'a Actor, name: &'a str, args: &'a Value) -> PluginStep<'a> {
    Box::pin(plugin_step(way, actor, name, args))
}

/// `integration.plugin_check`'s answer: what the plugin's file at `args` is.
/// To a thread (`by`) nothing of the owner's other plugins: none in test is
/// named to it, nor what an update of one kept would change; nor of a file
/// outside the folders it may use there, or behind a sealed wall
/// ([`plugin_read`]).
async fn plugin_checked(way: &WayIn, args: &Value, by: Option<&ThreadId>) -> Result<pill_proto::Output, pill_proto::Rejected> {
    use crate::custom_plugins::{execution_of, plugin_kind, sha256_of};
    let read = plugin_read(way, args, None, by, None).await?;
    // What an update of a plugin a thread may not use would change, and
    // whether profiles it may not see stand in its way, is the owner's to
    // know: he alone may update it.
    let update = if by.is_some() { None } else { update_preview(way, &read).await?.map(Box::new) };
    let manifest = &read.entry.manifest;
    Ok(pill_proto::Output::IntegrationPluginChecked {
        id: read.entry.id.clone(),
        name: manifest.name.clone(),
        plugin_kind: plugin_kind(manifest).to_owned(),
        category: read.entry.raw.get("category").as_ref().and_then(Value::as_str).map(str::to_owned),
        subcategory: manifest.subcategory.clone(),
        program: manifest.binary_name.clone().or_else(|| manifest.runtime.command.clone()),
        summary: Some(read.entry.summary().to_owned()).filter(|line| !line.is_empty()),
        file: read.canonical_file,
        manifest_sha256: sha256_of(&read.manifest_json),
        execution: Some(Box::new(execution_of(manifest))),
        icon_svg: read.icon_svg,
        update,
    })
}

async fn plugin_step(way: &WayIn, actor: &Actor, name: &str, args: &Value) -> Result<pill_proto::Applied, pill_proto::Rejected> {
    use crate::custom_plugins::{pin_matches, sha256_of, ClashTold, CustomPluginState, StoredCustomPlugin};
    use pill_proto::{Applied, Output, Rejected};
    owner_only(way, actor, name).await?;
    let output = match name {
        PLUGIN_CHECK_COMMAND => plugin_checked(way, args, None).await?,
        PLUGIN_ADD_COMMAND => {
            let from = plugin_said(args, "from")?.unwrap_or_else(|| "file".to_owned());
            let written_by = plugin_said(args, "written_by")?;
            let pinned = plugin_pin(args)?;
            // A thread's says where its file led as it asked: a link pointed
            // elsewhere since is refused.
            let shown = opt_text(args, "canonical_file")?;
            let read = plugin_read(way, args, None, None, shown.as_deref()).await?;
            // What was checked is what is added: a file changed on its
            // machine since `integration.plugin_check` read it is refused,
            // never added unseen.
            if let Some(pinned) = &pinned {
                if !pin_matches(pinned, &read.manifest_json) {
                    return Err(Rejected::conflict(format!("{} changed since it was checked: check it again, then add it", read.canonical_file)));
                }
            }
            // One owner's step at a time, from here to its write.
            let _step = way.custom_plugins.steps.lock().await;
            not_added_yet(way, &read.entry).await?;
            let plugin = StoredCustomPlugin {
                id: read.entry.id.clone(),
                node: read.node,
                file: read.canonical_file,
                state: CustomPluginState::Test,
                from,
                written_by,
                manifest_sha256: sha256_of(&read.manifest_json),
                manifest_json: read.manifest_json,
                icon_svg: read.icon_svg,
                added_at: way.clock.now(),
                approved_at: None,
            };
            // A refusal of the plugin's own (its program another kept plugin's,
            // M2 #41958) is the owner's to fix, never the hub failing.
            way.custom_plugins
                .add_telling(plugin, ClashTold::of_add(shown.is_some()))
                .map_err(|why| if why.contains("already added") { Rejected::conflict(why) } else if why.ends_with(BIN_COLLISION_FIX) { Rejected::invalid(why) } else { Rejected::Failed { error: why } })?;
            Output::IntegrationPluginAdded { id: read.entry.id, state: CustomPluginState::Test.as_str().to_owned() }
        }
        PLUGIN_APPROVE_COMMAND => {
            let _step = way.custom_plugins.steps.lock().await;
            let plugin = match plugin_named(way, args)? {
                Ok(plugin) => plugin,
                Err((id, why)) => return Err(Rejected::invalid(format!("{id} no longer passes its checks ({why}): remove it, then add it again"))),
            };
            // What the member's ask showed is what is approved: a plugin
            // removed and added again since with another manifest, or with
            // the same one from another folder or machine (whose scripts
            // would run), is refused. His own screen names none of them.
            let text = plugin_pin(args)?.is_none_or(|pinned| pin_matches(&pinned, &plugin.manifest_json));
            let node = opt_text(args, "node")?.is_none_or(|node| node == plugin.node.as_str());
            let file = opt_text(args, "file")?.is_none_or(|file| file == plugin.file);
            if !(text && node && file) {
                return Err(Rejected::conflict(format!("{} changed since its approval was asked for: ask again", plugin.id)));
            }
            let now = way.clock.now();
            // Approved first: only an approved plugin is connected.
            let (plugin, was_test) = way
                .custom_plugins
                .update(&plugin.id, |kept| {
                    let was_test = kept.state != CustomPluginState::Ok;
                    if was_test {
                        kept.state = CustomPluginState::Ok;
                        kept.approved_at = Some(now);
                    }
                    was_test
                })
                .map_err(|error| Rejected::Failed { error })?
                .ok_or_else(|| Rejected::invalid(format!("no plugin `{}` is added", plugin.id)))?;
            // Its connection, made where there is none (approving again
            // makes sure of it): on its machine, the custom tier, the
            // levels its manifest offers (`check_member_command`), and the
            // manifest's say on other machines until the owner gives one.
            let connected: Result<(), Rejected> = async {
                if connection_for(way, &plugin.id).await?.is_some() {
                    return Ok(());
                }
                let connect = json!({ "integration_id": plugin.id, "tier": "custom", "default_node": plugin.node });
                let made: std::pin::Pin<Box<dyn std::future::Future<Output = Result<Applied, Rejected>> + Send + '_>> = Box::pin(way.send_now(actor.clone(), None, "integration.connect", connect, Vec::new()));
                match made.await {
                    Ok(_) => Ok(()),
                    // Made meanwhile by another screen: as good.
                    Err(refused) if matches!(refused, Rejected::Conflict { .. }) && connection_for(way, &plugin.id).await?.is_some() => Ok(()),
                    Err(refused) => Err(refused),
                }
            }
            .await;
            // Not connected, for any reason: back in test, as it was, so no
            // agent sees a plugin no one can be given.
            if let Err(refused) = connected {
                if was_test {
                    // A rollback that cannot be written is said, never in
                    // place of why it was not connected.
                    let back = way.custom_plugins.update(&plugin.id, |kept| {
                        kept.state = CustomPluginState::Test;
                        kept.approved_at = None;
                    });
                    if let Err(error) = back {
                        eprintln!("pill-hub: {} was not connected and could not be put back in test: {error}", plugin.id);
                    }
                }
                return Err(refused);
            }
            Output::IntegrationPluginApproved { id: plugin.id, state: CustomPluginState::Ok.as_str().to_owned() }
        }
        PLUGIN_REMOVE_COMMAND => {
            let _step = way.custom_plugins.steps.lock().await;
            // One that no longer passes its checks is removed all the same,
            // and so is a custom-tier connection whose plugin the hub no
            // longer keeps at all (its whole file lost or unreadable).
            let id = match plugin_named(way, args) {
                Ok(Ok(plugin)) => plugin.id,
                Ok(Err((id, _))) => id,
                Err(none) => {
                    let id = opt_text(args, "plugin")?.unwrap_or_default().to_lowercase();
                    if !connection_for(way, &id).await?.is_some_and(|connection| orphaned(way, &connection)) {
                        return Err(none);
                    }
                    id
                }
            };
            // Its connection first, with every profile, access and grant of
            // it (and each profile's secrets and folder wiped on its
            // machine): a plugin is never forgotten with its access left.
            if let Some(connection) = connection_for(way, &id).await? {
                let disconnect = json!({ "connection": connection.id });
                let gone: std::pin::Pin<Box<dyn std::future::Future<Output = Result<Applied, Rejected>> + Send + '_>> = Box::pin(way.send_now(actor.clone(), None, "integration.disconnect", disconnect, Vec::new()));
                gone.await?;
            }
            way.custom_plugins.remove(&id).map_err(|error| Rejected::Failed { error })?;
            Output::IntegrationPluginRemoved { id }
        }
        PLUGIN_UPDATE_COMMAND => plugin_update(way, args).await?,
        other => return Err(Rejected::invalid(format!("`{other}` is not a plugin command"))),
    };
    Ok(Applied { revision: way.record.revision(), events: Vec::new(), output, replayed: false })
}

/// What is kept under a plugin's id: its connection and its profiles.
async fn kept_under(way: &WayIn, id: &str) -> Result<(Option<IntegrationConnectionRow>, Vec<IntegrationProfileRow>), pill_proto::Rejected> {
    let key = id.to_owned();
    way.record
        .read(move |store| rows_of(store, &key))
        .await
        .map_err(|err| pill_proto::Rejected::Failed { error: err.to_string() })
}

/// Why `new` may not take over what is kept under `old`
/// ([`crate::custom_plugins::update::kept_refusal`]), or no longer runs on a
/// machine one of its profiles, or its connection, is on.
async fn update_refusal(way: &WayIn, old: &Entry, new: &Entry, connection: Option<&IntegrationConnectionRow>, profiles: &[IntegrationProfileRow]) -> Result<Option<String>, pill_proto::Rejected> {
    if let Some(why) = crate::custom_plugins::update::kept_refusal(old, new, connection, profiles) {
        return Ok(Some(why));
    }
    let on: BTreeSet<&NodeId> = connection.and_then(|c| c.default_node_id.as_ref()).into_iter().chain(profiles.iter().filter_map(|p| p.node_id.as_ref())).collect();
    for node in on {
        if let Some(why) = node_os_refusal(way, new, node).await? {
            return Ok(Some(why));
        }
    }
    Ok(None)
}

/// What `integration.plugin_update` would do with a file just checked: none
/// unless it is the very file of a plugin approved already.
async fn update_preview(way: &WayIn, read: &PluginRead) -> Result<Option<pill_proto::PluginUpdatePreview>, pill_proto::Rejected> {
    use crate::custom_plugins::{update::changes, CustomPluginState};
    let Some(Ok(plugin)) = way.custom_plugins.kept_as(&read.entry.id) else { return Ok(None) };
    if plugin.state != CustomPluginState::Ok || plugin.node != read.node || plugin.file != read.canonical_file {
        return Ok(None);
    }
    let old = plugin.entry(catalog()).map_err(|error| pill_proto::Rejected::Failed { error })?;
    let (connection, profiles) = kept_under(way, &plugin.id).await?;
    let refused = update_refusal(way, &old, &read.entry, connection.as_ref(), &profiles).await?;
    Ok(Some(pill_proto::PluginUpdatePreview { installed_sha256: plugin.manifest_sha256, changes: changes(&old, &read.entry), refused }))
}

/// `integration.plugin_update`: an approved plugin (`plugin`) put in force
/// as its own file says now, held to the hash the owner saw
/// (`manifest_sha256`, from a check). Its file is read once more where it is
/// kept, and the bytes hashed are the bytes kept: one that changed since, or
/// that is found in another folder now (whose scripts would run), is
/// refused. So is one whose profiles, secrets or sign-ins would not mean
/// what they did ([`update_refusal`]). Its connection, profiles, access and
/// secrets stay; a level no longer offered is held down in the record, as a
/// built-in's is ([`sync_catalog`]), never raised.
///
/// On any failure the old one stays in force: the record's word is last, and
/// one it does not take puts the old one back. A hub stopped before that word
/// says it as it starts again ([`catalog_drift`]), for the new one is in
/// force. That word
/// (`IntegrationUpdated`, of its connection) is also what has routines,
/// subscriptions and Views worked out against the new manifest.
async fn plugin_update(way: &WayIn, args: &Value) -> Result<pill_proto::Output, pill_proto::Rejected> {
    use crate::custom_plugins::{pin_matches, sha256_of, update::changes, CustomPluginState, StoredCustomPlugin};
    use pill_proto::Rejected;
    let pinned = plugin_pin(args)?.ok_or_else(|| Rejected::invalid("name the `manifest_sha256` `integration.plugin_check` answered"))?;
    let was = match plugin_named(way, args)? {
        Ok(plugin) => plugin,
        Err((id, why)) => return Err(Rejected::invalid(format!("{id} no longer passes its checks ({why}): remove it, then add it again"))),
    };
    if was.state != CustomPluginState::Ok {
        return Err(Rejected::invalid(format!("{} is in test, not approved: approve it, or remove it and add its new file", was.id)));
    }
    // From the file it was added from alone: a caller names no other.
    let node = opt_text(args, "node")?.is_none_or(|node| node == was.node.as_str());
    let file = opt_text(args, "file")?.is_none_or(|file| file == was.file);
    if !(node && file) {
        return Err(Rejected::invalid(format!("{} is updated from its own file, {}: to use another, remove it, then add that one", was.id, was.file)));
    }
    let read = plugin_read(way, &json!({ "file": was.file, "node": was.node }), Some(&was.id), None, None).await?;
    if !pin_matches(&pinned, &read.manifest_json) {
        return Err(Rejected::conflict(format!("{} changed since it was checked: check it again, then update", read.canonical_file)));
    }
    if read.canonical_file != was.file {
        return Err(Rejected::conflict(format!("the plugin's file is {} now, not {}: remove it, then add it again", read.canonical_file, was.file)));
    }
    // One owner's step at a time, from here to the record's word; one done
    // while the file was read is not written over.
    let _step = way.custom_plugins.steps.lock().await;
    if way.custom_plugins.get(&was.id).as_ref() != Some(&was) {
        return Err(Rejected::conflict(format!("{} was changed meanwhile: check it again, then update", was.id)));
    }
    let old = was.entry(catalog()).map_err(|error| Rejected::Failed { error })?;
    let (connection, profiles) = kept_under(way, &was.id).await?;
    if let Some(why) = update_refusal(way, &old, &read.entry, connection.as_ref(), &profiles).await? {
        return Err(Rejected::invalid(why));
    }
    let changed = changes(&old, &read.entry);
    let manifest_sha256 = sha256_of(&read.manifest_json);
    let now = StoredCustomPlugin { manifest_sha256: manifest_sha256.clone(), manifest_json: read.manifest_json, icon_svg: read.icon_svg, approved_at: Some(way.clock.now()), ..was.clone() };
    way.custom_plugins.reload(&was, now).map_err(|why| if why.ends_with(BIN_COLLISION_FIX) { Rejected::invalid(why) } else { Rejected::Failed { error: why } })?;
    if let Some(connection) = &connection {
        let entry = pill_proto::IntegrationCatalogSyncEntry {
            connection: connection.id.clone(),
            tier: pill_proto::IntegrationTier::Custom,
            capability_tiers: read.entry.offered_tiers(),
            clear_default_node: false,
            valid_providers: None,
            clear_profile_nodes: false,
            plugin_sha256: Some(manifest_sha256.clone()),
        };
        // Each its own: the record moves on with every one.
        let id = format!("integration-plugin-update:{}:{}:{}", connection.id, way.clock.now(), way.record.revision());
        let refused = match way.record.hub(id, Command::HubIntegrationSyncCatalog(pill_proto::IntegrationSyncCatalog { entries: vec![entry] })).await {
            Ok(applied) if applied.replayed || matches!(applied.output, pill_proto::Output::Skipped { .. }) => Some(Rejected::conflict(format!("{}'s connection changed meanwhile: check it again, then update", was.id))),
            Ok(_) => None,
            Err(refused) => Some(refused),
        };
        if let Some(refused) = refused {
            let id = was.id.clone();
            // A rollback that cannot be written is said, never in place of
            // why the update did not go through.
            if let Err(error) = way.custom_plugins.update(&id, |kept| *kept = was) {
                eprintln!("pill-hub: {id} was not updated and what it was could not be put back: {error}");
            }
            return Err(refused);
        }
    }
    // No server started from the old one is called again: its sessions end
    // here and on their hosts, each harness opening a new one on its next
    // call. A hosted server's is planned anew with every message
    // (`McpHub::forward_remote`).
    if let Some(mcp) = way.mcp() {
        for key in profiles.iter().map(|p| p.id.as_str()).chain(connection.iter().map(|c| c.id.as_str())) {
            mcp.end_stdio_sessions(&read.entry.id, key);
        }
    }
    Ok(pill_proto::Output::IntegrationPluginUpdated { id: read.entry.id, state: CustomPluginState::Ok.as_str().to_owned(), manifest_sha256, changes: changed })
}

/// Whether `pane` is one an integration's setup sends its owner to: a
/// built-in whose way in is a machine's permission (`local_permission`),
/// and a pane that way names (`os_permissions`). No other integration opens
/// any.
fn opens_pane(entry: &Entry, pane: pill_proto::integrations_exec::LocalPermissionPane) -> bool {
    use pill_plugin::integration::{AuthFlow, OsPermission};
    use pill_proto::integrations_exec::LocalPermissionPane;
    let permission = match pane {
        LocalPermissionPane::Calendars => OsPermission::Calendars,
        LocalPermissionPane::Reminders => OsPermission::Reminders,
        LocalPermissionPane::FullDiskAccess => OsPermission::FullDiskAccess,
        LocalPermissionPane::Automation => OsPermission::Automation,
        LocalPermissionPane::Unknown => return false,
    };
    entry.manifest.built_in && entry.package_dir.is_none() && entry.manifest.auth.ways().iter().any(|way| way.flow == AuthFlow::LocalPermission && way.os_permissions.contains(&permission))
}

/// `node_id` as a pane's opening takes it: `node` stands in for it where it
/// is left out, as the machine is named elsewhere.
fn node_id_or_node(args: &Value) -> Value {
    let mut args = args.clone();
    if let Some(map) = args.as_object_mut() {
        if map.get("node_id").is_none_or(Value::is_null) {
            if let Some(node) = map.get("node").cloned() {
                map.insert("node_id".into(), node);
            }
        }
    }
    args
}

/// `integration.open_privacy_pane`: one pane of System Settings › Privacy &
/// Security ([`LocalPermissionPane`], a closed list: never an address)
/// opened on the owner's Mac `node_id` (or `node`), for the integration
/// `integration_id`, which must ask for that permission ([`opens_pane`]).
/// The owner's alone; a machine that is no Mac is told so before it is
/// asked, and one from before is told to update
/// ([`crate::files::Files::integration`]'s gates). Never written.
///
/// [`LocalPermissionPane`]: pill_proto::integrations_exec::LocalPermissionPane
async fn open_privacy_pane(way: &WayIn, actor: &Actor, args: &Value) -> Result<pill_proto::Applied, pill_proto::Rejected> {
    use pill_proto::integrations_exec::LocalPermissionPane;
    use pill_proto::{Applied, Output, Rejected};
    owner_only(way, actor, OPEN_PRIVACY_PANE_COMMAND).await?;
    let args = node_id_or_node(args);
    let pane = match args.get("pane").cloned().map(serde_json::from_value::<LocalPermissionPane>) {
        Some(Ok(pane)) if pane != LocalPermissionPane::Unknown => pane,
        _ => return Err(Rejected::invalid("`pane` is `calendars`, `reminders`, `full_disk_access` or `automation`")),
    };
    let Target { entry, node, .. } = target_of(way, &args, false).await?;
    if !opens_pane(&entry, pane) {
        return Err(Rejected::invalid(format!("{}'s setup asks for no such permission of a Mac's", entry.name())));
    }
    let id = node.clone();
    let row = way.record.read_fast(move |store| store.find::<pill_proto::Node>(id.as_str())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
    let row = row.ok_or_else(|| Rejected::invalid("no machine of the workspace has that id"))?;
    let said = |ok: bool, error: Option<String>| Ok(Applied { revision: way.record.revision(), events: Vec::new(), output: Output::IntegrationOwnerStep { ok, stdout: None, stderr: None, exit_code: None, error }, replayed: false });
    if matches!(pill_proto::integrations_exec::os_kind_of(&row.os), Some(kind) if kind != "macos") {
        return said(false, Some(format!("Only a Mac has System Settings to open: {} is not one", row.name)));
    }
    let files = way.files().ok_or_else(|| Rejected::Failed { error: "the hub is still starting: retry".into() })?;
    match files.integration(&node, IntegrationOp::OpenPrivacyPane { pane }, Duration::from_millis(PAIR_STEP_MS) + ANSWER_GRACE).await {
        Ok(IntegrationResult::PrivacyPaneOpened { ok, reason }) => said(ok, reason),
        Ok(IntegrationResult::Refused { reason }) | Err(reason) => said(false, Some(reason)),
        Ok(other) => Err(Rejected::Failed { error: format!("the machine answered something else: {}", kind(&other)) }),
    }
}

/// The owner's own check of an integration's machine permissions
/// (`local_permission`), once `probed` failed with its tool there: macOS is
/// asked, on that Mac's screen, for what it has not been asked yet
/// ([`IntegrationOp::LocalPermissionAsk`]), and the check run again once it
/// answered. A check that passed is never asked over, nor its answer
/// changed. A check alone never asks, so nothing the hub runs by itself
/// (the health check) raises a question. A machine from before asks nothing
/// apart: its check stands as it was, as it does where nothing was asked.
///
/// `press`: what the screen said (`ask_permission`). True, the owner's press
/// for it; false, a look of the sheet's own, which asks nothing; not said, a
/// screen from before or a Connect: asked only where the check itself found
/// macOS has not asked, which that screen's check had macOS do before.
async fn asked_first(way: &WayIn, actor: &Actor, target: &Target, provider: Option<&str>, op: IntegrationOp, probed: IntegrationResult, press: Option<bool>) -> Result<IntegrationResult, String> {
    let IntegrationResult::Probed { found: true, ok: false, reason } = &probed else { return Ok(probed) };
    let unasked = reason.as_deref().is_some_and(|reason| reason.contains(pill_proto::integrations_exec::LOCAL_PERMISSION_NOT_ASKED));
    if !press.unwrap_or(unasked) {
        return Ok(probed);
    }
    let entry = &target.entry;
    let asks = entry.manifest.built_in && entry.package_dir.is_none() && entry.manifest.way(provider).is_ok_and(|way| way.flow == pill_plugin::integration::AuthFlow::LocalPermission);
    let Some(files) = way.files().filter(|files| asks && files.asks_local_permissions(&target.node)) else { return Ok(probed) };
    let ask = IntegrationOp::LocalPermissionAsk { integration_id: entry.id.clone() };
    let wait = Duration::from_millis(pill_proto::integrations_exec::LOCAL_PERMISSION_ASK_DEADLINE_MS) + ANSWER_GRACE;
    match files.integration(&target.node, ask, wait).await {
        Ok(IntegrationResult::LocalPermissionAsked { asked: true, reason: Some(reason) }) => Ok(IntegrationResult::Probed { found: true, ok: false, reason: Some(reason) }),
        Ok(IntegrationResult::LocalPermissionAsked { asked: true, reason: None }) => probe(way, actor, &target.node, &target.planned, op).await,
        // Nothing was asked (Dia, a permission refused already, another
        // question up), or it could not be put: the check stands, and is
        // not run a second time.
        _ => Ok(probed),
    }
}

/// One of the owner's setup commands on a profile's machine: installed, its
/// secrets kept or let go, tested, signed in or out. Each step is a function
/// of its own, built on the heap ([`built_on_heap`]): written out here, every
/// one of them took room in this poll frame in an unoptimised build,
/// whichever ran (0.9 MiB of a worker's 2 MiB; wiki
/// `engineering/hub-debug-stack-headroom`).
async fn setup_command(way: &WayIn, actor: &Actor, name: &str, args: &Value) -> Result<pill_proto::Applied, pill_proto::Rejected> {
    use pill_proto::{Applied, Rejected};
    owner_only(way, actor, name).await?;
    // A hosted server's API key is the hub's to keep and test, never a
    // machine's ([`crate::remote_mcp_key`]).
    if let Some(output) = built_on_heap(|| crate::remote_mcp_key::setup(way, actor, name, args)).await? {
        return Ok(Applied { revision: way.record.revision(), events: Vec::new(), output, replayed: false });
    }
    let files = way.files().ok_or_else(|| Rejected::Failed { error: "the hub is still starting: retry".into() })?;
    let output = match name {
        INSTALL_COMMAND => built_on_heap(|| install_step(way, files, args)).await?,
        SECRET_SET_COMMAND => built_on_heap(|| secret_set_step(way, files, args)).await?,
        SECRET_IMPORT_COMMAND => built_on_heap(|| secret_import_step(way, files, args)).await?,
        SECRET_CLEAR_COMMAND => built_on_heap(|| secret_clear_step(way, files, args)).await?,
        TEST_COMMAND => built_on_heap(|| test_step(way, actor, args)).await?,
        OWNER_STEP_COMMAND => built_on_heap(|| one_owner_step(way, actor, args)).await?,
        other => return Err(Rejected::invalid(format!("`{other}` is not an integration's setup command"))),
    };
    Ok(Applied { revision: way.record.revision(), events: Vec::new(), output, replayed: false })
}

/// `integration.install`: the program installed on the machine named.
async fn install_step(way: &WayIn, files: &std::sync::Arc<crate::files::Files>, args: &Value) -> Result<pill_proto::Output, pill_proto::Rejected> {
    use pill_proto::{Output, Rejected};
    let failed = |error: String| Rejected::Failed { error };
    if opt_text(args, "node_id")?.is_none() {
        return Err(Rejected::invalid("name the `node_id` to install on"));
    }
    let target = target_of(way, args, false).await?;
    // A machine of a system it does not run on is told so before it
    // is asked; the machine itself refuses it too
    // (`InstallOrder::os_support`).
    if let Some(why) = node_os_refusal(way, &target.entry, &target.node).await? {
        return Ok(Output::IntegrationInstalled { ok: false, installed: false, version: None, error: Some(why) });
    }
    let order = plan_install(&target.entry).map_err(Rejected::invalid)?;
    Ok(match files.integration(&target.node, IntegrationOp::Install { install: order }, INSTALL_WAIT + ANSWER_GRACE).await.map_err(failed)? {
        IntegrationResult::Installed { installed, version, reason } => Output::IntegrationInstalled { ok: installed, installed, version, error: reason },
        IntegrationResult::Refused { reason } => Output::IntegrationInstalled { ok: false, installed: false, version: None, error: Some(reason) },
        other => return Err(failed(format!("the machine answered something else: {}", kind(&other)))),
    })
}

/// `integration.profile_secret_set`: the secrets given, kept on the profile's
/// machine.
async fn secret_set_step(way: &WayIn, files: &std::sync::Arc<crate::files::Files>, args: &Value) -> Result<pill_proto::Output, pill_proto::Rejected> {
    use pill_proto::{Output, Rejected};
    let failed = |error: String| Rejected::Failed { error };
    let target = target_of(way, args, true).await?;
    let Some(Value::Object(given)) = args.get("secrets") else { return Err(Rejected::invalid("`secrets` is an object of each secret's name to its value")) };
    if given.is_empty() {
        return Err(Rejected::invalid("give at least one secret to keep"));
    }
    let mut values = BTreeMap::new();
    for (key, value) in given {
        let Value::String(value) = value else { return Err(Rejected::invalid(format!("{key:?}'s value is text"))) };
        if value.is_empty() || value.contains('\0') {
            return Err(Rejected::invalid(format!("{key:?}'s value is empty or holds a NUL byte")));
        }
        values.insert(key.clone(), value.clone());
    }
    let provider = target.entry.provider_of(target.row.as_ref());
    chosen_way(&target.entry, provider)?;
    let named = named_secrets(&target.entry, provider, values.keys().cloned())?;
    let secrets = SecretMap(named.iter().map(|(key, env)| (env.clone(), values.get(key).cloned().unwrap_or_default())).collect());
    let op = IntegrationOp::ProfileSecretSet { integration_id: target.entry.id.clone(), profile: slug_of(target.row.as_ref()), secrets };
    Ok(match files.integration_planned(&target.node, &target.planned, op, Duration::from_millis(PAIR_STEP_MS) + ANSWER_GRACE).await.map_err(failed)? {
        IntegrationResult::SecretsSaved { saved } => {
            signed_in_again(way, &target.entry, target.row.as_ref());
            Output::IntegrationSecretsSaved { ok: true, saved_keys: named.into_iter().filter(|(_, env)| saved.contains(env)).map(|(key, _)| key).collect() }
        }
        IntegrationResult::Refused { reason } => return Err(failed(reason)),
        other => return Err(failed(format!("the machine answered something else: {}", kind(&other)))),
    })
}

/// `integration.profile_secret_import`: a secret another program on the
/// machine keeps, taken into the profile.
async fn secret_import_step(way: &WayIn, files: &std::sync::Arc<crate::files::Files>, args: &Value) -> Result<pill_proto::Output, pill_proto::Rejected> {
    use pill_proto::{Output, Rejected};
    let failed = |error: String| Rejected::Failed { error };
    let target = target_of(way, args, true).await?;
    let order = plan_secret_import(&target.entry, target.row.as_ref(), opt_text(args, "provider")?.as_deref()).map_err(Rejected::invalid)?;
    let (name, env) = (order.name.clone(), order.env.clone());
    let op = IntegrationOp::ProfileSecretImport { integration_id: target.entry.id.clone(), profile: slug_of(target.row.as_ref()), source: order.source, env: order.env, pattern: order.pattern };
    Ok(match files.integration_planned(&target.node, &target.planned, op, Duration::from_millis(PAIR_STEP_MS) + ANSWER_GRACE).await.map_err(failed)? {
        IntegrationResult::SecretImported { saved, account_label } => {
            signed_in_again(way, &target.entry, target.row.as_ref());
            Output::IntegrationSecretImported { ok: true, saved_keys: if saved.contains(&env) { vec![name] } else { Vec::new() }, account_label: account_label.as_deref().and_then(shown_account_label) }
        }
        IntegrationResult::Refused { reason } => return Err(failed(reason)),
        other => return Err(failed(format!("the machine answered something else: {}", kind(&other)))),
    })
}

/// `integration.profile_secret_clear`: the secrets named, or every one, gone
/// from the profile's machine.
async fn secret_clear_step(way: &WayIn, files: &std::sync::Arc<crate::files::Files>, args: &Value) -> Result<pill_proto::Output, pill_proto::Rejected> {
    use pill_proto::{Output, Rejected};
    let failed = |error: String| Rejected::Failed { error };
    let target = target_of(way, args, true).await?;
    let provider = target.entry.provider_of(target.row.as_ref());
    chosen_way(&target.entry, provider)?;
    let keys: Vec<String> = match args.get("keys") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(keys)) => keys.iter().map(|key| key.as_str().map(str::to_owned).ok_or_else(|| Rejected::invalid("`keys` are the secrets' names, as text"))).collect::<Result<_, _>>()?,
        Some(_) => return Err(Rejected::invalid("`keys` is a list of the secrets' names")),
    };
    // A sign-in the hub keeps and hands over (`oauth_pkce`), cleared
    // whole or by any variable it is handed in: signed out for real,
    // never handed over again behind the owner's back.
    let envs = target.row.as_ref().map(|row| oauth_pkce::handed_envs(&target.entry, row.provider.as_deref())).unwrap_or_default();
    let (handed, keys): (Vec<String>, Vec<String>) = keys.into_iter().partition(|key| envs.contains(key));
    // None named: every one the profile's way in asks for.
    // Worked out first: a name it does not know signs nothing out.
    let named = if keys.is_empty() { secret_names(&target.entry, provider).into_iter().collect() } else { named_secrets(&target.entry, provider, keys.clone())? };
    // Why some of it may still be on a machine: said once everything
    // else asked for is cleared too.
    let mut held = None;
    if let Some(row) = target.row.as_ref().filter(|_| !envs.is_empty() && (!handed.is_empty() || keys.is_empty())) {
        held = oauth_pkce::clear(way, &target.entry, row, &target.node).await.map_err(failed)?;
        if keys.is_empty() && !handed.is_empty() {
            return match held {
                Some(why) => Err(failed(why)),
                None => Ok(Output::IntegrationSecretsCleared { ok: true, cleared_keys: handed }),
            };
        }
    }
    let envs: Vec<String> = if keys.is_empty() { Vec::new() } else { named.iter().map(|(_, env)| env.clone()).collect() };
    let op = IntegrationOp::ProfileSecretClear { integration_id: target.entry.id.clone(), profile: slug_of(target.row.as_ref()), keys: envs };
    let answered = files.integration_planned(&target.node, &target.planned, op, Duration::from_millis(PAIR_STEP_MS) + ANSWER_GRACE).await;
    if let Some(why) = held {
        return Err(failed(why));
    }
    Ok(match answered.map_err(failed)? {
        IntegrationResult::SecretsCleared { cleared } => {
            Output::IntegrationSecretsCleared { ok: true, cleared_keys: handed.into_iter().chain(named.into_iter().filter(|(_, env)| cleared.contains(env)).map(|(key, _)| key)).collect() }
        }
        IntegrationResult::Refused { reason } => return Err(failed(reason)),
        other => return Err(failed(format!("the machine answered something else: {}", kind(&other)))),
    })
}

/// `integration.profile_test`: the profile's sign-in renewed where it is due,
/// then its check run.
async fn test_step(way: &WayIn, actor: &Actor, args: &Value) -> Result<pill_proto::Output, pill_proto::Rejected> {
    use pill_proto::{Output, Rejected};
    let failed = |error: String| Rejected::Failed { error };
    // A hosted server's profile is checked by the hub itself, as
    // the health check checks it: no machine keeps it.
    if let Some(output) = built_on_heap(|| health::manual_remote_test(way, args, None)).await? {
        return Ok(output);
    }
    let target = target_of(way, args, true).await?;
    // A profile of an integration with more than one way in is
    // checked under its own, never passed for want of a test.
    chosen_way(&target.entry, target.entry.provider_of(target.row.as_ref()))?;
    // A sign-in the hub keeps for the program (`oauth_pkce`), renewed
    // and handed to the machine before it is tested.
    let fresh = match &target.row {
        Some(row) => built_on_heap(|| oauth_pkce::ensure_fresh(way, &target.entry, row, &target.node)).await,
        None => Ok(()),
    };
    let op = plan_probe(&target.entry, target.row.as_ref(), EXEC_TIMEOUT_DEFAULT_MS).map_err(Rejected::invalid)?;
    let probed = match fresh {
        Ok(()) => app_named(&target.entry, pair_checked(target.row.as_ref(), built_on_heap(|| probe(way, actor, &target.node, &target.planned, op)).await.map_err(failed)?, false)),
        Err(reason) => IntegrationResult::Refused { reason },
    };
    oauth_pkce::missed(way, &target.node, &probed);
    built_on_heap(|| checked(way, &target, &probed)).await;
    Ok(match probed {
        IntegrationResult::Probed { found: false, reason, .. } => Output::IntegrationTested { ok: false, summary: None, error: Some(reason.unwrap_or_else(|| format!("{} is not installed on that machine", target.entry.name()))) },
        IntegrationResult::Probed { ok: true, .. } => {
            checked_ok(way, &target.entry, target.row.as_ref());
            Output::IntegrationTested { ok: true, summary: Some(format!("{} answered as {}", target.entry.name(), slug_of(target.row.as_ref()))), error: None }
        }
        IntegrationResult::Probed { reason, .. } => Output::IntegrationTested { ok: false, summary: None, error: Some(reason.unwrap_or_else(|| "its check did not pass".into())) },
        IntegrationResult::Refused { reason } => Output::IntegrationTested { ok: false, summary: None, error: Some(reason) },
        other => return Err(failed(format!("the machine answered something else: {}", kind(&other)))),
    })
}

/// `integration.owner_step`: a sign-in, its second half, a check or a sign-out
/// run on the profile's machine.
async fn one_owner_step(way: &WayIn, actor: &Actor, args: &Value) -> Result<pill_proto::Output, pill_proto::Rejected> {
    use pill_proto::{Output, Rejected};
    let failed = |error: String| Rejected::Failed { error };
    let step = match opt_text(args, "step")?.as_deref() {
        Some("login") => OwnerStep::Login,
        Some("probe") => OwnerStep::Probe,
        Some("logout") => OwnerStep::Logout,
        Some("login_complete") => OwnerStep::LoginComplete,
        _ => return Err(Rejected::invalid("`step` is `login`, `login_complete`, `probe` or `logout`")),
    };
    // The code its page showed, for a sign-in's second step alone:
    // never said back, whatever is wrong with it.
    let code = match (step, opt_text(args, "code")?) {
        (OwnerStep::LoginComplete, Some(code)) => Some(SecretString::new(code)),
        (OwnerStep::LoginComplete, None) => return Err(Rejected::invalid("paste the code the sign-in page showed")),
        (_, Some(_)) => return Err(Rejected::invalid("only `step: login_complete` takes a `code`")),
        (_, None) => None,
    };
    let mut target = target_of(way, args, false).await?;
    if matches!(step, OwnerStep::Login | OwnerStep::LoginComplete) {
        target = signs_in_default(way, args, target).await?;
    }
    // A sign-in finished with a pasted code runs live
    // (`integration.owner_step_start`), never as one step: only a
    // screen from before those asks for it here, and it has nowhere
    // to take the code. Said before anything is sent to the machine.
    if step == OwnerStep::Login && signing_way(&target.entry, target.row.as_ref(), opt_text(args, "provider")?.as_deref()).is_some_and(|auth_way| auth_way.pastes_code()) {
        return Err(Rejected::invalid(PASTED_CODE_NEEDS_A_NEWER_SCREEN));
    }
    // A sign-out with no profile named runs in the `default` folder:
    // where a profile is kept under that slug, it is that profile's,
    // held to its own way in and kept as signed out, never a session
    // gone from its machine while its row still says signed in.
    if step == OwnerStep::Logout && default_kept(way, &target).await?.is_some() {
        target = target_of(way, &naming_default(args), true).await?;
    }
    // The host's check runs as `integration.profile_test` does: its
    // test, then its cleanup whatever the test did (Blender's
    // `session.shutdown`), or the site's own check (WordPress).
    if step == OwnerStep::Probe {
        // The profile's way in, else the one the owner names (as
        // `login` takes it), checked as `profile_test` checks it.
        // A profile's check runs under the profile's own way in: a
        // way in named beside it must be that one, never another
        // nor one the profile has not chosen.
        let named = opt_text(args, "provider")?;
        let own = target.entry.provider_of(target.row.as_ref());
        let provider = match (&target.row, named.as_deref()) {
            (Some(_), Some(given)) if own != Some(given) => {
                return Err(Rejected::invalid(format!("that profile signs in {}: a check runs under the profile's own way in", own.map_or_else(|| "no way chosen yet".to_owned(), |own| format!("with `{own}`, not `{given}`")))));
            }
            (Some(_), _) => own,
            (None, given) => given,
        };
        chosen_way(&target.entry, provider)?;
        let op = plan_probe_with_provider(&target.entry, target.row.as_ref(), provider, EXEC_TIMEOUT_DEFAULT_MS).map_err(Rejected::invalid)?;
        // OpenBao's one-time token (NI-W4): checked once the address
        // answers, dropped on the machine at once, never kept.
        let verify = vault_lease::credential_arg(&json!({ "credential": args.get("verify_token").cloned().unwrap_or(Value::Null) })).map_err(|why| Rejected::invalid(why.replace("credential", "verify_token")))?;
        let probed = built_on_heap(|| probe(way, actor, &target.node, &target.planned, op.clone())).await.map_err(failed)?;
        // The owner's press (`ask_permission: true`) has macOS ask
        // where it has not yet; a look of the sheet's own never does.
        let press = args.get("ask_permission").and_then(Value::as_bool);
        let probed = built_on_heap(|| asked_first(way, actor, &target, provider, op, probed, press)).await.map_err(failed)?;
        let probed = app_named(&target.entry, pair_checked(target.row.as_ref(), probed, false));
        built_on_heap(|| checked(way, &target, &probed)).await;
        let output = match probed {
            IntegrationResult::Probed { found, ok, reason } => {
                let mut passed = found && ok;
                let mut error = (!passed).then(|| reason.unwrap_or_else(|| if found { "its check did not pass".into() } else { format!("{} is not installed on that machine", target.entry.name()) }));
                if let (true, Some(token)) = (passed, verify) {
                    if let Err(why) = built_on_heap(|| vault_lease::verify_token(way, &target.entry, target.row.as_ref(), &target.planned, &target.node, token)).await {
                        passed = false;
                        error = Some(why);
                    }
                }
                Output::IntegrationOwnerStep { ok: passed, stdout: None, stderr: None, exit_code: Some(if passed { 0 } else { 1 }), error }
            }
            IntegrationResult::Refused { reason } => Output::IntegrationOwnerStep { ok: false, stdout: None, stderr: None, exit_code: None, error: Some(reason) },
            other => return Err(failed(format!("the machine answered something else: {}", kind(&other)))),
        };
        return Ok(output);
    }
    // A profile is signed out, and its sign-in finished, under its
    // own way in, as it is checked: a way in named beside it must be
    // that one.
    if matches!(step, OwnerStep::Logout | OwnerStep::LoginComplete) {
        if let (Some(_), Some(given)) = (&target.row, opt_text(args, "provider")?) {
            let own = target.entry.provider_of(target.row.as_ref());
            if own != Some(given.as_str()) {
                return Err(Rejected::invalid(format!(
                    "that profile signs in {}: it is {} under the profile's own way in",
                    own.map_or_else(|| "no way chosen yet".to_owned(), |own| format!("with `{own}`, not `{given}`")),
                    if step == OwnerStep::Logout { "signed out" } else { "signed in" }
                )));
            }
        }
    }
    // A Bitwarden profile on its own server: that server set first
    // (NI-W4), so the sign-in and every unlock reach it.
    if step == OwnerStep::Login {
        built_on_heap(|| vault_lease::bitwarden_server_first(way, actor, &target.entry, target.row.as_ref(), &target.node)).await.map_err(Rejected::invalid)?;
    }
    let run = match &target.row {
        Some(row) => plan_owner_step_for(&target.entry, Some(row), step),
        None => plan_owner_step(&target.entry, DEFAULT_PROFILE, opt_text(args, "provider")?.as_deref(), step),
    }
    .map_err(Rejected::invalid)?;
    // Telegram's server reads its session as it starts: one running
    // goes on signed in until it is ended.
    let ends_server = step == OwnerStep::Logout && run.telegram_auth.is_some();
    // Checked before it leaves, on the vector it goes in: the
    // placeholder itself is filled in on the machine alone.
    if let Some(code) = &code {
        let (_, after_dashes) = owner_step_code_slot(&run.argv).map_err(Rejected::invalid)?;
        owner_step_code_check(code.expose(), !after_dashes).map_err(Rejected::invalid)?;
    }
    Ok(match built_on_heap(|| owner_step(way, actor, &target.node, &target.planned, run, step, code)).await.map_err(failed)? {
        IntegrationResult::Ran(out) => {
            if ends_server && out.exit_code == Some(0) {
                signed_in_again(way, &target.entry, target.row.as_ref());
            }
            // Signed out: the profile is kept as one, never shown
            // signed in until a check passes again.
            if step == OwnerStep::Logout && out.exit_code == Some(0) {
                signed_out(way, target.row.as_ref()).await;
            }
            // In or out, what its server's sessions hold is of
            // before: ended here too, for a machine that does not
            // end them itself.
            if out.exit_code == Some(0) {
                signed_in_again(way, &target.entry, target.row.as_ref());
            }
            Output::IntegrationOwnerStep { ok: out.exit_code == Some(0), stdout: Some(out.stdout), stderr: Some(out.stderr), exit_code: out.exit_code, error: None }
        }
        IntegrationResult::Refused { reason } => Output::IntegrationOwnerStep { ok: false, stdout: None, stderr: None, exit_code: None, error: Some(reason) },
        other => return Err(failed(format!("the machine answered something else: {}", kind(&other)))),
    })
}

/// A profile signed in anew on its machine (its secret read from an app or
/// kept by the owner, or its own sign-in run again), or signed out there:
/// the MCP engine forgets its last refused token and ends the sessions its
/// server opened with the old one, at every level
/// ([`crate::mcp_proxy::McpHub::profile_signed_in_again`]).
fn signed_in_again(way: &WayIn, entry: &Entry, row: Option<&IntegrationProfileRow>) {
    if let Some(row) = row {
        profile_signed_in_again(way, &entry.id, &row.id);
    }
}

/// [`signed_in_again`], by the integration's and the profile's ids.
fn profile_signed_in_again(way: &WayIn, integration: &str, profile: &pill_proto::IntegrationProfileId) {
    if let Some(files) = way.files() {
        files.signed_in_anew(profile);
    }
    if let Some(mcp) = way.mcp.get() {
        mcp.profile_signed_in_again(integration, profile);
    }
}

/// A profile whose test passed with no secret changed: the MCP engine
/// forgets its last refused token, its live sessions kept
/// ([`crate::mcp_proxy::McpHub::profile_checked_ok`]).
fn checked_ok(way: &WayIn, entry: &Entry, row: Option<&IntegrationProfileRow>) {
    if let (Some(row), Some(mcp)) = (row, way.mcp.get()) {
        mcp.profile_checked_ok(&entry.id, &row.id);
    }
}

/// What `integration.profile_secret_import` asks of a profile's machine:
/// the source, and the one secret's manifest name, variable and pattern.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SecretImportOrder {
    pub source: pill_proto::integrations_exec::LocalSecretSource,
    pub name: String,
    pub env: String,
    pub pattern: Option<String>,
}

/// `integration.profile_secret_import` checked against the manifest: a
/// built-in's way in (the profile's own, or `provider` where the owner
/// names one) that reads its one secret from an app on the machine
/// (`local_secret_import`), kept as that importer's own variable. A way
/// named beside a profile keeps the same secret the profile's own way
/// reads, by name and variable: an older pasted-token profile is
/// refreshed from the app, never left with a secret it does not read.
pub fn plan_secret_import(entry: &Entry, row: Option<&IntegrationProfileRow>, provider: Option<&str>) -> Result<SecretImportOrder, String> {
    if !entry.manifest.built_in || entry.package_dir.is_some() {
        return Err(format!("{} reads no app's sign-in: only a built-in integration does", entry.name()));
    }
    let own = entry.provider_of(row);
    let way = entry.manifest.way(provider.or(own))?;
    let Some(import) = way.local_secret_import else {
        return Err(format!("{}'s way in reads no app's sign-in: paste its secret instead", entry.name()));
    };
    let [secret] = way.secrets else {
        return Err(format!("{}'s way in reads one secret from the app", entry.name()));
    };
    if secret.env != import.env() || import.integration_id() != entry.manifest.id {
        return Err(format!("{}'s way in names a secret its importer does not read", entry.name()));
    }
    if let (Some(_), Some(given)) = (row, provider) {
        if Some(given) != own {
            let kept = entry.manifest.way(own)?;
            if !kept.secrets.iter().any(|kept| kept.name == secret.name && kept.env == secret.env) {
                return Err(format!("that profile signs in {}, which keeps another secret: add a profile for this way in", own.map_or_else(|| "no way chosen yet".to_owned(), |own| format!("with `{own}`"))));
            }
        }
    }
    Ok(SecretImportOrder { source: import.source(), name: secret.name.clone(), env: secret.env.clone(), pattern: secret.pattern.clone() })
}

/// An account's name a machine said, as the screen shows it: no control or
/// direction characters, spaces folded, at most
/// [`pill_proto::integrations_exec::ACCOUNT_LABEL_MOST`] characters, and
/// never one that looks like a token. The machine cleans it first; the
/// hub holds it to the same, whatever an older or odd machine says.
pub fn shown_account_label(said: &str) -> Option<String> {
    let invisible = |c: char| c.is_control() || matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}');
    let cleaned: String = said.chars().map(|c| if invisible(c) { ' ' } else { c }).collect();
    let folded = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let label: String = folded.chars().take(pill_proto::integrations_exec::ACCOUNT_LABEL_MOST).collect::<String>().trim_end().to_owned();
    let token_like = label.starts_with("eyJ") || (!label.contains(' ') && label.matches('.').count() >= 2);
    (!label.is_empty() && !token_like).then_some(label)
}

/// Refused while a profile of an integration with more than one way in
/// names none: which secrets it keeps depends on the way it signs in with.
fn chosen_way(entry: &Entry, provider: Option<&str>) -> Result<(), pill_proto::Rejected> {
    if entry.manifest.auth.providers.len() > 1 && provider.is_none() {
        return Err(pill_proto::Rejected::invalid(format!("{} signs in more than one way: pick the profile's way in (`provider`) first", entry.name())));
    }
    Ok(())
}

/// What a host's check of a profile found, kept on its row
/// (`hub.integration_profile_checked`): signed in or not, why, and when it
/// was last tested, as the health check reads a check
/// ([`health::classify`]): a program not found is `missing_binary`, a
/// machine's permission denied `permission_revoked` (one macOS has not
/// asked for, by how the profile stood: [`health::settled`]), a passing
/// outage (a 5xx, a timeout, a lock held) transient, anything else signed
/// out. A machine that refused the check says nothing of the sign-in, and
/// nothing is kept of a profile moved since `target` was read. Best effort:
/// the check's answer stands whatever this does.
async fn checked(way: &WayIn, target: &Target, probed: &IntegrationResult) {
    let Some(row) = &target.row else { return };
    let found = health::settled(&way.record, row, health::classify(&target.entry, row.provider.as_deref(), probed, false)).await;
    checked_as(way, target, found, None).await;
}

/// [`checked`] of what is known already, with whose sign-in it is where the
/// profile's was just replaced ([`local_signin`]): one write for both.
async fn checked_as(way: &WayIn, target: &Target, found: health::Found, account_label: Option<String>) {
    let (Some(row), Some(at)) = (&target.row, &target.at) else { return };
    let Some(checked) = found.command_at(&row.id, at.clone()) else { return };
    let command = Command::HubIntegrationProfileChecked(pill_proto::IntegrationProfileChecked { account_label, ..checked });
    // A fresh ULID, never the clock alone: two checks in one millisecond
    // are two state changes, never one taken for a replay of the other.
    let id = way.command_id("integration-checked", row.id.as_str());
    if let Err(err) = way.record.hub(id, command).await {
        eprintln!("pill-hub: profile {}'s check could not be kept: {err}", row.id);
    }
}

/// A profile its owner signed out (`integration.owner_step` `logout`), kept
/// so on its row (`hub.integration_profile_checked`: expired, "Signed
/// out"). Best effort: the step's answer stands whatever this does.
async fn signed_out(way: &WayIn, row: Option<&IntegrationProfileRow>) {
    let Some(row) = row else { return };
    let command = Command::HubIntegrationProfileChecked(pill_proto::IntegrationProfileChecked::quiet(row.id.clone(), pill_proto::ProfileAuthState::Expired, Some("Signed out".into())));
    let id = way.command_id("integration-signed-out", row.id.as_str());
    if let Err(err) = way.record.hub(id, command).await {
        eprintln!("pill-hub: profile {}'s sign-out could not be kept: {err}", row.id);
    }
}

/// A profile's copy on a machine that is to go ([`spawn_wipe_profiles`]).
#[derive(Clone, Debug, PartialEq)]
pub struct WipeTarget {
    pub integration_id: String,
    /// The profile's slug, by which its machine knows it.
    pub profile: String,
    pub node: NodeId,
    /// The profile's id, or its connection's for what that ran with none.
    id: String,
    /// Where the profile stood as this was read; none for a connection's own.
    at: Option<pill_proto::IntegrationCheckedAt>,
    /// Whether the owner's assistant may be told of it: read while it is
    /// still there, and never of one kept for sealed work alone.
    alert_assistant: bool,
}

/// What of the record a removed profile or connection leaves on its
/// machines (`integration.profile_remove`, `integration.disconnect`), read
/// before the command is applied: each profile's, and, disconnected, what the
/// connection ran with no profile ([`own_wipe_target`]). So does a profile
/// given another slug (`integration.profile_update`), of its old one: no
/// machine knows it by that any more, and another may be added under it. And
/// the profile made for a Git account (`git_account.remove`), which may stay
/// all the same ([`leaving_with_git_account`]).
///
/// On every machine still paired that each was `used` on, moved since or not
/// ([`used_places`]), and the one it is on now.
///
/// Another integration's profile or connection that does not read is no error
/// here: neither leaves anything by it. One of its own is, never nothing left.
/// But for a Git account's, whose profiles are looked for in every
/// integration's: any that does not read may be one.
pub(crate) fn wipe_targets(store: &SqliteStore, command: &Command, used: &[used_places::Used]) -> Result<Vec<WipeTarget>, pill_record::StoreError> {
    let (connection, profiles): (Option<IntegrationConnectionRow>, Vec<IntegrationProfileRow>) = match command {
        Command::IntegrationProfileRemove(remove) => (None, store.find::<IntegrationProfileRow>(remove.profile.as_str())?.into_iter().collect()),
        Command::IntegrationProfileUpdate(update) => {
            let Some(slug) = update.slug.as_deref().and_then(|slug| pill_proto::profile_slug_check(slug).ok()) else { return Ok(Vec::new()) };
            (None, store.find::<IntegrationProfileRow>(update.profile.as_str())?.into_iter().filter(|row| row.slug != slug).collect())
        }
        Command::GitAccountRemove(remove) => (None, store.all::<IntegrationProfileRow>()?.into_iter().filter(|row| row.git_config.as_ref().and_then(|git| git.legacy_git_account.as_ref()) == Some(&remove.git_account)).collect()),
        Command::IntegrationDisconnect(disconnect) => match store.find::<IntegrationConnectionRow>(disconnect.connection.as_str())? {
            Some(connection) => {
                let profiles = store.integration_profiles_of(&connection.integration_id)?;
                (Some(connection), profiles)
            }
            None => return Ok(Vec::new()),
        },
        _ => return Ok(Vec::new()),
    };
    // One no longer paired is never there to be asked. (Where each is now is
    // asked all the same, and told of.)
    let mut still_paired = Vec::new();
    for used in used {
        if store.find::<pill_proto::Node>(used.node.as_str())?.is_some_and(|node| !node.revoked) {
            still_paired.push(used);
        }
    }
    let used = still_paired;
    let mut targets = Vec::new();
    for profile in &profiles {
        targets.extend(wipe_target(store, profile)?);
        for used in used.iter().filter(|used| used.by == profile.id.as_str() && used.slug == profile.slug) {
            targets.push(WipeTarget { integration_id: used.integration.clone(), profile: used.slug.clone(), node: used.node.clone(), id: used.by.clone(), at: None, alert_assistant: told_of_profile(store, profile) });
        }
    }
    if let Some(connection) = &connection {
        let alert_assistant = profiles.is_empty() && told_of_connection(store, connection);
        targets.extend(own_wipe_target(connection, alert_assistant));
        for used in used.iter().filter(|used| used.by == connection.id.as_str()) {
            targets.push(WipeTarget { integration_id: used.integration.clone(), profile: used.slug.clone(), node: used.node.clone(), id: used.by.clone(), at: None, alert_assistant });
        }
    }
    // Each place once, as the first of them says it: a profile's own before
    // its connection's, and where it is now before where it was.
    let mut seen = std::collections::HashSet::new();
    targets.retain(|target| seen.insert(target.key()));
    Ok(targets)
}

/// What `connection` may have left on its machine under [`DEFAULT_PROFILE`]:
/// its own use, while it has no profile, a browser still open among it. None:
/// it names no machine.
///
/// One that has profiles is used through them alone: anything there is from
/// before the first was added. That is wiped all the same, but one that fails
/// is only logged (no `alert_assistant`), or each disconnect with its machine
/// away would tell of a sign-in there most likely never was.
fn own_wipe_target(connection: &IntegrationConnectionRow, alert_assistant: bool) -> Option<WipeTarget> {
    let node = pair_node(Some(connection), None)?;
    Some(WipeTarget { integration_id: connection.integration_id.clone(), profile: DEFAULT_PROFILE.into(), node, id: connection.id.to_string(), at: None, alert_assistant })
}

/// Whether the owner's assistant may be told of what `connection` left. Not
/// known is no, and no reason to leave it where it is; nor is it for a profile
/// ([`told_of_profile`]).
fn told_of_connection(store: &SqliteStore, connection: &IntegrationConnectionRow) -> bool {
    assistant_sees_integration(store, &connection.integration_id).unwrap_or_else(|err| {
        eprintln!("pill-hub: whether the owner's assistant may be told of {} could not be read, so it is not: {err}", connection.integration_id);
        false
    })
}

fn told_of_profile(store: &SqliteStore, profile: &IntegrationProfileRow) -> bool {
    store.assistant_sees_integration_profile(&profile.id).unwrap_or_else(|err| {
        eprintln!("pill-hub: whether the owner's assistant may be told of profile {} could not be read, so it is not: {err}", profile.id);
        false
    })
}

/// Whether the owner's assistant may be told of an integration used with no
/// profile, as [`SqliteStore::assistant_sees_integration_profile`] says of a
/// profile: one of the places given it is one the assistant is told of, or
/// none is given it. Never of one given to sealed work alone.
///
/// Given, with no profile, is given whole (`all_profiles`): a place that names
/// profiles alone has no use of it. Nor does a project that is gone, which
/// read as one of no compartment would pass for open work.
fn assistant_sees_integration(store: &SqliteStore, integration: &str) -> Result<bool, pill_record::StoreError> {
    let mut given = false;
    for policy in store.integration_policies_of(integration)? {
        if !policy.all_profiles {
            continue;
        }
        let projects = match policy.place.project() {
            None => pill_proto::ProjectReach::None,
            Some(project) if store.find::<pill_proto::Project>(project.as_str())?.is_none() => continue,
            Some(project) => pill_proto::ProjectReach::Only { projects: vec![project.clone()] },
        };
        if store.assistant_sees_reach(&pill_proto::Reach { projects, ..pill_proto::Reach::nowhere() })? {
            return Ok(true);
        }
        given = true;
    }
    if given {
        return Ok(false);
    }
    store.assistant_sees_reach(&pill_proto::Reach::nowhere())
}

/// The one machine `profile` may have left its secrets and folder on: its
/// own, or its connection's. None: it names no machine.
pub fn wipe_target(store: &SqliteStore, profile: &IntegrationProfileRow) -> Result<Option<WipeTarget>, pill_record::StoreError> {
    let connection = store.integration_connection_of(&profile.integration_id)?;
    let Some(node) = pair_node(connection.as_ref(), Some(profile)) else { return Ok(None) };
    let alert_assistant = told_of_profile(store, profile);
    let at = pill_proto::IntegrationCheckedAt::of(connection.as_ref(), profile);
    Ok(Some(WipeTarget { integration_id: profile.integration_id.clone(), profile: profile.slug.clone(), node, id: profile.id.to_string(), at: Some(at), alert_assistant }))
}

/// What an order that reads or writes under a profile's slug on a machine was
/// planned for, held to the record again right before it is sent
/// ([`profile_still_on`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Planned {
    /// That very profile.
    Profile(pill_proto::IntegrationProfileId),
    /// That connection's own use, with no profile, on the machine it names.
    Connection(pill_proto::IntegrationConnectionId),
    /// An owner's setup step with no profile yet, on another machine than that
    /// connection's own.
    Elsewhere(pill_proto::IntegrationConnectionId),
    /// No profile, and held to nothing: a setup before anything is connected,
    /// and the stop of a session begun with no profile, whatever is there since.
    Unconnected,
}

/// What an order is sent to do, as far as that decides where it may go
/// ([`profile_still_on`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Errand {
    /// A step of its setup, a check, or a secret kept or read.
    Setup,
    /// A run of its program.
    Run,
    /// A run that only ends, or asks after, what was begun there
    /// ([`crate::files::Files::integration_finishing`]).
    Finish,
}

impl Planned {
    /// For `profile`, or `connection`'s own use where there is none.
    pub(crate) fn of(profile: Option<&IntegrationProfileRow>, connection: Option<&IntegrationConnectionRow>) -> Planned {
        match (profile, connection) {
            (Some(profile), _) => Planned::Profile(profile.id.clone()),
            (None, Some(connection)) => Planned::Connection(connection.id.clone()),
            (None, None) => Planned::Unconnected,
        }
    }

    /// [`Planned::of`] an owner's setup step on `node`, which may be another
    /// machine than the one the connection names.
    fn setup(profile: Option<&IntegrationProfileRow>, connection: Option<&IntegrationConnectionRow>, node: &NodeId) -> Planned {
        match Planned::of(profile, connection) {
            Planned::Connection(id) if pair_node(connection, None).is_some_and(|kept| kept != *node) => Planned::Elsewhere(id),
            planned => planned,
        }
    }

    /// The id of what may leave something on a machine under it
    /// ([`used_places`]): none where that is nobody's yet.
    pub(crate) fn by(&self) -> Option<&str> {
        match self {
            Planned::Profile(id) => Some(id.as_str()),
            Planned::Connection(id) | Planned::Elsewhere(id) => Some(id.as_str()),
            Planned::Unconnected => None,
        }
    }

    /// What an order is refused with once what it was planned for is gone.
    pub(crate) fn gone(&self) -> &'static str {
        match self {
            Planned::Profile(_) | Planned::Unconnected => "that profile was removed, or moved to another machine",
            Planned::Connection(_) | Planned::Elsewhere(_) => "that integration was disconnected, or its setup changed, since this was asked for",
        }
    }
}

/// Whether an order for that slug on that machine may still go there, by the
/// record.
///
/// One `planned` for a profile: only while that very profile is there, under
/// that slug and kept on that machine (one that names no machine is used on
/// any). Another added since under its slug is not it. One that only finishes
/// what it began there ([`Errand::Finish`]) goes after it moved too: its own
/// sign-in is there still.
///
/// One for a connection's own use: only under [`DEFAULT_PROFILE`], and while
/// that very connection is there, kept on that machine as above. Connected
/// again since, it is another. A run goes no more once a profile has that slug:
/// it would act under that one's sign-in, at a level it was not given; an
/// owner's step there is that profile's first sign-in as often as not. One
/// turned off since is there still, as it is for a profile: nothing of it is
/// wiped, and its owner sets it up while it is off.
///
/// One held to nothing ([`Planned::Unconnected`]): a slug some profile has
/// there, or [`DEFAULT_PROFILE`], what is set up on a machine before anything
/// is, and what a session with no profile was begun under.
///
/// Read from its integration's rows alone: another's that does not read is no
/// error. One of its own that does not is, never "gone", nor "there still".
pub(crate) fn profile_still_on(store: &SqliteStore, (node, integration, slug): &crate::files::ProfileOnNode, planned: &Planned, errand: Errand) -> Result<bool, pill_record::StoreError> {
    let holder = || Ok::<_, pill_record::StoreError>(store.integration_profiles_of(integration)?.into_iter().find(|row| row.slug == *slug));
    let row = match planned {
        Planned::Profile(id) => store.find::<IntegrationProfileRow>(id.as_str())?,
        Planned::Connection(id) | Planned::Elsewhere(id) => {
            let Some(connection) = store.find::<IntegrationConnectionRow>(id.as_str())?.filter(|row| row.integration_id == *integration && slug == DEFAULT_PROFILE) else { return Ok(false) };
            if errand != Errand::Setup && holder()?.is_some() {
                return Ok(false);
            }
            return Ok(errand == Errand::Finish || matches!(planned, Planned::Elsewhere(_)) || pair_node(Some(&connection), None).is_none_or(|kept| kept == *node));
        }
        Planned::Unconnected if slug == DEFAULT_PROFILE => return Ok(true),
        Planned::Unconnected => holder()?,
    };
    let Some(row) = row.filter(|row| row.integration_id == *integration && row.slug == *slug) else { return Ok(false) };
    if errand == Errand::Finish {
        return Ok(true);
    }
    let connection = store.integration_connection_of(integration)?;
    Ok(pair_node(connection.as_ref(), Some(&row)).is_none_or(|kept| kept == *node))
}

impl WipeTarget {
    fn key(&self) -> crate::files::ProfileOnNode {
        (self.node.clone(), self.integration_id.clone(), self.profile.clone())
    }

    fn used(&self) -> used_places::Used {
        used_places::Used::of(&self.key(), &self.id)
    }

    /// The same, its failure logged alone.
    pub(crate) fn without_assistant_alert(self) -> WipeTarget {
        WipeTarget { alert_assistant: false, ..self }
    }

    /// Whether its slug on its machine is another profile's by now, or this
    /// one's again after a change: a wipe would take what that one keeps.
    /// Another integration's profile or connection that does not read is no
    /// error here: neither can have it. One of its own is.
    fn taken(&self, store: &SqliteStore) -> Result<bool, pill_record::StoreError> {
        let Some(row) = store.integration_profiles_of(&self.integration_id)?.into_iter().find(|row| row.slug == self.profile) else { return Ok(false) };
        let connection = store.integration_connection_of(&row.integration_id)?;
        let here = pair_node(connection.as_ref(), Some(&row)).as_ref() == Some(&self.node);
        Ok(here && (row.id.as_str() != self.id || Some(pill_proto::IntegrationCheckedAt::of(connection.as_ref(), &row)) != self.at))
    }
}

/// How long is waited before each time a wipe is tried again that was
/// refused, or that its machine did not answer. Then what is left is told.
const WIPE_BACKOFF: [Duration; 2] = [Duration::from_secs(2), Duration::from_secs(5)];
/// The most of a machine's reason told: room for the paths of several folders.
const WIPE_REASON_MOST: usize = 2_000;

/// One wipe, with what is said where it fails.
struct Wipe {
    target: WipeTarget,
    said: LeftAlert,
}

/// What the owner's assistant is told of a profile's wipe by.
#[derive(Clone, Debug)]
pub(crate) struct LeftAlert {
    /// The integration's name, and its machine's.
    name: String,
    machine: String,
    /// The one command it is told that the wipe was not done under. What was
    /// only left beside is another alert, of its own ([`tell_left`]).
    alert_id: String,
}

/// A removed profile's wipe, reserved before the record was told of the
/// removal ([`reserve_wipes`]).
pub(crate) struct ReservedWipe {
    target: WipeTarget,
    turn: crate::files::OwnedWipeTurn,
}

/// The first turn of a removed profile's wipe, where one was held on to since
/// the removal, and which removal it is
/// ([`crate::files::Files::mark_unwiped`]).
struct Removal {
    turn: Option<crate::files::OwnedWipeTurn>,
    number: u64,
}

/// Wipes to do, each with its removal where the profile is gone.
type Wipes = Vec<(Wipe, Option<Removal>)>;

/// Why a wipe did not do all it was for.
#[derive(Debug, PartialEq, Eq)]
enum NotWiped {
    /// What the profile kept may be under its name still.
    There(String),
    /// Nothing is under its name, but some of it is still on the machine: what,
    /// and where.
    Left(String),
}

/// Takes the turn of each wipe a removal leaves to do, before the record is
/// told of it: from here on nothing of a profile added under the same slug
/// reaches the machine before the wipe. Dropped, where the removal is not
/// made, as if never taken. In one order, so two removals never wait for one
/// another.
///
/// Each is noted as used too ([`used_places`]): a hub that stops as the removal
/// is made still knows of it.
pub(crate) async fn reserve_wipes(way: &WayIn, mut targets: Vec<WipeTarget>) -> Vec<ReservedWipe> {
    let Some(files) = way.files() else { return Vec::new() };
    targets.sort_by_key(WipeTarget::key);
    targets.dedup_by_key(|target| target.key());
    files.note_used(targets.iter().map(WipeTarget::used).collect());
    let mut reserved = Vec::with_capacity(targets.len());
    for target in targets {
        let turn = files.wipe_turn(&target.key()).await;
        reserved.push(ReservedWipe { target, turn });
    }
    reserved
}

/// The removal was made: each profile is known not to be wiped yet, before
/// its turn is let go of, then wiped ([`wipe_profiles`]) in a task of its own.
/// The command that removed them is answered at once, and a machine slow or
/// away never holds up the device's other commands.
pub(crate) fn spawn_reserved_wipes(way: &WayIn, reserved: Vec<ReservedWipe>) {
    let Some(files) = way.files().cloned() else { return };
    let wipes: Wipes = reserved.into_iter().map(|ReservedWipe { target, turn }| removal_wipe(way, &files, target, Some(turn))).collect();
    if !wipes.is_empty() {
        tokio::spawn(wipe_profiles(files, way.record.clone(), wipes));
    }
}

/// A wipe of what is gone, marked as still to be done: its turn is held, by
/// `turn` or the caller.
fn removal_wipe(way: &WayIn, files: &crate::files::Files, target: WipeTarget, turn: Option<crate::files::OwnedWipeTurn>) -> (Wipe, Option<Removal>) {
    let wipe = wipe_of(way, files, target);
    let number = files.mark_unwiped_telling(&wipe.target.key(), wipe.target.alert_assistant.then(|| wipe.said.clone()));
    (wipe, Some(Removal { turn, number }))
}

/// What a profile's new slug leaves under its old one ([`wipe_targets`]), read
/// before the record is told of it, and noted as used there. An order of
/// another's under that slug has it wiped first by itself, from the moment the
/// record says so ([`crate::files::Files::may_go`]). An error where the record
/// does not read: never nothing left, which would rename it with what it leaves
/// known to nobody. Another integration's profile or connection that does not is
/// no error here, as neither is renamed.
pub(crate) async fn renaming(way: &WayIn, command: &Command) -> Result<Renaming, Rejected> {
    let (Command::IntegrationProfileUpdate(update), Some(files)) = (command, way.files()) else { return Ok(Renaming::default()) };
    if update.slug.is_none() {
        return Ok(Renaming::default());
    }
    let (command, used) = (command.clone(), files.used_places());
    let targets = way.record.read(move |store| wipe_targets(store, &command, &used)).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
    let noted = files.note_used(targets.iter().map(WipeTarget::used).collect());
    Ok(Renaming { targets, noted })
}

/// What a profile given another slug leaves under its old one ([`renaming`]),
/// or one that goes with its Git account ([`leaving_with_git_account`]).
#[derive(Default)]
pub(crate) struct Renaming {
    targets: Vec<WipeTarget>,
    /// Whether each was noted as used: only then does one noted no more say
    /// that it was wiped.
    noted: bool,
}

impl Renaming {
    pub(crate) fn is_empty(&self) -> bool {
        self.targets.is_empty()
    }
}

/// What a new slug or a Git account gone leaves, known not to be wiped yet
/// ([`left_wipes`]).
pub(crate) struct RenamedWipes(Wipes);

/// The profile was given its new slug: what it left under the old one is known
/// not to be wiped yet, as a removed one's is, before anything else is asked of
/// a machine under it. No turn is held on to: a sign-in being handed over under
/// the old slug would wait for it, with the lock of that sign-in, which settling
/// the change takes next ([`oauth_pkce::settle_moves`]).
pub(crate) async fn renamed(way: &WayIn, applied: &pill_proto::Applied, renaming: Renaming) -> RenamedWipes {
    if applied.replayed || !matches!(applied.output, pill_proto::Output::Done) {
        return RenamedWipes(Vec::new());
    }
    left_wipes(way, renaming).await
}

/// The wipes of what was left, each known from here on not to be done yet.
async fn left_wipes(way: &WayIn, Renaming { targets, noted }: Renaming) -> RenamedWipes {
    let Some(files) = way.files() else { return RenamedWipes(Vec::new()) };
    let mut wipes = Vec::with_capacity(targets.len());
    for target in targets {
        let turn = files.wipe_turn(&target.key()).await;
        // Unless another's first use of it had it wiped already: known only
        // where it was noted, and the list still reads.
        let wiped = noted && files.still_used(&target.used()) == Ok(false);
        if !wiped {
            wipes.push(removal_wipe(way, files, target, None));
        }
        drop(turn);
    }
    RenamedWipes(wipes)
}

/// Does those wipes, in a task of its own.
pub(crate) fn spawn_renamed_wipes(way: &WayIn, RenamedWipes(wipes): RenamedWipes) {
    if let Some(files) = way.files().cloned().filter(|_| !wipes.is_empty()) {
        tokio::spawn(wipe_profiles(files, way.record.clone(), wipes));
    }
}

/// What the profile made for a Git account leaves on its machines, read and
/// noted as [`renaming`] does before the record is told of `command`: of the
/// account it removes, or, where it answers a thread's ask to remove one, of
/// each. Which profile goes with its account is known only once it has
/// ([`spawn_git_account_wipes`]).
pub(crate) async fn leaving_with_git_account(way: &WayIn, command: &Command) -> Renaming {
    let Some(files) = way.files() else { return Renaming::default() };
    let removed = if let Command::GitAccountRemove(remove) = command { Some(remove.git_account.clone()) } else { None };
    let used = files.used_places();
    let read = way.record.read(move |store| {
        let accounts = match removed {
            Some(account) => vec![account],
            None => store.all::<pill_proto::GitAccount>()?.into_iter().map(|account| account.id).collect(),
        };
        let mut targets = Vec::new();
        for git_account in accounts {
            targets.extend(wipe_targets(store, &Command::GitAccountRemove(pill_proto::command::OnGitAccount { git_account }), &used)?);
        }
        Ok(targets)
    });
    // Not read, each is found to be wiped as its place is next used.
    let targets = read.await.unwrap_or_else(|err| {
        eprintln!("pill-hub: what a Git account's profile left on machines could not be read: {err}");
        Vec::new()
    });
    let noted = files.note_used(targets.iter().map(WipeTarget::used).collect());
    Renaming { targets, noted }
}

/// Wipes what the profiles that went with their Git account left
/// ([`leaving_with_git_account`]), in a task of its own. Nothing of one that
/// stayed: it was its owner's before the account was tied to it.
pub(crate) fn spawn_git_account_wipes(way: &WayIn, applied: &pill_proto::Applied, Renaming { mut targets, noted }: Renaming) {
    if applied.replayed {
        return;
    }
    let gone = |id: &str| applied.events.iter().any(|event| event.kind == pill_proto::EventKind::IntegrationProfileRemoved && event.detail["profile"] == id);
    targets.retain(|target| gone(&target.id));
    let Some(way) = way.me.get().and_then(std::sync::Weak::upgrade).filter(|_| !targets.is_empty()) else { return };
    tokio::spawn(async move {
        let wipes = left_wipes(&way, Renaming { targets, noted }).await;
        spawn_renamed_wipes(&way, wipes);
    });
}

/// Wipes off its machine what a profile kept there that now signs in to a
/// hosted MCP server, which leaves nothing on one: what a CLI before it kept
/// goes. The profile is the same one, so nothing is reserved for it.
pub fn spawn_wipe_profiles(way: &WayIn, targets: Vec<WipeTarget>) {
    let Some(files) = way.files().cloned() else { return };
    if targets.is_empty() {
        return;
    }
    let wipes = targets.into_iter().map(|target| (wipe_of(way, &files, target), None)).collect();
    tokio::spawn(wipe_profiles(files, way.record.clone(), wipes));
}

fn wipe_of(way: &WayIn, files: &crate::files::Files, target: WipeTarget) -> Wipe {
    let said = LeftAlert {
        name: way.custom_plugins.for_owner().get(&target.integration_id).map_or_else(|| target.integration_id.clone(), display_name),
        machine: files.node_name(&target.node),
        alert_id: way.command_id("integration-wipe-failed", &target.id),
    };
    Wipe { target, said }
}

/// Each of `wipes`, all at once: over only once every one is done, or given
/// up on and told ([`tell_not_wiped`]). One given up on is tried again only as
/// a profile of the same slug is first used there
/// ([`crate::files::Files::ensure_profile_clean`]). Those of one integration on
/// one machine are told of together: a disconnect with its machine away is one
/// thing that went wrong, however many profiles it had there.
async fn wipe_profiles(files: std::sync::Arc<crate::files::Files>, record: crate::record::Record, wipes: Wipes) {
    let mut places: BTreeMap<(String, NodeId), Wipes> = BTreeMap::new();
    for wipe in wipes {
        places.entry((wipe.0.target.integration_id.clone(), wipe.0.target.node.clone())).or_default().push(wipe);
    }
    let (files, record) = (&files, &record);
    let places = places.into_values().map(|wipes| async move {
        let wipes = wipes.into_iter().map(|(wipe, removal)| async move {
            let node = &wipe.target.node;
            let ended = wipe_one(files, record, &wipe, removal, &WIPE_BACKOFF, move |op| async move { files.integration(node, op, WIPE_WAIT).await }).await;
            ended.err().map(|why| (wipe, why))
        });
        let failed: Vec<(Wipe, NotWiped)> = futures_util::future::join_all(wipes).await.into_iter().flatten().collect();
        tell_not_wiped(record, &failed).await;
    });
    futures_util::future::join_all(places).await;
}

/// Wipes one profile off its machine ([`IntegrationOp::ProfileWipe`]): its
/// kept secrets and folder, so a profile of the same slug added later starts
/// clean. After the record command is kept, so a machine away, from before
/// or that refuses is never a refusal of what was done: it is asked again
/// after each of `backoff`, then given up on, and why is given.
///
/// Each time in a turn of its own ([`crate::files::Files::wipe_turn`]), let go
/// of while it waits. A `removal`'s first was taken before the record was
/// told, so whatever is there is the removed profile's, even where another has
/// its slug by now: it is wiped, until its machine has said so once, to this
/// or to that other's first use of it. After that what is there is the other's
/// and is left alone. Without a `removal` the profile is there still, and is
/// wiped only while the record says it is as it was.
async fn wipe_one<F: std::future::Future<Output = Result<IntegrationResult, String>>>(files: &std::sync::Arc<crate::files::Files>, record: &crate::record::Record, wipe: &Wipe, removal: Option<Removal>, backoff: &[Duration], ask: impl Fn(IntegrationOp) -> F) -> Result<(), NotWiped> {
    let WipeTarget { integration_id, profile, .. } = &wipe.target;
    let key = wipe.target.key();
    let (mut first, number) = removal.map_or((None, None), |removal| (removal.turn, Some(removal.number)));
    let mut backoff = backoff.iter();
    // Why its machine refused, and else why it last failed.
    let (mut refused, mut failed) = (None, None);
    let why = loop {
        let answered = {
            let _turn = match first.take() {
                Some(turn) => turn,
                None => files.wipe_turn(&key).await,
            };
            let ours = match number {
                Some(number) if files.unwiped_since(&key) == Some(number) => Ok(true),
                // Wiped by another's first use of it, which told what was left
                // of it, or a later removal's to do: only what the machine
                // refused is left to say.
                Some(_) => match refused {
                    Some(why) => break why,
                    None => return Ok(()),
                },
                None => {
                    let target = wipe.target.clone();
                    record.read(move |store| target.taken(store).map(|taken| !taken)).await
                }
            };
            match ours {
                Ok(true) => match (ask(IntegrationOp::ProfileWipe { integration_id: integration_id.clone(), profile: profile.clone() }).await, number) {
                    (Ok(IntegrationResult::ProfileWiped { removed_secrets, removed_profile_dir, left }), Some(number)) => match files.clear_unwiped(&key, number) {
                        Ok(_) => Ok(IntegrationResult::ProfileWiped { removed_secrets, removed_profile_dir, left }),
                        // Asked again, the machine no longer says what it left:
                        // told now, on its own.
                        Err(why) => {
                            if let Some(left) = left {
                                files.tell_left(&key, wipe.target.alert_assistant.then(|| wipe.said.clone()), &left);
                            }
                            Err(why)
                        }
                    },
                    (answered, _) => answered,
                },
                Ok(false) => match refused.or(failed) {
                    Some(why) => break why,
                    None => return Ok(()),
                },
                // It may be another's: not wiped, and not passed over either.
                Err(err) => Err(format!("whether the profile was changed could not be read: {err}")),
            }
        };
        match answered {
            Ok(IntegrationResult::ProfileWiped { left: Some(left), .. }) => return Err(NotWiped::Left(told_why(&left))),
            // A machine from before that could not delete all of it says so
            // once, as a refusal, and has nothing left under that name the next
            // time: what it said stands.
            Ok(IntegrationResult::ProfileWiped { removed_secrets: false, removed_profile_dir: false, .. }) => match refused {
                Some(why) => break why,
                None => return Ok(()),
            },
            Ok(IntegrationResult::ProfileWiped { .. }) => return Ok(()),
            Ok(IntegrationResult::Refused { reason }) => refused = Some(reason),
            Ok(other) => failed = Some(format!("the machine answered something else: {}", kind(&other))),
            Err(why) => failed = Some(why),
        }
        match backoff.next() {
            Some(wait) => tokio::time::sleep(*wait).await,
            None => break refused.or(failed).unwrap_or_default(),
        }
    };
    Err(NotWiped::There(told_why(&why)))
}

/// A machine's reason, as it is told and logged: on one line, with no secret,
/// at most [`WIPE_REASON_MOST`]. A longer one is cut in its middle: it ends in
/// where the machine put what it could not delete.
fn told_why(why: &str) -> String {
    let why = pill_record::redact::secrets(why).split_whitespace().collect::<Vec<_>>().join(" ");
    let long = why.chars().count();
    if long <= WIPE_REASON_MOST {
        return why;
    }
    let half = WIPE_REASON_MOST / 2;
    let (start, end): (String, String) = (why.chars().take(half - 1).collect(), why.chars().skip(long - half).collect());
    format!("{start}\u{2026}{end}")
}

/// What came of wipes that did not do all they were for, all of one
/// integration on one machine: logged, each, and the owner's assistant told of
/// those it may be, in one alert for what may still be there and one for what
/// was only left beside.
async fn tell_not_wiped(record: &crate::record::Record, failed: &[(Wipe, NotWiped)]) {
    for (Wipe { target, .. }, why) in failed {
        match why {
            NotWiped::There(why) => eprintln!("pill-hub: profile {}/{} was not wiped from its machine: {why}", target.integration_id, target.profile),
            NotWiped::Left(left) => eprintln!("pill-hub: profile {}/{} was wiped from its machine, but for some of it: {left}", target.integration_id, target.profile),
        }
    }
    let told = || failed.iter().filter(|(wipe, _)| wipe.target.alert_assistant);
    let there: Vec<(&Wipe, &str)> = told().filter_map(|(wipe, why)| if let NotWiped::There(why) = why { Some((wipe, why.as_str())) } else { None }).collect();
    let left: Vec<(&Wipe, &str)> = told().filter_map(|(wipe, why)| if let NotWiped::Left(why) = why { Some((wipe, why.as_str())) } else { None }).collect();
    for (of, gone) in [(there, false), (left, true)] {
        let Some((first, _)) = of.first() else { continue };
        let slugs: Vec<&str> = of.iter().map(|(wipe, _)| wipe.target.profile.as_str()).collect();
        // One reason for all of them, as a machine away gives, is said once.
        let mut whys: Vec<(&str, Vec<&str>)> = Vec::new();
        for (wipe, why) in &of {
            match whys.iter_mut().find(|(said, _)| said == why) {
                Some((_, slugs)) => slugs.push(&wipe.target.profile),
                None => whys.push((why, vec![&wipe.target.profile])),
            }
        }
        let why = match whys.as_slice() {
            [(why, _)] => (*why).to_owned(),
            whys => whys.iter().map(|(why, slugs)| format!("{}: {why}", slugs.join(", "))).collect::<Vec<_>>().join("; "),
        };
        alert_not_wiped(record, &first.said, &slugs, &why, gone).await;
    }
}

/// The one alert of [`tell_not_wiped`]. `gone`: nothing is under those names
/// any more, and some of it is on the machine all the same.
async fn alert_not_wiped(record: &crate::record::Record, said: &LeftAlert, slugs: &[&str], why: &str, gone: bool) {
    let (LeftAlert { name, machine, alert_id }, profiles) = (said, slugs.join(", "));
    let one = slugs.len() == 1;
    let text = if gone {
        let what = if one { "the profile" } else { "the profiles" };
        format!("Pill removed {what} {name} \u{b7} {profiles} from {machine}, but some of what was kept there is still on it.\nWhat: {why}\nPill never uses it again. Tell the owner.")
    } else {
        let (what, whose, again) = if one { ("the sign-in", "Its", "a profile with the same name") } else { ("the sign-ins", "Their", "a profile with one of those names") };
        format!("Pill couldn't remove {what} kept for {name} \u{b7} {profiles} from {machine}.\nWhy: {why}\n{whose} files may still be on that machine. Pill tries again only when {again} is used there. Tell the owner.")
    };
    let alert = Command::AssistantA2aSend(pill_proto::assistant::A2aSend { id: None, to: Some(pill_proto::assistant::A2aParty::Owner), on_behalf: None, kind: pill_proto::assistant::A2aKind::Alert, text, urgent: false, spend: None });
    if let Err(err) = record.hub(alert_id.clone(), alert).await {
        eprintln!("pill-hub: that {name} ({profiles}) was not wiped whole from its machine was not told to the owner's assistant: {err}");
    }
}

/// What a removed profile left on its machine, said as another's first use of
/// its slug had it wiped ([`crate::files::Files::ensure_profile_clean`]), or as
/// its own wipe could not be kept as done ([`wipe_one`]): neither waits for
/// this, told in a task of its own, under a command of its own: that the wipe
/// was not done may have been told under `alert`'s. `alert`: none where the
/// owner's assistant may not be told, or a hub started since no longer knows.
pub(crate) fn tell_left(way: Option<&WayIn>, (node, integration, slug): &crate::files::ProfileOnNode, alert: Option<LeftAlert>, left: &str) {
    let left = told_why(left);
    eprintln!("pill-hub: profile {integration}/{slug} was wiped from its machine, but for some of it: {left}");
    let (Some(way), Some(alert)) = (way, alert) else { return };
    let alert = LeftAlert { alert_id: way.command_id("integration-wipe-left", &format!("{node}:{integration}:{slug}")), ..alert };
    let (record, slug) = (way.record.clone(), slug.clone());
    tokio::spawn(async move { alert_not_wiped(&record, &alert, &[&slug], &left, true).await });
}

/// A profile's provider and non-secret values, as they would be kept by an
/// `integration.profile_add` or `integration.profile_update`, checked
/// against its integration's manifest when the hub knows it (its way in
/// one of the manifest's, every value a field it declares, one line, a
/// select's option, a port, a public `https://` address, its pattern, each
/// required one given); for one the hub does not know (a custom
/// integration), every value one line of plain text alone. A profile that
/// names no way in and gives no value (one kept from before them) is left
/// as it is.
pub fn check_profile_values(catalog: &Catalog, integration: &str, provider: Option<&str>, fields: &BTreeMap<String, String>) -> Result<(), String> {
    pill_proto::profile_field_check(fields)?;
    let Some(entry) = catalog.get(integration) else { return Ok(()) };
    check_profile_values_of(entry, provider, fields)
}

/// Whether a new profile of `integration`, signing in with `provider`,
/// starts [`pill_proto::ProfileAuthState::Unchecked`]: its way in signs in
/// to anything (any flow but `none`; with no way named where there are
/// several, any of them does). An integration the catalog does not know
/// starts as the record says (`ok`).
///
/// A hosted (`remote_mcp`) server called with nothing to sign in to
/// (CoinGecko, Kiwi) starts unchecked too: never "Connected" before its
/// handshake (`initialize`, then `tools/list`) answers, which the member's
/// own `integration.profile_test` runs on the hub.
pub fn starts_unchecked(catalog: &Catalog, integration: &str, provider: Option<&str>) -> bool {
    let Some(entry) = catalog.get(integration) else { return false };
    if entry.manifest.runtime.mode == RuntimeMode::RemoteMcp {
        return true;
    }
    match entry.manifest.way(provider) {
        Ok(way) => way.flow != pill_plugin::integration::AuthFlow::None,
        Err(_) => entry.manifest.auth.ways().iter().any(|way| way.flow != pill_plugin::integration::AuthFlow::None),
    }
}

/// Whether a profile of `integration` that moved is made not checked yet
/// (`reset_unchecked`): its way in, as it is once moved, starts unchecked
/// ([`starts_unchecked`]), and what moved is where its sign-in is: its way
/// in (`way_moves`), or its machine, save for a hosted (`remote_mcp`)
/// server's, which the hub calls whichever machine is named. An
/// integration the catalog does not know is as it was.
pub fn moved_unchecked(catalog: &Catalog, integration: &str, provider: Option<&str>, way_moves: bool) -> bool {
    let Some(entry) = catalog.get(integration) else { return false };
    starts_unchecked(catalog, integration, provider) && (way_moves || entry.manifest.runtime.mode != RuntimeMode::RemoteMcp)
}

/// [`check_profile_values`] against `entry`'s manifest.
pub fn check_profile_values_of(entry: &Entry, provider: Option<&str>, fields: &BTreeMap<String, String>) -> Result<(), String> {
    pill_proto::profile_field_check(fields)?;
    // The member's own hosted server: its address is given here, or the
    // profile has nothing to call.
    if provider.is_none() && fields.is_empty() && !entry.manifest.custom_host() {
        return Ok(());
    }
    if entry.manifest.auth.ways().is_empty() {
        return Err(format!("{} takes no way in or values", entry.name()));
    }
    entry.manifest.check_profile_fields(provider, fields).map_err(|why| format!("{}'s profile: {why}", entry.name()))?;
    // A hosted server's address, filled in as the hub will call it, is
    // refused now rather than on a thread's first call: a private,
    // loopback, link-local, metadata or single-label host, or a path that
    // is not plain ([`pill_plugin::integration::check_custom_remote_mcp_url`]).
    if entry.manifest.runtime.mode == RuntimeMode::RemoteMcp {
        entry.manifest.remote_mcp_endpoints(provider, fields).map_err(|why| format!("{}'s profile: {why}", entry.name()))?;
    }
    Ok(())
}

// ------------------------------------------- routines' triggers and polls

/// What a routine is told when its place is not given the integration's
/// profile it names: the same words whether the profile is not there, is
/// another integration's, or is not given.
pub const ROUTINE_NOT_GIVEN: &str = "this routine's place is not given that integration's profile: the owner gives it in Settings, Integrations";

/// The place a routine's work is in, as an integration's access names it:
/// its project, or Personal & Home.
pub fn routine_place(scope: &pill_proto::Scope) -> pill_proto::IntegrationPlace {
    match scope {
        pill_proto::Scope::Project { project } => pill_proto::IntegrationPlace::Project { project: project.clone() },
        pill_proto::Scope::Workspace => pill_proto::IntegrationPlace::Home,
    }
}

/// A routine's use of one integration's profile, as the record gives it
/// to the routine's place now.
#[derive(Clone, Debug)]
pub struct RoutineUse {
    /// None for an integration with no profiles.
    pub profile: Option<IntegrationProfileRow>,
    pub access: EffectiveIntegrationAccess,
    /// Whether the owner opted the connection in for other machines.
    pub owner_proxy: Option<bool>,
}

/// What a routine's place (`scope`) may do with an integration's profile,
/// named by its id or slug (`default` for one with no profiles), read
/// from a store: none when it is not given, not there, or another
/// integration's. As a place's own question: no thread, no Allow once.
/// `at`: the runtime the use is made from (a gate's node), held to the
/// place's runtime scope as a thread there would be
/// (`IntegrationWork::place_at`); none for a trigger, which runs on its
/// host's own manifest words. Read from this integration's rows alone.
pub fn routine_use(store: &SqliteStore, scope: &pill_proto::Scope, integration: &str, profile_named: &str, at: Option<&EffectiveRuntime>, now: pill_proto::Millis) -> Result<Option<RoutineUse>, pill_record::StoreError> {
    let profiles = store.integration_profiles_of(integration)?;
    let profile = profiles.iter().find(|p| p.id.as_str() == profile_named || p.slug == profile_named).cloned();
    if profile.is_none() && !(profiles.is_empty() && profile_named == DEFAULT_PROFILE) {
        return Ok(None);
    }
    let place = routine_place(scope);
    let Some(access) = pill_record::resolve_integration_access_for_place(store, &place, integration, profile.as_ref().map(|p| &p.id), now)? else {
        return Ok(None);
    };
    // The place's policy is the only grant a routine has (no Allow once):
    // where its use is made from is held to that policy's runtime scope,
    // as `IntegrationWork::place_at` holds it.
    if let Some(at) = at {
        let scope = store.integration_policies_of(integration)?.into_iter().find(|p| p.place == place).map(|p| p.runtime);
        let holds = scope.is_none_or(|runtime| pill_proto::AccessPolicy { audience: pill_proto::AudienceScope::All, runtime }.runtime_allows(Some(at)));
        if !holds {
            return Ok(None);
        }
    }
    let owner_proxy = store.integration_connection_of(integration)?.and_then(|c| c.proxy_allowed);
    Ok(Some(RoutineUse { profile, access, owner_proxy }))
}

/// The run an integration's trigger makes for a routine, held to every
/// check an agent's call is (the manifest's blocked subcommands and flags,
/// the place's level, the profile's bound arguments), on the node that
/// keeps the profile: or why it may not run. Never on a remote MCP server,
/// never a webhook, never a filter script where the manifest says
/// `filter_script_supported: false` (`filtered`: the routine has a gate).
/// Held in the host's own sandbox, as a call from elsewhere is, unless its
/// manifest says it needs what is the host's own ([`trigger_confined`]:
/// iMessage's `~/Library/Messages`, Apple Calendar's access): such a
/// trigger runs on its host as a thread there would, its own manifest's
/// words alone, every other check (blocked subcommands and flags, the
/// cursor's, secrets in its environment alone, scrubbing) kept.
pub fn plan_trigger(entry: &Entry, trigger: &pill_proto::IntegrationTriggerWatch, used: &RoutineUse, filtered: bool, cursor_epoch: &str) -> Result<(NodeId, pill_proto::wire::IntegrationTriggerRun), String> {
    if let Some(why) = trigger.lost_scope() {
        return Err(why);
    }
    let spec = entry.manifest.routine_trigger(&trigger.trigger_id, trigger.poll_interval_secs, filtered)?;
    // As the routine narrows it, its parameters filled: every check below
    // reads the words that run.
    let args = entry.manifest.trigger_args(spec, &trigger.params, trigger.match_filter.as_ref())?;
    plan_trigger_run(entry, spec, args, trigger, used, cursor_epoch)
}

/// The machine a hosted (`remote_mcp`) server's triggers run at: this hub,
/// which holds that sign-in and calls the server itself. An id no machine is
/// ever paired under, so nothing kept for one is ever read as a node's.
pub const HUB_TRIGGER_HOST: &str = "nod_00000000000000000000000HVB";

/// [`HUB_TRIGGER_HOST`], as a node's id.
pub fn hub_trigger_host() -> NodeId {
    NodeId::parse(HUB_TRIGGER_HOST).expect("26 Crockford characters, the first a zero, are a ULID")
}

/// Whether what runs at `host` runs in this hub ([`HUB_TRIGGER_HOST`]).
pub fn runs_in_hub(host: &NodeId) -> bool {
    host.as_str() == HUB_TRIGGER_HOST
}

/// Why a trigger that calls an MCP server's tool does not run on a hub that
/// does not offer them.
pub const MCP_TRIGGERS_NOT_OFFERED: &str = "`integration_mcp_triggers` is not enabled on this hub: it runs no trigger that polls an MCP server's tool";

/// Whether `trigger` is one of `entry`'s that polls an MCP server's tool.
pub fn polls_a_tool(entry: &Entry, trigger: &str) -> bool {
    entry.manifest.triggers.iter().any(|t| t.id == trigger && t.kind == pill_plugin::integration::TriggerKind::McpPoll)
}

/// How a trigger's call of a hosted server goes for a profile: its server,
/// its sign-in and its level, with the manifest's tool lists at that level
/// (`runtime.tier_tools`).
pub(crate) fn polled_server(entry: &Entry, profile: Option<&IntegrationProfileRow>, call: &pill_proto::integrations_exec::McpPollRun) -> Result<crate::mcp_proxy::RemotePlan, String> {
    let provider = profile.and_then(|p| p.provider.as_deref());
    let endpoints = entry.remote_mcp_endpoints(provider, &entry.kept_fields(profile))?;
    let server = call.server_id.as_deref().unwrap_or("default");
    let endpoint = crate::view_contracts::adapter::remote_endpoint(&endpoints, server).cloned().ok_or_else(|| format!("{} has no server `{server}`", entry.name()))?;
    let auth = remote_mcp_auth(entry, provider)?;
    let token_key = crate::remote_mcp::token_key(&entry.id, profile.map(|p| p.id.as_str()));
    let (read_only_tools, tier_tools) = crate::mcp_proxy::tier_lists(entry, call.tier);
    Ok(crate::mcp_proxy::RemotePlan { integration: entry.id.clone(), server_name: endpoint.name, url: endpoint.url, headers: endpoint.headers, token_key, tier: call.tier, auth, tool_most: usize::MAX, read_only_tools, tier_tools })
}

/// The run an `mcp_poll` trigger the manifest let through (`spec`) makes: one
/// read-only tool of the integration's server, at the level its place is
/// given, never more than its profile's own. A `stdio_mcp` server's runs on
/// the machine that keeps the profile, as a session of it is hosted there for
/// a thread at that level ([`plan_mcp_run_for_tier`]: the same program,
/// profile and sandbox, no word of anyone's); a hosted one's in this hub ([`HUB_TRIGGER_HOST`]).
fn plan_tool_run(entry: &Entry, spec: &pill_plugin::integration::TriggerSpec, trigger: &pill_proto::IntegrationTriggerWatch, used: &RoutineUse, cursor_epoch: &str) -> Result<(NodeId, pill_proto::wire::IntegrationTriggerRun), String> {
    let own = used.profile.as_ref().map_or(CapabilityTier::Admin, |p| p.capability_tier);
    let tier = effective_tier(entry, used.access.capability_tier.min(own)).ok_or_else(|| format!("{} offers no level as low as this place's", entry.name()))?;
    let mut call = entry.manifest.trigger_tool(spec, &trigger.params, trigger.match_filter.as_ref(), tier)?.ok_or_else(|| format!("`{}` calls no tool", spec.id))?;
    let (host, run) = match entry.manifest.runtime.mode {
        RuntimeMode::RemoteMcp => {
            polled_server(entry, used.profile.as_ref(), &call)?;
            call.profile = used.profile.as_ref().map(|p| p.id.clone());
            let profile = used.profile.as_ref().map_or_else(|| DEFAULT_PROFILE.to_owned(), |p| p.slug.clone());
            (hub_trigger_host(), IntegrationRunSpec { integration_id: entry.id.clone(), profile, ..IntegrationRunSpec::default() })
        }
        _ => {
            let host = used.access.node_id.clone().ok_or_else(|| format!("no machine keeps {}: the owner picks one in Settings, Integrations", entry.name()))?;
            // The server its level runs, where a level has one of its own: as
            // its machine is told to host it, word for word.
            (host, plan_mcp_run_for_tier(entry, used.profile.as_ref(), Some(tier))?)
        }
    };
    Ok((
        host,
        pill_proto::wire::IntegrationTriggerRun {
            run,
            integration_id: trigger.integration_id.clone(),
            profile_id: trigger.profile_id.clone(),
            trigger_id: trigger.trigger_id.clone(),
            kind: pill_proto::TriggerRunKind::McpPoll,
            poll_interval_secs: trigger.poll_every(spec.poll_interval_secs),
            cursor_field: spec.cursor_field.clone(),
            dedupe_key: spec.dedupe_key.clone(),
            cursor_epoch: cursor_epoch.to_owned(),
            items_path: spec.items_path.clone(),
            order: spec.order,
            empty_exit: None,
            params: trigger.params.clone(),
            // Whether or not one is set: its arguments name them all, and
            // those not set are left out where they are filled.
            param_specs: wire_params(spec),
            diff_fields: spec.diff_fields.clone(),
            match_filter: trigger.match_filter.clone(),
            shared: false,
            require_jid_resolve: false,
            keep_fields: Vec::new(),
            adopt: Vec::new(),
            mcp: Some(call),
            how: spec.how(entry.manifest.retention.as_ref()),
        },
    ))
}

/// A trigger's parameters as its machine is told them: what each is held to,
/// without its description.
fn wire_params(spec: &pill_plugin::integration::TriggerSpec) -> std::collections::BTreeMap<String, pill_proto::integrations_exec::TriggerParamSpec> {
    spec.params.iter().map(|(name, spec)| (name.clone(), pill_proto::integrations_exec::TriggerParamSpec { description: String::new(), ..spec.clone() })).collect()
}

/// [`plan_trigger`] for a thread's live subscription
/// (`integration_subscribe`): one that is `subscription_only` too, since a
/// subscription ends by itself, and one whose words its manifest names among
/// its read-only commands at a read-only grant, as the thread's own call of
/// them (`integration_exec`) would run. Every other check is the same. Never
/// a routine's or a View's. `os_of`: the system of the machine it runs on, in
/// that machine's words.
pub fn plan_subscription_trigger<'a>(entry: &Entry, trigger: &pill_proto::IntegrationTriggerWatch, used: &RoutineUse, cursor_epoch: &str, os_of: impl FnOnce(&NodeId) -> Option<&'a str>) -> Result<(NodeId, pill_proto::wire::IntegrationTriggerRun), String> {
    let (spec, args) = entry.manifest.plan_subscription_trigger(&trigger.trigger_id, &trigger.params, trigger.match_filter.as_ref())?;
    let (host, run) = plan_trigger_run(entry, spec, args.clone(), trigger, used, cursor_epoch)?;
    // A tool's arguments are no words of a program's: each parameter's value
    // was held to name no such path as it was checked.
    if run.mcp.is_some() {
        return Ok((host, run));
    }
    // No one approved its parameters, as the owner does a routine's: they
    // name no path outside the run's own folder, as a call's words from
    // elsewhere may not, whether or not the run itself is held in one.
    // Nor its standard input: it is given none.
    proxied_path_check_for_os(&IntegrationRunSpec { argv: args, proxied: true, disallow_stdin: true, ..run.run.clone() }, os_of(&host))?;
    Ok((host, run))
}

/// Whether a trigger's command (`args`) runs at the level its place is
/// `granted`, on a profile of its own level, or why not.
///
/// The manifest's own words, but for a parameter's value (which its manifest
/// holds to a flag's value or a pattern, so it names no subcommand), never a
/// caller's (as its probe and sign-in check are): held to the levels it offers
/// and the read-only rule, but not to a level's list (`tier_subcommands`),
/// which names what a caller may run. GitLab's read-only list leaves out
/// `api`, which its pinned read-only polls run (`#20329` Review 1 P2-1). One
/// such a list does name runs at that level, as a call of the same words would.
fn trigger_level_allows(entry: &Entry, profile: Option<&IntegrationProfileRow>, granted: CapabilityTier, args: &[String]) -> Result<(), String> {
    let own = profile.map_or(CapabilityTier::Admin, |p| p.capability_tier);
    let allows = |rules: &IntegrationTierRules| tier_allows_offered(rules, &entry.offered_tiers(), granted, own, args);
    allows(&IntegrationTierRules::default()).or_else(|_| allows(&entry.tier_rules()))
}

/// Whether a thread given `granted` on a profile may subscribe to a trigger,
/// as far as its level goes: a command's as [`plan_trigger_run`] holds it, its
/// parameters not yet set; an MCP server's tool, which only reads, at any.
fn subscribable_at(entry: &Entry, spec: &pill_plugin::integration::TriggerSpec, profile: Option<&IntegrationProfileRow>, granted: CapabilityTier) -> bool {
    spec.kind == pill_plugin::integration::TriggerKind::McpPoll || trigger_level_allows(entry, profile, granted, &spec.command_args).is_ok()
}

/// The run a trigger the manifest let through (`spec`, its words `args`)
/// makes, held to every check a call's words are.
fn plan_trigger_run(entry: &Entry, spec: &pill_plugin::integration::TriggerSpec, args: Vec<String>, trigger: &pill_proto::IntegrationTriggerWatch, used: &RoutineUse, cursor_epoch: &str) -> Result<(NodeId, pill_proto::wire::IntegrationTriggerRun), String> {
    if spec.kind == pill_plugin::integration::TriggerKind::McpPoll {
        return plan_tool_run(entry, spec, trigger, used, cursor_epoch);
    }
    let slug = used.profile.as_ref().map_or_else(|| DEFAULT_PROFILE.to_owned(), |p| p.slug.clone());
    // At the level its place is given: a level's own blocked flags hold.
    let tier = effective_tier(entry, used.access.capability_tier).unwrap_or(used.access.capability_tier);
    let mut run = plan_profile(entry, used.profile.as_ref(), plan_run_for_tier(entry, &slug, tier, &args)?)?;
    trigger_level_allows(entry, used.profile.as_ref(), used.access.capability_tier, &args)?;
    bound_args(&run, &args)?;
    run.proxied = trigger_confined(entry);
    // One that sets a parameter goes as its manifest wrote it, for the node
    // to check and fill again; one that sets none goes with those words
    // already left out, as a trigger always has. A value within a query or a
    // JSON argument is always the node's to fill: the cursor put in here as
    // its placeholder would be filled there as plain text.
    let mut param_specs = std::collections::BTreeMap::new();
    if !trigger.params.is_empty() || spec.fills_structured() {
        run.argv = spec.command_args.clone();
        param_specs = wire_params(spec);
    }
    let host = used.access.node_id.clone().ok_or_else(|| format!("no machine keeps {}: the owner picks one in Settings, Integrations", entry.name()))?;
    let kind = match spec.kind {
        pill_plugin::integration::TriggerKind::Stream => pill_proto::TriggerRunKind::Stream,
        pill_plugin::integration::TriggerKind::Poll => pill_proto::TriggerRunKind::Poll,
        pill_plugin::integration::TriggerKind::McpPoll => pill_proto::TriggerRunKind::McpPoll,
    };
    Ok((
        host,
        pill_proto::wire::IntegrationTriggerRun {
            run,
            integration_id: trigger.integration_id.clone(),
            profile_id: trigger.profile_id.clone(),
            trigger_id: trigger.trigger_id.clone(),
            kind,
            poll_interval_secs: trigger.poll_every(spec.poll_interval_secs),
            cursor_field: spec.cursor_field.clone(),
            dedupe_key: spec.dedupe_key.clone(),
            cursor_epoch: cursor_epoch.to_owned(),
            // How a poll's page is read: the manifest's words, as they are
            // (a stream takes neither; the manifest's check holds it so).
            items_path: spec.items_path.clone(),
            order: spec.order,
            empty_exit: spec.empty_exit.clone(),
            params: trigger.params.clone(),
            param_specs,
            diff_fields: spec.diff_fields.clone(),
            match_filter: trigger.match_filter.clone(),
            // One alone, until the hub finds others listen to the same
            // (`crate::routines`).
            shared: false,
            require_jid_resolve: false,
            keep_fields: Vec::new(),
            adopt: Vec::new(),
            mcp: None,
            how: spec.how(entry.manifest.retention.as_ref()),
        },
    ))
}

/// Whether an integration's triggers run in their host's own sandbox: a
/// program's by the one rule an MCP server's sessions are held to
/// ([`mcp_confined`]), so yes, unless its manifest says it needs what is the
/// host's own and the sandbox denies: a machine's or a Mac's own
/// (`runtime.execution_locality`), files of the host's
/// (`permissions.files`) or an OS permission
/// (`permissions.os_permissions`). A hosted one's, which no machine runs,
/// in none.
pub fn trigger_confined(entry: &Entry) -> bool {
    match entry.manifest.runtime.mode {
        RuntimeMode::Cli | RuntimeMode::StdioMcp => mcp_confined(entry),
        RuntimeMode::RemoteMcp => false,
    }
}

/// The level a gate's integration call runs at: as it says, else the
/// least that lets it run (read-only where its manifest names read-only
/// commands that hold it, and passes no flag blocked at read-only alone,
/// by its exact name or, where the manifest normalizes them, by another
/// spelling or, where it reads older `argparse` clusters, after `=`, as
/// [`plan_program`] reads it), held by the caller to its
/// place's grant.
pub fn routine_poll_tier(entry: &Entry, own: CapabilityTier, granted: CapabilityTier, said: Option<CapabilityTier>, args: &[String]) -> CapabilityTier {
    if let Some(tier) = said {
        return tier;
    }
    let (rules, offered) = (entry.tier_rules(), entry.offered_tiers());
    let (fixed, after) = pinned_split(entry.manifest.runtime.command().trim(), &[], &entry.manifest.runtime.args);
    [CapabilityTier::ReadOnly, CapabilityTier::Standard, CapabilityTier::Admin]
        .into_iter()
        .filter(|tier| *tier <= granted)
        .find(|tier| tier_allows_offered(&rules, &offered, *tier, own, args).is_ok() && flags_pass_at(entry, *tier, &fixed, after, args))
        .unwrap_or(granted)
}

/// The run a gate's integration call makes (`integration_poll`), and the
/// node that keeps its profile: held to every check an agent's call is,
/// at the level it asks (never above its place's), and run from the
/// gate's node only where the integration may be reached from another
/// machine (`proxy_allowed`), contained there as any such call is.
pub fn plan_routine_poll(entry: &Entry, poll: &pill_proto::IntegrationPollSpec, used: &RoutineUse, gate_node: &NodeId) -> Result<(NodeId, IntegrationRunSpec), String> {
    let slug = used.profile.as_ref().map_or_else(|| DEFAULT_PROFILE.to_owned(), |p| p.slug.clone());
    let offered = entry.offered_tiers();
    let own_tier = used.profile.as_ref().map_or(CapabilityTier::Admin, |p| p.capability_tier);
    let proxy_allowed = used.owner_proxy.unwrap_or_else(|| entry.proxy_allowed());
    let host = hosting_node(entry, proxy_allowed, &used.access, Some(&EffectiveRuntime::Node { node: gate_node.clone() }))?;
    // A gate on another machine than the host calls from elsewhere: held
    // down as an agent's call from there is (`runtime.proxy_max_tier`).
    let proxied = &host != gate_node;
    let granted = proxy_granted(entry, used.access.capability_tier, proxied);
    let wanted = routine_poll_tier(entry, own_tier, granted, poll.tier, &poll.args);
    // At the level it asks: a level's own blocked flags hold.
    let tier = effective_tier(entry, wanted).unwrap_or(wanted);
    let mut run = plan_profile(entry, used.profile.as_ref(), plan_run_held(entry, &slug, used.access.capability_tier, granted, tier, &poll.args)?)?;
    if wanted > granted {
        let place = if granted < used.access.capability_tier { "a gate on another machine than the one that keeps it may run" } else { "this routine's place is given" };
        return Err(format!("it asks the {} level, and {place} {}", wanted.as_str().replace('_', "-"), granted.as_str().replace('_', "-")));
    }
    tier_allows_offered(&entry.tier_rules(), &offered, wanted, own_tier, &poll.args).map_err(|why| proxy_clamp_said(entry, used.access.capability_tier, granted, why))?;
    bound_args(&run, &poll.args)?;
    run.proxied = proxied;
    // It is given no standard input, so none of its words may name it, here
    // or on the node.
    run.disallow_stdin = true;
    // A gate on another machine is a caller elsewhere: held to its own
    // folder before the hub sends the call, as an agent's is.
    proxied_path_check(&run)?;
    Ok((host, run))
}

/// A routine's integration trigger and gate call, held to the catalog's
/// manifests before the record reads them: the integration is known, its
/// trigger is one of its own, a filter script only where it takes one, and
/// what each runs
/// passes the manifest's blocked subcommands and flags. Who may use the
/// profile is the record's to say ([`ROUTINE_NOT_GIVEN`]), with nothing of
/// the catalog said first.
pub fn check_routine_in(catalog: &Catalog, when: &pill_proto::RoutineWhen, gate: Option<&pill_proto::RoutineGate>) -> Result<(), String> {
    if let Some(trigger) = when.integration_trigger() {
        trigger.validate()?;
        let entry = catalog.get(&trigger.integration_id).ok_or_else(|| format!("no integration `{}` in the catalog", trigger.integration_id))?;
        let spec = entry.manifest.routine_trigger(&trigger.trigger_id, trigger.poll_interval_secs, gate.is_some())?;
        let args = entry.manifest.trigger_args(spec, &trigger.params, trigger.match_filter.as_ref())?;
        // One that calls an MCP server's tool runs no words.
        if entry.manifest.trigger_tool(spec, &trigger.params, trigger.match_filter.as_ref(), CapabilityTier::ReadOnly)?.is_some() {
            return check_gate_poll_in(catalog, gate);
        }
        // Its place's level is the record's to say: held here to what holds
        // at every level, and to its level's own flags once it is planned.
        plan_run_for_tier(entry, DEFAULT_PROFILE, CapabilityTier::Admin, &args)?;
    }
    check_gate_poll_in(catalog, gate)
}

fn check_gate_poll_in(catalog: &Catalog, gate: Option<&pill_proto::RoutineGate>) -> Result<(), String> {
    if let Some(poll) = gate.and_then(|gate| gate.integration_poll.as_ref()) {
        poll.validate()?;
        let entry = catalog.get(&poll.integration_id).ok_or_else(|| format!("no integration `{}` in the catalog", poll.integration_id))?;
        plan_run_for_tier(entry, DEFAULT_PROFILE, poll.tier.unwrap_or(CapabilityTier::Admin), &poll.args)?;
        if let Some(tier) = poll.tier {
            tier_ok_in(catalog, &poll.integration_id, tier).map_err(|refused| refused.to_string())?;
        }
    }
    Ok(())
}

/// A routine's making, proposal or change, held to the catalog
/// ([`check_routine_in`]) as it would be after the change, whoever sends
/// it.
pub async fn check_routine_command(way: &WayIn, command: &Command) -> Result<(), Rejected> {
    // Each routine a bundle proposes is held to the catalog as
    // `routine.propose` is: a bundle never carries one past it.
    if let Command::SettingsPropose(bundle) = command {
        for each in &bundle.changes {
            if let pill_proto::command::ProposedChange::RoutinePropose(create) = &each.change {
                if create.when.integration_trigger().is_some() || create.gate.as_ref().is_some_and(|gate| gate.integration_poll.is_some()) {
                    tool_trigger_offered(way, catalog(), &create.when)?;
                    check_routine_in(catalog(), &create.when, create.gate.as_ref()).map_err(Rejected::invalid)?;
                }
            }
        }
        return Ok(());
    }
    let (when, gate) = match command {
        Command::RoutineCreate(create) | Command::RoutinePropose(create) => (create.when.clone(), create.gate.clone()),
        Command::RoutineUpdate(update) if update.when.is_some() || update.gate.is_some() => {
            let id = update.routine.clone();
            let row = way.record.read_fast(move |store| store.find::<pill_proto::Routine>(id.as_str())).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
            // One not there is the record's to refuse.
            let Some(row) = row else { return Ok(()) };
            (update.when.clone().unwrap_or(row.when), update.gate.clone().unwrap_or(row.gate))
        }
        _ => return Ok(()),
    };
    if when.integration_trigger().is_none() && gate.as_ref().is_none_or(|gate| gate.integration_poll.is_none()) {
        return Ok(());
    }
    // The built-ins and the owner's approved plugins: a routine is never set
    // off one in test.
    let known = way.custom_plugins.for_agents();
    tool_trigger_offered(way, &known, &when)?;
    check_routine_in(&known, &when, gate.as_ref()).map_err(Rejected::invalid)
}

/// Refuses a routine set off by a trigger that calls an MCP server's tool,
/// where this hub runs none ([`MCP_TRIGGERS_NOT_OFFERED`]).
fn tool_trigger_offered(way: &WayIn, catalog: &Catalog, when: &pill_proto::RoutineWhen) -> Result<(), Rejected> {
    let asked = when.integration_trigger().is_some_and(|trigger| catalog.get(&trigger.integration_id).is_some_and(|entry| polls_a_tool(entry, &trigger.trigger_id)));
    if asked && !way.offers_feature(pill_proto::wire::INTEGRATION_MCP_TRIGGERS_FEATURE) {
        return Err(Rejected::invalid(MCP_TRIGGERS_NOT_OFFERED));
    }
    Ok(())
}

// --------------------------------- Wave 1 parity: the owner's setup, by agents

/// Why a thread is refused the owner's integration setup: the same words
/// whatever the reason.
pub const SETUP_REFUSED: &str = "an integration's setup is done only by a thread that writes, outside any sealed compartment and never a contact's conversation: ask the owner";

/// Why a thread in an Isolated VM is refused the owner's integration setup:
/// each step acts on a machine outside its VM, or on what the hub keeps for
/// one. The same words whatever it names.
pub const SETUP_VM_REFUSED: &str = "an integration's setup is refused to a thread in an isolated VM: it acts on a machine outside it. Tell the owner, who does it from Settings";

/// Why a thread kept as strictly as one in an Isolated VM, though not in one
/// by its own row (`pill_record::Kept::Vm`: on an Agent-Managed server, or
/// helping a thread that is kept so or is not there), is refused the owner's
/// integration setup as one in an Isolated VM is.
pub const SETUP_CONTAINED_REFUSED: &str = "an integration's setup is refused to a thread kept as one in an isolated VM is (it, or a thread it helps, runs on an Agent-Managed server or in an isolated VM, or the thread it helps is not there): it acts on a machine outside it. Tell the owner, who does it from Settings";

/// The owner a thread runs the owner's integration setup for, as an actor
/// ([`setup_command`] and the rest hold each step to him): only for a
/// thread that writes, outside any sealed compartment and never a
/// contact's conversation (`tools::kept_from_skills`, fails closed), and
/// never in an Isolated VM (`file_write::runs_in_vm`, [`SETUP_VM_REFUSED`])
/// or kept as strictly, itself or through the thread it helps
/// (`SqliteStore::thread_kept_with_helped`, [`SETUP_CONTAINED_REFUSED`]: an
/// Agent-Managed server; fails closed). One in a cloud sandbox may: it is
/// held off a View's action (`sidebar_page_actions::contained`), not off
/// setup, where an install, a secret or a plugin is still asked of the owner
/// (`pill_proto::INTEGRATION_SETUP_ASKED`). Nor on a turn that goes back to
/// the hub's local key ([`Thread::local_key`], [`pill_record::LOCAL_KEY_REFUSED`]: that key sets
/// none up itself, `socket::HELD_BY_NAME`), in a workspace with an owner (the
/// one with the lowest id).
pub async fn setup_thread_owner(way: &WayIn, thread: &ThreadId) -> Result<Actor, String> {
    let id = thread.clone();
    way.record
        .read(move |store| {
            let Some(row) = store.find::<Thread>(id.as_str())? else { return Ok(Err(SETUP_REFUSED.to_owned())) };
            if row.local_key {
                return Ok(Err(pill_record::LOCAL_KEY_REFUSED.to_owned()));
            }
            if crate::file_write::runs_in_vm(store, &row)? {
                return Ok(Err(SETUP_VM_REFUSED.to_owned()));
            }
            if store.thread_kept_with_helped(&row)? == Some(pill_record::Kept::Vm) {
                return Ok(Err(SETUP_CONTAINED_REFUSED.to_owned()));
            }
            if crate::tools::kept_from_skills(store, &row)? {
                return Ok(Err(SETUP_REFUSED.to_owned()));
            }
            let owner = store.all::<Member>()?.into_iter().filter(|m| m.role == MemberRole::Owner && !m.revoked).map(|m| m.id).min_by(|a, b| a.as_str().cmp(b.as_str()));
            Ok(owner.map(|member| Actor::Member { member }).ok_or_else(|| "this workspace has no owner to set an integration up for".to_owned()))
        })
        .await
        .map_err(|err| err.to_string())?
}

/// Settings' catalog for a thread (`integration_catalog` with `setup`, or
/// the `integration.catalog` read): what it holds for anyone but the owner
/// ([`client_catalog`]: the built-ins, the approved plugins with no file
/// path, each machine's capabilities), never a secret. Never a contact's
/// conversation.
///
/// A member's screen reads all of it at once; a thread is given what it asks
/// for, held to [`AGENT_READ_BYTE_CAP`] ([`fit_rows`]). With no `query`, the
/// index alone (`setup_omitted`), what is connected first. With one, the
/// integrations it matches: in full while they fit (one always whole, the one
/// it names first), the rest a line each marked `setup_omitted`. `total` is
/// all that matched and could be read, `truncated` said where some of those
/// are not listed at all, and `note` how to read on, and how many could not be
/// read ([`listed_rows_of`]). None matching is an empty answer, never an error.
pub async fn catalog_for_thread(way: &WayIn, thread: &ThreadId, args: &Value) -> Result<Value, String> {
    let id = thread.clone();
    let contact = way.record.read(move |store| Ok(store.find::<Thread>(id.as_str())?.is_none_or(|row| row.contact_conversation()))).await.map_err(|err| err.to_string())?;
    if contact {
        return Err("the integrations catalog is not read from a contact's conversation".into());
    }
    let actor = Actor::Thread { thread: thread.clone() };
    // What each machine can do, alone: small, and asked for by name.
    if args.get("only").and_then(Value::as_str) == Some(CATALOG_ONLY_CAPABILITIES) {
        return client_catalog(way, &actor, args).await;
    }
    let query = text_arg(args, "query").map(str::to_lowercase);
    let known = way.custom_plugins.for_agents();
    let asked = |entry: &Entry, own: bool| query.as_deref().is_none_or(|q| asked_for(&known, entry, q) || (own && plugin_says(entry, q)));
    let mut plugins: BTreeMap<String, Value> = way.custom_plugins.rows(false).into_iter().filter_map(|row| Some((row["id"].as_str()?.to_owned(), row))).filter(|(id, _)| catalog().get(id).is_none()).collect();
    let own: BTreeSet<String> = plugins.keys().cloned().collect();
    let mut found: Vec<Entry> = catalog().iter().filter(|e| !is_withheld_built_in(&e.id, |feature| way.offers_feature(feature))).filter(|e| asked(e, false)).cloned().collect();
    found.extend(plugins.keys().filter_map(|id| known.get(id)).filter(|e| asked(e, true)).cloned());
    let matched = found.len();
    let machines = machines_for(node_capabilities(way, &actor).await?, query.is_some().then_some(found.as_slice()));

    let mut listed = described_for(way, thread, found, false).await?;
    // One whose own rows do not read is left out of what is listed: said as
    // that, never as one there was no room for.
    let (total, omitted) = (listed.len(), matched.saturating_sub(listed.len()));
    listed.sort_by_key(|one| (!query.as_deref().is_some_and(|q| is_named(one, q)), catalog_rank(one), one["connected"] != true));
    let named = query.as_deref().is_some_and(|q| listed.first().is_some_and(|one| is_named(one, q)));
    // A thread draws nothing: it starts Telegram's sign-in with its own
    // tools (`integration_owner_step_start`), and learns its way's id here.
    let in_app_login = way.offers_feature(IN_APP_LOGIN);
    let rows: Vec<FitRow> = listed
        .iter()
        .filter_map(|one| {
            let id = one["id"].as_str()?;
            let mut brief = index_row(one, &["id", "name", "connected", ACCESS_UNREADABLE, "state"]);
            if query.is_none() {
                return Some(FitRow { brief, full: None });
            }
            brief["setup_omitted"] = json!(true);
            let mut full = match plugins.remove(id) {
                Some(row) => row,
                None => known.get(id).map(|entry| if in_app_login { catalog_entry(entry) } else { catalog_entry(&before_in_app_login(entry)) })?,
            };
            // Its setup manifest says nothing of the thread's use of it.
            if let Some(unread) = one.get(ACCESS_UNREADABLE) {
                full[ACCESS_UNREADABLE] = unread.clone();
            }
            Some(FitRow { brief, full: Some(full) })
        })
        .collect();
    Ok(fit_rows(rows, named, |shown| {
        let (plugins, entries): (Vec<&Value>, Vec<&Value>) = shown.iter().partition(|one| one["id"].as_str().is_some_and(|id| own.contains(id)));
        let mut said = json!({ "entries": entries, "plugins": plugins, "node_capabilities": machines.said, "total": total });
        let mut notes: Vec<String> = Vec::new();
        if shown.len() < total {
            said["truncated"] = json!(true);
            notes.push(format!("{} more not listed.", total - shown.len()));
        }
        if query.is_none() {
            said["setup_omitted"] = json!(true);
            notes.push("The index alone: pass `query` (an id or a few words) for an integration's full setup manifest.".into());
        } else if matched == 0 {
            notes.push("No integration matches: try fewer or other words, or leave `query` out for the index.".into());
        } else if shown.len() < total || shown.iter().any(|one| one["setup_omitted"] == true) {
            notes.push("One marked `setup_omitted` is its index line: pass its id as `query` for its setup, or narrower words.".into());
        }
        match omitted {
            0 => {}
            1 => notes.push("1 matching integration could not be read from the record and is left out: the hub's log says which, and why.".into()),
            _ => notes.push(format!("{omitted} matching integrations could not be read from the record and are left out: the hub's log says which, and why.")),
        }
        notes.extend(machines.note.clone());
        if !notes.is_empty() {
            said["note"] = json!(notes.join(" "));
        }
        said
    }))
}

/// Whether one of the owner's plugins says `query` (lowercase) anywhere in
/// its id, name, summary, description, tags or aliases: found by a part of a
/// word too, as its owner may call it.
fn plugin_says(entry: &Entry, query: &str) -> bool {
    let manifest = &entry.manifest;
    let raw = entry.raw.read();
    let lists = ["tags", "aliases"].iter().filter_map(|key| raw.get(*key).and_then(Value::as_array)).flatten().filter_map(Value::as_str);
    let texts = ["description", "about"].iter().filter_map(|key| raw.get(*key).and_then(Value::as_str));
    let mut said = [entry.id.as_str(), manifest.name.as_str(), entry.name(), entry.summary()].into_iter().chain(lists).chain(texts);
    said.any(|text| text.to_lowercase().contains(query))
}

/// What a thread's catalog answer says of the machines it is told of
/// ([`machines_for`]).
struct Machines {
    said: serde_json::Map<String, Value>,
    note: Option<String>,
}

/// The most of a thread's catalog answer its `node_capabilities` take, so
/// the integrations asked for are what fills it.
const MACHINES_BYTES_MOST: usize = 1_024;

/// `capabilities` ([`node_capabilities`]) as a thread's catalog answer says
/// them: only of machines whose system runs one of `found` (None: no query,
/// so every machine, each its system and whether it is connected alone),
/// within [`MACHINES_BYTES_MOST`]: in full, else shortened the same way, else
/// those connected first with how many were left out. `only:
/// "node_capabilities"` gives every one in full.
fn machines_for(capabilities: serde_json::Map<String, Value>, found: Option<&[Entry]>) -> Machines {
    let runs_one = |machine: &Value| {
        found.is_none_or(|found| found.iter().any(|entry| entry.manifest.runtime.mode != RuntimeMode::RemoteMcp && machine["os"].as_str().is_none_or(|os| os_refusal(entry, os).is_none())))
    };
    let kept: serde_json::Map<String, Value> = capabilities.into_iter().filter(|(_, machine)| runs_one(machine)).collect();
    let fits = |said: &serde_json::Map<String, Value>| json_bytes(&json!(said)) <= MACHINES_BYTES_MOST;
    if kept.is_empty() || (found.is_some() && fits(&kept)) {
        return Machines { said: kept, note: None };
    }
    let mut brief: Vec<(String, Value)> = kept.into_iter().map(|(id, machine)| (id, index_row(&machine, &["os", "online"]))).collect();
    brief.sort_by_key(|(_, machine)| machine["online"] != true);
    let total = brief.len();
    let mut said = serde_json::Map::new();
    for (id, machine) in brief {
        said.insert(id.clone(), machine);
        if !fits(&said) {
            said.remove(&id);
            break;
        }
    }
    let left = match total - said.len() {
        0 => String::new(),
        1 => "1 machine left out: ".to_owned(),
        left => format!("{left} machines left out: "),
    };
    Machines { said, note: Some(format!("{left}`only: \"node_capabilities\"` gives what each machine can do in full.")) }
}

/// The owner's read `integration.profile_secrets_status` for a thread:
/// which of a profile's secrets its machine keeps, never a value, run as
/// the owner for a thread [`setup_thread_owner`] lets through.
pub async fn secrets_status_for_thread(way: &WayIn, thread: &ThreadId, args: &Value) -> Result<Value, String> {
    let owner = setup_thread_owner(way, thread).await?;
    let target = target_for(way, thread, args, true).await.map_err(|why| why.to_string())?;
    node_for_thread(way, thread, &target.node).await.map_err(|why| why.to_string())?;
    client_secrets_status(way, &owner, args).await
}

/// A hosted server's API-key profile a thread's setup names
/// ([`crate::remote_mcp_key::key_target`]): its key is the hub's to keep and
/// test, so no machine is needed. One the thread does not see
/// ([`crate::reads::thread_sees_integration_profile`]) is told as one that is
/// not there, as [`target_for`] tells it. `None`: any other.
async fn hub_keyed_for(way: &WayIn, thread: &ThreadId, args: &Value) -> Result<Option<crate::remote_mcp_key::KeyTarget>, pill_proto::Rejected> {
    use pill_proto::Rejected;
    let Some(target) = crate::remote_mcp_key::key_target(way, args, Some(thread)).await? else { return Ok(None) };
    let (row, by) = (target.row.clone(), thread.clone());
    let sees = way.record.read(move |store| crate::reads::thread_sees_integration_profile(store, &by, &row)).await.map_err(|err| Rejected::Failed { error: err.to_string() })?;
    if !sees {
        return Err(Rejected::invalid(format!("{} has no profile {:?}", target.entry.name(), opt_text(args, "profile_id")?.unwrap_or_default())));
    }
    Ok(Some(target))
}

/// Why a thread is refused signing a profile out or ending an extension's
/// pairing: the owner's own, from Settings.
pub const DESTRUCTIVE_SETUP_REFUSED: &str = "signing a profile out, or revoking or cancelling an extension's pairing, is the owner's own to do from Settings: tell the owner (`ask_raise`) instead";

/// Whether `thread` may set an integration up on `node`: a machine paired
/// and not revoked, not a cloud sandbox, every place on it one the thread
/// is told of (`files::place_seen_in`: nothing kept for a sealed
/// compartment it is outside), and connected now. None for a thread in an
/// Isolated VM or kept as strictly ([`setup_thread_owner`]), or one the
/// record does not hold, whoever calls this. Any other reads alike.
async fn node_for_thread(way: &WayIn, thread: &ThreadId, node: &NodeId) -> Result<(), Rejected> {
    if !node_visible_to_thread(way, thread, node).await? {
        return Err(Rejected::invalid(format!("{node} is no machine this thread may set an integration up on")));
    }
    if !way.files().is_some_and(|files| files.node_online(node)) {
        return Err(Rejected::invalid(format!("{node} is away: retry once it is back")));
    }
    Ok(())
}

/// Whether `thread` may be told of a kept plugin that no longer passes its
/// checks: on a machine it may see ([`node_visible_to_thread`]), never one
/// whose machine no longer reads.
async fn broken_seen(way: &WayIn, thread: &ThreadId, id: &str) -> Result<bool, Rejected> {
    match way.custom_plugins.broken_node(id) {
        Some(node) => node_visible_to_thread(way, thread, &node).await,
        None => Ok(false),
    }
}

/// Whether `node` is a machine `thread` may set an integration up on, as
/// [`node_for_thread`] says, connected now or not. None is, on a turn that
/// goes back to the hub's local key: it may have come to since
/// [`setup_thread_owner`] was asked.
async fn node_visible_to_thread(way: &WayIn, thread: &ThreadId, node: &NodeId) -> Result<bool, Rejected> {
    let (id, of) = (node.clone(), thread.clone());
    way.record
        .read(move |store| {
            let Some(caller) = store.find::<Thread>(of.as_str())? else { return Ok(false) };
            if caller.local_key || crate::file_write::runs_in_vm(store, &caller)? || store.thread_kept_with_helped(&caller)? == Some(pill_record::Kept::Vm) {
                return Ok(false);
            }
            let Some(row) = store.find::<pill_proto::Node>(id.as_str())? else { return Ok(false) };
            if row.revoked || row.sandbox.is_some() {
                return Ok(false);
            }
            let actor = Actor::Thread { thread: of };
            for place in store.all::<pill_proto::Place>()?.into_iter().filter(|place| place.node.as_ref() == Some(&id)) {
                if !crate::files::place_seen_in(store, &actor, &place)? {
                    return Ok(false);
                }
            }
            Ok(true)
        })
        .await
        .map_err(|err| Rejected::Failed { error: err.to_string() })
}

/// A profile's secret staged for an ask ([`crate::way_in::staged_setup_secret`])
/// whose ask has ended, whichever way: answered no, its yes done or
/// refused, withdrawn, its thread archived or gone. Dropped from the key
/// store; one whose ask still waits on the member is kept. Read failing,
/// nothing is dropped.
pub async fn drop_ended_staged_secrets(way: &WayIn) {
    drop_ended_staged_secrets_in(&way.record, &way.keys).await;
}

/// [`drop_ended_staged_secrets`], from the record and the key store alone:
/// run as the hub starts too, so a profile's secret staged for an ask that
/// ended while the hub was down, or as a side effect of another command,
/// is dropped.
pub async fn drop_ended_staged_secrets_in(record: &crate::record::Record, keys: &crate::keys::Keys) {
    let staged: Vec<String> = keys.secret_names().into_iter().map(|(name, _)| name).filter(|name| crate::way_in::staged_setup_secret(name)).collect();
    if staged.is_empty() {
        return;
    }
    let names = staged.clone();
    let waiting = record
        .read(move |store| {
            let mut waiting = std::collections::HashSet::new();
            for ask in store.all::<pill_proto::Ask>()? {
                if !matches!(ask.state, pill_proto::AskState::Open | pill_proto::AskState::Answered) {
                    continue;
                }
                let yes_waits = ask.parts.iter().any(|part| {
                    matches!(&part.spec, pill_proto::PartSpec::Change { of: Some(pill_proto::ChangeOf::Setting { command }), .. } if matches!(command.as_ref(), Command::IntegrationProfileSecretSet(_)))
                        && part.answer.as_ref().is_none_or(|given| given.value == pill_proto::AnswerValue::Yes && given.used.is_none())
                });
                if !yes_waits {
                    continue;
                }
                for part in &ask.parts {
                    if let pill_proto::PartSpec::Secret { name, .. } = &part.spec {
                        if names.contains(name) {
                            waiting.insert(name.clone());
                        }
                    }
                }
            }
            Ok(waiting)
        })
        .await;
    let Ok(waiting) = waiting else { return };
    for name in staged.into_iter().filter(|name| !waiting.contains(name)) {
        if let Err(error) = keys.write(|keys| keys.drop_secret(&name)).await {
            eprintln!("pill-hub: a profile's staged secret was not dropped: {error}");
        }
    }
}

/// One of [`SETUP_TOOLS`] called by `thread`: run as the owner, its answer
/// as a command's. An extension's pairing link is never made from a
/// thread's call: that needs the owner's screen on its machine (a
/// `host_proof` is never taken from a thread).
async fn setup_tool(way: &WayIn, thread: &ThreadId, tool: &str, args: &Value) -> Result<Value, String> {
    let owner = setup_thread_owner(way, thread).await?;
    let name = tool.replacen('_', ".", 1);
    let mut args = match args {
        Value::Null => json!({}),
        other => other.clone(),
    };
    if let Some(map) = args.as_object_mut() {
        map.remove("host_proof");
        // A thread's check never raises macOS's question on the owner's
        // screen: that is his own press, from the setup sheet.
        if tool == OWNER_STEP_TOOL {
            map.insert("ask_permission".into(), json!(false));
        }
    }
    if tool == OWNER_STEP_TOOL && text_arg(&args, "step") == Some("open_privacy_pane") {
        args = node_id_or_node(&args);
    }
    // What signs a profile out or ends a pairing is the owner's own, from
    // Settings: never done unasked for a thread.
    let step = text_arg(&args, "step").unwrap_or("poll").to_owned();
    if tool == OWNER_STEP_TOOL && step == "login_complete" {
        return Err(PASTED_CODE_IS_THE_OWNERS.to_owned());
    }
    if (tool == OWNER_STEP_TOOL && step == "logout") || (tool == EXTENSION_PAIR_TOOL && matches!(step.as_str(), "revoke" | "cancel")) {
        return Err(DESTRUCTIVE_SETUP_REFUSED.to_owned());
    }
    // The machine each acts on is one this thread may set an integration
    // up on ([`node_for_thread`]); a live session's is bound when started.
    match tool {
        PLUGIN_CHECK_TOOL => {
            let node = opt_text(&args, "node").ok().flatten().or_else(|| opt_text(&args, "node_id").ok().flatten()).ok_or("name the `node` the file is on")?;
            let node = node.parse::<NodeId>().map_err(|_| format!("{INVALID_ARG}: `node` is not a machine's id"))?;
            node_for_thread(way, thread, &node).await.map_err(|why| why.to_string())?;
        }
        // A hosted server's API-key profile is tested by the hub itself: no
        // machine is asked for, or needed online.
        PROFILE_TEST_TOOL if hub_keyed_for(way, thread, &args).await.map_err(|why| why.to_string())?.is_some() => {}
        PROFILE_TEST_TOOL | OWNER_STEP_TOOL | OWNER_STEP_START_TOOL => {
            // A hosted server's profile is checked by the hub itself, as
            // the member's test checks it: no machine keeps it, so none is
            // asked for; a profile the thread does not see is none.
            if tool == PROFILE_TEST_TOOL {
                if let Some(output) = built_on_heap(|| health::manual_remote_test(way, &args, Some(thread))).await.map_err(|why| why.to_string())? {
                    let applied = pill_proto::Applied { revision: way.record.revision(), events: Vec::new(), output, replayed: false };
                    return Ok(crate::tools::command_answer(&applied));
                }
            }
            let target = target_for(way, thread, &args, tool == PROFILE_TEST_TOOL).await.map_err(|why| why.to_string())?;
            node_for_thread(way, thread, &target.node).await.map_err(|why| why.to_string())?;
            let signs_in = tool == OWNER_STEP_START_TOOL || (tool == OWNER_STEP_TOOL && step == "login");
            if signs_in && signing_way(&target.entry, target.row.as_ref(), text_arg(&args, "provider")).is_some_and(|auth_way| auth_way.pastes_code()) {
                return Err(PASTED_CODE_IS_THE_OWNERS.to_owned());
            }
            // The machine weighed is the one a pane is opened on.
            if step == "open_privacy_pane" {
                args["node_id"] = json!(target.node);
            }
        }
        EXTENSION_PAIR_TOOL => {
            let named = json!({ "integration_id": text_arg(&args, "integration"), "profile_id": text_arg(&args, "profile") });
            let target = target_for(way, thread, &named, false).await.map_err(|why| why.to_string())?;
            node_for_thread(way, thread, &target.node).await.map_err(|why| why.to_string())?;
        }
        _ => {}
    }
    // Each step's future is built in a frame of its own (`built_on_heap`):
    // this one's stays small on an unoptimised 2 MiB worker stack.
    let applied = match tool {
        // A sign-in the hub runs itself, bound to this thread and weighed
        // there, a program's machine too (`remote_mcp_oauth::for_thread`).
        REMOTE_MCP_OAUTH_START_TOOL | REMOTE_MCP_OAUTH_POLL_TOOL | REMOTE_MCP_OAUTH_CANCEL_TOOL => built_on_heap(|| crate::remote_mcp_oauth::for_thread(way, &owner, thread, &name, &args)).await,
        // A thread reads the checklist of the machine its setup is bound
        // to, never one it names.
        EXTENSION_PAIR_TOOL if step == "poll" => {
            let mut args = args.clone();
            if let Some(map) = args.as_object_mut() {
                map.remove("node");
                map.remove("node_id");
            }
            return built_on_heap(|| client_extension_pair(way, &owner, &args)).await;
        }
        EXTENSION_PAIR_TOOL => built_on_heap(|| pair_command(way, &owner, &args)).await,
        // Bound to this thread: it polls or calls off only what it started.
        OWNER_STEP_START_TOOL | OWNER_STEP_POLL_TOOL | OWNER_STEP_CANCEL_TOOL | OWNER_STEP_INPUT_TOOL => built_on_heap(|| owner_step::command_by(way, &owner, Some(thread), &name, &args)).await,
        PLUGIN_CHECK_TOOL => built_on_heap(|| plugin_checked(way, &args, Some(thread))).await.map(|output| pill_proto::Applied { revision: way.record.revision(), events: Vec::new(), output, replayed: false }),
        OWNER_STEP_TOOL if step == "open_privacy_pane" => built_on_heap(|| open_privacy_pane(way, &owner, &args)).await,
        PROFILE_TEST_TOOL | OWNER_STEP_TOOL => built_on_heap(|| setup_command(way, &owner, &name, &args)).await,
        other => return Err(format!("`{other}` is not an integration setup tool")),
    };
    applied.map(|applied| crate::tools::command_answer(&applied)).map_err(|why| why.to_string())
}

/// What an owner's setup step a thread asked for is run as on the member's
/// yes: the unrecorded command his own screen sends, by name, with its
/// arguments; a profile's secret named, never its value
/// ([`run_setup_step`] reads the value).
fn setup_args(command: &Command) -> Option<(&'static str, Value)> {
    Some(match command {
        Command::IntegrationInstall(a) => (INSTALL_COMMAND, json!({ "integration_id": a.integration_id, "node_id": a.node_id, "profile_id": a.profile_id })),
        Command::IntegrationProfileSecretSet(a) => (SECRET_SET_COMMAND, json!({ "integration_id": a.integration_id, "profile_id": a.profile_id })),
        Command::IntegrationProfileSecretClear(a) => (SECRET_CLEAR_COMMAND, json!({ "integration_id": a.integration_id, "profile_id": a.profile_id, "keys": a.keys })),
        // Held to what the member's ask showed, where a thread asked (the
        // hash the caller checked was held to it then).
        Command::IntegrationPluginAdd(a) => {
            let pinned = a.pinned_sha256.as_ref().or(a.manifest_sha256.as_ref());
            (PLUGIN_ADD_COMMAND, json!({ "file": a.file, "node": a.node, "manifest_sha256": pinned, "canonical_file": a.canonical_file, "from": a.from, "written_by": a.written_by }))
        }
        Command::IntegrationPluginApprove(a) => (PLUGIN_APPROVE_COMMAND, json!({ "plugin": a.plugin, "manifest_sha256": a.manifest_sha256, "node": a.node, "file": a.file })),
        Command::IntegrationPluginRemove(a) => (PLUGIN_REMOVE_COMMAND, json!({ "plugin": a.plugin })),
        _ => return None,
    })
}

/// An owner's setup step a thread asked for, run as `actor` (the member
/// whose yes sends it again, or his own typed call): the same step his own
/// screen's call by name runs ([`unrecorded`]), held to him being the
/// owner there. A profile's secret is read from the key store by the name
/// the thread gave or the member's answer kept it under, never one the hub
/// keeps for itself or a sign-in, and sent to the profile's machine alone.
pub async fn run_setup_step(way: &WayIn, actor: &Actor, command: &Command) -> Result<pill_proto::Applied, Rejected> {
    let Some((name, mut args)) = setup_args(command) else {
        return Err(Rejected::invalid(format!("`{}` is not an integration setup step", command.name())));
    };
    if let Command::IntegrationProfileSecretSet(set) = command {
        let kept = set.secret_ref.trim();
        if kept.is_empty() {
            return Err(Rejected::invalid("name the secret the hub keeps (`secret_ref`)"));
        }
        if pill_proto::ask::secret_name_reserved(kept) || (way.hub_keeps_by_name(kept) && !crate::way_in::staged_setup_secret(kept)) {
            return Err(Rejected::invalid(format!("`{kept}` is a secret the hub keeps for itself: it is never sent to a profile")));
        }
        if let Some(why) = way.keys.typed_refusal(kept) {
            return Err(Rejected::invalid(why));
        }
        let value = match way.keys.try_secret(kept) {
            Ok(Some((value, _))) => value,
            Ok(None) => return Err(Rejected::invalid(format!("no secret is kept under `{kept}`"))),
            Err(why) if crate::keys::vault_lock::is_vault_locked_err(&why) => return Err(Rejected::invalid(format!("`{kept}` is locked by the Vault password: leave `secret_ref` out, and the owner is asked for the value"))),
            Err(_) => return Err(Rejected::invalid(format!("the secret kept under `{kept}` could not be read"))),
        };
        if crate::signed_in::Held::is_held(&value) {
            return Err(Rejected::invalid(format!("`{kept}` holds a sign-in: it is never sent to a profile")));
        }
        let mut secrets = serde_json::Map::new();
        secrets.insert(set.field.trim().to_owned(), Value::String(value));
        args["secrets"] = Value::Object(secrets);
    }
    match unrecorded(way, actor, name, &args).await {
        Some(done) => done,
        None => Err(Rejected::invalid(format!("`{name}` is not an integration setup step"))),
    }
}

/// A thread's call of an owner's setup step, checked before the record
/// asks the member about it, so no ask is raised that is sure to fail: only
/// from a thread [`setup_thread_owner`] lets through; an integration,
/// profile, way in and field that are there; a machine this thread may set
/// it up on ([`node_for_thread`]); an install its manifest plans; a plugin
/// file's name and what is said of it, or a plugin that is added; and a
/// `secret_ref` this thread may name ([`secret_ref_reachable`]). What a
/// thread says of a plugin (`from`, `written_by`) is stamped as its claim,
/// and a plugin added or approved carries what the hub read of it
/// ([`PluginAskPreview`](pill_proto::PluginAskPreview)), its manifest's hash
/// and where it is, so the ask says what it runs and a yes holds for that
/// alone. One already added or connected, or on a machine this thread may
/// not see, is refused.
pub async fn check_thread_setup_step(way: &WayIn, thread: &ThreadId, command: &mut Command) -> Result<(), Rejected> {
    use crate::custom_plugins::{ask_preview, custom_entry_as, pin_matches, sha256_of, CustomPluginState, Leniency};
    use pill_proto::{PLUGIN_CLAIM, PLUGIN_CLAIM_NONE};
    setup_thread_owner(way, thread).await.map_err(Rejected::not_allowed)?;
    // What only the hub fills in is never read from the thread's call.
    if let Command::IntegrationPluginAdd(add) = command {
        (add.canonical_file, add.pinned_sha256, add.preview) = (None, None, None);
    }
    let Some((_, args)) = setup_args(command) else { return Ok(()) };
    match command {
        Command::IntegrationInstall(_) => {
            let target = target_for(way, thread, &args, false).await?;
            node_for_thread(way, thread, &target.node).await?;
            plan_install(&target.entry).map_err(Rejected::invalid)?;
        }
        // A hosted server's API key is kept by the hub alone: no machine is
        // asked for, only the profile the thread may see and its one key.
        Command::IntegrationProfileSecretClear(clear) if hub_keyed_for(way, thread, &args).await?.is_some() => {
            let Some(target) = hub_keyed_for(way, thread, &args).await? else { return Ok(()) };
            if let Some(other) = clear.keys.iter().find(|key| **key != target.key.secret) {
                return Err(Rejected::invalid(format!("{other:?} is not a secret {} signs in with", target.entry.name())));
            }
        }
        Command::IntegrationProfileSecretSet(set) if hub_keyed_for(way, thread, &args).await?.is_some() => {
            let Some(target) = hub_keyed_for(way, thread, &args).await? else { return Ok(()) };
            if set.field.trim() != target.key.secret {
                return Err(Rejected::invalid(format!("{:?} is not a secret {} signs in with", set.field.trim(), target.entry.name())));
            }
            let kept = set.secret_ref.trim().to_owned();
            if !kept.is_empty() {
                secret_ref_reachable(way, thread, &kept).await?;
            }
        }
        Command::IntegrationProfileSecretClear(clear) => {
            let target = target_for(way, thread, &args, true).await?;
            let provider = target.entry.provider_of(target.row.as_ref());
            chosen_way(&target.entry, provider)?;
            named_secrets(&target.entry, provider, clear.keys.iter().cloned())?;
            node_for_thread(way, thread, &target.node).await?;
        }
        Command::IntegrationProfileSecretSet(set) => {
            let target = target_for(way, thread, &args, true).await?;
            let provider = target.entry.provider_of(target.row.as_ref());
            chosen_way(&target.entry, provider)?;
            named_secrets(&target.entry, provider, [set.field.trim().to_owned()])?;
            node_for_thread(way, thread, &target.node).await?;
            let kept = set.secret_ref.trim().to_owned();
            if !kept.is_empty() {
                secret_ref_reachable(way, thread, &kept).await?;
            }
        }
        Command::IntegrationPluginAdd(add) => {
            pill_proto::integrations_exec::plugin_path_check(&add.file).map_err(Rejected::invalid)?;
            let pinned = plugin_pin(&args)?;
            plugin_said(&args, "from")?;
            plugin_said(&args, "written_by")?;
            node_for_thread(way, thread, &add.node).await?;
            // Read now, so the member's ask says what it runs, and pinned to
            // what was read: his yes adds that file or none
            // (`plugin_step`).
            let read = plugin_read(way, &args, None, Some(thread), None).await?;
            if pinned.is_some_and(|pinned| !pin_matches(&pinned, &read.manifest_json)) {
                return Err(Rejected::conflict(format!("{} changed since it was checked: check it again, then add it", read.canonical_file)));
            }
            // One sure to be refused on his yes is refused now, unasked.
            not_added_yet(way, &read.entry).await?;
            let manifest_sha256 = sha256_of(&read.manifest_json);
            add.pinned_sha256 = Some(manifest_sha256.clone());
            add.canonical_file = Some(read.canonical_file.clone());
            add.preview = Some(Box::new(ask_preview(&read.entry, read.node, read.canonical_file, manifest_sha256)));
            // What the thread says of it is its claim, said as such in the
            // member's ask and kept so.
            let claim = |said: &str| -> String { format!("{PLUGIN_CLAIM}{said}").chars().take(PLUGIN_FROM_MOST).collect() };
            add.from = Some(claim(add.from.as_deref().unwrap_or(PLUGIN_CLAIM_NONE)));
            add.written_by = add.written_by.as_deref().map(claim);
        }
        Command::IntegrationPluginApprove(named) => match plugin_named(way, &json!({ "plugin": named.plugin }))? {
            // On a machine this thread may not see (connected now or not):
            // as one that is not added, so its ask tells it nothing.
            Ok(plugin) if !node_visible_to_thread(way, thread, &plugin.node).await? => return Err(Rejected::invalid(format!("no plugin `{}` is added", plugin.id))),
            // What the hub keeps of it, said in the member's ask and pinned:
            // whatever the thread gave is never what is asked about.
            Ok(plugin) => {
                let entry = custom_entry_as(&plugin.manifest_json, catalog(), Leniency::Kept).map_err(Rejected::invalid)?;
                named.manifest_sha256 = Some(plugin.manifest_sha256.clone());
                named.node = Some(plugin.node.clone());
                named.file = Some(plugin.file.clone());
                named.preview = Some(Box::new(ask_preview(&entry, plugin.node, plugin.file, plugin.manifest_sha256)));
            }
            Err((id, _)) if !broken_seen(way, thread, &id).await? => return Err(Rejected::invalid(format!("no plugin `{id}` is added"))),
            Err((id, why)) => return Err(Rejected::invalid(format!("{id} no longer passes its checks ({why}): remove it, then add it again"))),
        },
        Command::IntegrationPluginRemove(named) => {
            let id = named.plugin.trim().to_lowercase();
            let kept = match way.custom_plugins.kept_as(&id) {
                // In test, or no longer passing its checks, on a machine this
                // thread may not see: as one that is not added, as its
                // approval is asked for.
                Some(Ok(plugin)) if plugin.state == CustomPluginState::Test => node_visible_to_thread(way, thread, &plugin.node).await?,
                Some(Err(_)) => broken_seen(way, thread, &id).await?,
                kept => kept.is_some(),
            };
            if !kept && !connection_for(way, &id).await?.is_some_and(|connection| orphaned(way, &connection)) {
                return Err(Rejected::invalid(format!("no plugin `{id}` is added")));
            }
        }
        _ => {}
    }
    Ok(())
}

/// Whether `thread` may name the secret kept under `name` for a profile,
/// as a job of its would ([`crate::routines::secret_env`] over
/// [`crate::reads::secret_uses_of_thread`]): kept, within its reach, and
/// not one the hub keeps for itself (a staged one among them). Checked when
/// the thread asks and again on the member's yes. Any other reads alike,
/// missing, out of reach or the hub's own.
pub async fn secret_ref_reachable(way: &WayIn, thread: &ThreadId, name: &str) -> Result<(), Rejected> {
    let refused = || Rejected::invalid(format!("no secret this thread may name is kept under `{name}`: leave `secret_ref` out, and the owner is asked for it"));
    if !pill_proto::ask::secret_name_ok(name) || way.hub_keeps(name) {
        return Err(refused());
    }
    let reached = crate::reads::secret_uses_of_thread(&way.record, &way.keys, thread).await.map_err(|error| Rejected::Failed { error })?;
    let aliased = BTreeMap::from([("PROFILE_SECRET".to_owned(), name.to_owned())]);
    crate::routines::secret_env(&way.keys, &reached, &[], &aliased, None).map_err(|_| refused())?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests;
