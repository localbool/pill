//! The hub's skills, given to each turn and served to the runtime it runs
//! on (`architecture/centralized-skills-and-mcp`, Slice 2).
//!
//! - **Given per turn.** As a turn is sent ([`for_turn`]), every live skill
//!   that is on is held to its [`pill_proto::AccessPolicy`] for the thread
//!   and where the turn runs ([`turn_runtime`]: a node, a cloud sandbox's
//!   link, or an Isolated VM on a node, held to `vms` alone and never to its
//!   host), failing closed ([`crate::access_policy`]): none for a contact's
//!   conversation, a sealed compartment only where it is named, none where
//!   the runtime is unknown. What passes goes with the turn
//!   (`StartTurn::skills`), in slug order, and only to a node that says
//!   [`pill_proto::wire::HUB_SKILLS_FEATURE`].
//! - **Noted per thread.** What a turn was given, and where it runs, is
//!   noted for the node or link it went to ([`SkillGrants`]), in memory,
//!   the newest [`GIVEN_MOST`] alone; the next turn of the thread notes it
//!   anew, so a skill taken away is no longer given.
//! - **Served only what was given.** A node asks for a file of a skill by
//!   its hash ([`pill_proto::ReadSkillBlob`]). It is answered only for a
//!   file of a live skill that is on, given to a turn of a thread the node
//!   (or link) holds now, the thread still in the record and not archived,
//!   and the skill still allowed it where that turn runs as the record
//!   says now ([`authorized_entry`]). Anything else, a hash no skill has
//!   included, is refused in the same words ([`NOT_GIVEN`]): the hub is no
//!   oracle of which files it keeps. The bytes are checked against their
//!   hash as they are read ([`crate::skill_blobs::SkillBlobs::get`]) and
//!   sent at most [`pill_proto::SKILL_BLOB_PIECE_MOST`] at a time.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};

use pill_proto::{sha256_hex_ok, AccessPolicy, EffectiveRuntime, NodeId, ReadSkillBlob, ResolvedSkill, SandboxProviderId, SkillBlobPiece, SkillFileEntry, SkillId, SkillRow, Thread, ThreadId, ThreadState, SKILL_BLOB_PIECE_MOST};
use pill_record::{SqliteStore, StoreError};

use crate::access_policy::{self, Audience};

/// What a node is told for a file it may not have: the same whatever the
/// reason, so no one learns from it which files the hub keeps.
pub const NOT_GIVEN: &str = "no skill given to a turn on this machine holds that file";

/// What a node is told for a file it may have that the hub cannot read
/// back whole now.
pub const NOT_KEPT: &str = "that file of the skill is not kept whole on the hub now";

/// The most threads whose given skills are noted at once; past it, the
/// oldest go (a turn of theirs sent again notes them again).
pub const GIVEN_MOST: usize = 4096;

/// What one turn of a thread was given, and where it runs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Given {
    pub runtime: EffectiveRuntime,
    pub skills: Vec<SkillId>,
}

/// The skills each thread's last turn was given, by the node or link it
/// was sent to, and which nodes take the hub's skills at all. Shared by the
/// runner (which notes) and the nodes' side (which serves).
#[derive(Default)]
pub struct SkillGrants {
    inner: Mutex<GrantsInner>,
    /// The files of the skills that are on, by hash, as the record stands
    /// ([`ShaIndex`]): what each read of a node's is looked up in.
    pub index: ShaIndex,
}

/// A skill that is on holding a file ([`ShaIndex`]): what is weighed of it
/// for a read, as the record said at the index's revision.
#[derive(Clone, Debug)]
struct Holder {
    skill: SkillId,
    on: bool,
    /// The skill's access, one for all its files.
    access: Arc<AccessPolicy>,
    entry: SkillFileEntry,
}

/// The files of the live skills that are on, by their hash, as the skills
/// were at one revision of theirs ([`pill_record::SqliteStore::skills_rev`]):
/// built again the first time it is asked for after any skill was made,
/// changed, switched off or deleted, so every read is weighed against the
/// skills as they are now; a write to anything else (a board post, a
/// thread) leaves it as it is. A node's every piece is looked up by its
/// hash, never by reading every skill.
#[derive(Default)]
pub struct ShaIndex {
    at: Mutex<Option<(u64, Arc<ByHash>)>>,
}

/// The skills holding each file, by the file's hash ([`ShaIndex`]).
type ByHash = HashMap<String, Vec<Holder>>;

impl ShaIndex {
    /// The index as the record stands in `store` now.
    fn now(&self, store: &SqliteStore) -> Result<Arc<ByHash>, StoreError> {
        let mut at = self.at.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let rev = store.skills_rev()?;
        if let Some((built, index)) = at.as_ref() {
            if *built == rev {
                return Ok(index.clone());
            }
        }
        let mut index: ByHash = HashMap::new();
        for skill in store.all::<SkillRow>()?.into_iter().filter(|skill| skill.on) {
            let access = Arc::new(skill.access);
            for entry in skill.files {
                index.entry(entry.sha256.clone()).or_default().push(Holder { skill: skill.id.clone(), on: skill.on, access: access.clone(), entry });
            }
        }
        let index = Arc::new(index);
        *at = Some((rev, index.clone()));
        Ok(index)
    }

    /// The skills' revision the index was last built at, if it was.
    pub fn built_at(&self) -> Option<u64> {
        self.at.lock().unwrap_or_else(std::sync::PoisonError::into_inner).as_ref().map(|(rev, _)| *rev)
    }
}

#[derive(Default)]
struct GrantsInner {
    /// Nodes and links whose last welcome said [`pill_proto::wire::HUB_SKILLS_FEATURE`].
    speaks: HashSet<NodeId>,
    given: HashMap<(NodeId, ThreadId), Given>,
    order: VecDeque<(NodeId, ThreadId)>,
}

impl SkillGrants {
    fn inner(&self) -> std::sync::MutexGuard<'_, GrantsInner> {
        self.inner.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// What `node` (a node or a sandbox's link) said at its welcome.
    pub fn note_speaks(&self, node: &NodeId, speaks: bool) {
        let mut inner = self.inner();
        if speaks {
            inner.speaks.insert(node.clone());
        } else {
            inner.speaks.remove(node);
        }
    }

    /// Whether `node` takes the hub's skills.
    pub fn speaks(&self, node: &NodeId) -> bool {
        self.inner().speaks.contains(node)
    }

    /// Notes what a turn of `thread` sent to `node` was given, in place of
    /// what its last turn there was: nothing given (or no runtime) notes
    /// nothing, and forgets what was.
    pub fn give(&self, node: &NodeId, thread: &ThreadId, runtime: Option<&EffectiveRuntime>, skills: &[ResolvedSkill]) {
        let mut inner = self.inner();
        let key = (node.clone(), thread.clone());
        let Some(runtime) = runtime.filter(|_| !skills.is_empty()) else {
            if inner.given.remove(&key).is_some() {
                inner.order.retain(|held| held != &key);
            }
            return;
        };
        let given = Given { runtime: runtime.clone(), skills: skills.iter().map(|skill| skill.id.clone()).collect() };
        if inner.given.insert(key.clone(), given).is_some() {
            inner.order.retain(|held| held != &key);
        }
        inner.order.push_back(key);
        while inner.order.len() > GIVEN_MOST {
            if let Some(oldest) = inner.order.pop_front() {
                inner.given.remove(&oldest);
            }
        }
    }

    /// What the last turn of each of `threads` sent to `node` was given.
    pub fn given_on(&self, node: &NodeId, threads: &[ThreadId]) -> Vec<(ThreadId, Given)> {
        let inner = self.inner();
        threads.iter().filter_map(|thread| inner.given.get(&(node.clone(), thread.clone())).map(|given| (thread.clone(), given.clone()))).collect()
    }
}

/// Where a turn runs, as the hub placed it: in a cloud sandbox of
/// `sandbox` (its provider; none known is nowhere), or on `node`, in its
/// Isolated VM when `vm`. The record's word on it is [`access_policy::known_runtime`]'s.
pub fn turn_runtime(node: &NodeId, in_sandbox: bool, sandbox: Option<SandboxProviderId>, vm: bool) -> Option<EffectiveRuntime> {
    match (in_sandbox, vm) {
        (true, _) => sandbox.map(|provider| EffectiveRuntime::Sandbox { provider }),
        (false, true) => Some(EffectiveRuntime::Vm { host_node: node.clone() }),
        (false, false) => Some(EffectiveRuntime::Node { node: node.clone() }),
    }
}

/// The skills a turn of `row` running at `runtime` is given, in slug order
/// (then id): every live skill that is on and whose access allows this
/// thread's work there, as the record says now. None for a contact's
/// conversation, a thread or project the record does not know, or a
/// runtime it does not ([`access_policy::known_runtime`]).
pub fn resolve(store: &SqliteStore, row: &Thread, runtime: Option<&EffectiveRuntime>) -> Result<Vec<ResolvedSkill>, StoreError> {
    let audience = access_policy::audience_of_row(store, row)?;
    if !matches!(audience, Audience::Work(_)) {
        return Ok(Vec::new());
    }
    let Some(runtime) = (match runtime {
        Some(runtime) => access_policy::known_runtime(store, runtime)?,
        None => None,
    }) else {
        return Ok(Vec::new());
    };
    let mut given: Vec<ResolvedSkill> = store
        .all::<SkillRow>()?
        .into_iter()
        .filter(|skill| access_policy::allows(skill.on, &skill.access, &audience, Some(&runtime)))
        .map(|skill| ResolvedSkill { id: skill.id, slug: skill.slug, bundle_hash: skill.bundle_hash, files: skill.files })
        .collect();
    given.sort_by(|a, b| a.slug.cmp(&b.slug).then_with(|| a.id.as_str().cmp(b.id.as_str())));
    Ok(given)
}

/// The file of a skill `sha256` names, when a node may read it: a live
/// skill that is on holds it, one of `given` (the threads the node holds
/// now, each with what its last turn there was given) was given that
/// skill, and that thread is in the record, not archived, and still
/// allowed the skill where its turn runs, as the record says now. None
/// otherwise, whatever the reason. The skills holding it are found by its
/// hash in `index`, as the record stands now ([`ShaIndex`]).
pub fn authorized_entry(store: &SqliteStore, index: &ShaIndex, given: &[(ThreadId, Given)], sha256: &str) -> Result<Option<SkillFileEntry>, StoreError> {
    if given.is_empty() || !sha256_hex_ok(sha256) {
        return Ok(None);
    }
    let index = index.now(store)?;
    let Some(holding) = index.get(sha256) else { return Ok(None) };
    for (thread, given) in given {
        let mine: Vec<&Holder> = holding.iter().filter(|holder| given.skills.contains(&holder.skill)).collect();
        if mine.is_empty() {
            continue;
        }
        let Some(row) = store.find::<Thread>(thread.as_str())? else { continue };
        if row.state == ThreadState::Archived {
            continue;
        }
        let audience = access_policy::audience_of_row(store, &row)?;
        let Some(runtime) = access_policy::known_runtime(store, &given.runtime)? else { continue };
        if let Some(holder) = mine.into_iter().find(|holder| access_policy::allows(holder.on, &holder.access, &audience, Some(&runtime))) {
            return Ok(Some(holder.entry.clone()));
        }
    }
    Ok(None)
}

/// A refusal of `req`, saying `why`.
pub fn refused(req: &ReadSkillBlob, why: &str) -> SkillBlobPiece {
    SkillBlobPiece { id: req.id.clone(), sha256: req.sha256.clone(), offset: req.offset, error: Some(why.to_owned()), ..SkillBlobPiece::default() }
}

/// The piece `req` asks of `entry`'s file, read from the hub's blobs and
/// checked against its hash and size: at most
/// [`SKILL_BLOB_PIECE_MOST`] bytes from `offset` (`length` 0: as many as
/// that). An offset past the end is refused. Blocking.
pub fn read_piece(blobs: &crate::skill_blobs::SkillBlobs, entry: &SkillFileEntry, req: &ReadSkillBlob) -> SkillBlobPiece {
    let Some(bytes) = blobs.get(&entry.sha256).filter(|bytes| bytes.len() as u64 == entry.size) else {
        return refused(req, NOT_KEPT);
    };
    let size = bytes.len() as u64;
    if req.offset > size {
        return refused(req, "that offset is past the end of the file");
    }
    let most = if req.length == 0 { SKILL_BLOB_PIECE_MOST } else { req.length.min(SKILL_BLOB_PIECE_MOST) };
    let length = most.min(size - req.offset);
    let (from, to) = (req.offset as usize, (req.offset + length) as usize);
    SkillBlobPiece { id: req.id.clone(), sha256: entry.sha256.clone(), offset: req.offset, size, length, base64: crate::pictures::base64_encode(&bytes[from..to]), error: None, busy: false }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_proto::command::*;
    use pill_proto::{sha256_hex, skill_bundle_hash, Actor, AccessPolicy, AudienceScope, Command, Envelope, NodeScope, Output, ProjectId, RuntimeScope, SkillCreate, SkillUpdate};
    use pill_record::RecordStore;

    const NOW: i64 = 1_800_000_000_000;

    struct World {
        store: SqliteStore,
        me: Actor,
        n: u32,
    }

    impl World {
        fn new() -> World {
            let mut store = SqliteStore::in_memory().unwrap();
            let me = Actor::Member { member: store.init("A workspace", "The owner", NOW).unwrap() };
            World { store, me, n: 0 }
        }

        fn send(&mut self, actor: Actor, command: Command) -> Output {
            self.n += 1;
            self.store.apply(&Envelope::new(format!("c{}", self.n), actor, command), NOW).unwrap().output
        }

        fn made(&mut self, command: Command) -> String {
            match self.send(self.me.clone(), command) {
                Output::Created { row } => row.id,
                other => panic!("{other:?}"),
            }
        }

        fn node(&mut self, name: &str, key: &str) -> NodeId {
            self.made(Command::NodePair(NodePair { id: None, name: name.into(), public_key: format!("sha256:{}", key.repeat(32)) })).parse().unwrap()
        }

        fn project(&mut self, name: &str) -> ProjectId {
            let made = self.made(Command::ProjectCreate(serde_json::from_value(serde_json::json!({ "name": name })).unwrap()));
            made.parse().unwrap()
        }

        fn thread(&mut self, project: Option<&ProjectId>) -> Thread {
            let mut args = serde_json::json!({ "title": "work" });
            if let Some(project) = project {
                args["project"] = serde_json::json!(project);
            }
            let id = self.made(Command::ThreadCreate(serde_json::from_value(args).unwrap()));
            self.store.find::<Thread>(&id).unwrap().unwrap()
        }

        fn skill(&mut self, slug: &str, access: AccessPolicy, bytes: &[u8]) -> SkillRow {
            let kept = vec![pill_proto::SkillFileEntry { path: "SKILL.md".into(), sha256: sha256_hex(bytes), size: bytes.len() as u64, executable: false }];
            let id = self.made(Command::SkillCreate(SkillCreate { slug: slug.into(), name: slug.into(), access: Some(access), kept, ..SkillCreate::default() }));
            self.store.find::<SkillRow>(&id).unwrap().unwrap()
        }

        fn slugs(&self, row: &Thread, runtime: &EffectiveRuntime) -> Vec<String> {
            resolve(&self.store, row, Some(runtime)).unwrap().into_iter().map(|skill| skill.slug).collect()
        }
    }

    fn scoped(projects: &[&ProjectId], assistant: bool) -> AudienceScope {
        AudienceScope::Scoped { projects: projects.iter().map(|p| (*p).clone()).collect(), assistant }
    }

    fn policy(audience: AudienceScope, runtime: RuntimeScope) -> AccessPolicy {
        AccessPolicy { audience, runtime }
    }

    #[test]
    fn a_turn_is_given_the_skills_its_thread_and_runtime_pass_in_slug_order() {
        let mut w = World::new();
        let studio = w.node("Studio", "1a");
        let laptop = w.node("Laptop", "2b");
        let (docs, other) = (w.project("Docs"), w.project("Other"));
        let writer = w.thread(Some(&docs));
        let outsider = w.thread(Some(&other));
        let home = w.thread(None);
        w.skill("zeta", AccessPolicy::open(), b"z");
        w.skill("alpha", AccessPolicy::open(), b"a");
        w.skill("docs-only", policy(scoped(&[&docs], false), RuntimeScope::All), b"d");
        w.skill("assistant", policy(scoped(&[], true), RuntimeScope::All), b"h");
        let studio_only = RuntimeScope::Scoped { nodes: NodeScope::Specific { nodes: vec![studio.clone()] }, sandboxes: false, vms: false };
        w.skill("on-studio", policy(AudienceScope::All, studio_only), b"s");
        let off = w.skill("off", AccessPolicy::open(), b"o");
        w.send(w.me.clone(), Command::SkillUpdate(SkillUpdate { id: off.id.clone(), slug: None, name: None, description: None, on: Some(false), access: None }));

        let on_studio = EffectiveRuntime::Node { node: studio.clone() };
        let on_laptop = EffectiveRuntime::Node { node: laptop.clone() };
        assert_eq!(w.slugs(&writer, &on_studio), ["alpha", "docs-only", "on-studio", "zeta"], "sorted by slug; the one switched off never");
        assert_eq!(w.slugs(&writer, &on_laptop), ["alpha", "docs-only", "zeta"], "a node not named");
        assert_eq!(w.slugs(&outsider, &on_laptop), ["alpha", "zeta"], "another project's");
        assert_eq!(w.slugs(&home, &on_laptop), ["alpha", "assistant", "zeta"], "the owner's own threads, with `assistant`");
        let given = resolve(&w.store, &writer, Some(&on_studio)).unwrap();
        let alpha = &given[0];
        assert_eq!((alpha.files.len(), alpha.bundle_hash.clone()), (1, skill_bundle_hash(&alpha.files)), "with its files and their hash");
        assert!(resolve(&w.store, &writer, None).unwrap().is_empty(), "no runtime: none");
    }

    #[test]
    fn sealed_compartments_contacts_and_unknown_runtimes_fail_closed() {
        let mut w = World::new();
        let studio = w.node("Studio", "1a");
        let gone = w.node("Old laptop", "3c");
        w.send(w.me.clone(), Command::NodeRevoke(OnNode { node: gone.clone() }));
        let client = w.project("Client A");
        let compartment = w.made(Command::CompartmentCreate(serde_json::from_value(serde_json::json!({ "name": "A", "sealed": true })).unwrap()));
        w.send(w.me.clone(), Command::ProjectSetCompartment(serde_json::from_value(serde_json::json!({ "project": client, "compartment": compartment })).unwrap()));
        let sealed = w.thread(Some(&client));
        w.skill("everyone", AccessPolicy::open(), b"e");
        w.skill("named", policy(scoped(&[&client], false), RuntimeScope::All), b"n");
        let on = EffectiveRuntime::Node { node: studio.clone() };
        assert_eq!(w.slugs(&sealed, &on), ["named"], "a sealed compartment never inherits `All`: only a skill naming it");

        // A contact's conversation: none, whatever the policy says.
        let home = w.thread(None);
        let mut contact = home.clone();
        contact.assistant = Some(pill_proto::assistant::AssistantSession {
            session_context: pill_proto::assistant::SessionContext::MessageAssistant,
            contact_id: "ctc_01ARZ3NDEKTSV4RRFFQ69G5F01".parse().unwrap(),
            contact_name: "A friend".into(),
            contact_tier: pill_proto::assistant::Tier::Trusted,
            line: "Line".into(),
            agent: false,
            stored: false,
            reads: false,
        });
        assert!(contact.contact_conversation());
        assert!(resolve(&w.store, &contact, Some(&on)).unwrap().is_empty(), "a contact's conversation is given none");

        // A revoked node, a provider the workspace has not: none.
        assert!(w.slugs(&home, &EffectiveRuntime::Node { node: gone }).is_empty(), "a revoked node");
        let provider: SandboxProviderId = "sbx_01ARZ3NDEKTSV4RRFFQ69G5F09".parse().unwrap();
        assert!(w.slugs(&home, &EffectiveRuntime::Sandbox { provider: provider.clone() }).is_empty(), "a provider the workspace has not");
        assert_eq!(turn_runtime(&studio, true, None, false), None, "a sandbox of no provider known is nowhere");
        assert_eq!(turn_runtime(&studio, true, Some(provider.clone()), true), Some(EffectiveRuntime::Sandbox { provider }));
        assert_eq!(turn_runtime(&studio, false, None, true), Some(EffectiveRuntime::Vm { host_node: studio.clone() }));
        assert_eq!(turn_runtime(&studio, false, None, false), Some(EffectiveRuntime::Node { node: studio }));
    }

    #[test]
    fn a_vm_is_held_to_vms_alone_and_a_sandbox_to_sandboxes() {
        let mut w = World::new();
        let studio = w.node("Studio", "1a");
        w.send(w.me.clone(), Command::SandboxProviderAdd(SandboxProviderAdd { kind: pill_proto::SandboxKind::Integrated, plugin: "boat.dev".into(), name: None, credential: Some("boat-api-key".into()), fields: None, capabilities: None, key: None, setup_url: None, tier: None, use_for_heavy_jobs: false }));
        let provider = w.store.find::<pill_proto::Workspace>(pill_proto::WORKSPACE_KEY).unwrap().unwrap().sandbox_providers[0].id.clone();
        let home = w.thread(None);
        let all_nodes = RuntimeScope::Scoped { nodes: NodeScope::All, sandboxes: false, vms: false };
        let host_named = RuntimeScope::Scoped { nodes: NodeScope::Specific { nodes: vec![studio.clone()] }, sandboxes: false, vms: false };
        w.skill("nodes", policy(AudienceScope::All, all_nodes), b"n");
        w.skill("host", policy(AudienceScope::All, host_named), b"h");
        w.skill("vms", policy(AudienceScope::All, RuntimeScope::Scoped { nodes: NodeScope::None, sandboxes: false, vms: true }), b"v");
        w.skill("boxes", policy(AudienceScope::All, RuntimeScope::Scoped { nodes: NodeScope::None, sandboxes: true, vms: false }), b"b");
        w.skill("any", AccessPolicy::open(), b"a");
        assert_eq!(w.slugs(&home, &EffectiveRuntime::Node { node: studio.clone() }), ["any", "host", "nodes"]);
        assert_eq!(w.slugs(&home, &EffectiveRuntime::Vm { host_node: studio.clone() }), ["any", "vms"], "never by its host node's say");
        assert_eq!(w.slugs(&home, &EffectiveRuntime::Sandbox { provider }), ["any", "boxes"]);
    }

    #[test]
    fn a_file_is_served_only_for_a_skill_given_to_a_live_thread_and_still_allowed() {
        let mut w = World::new();
        let studio = w.node("Studio", "1a");
        let laptop = w.node("Laptop", "2b");
        let docs = w.project("Docs");
        let writer = w.thread(Some(&docs));
        let notes = w.skill("notes", AccessPolicy::open(), b"notes");
        let secret = w.skill("secret", policy(scoped(&[], true), RuntimeScope::All), b"secret");
        let sha = |row: &SkillRow| row.files[0].sha256.clone();
        let on_studio = EffectiveRuntime::Node { node: studio.clone() };
        let grants = SkillGrants::default();
        let given = resolve(&w.store, &writer, Some(&on_studio)).unwrap();
        assert_eq!(given.iter().map(|s| s.slug.as_str()).collect::<Vec<_>>(), ["notes"]);
        grants.give(&studio, &writer.id, Some(&on_studio), &given);
        let held = |grants: &SkillGrants, node: &NodeId| grants.given_on(node, std::slice::from_ref(&writer.id));

        let found = authorized_entry(&w.store, &grants.index, &held(&grants, &studio), &sha(&notes)).unwrap();
        assert_eq!(found.map(|f| f.path), Some("SKILL.md".to_owned()), "given, on the node it was given on");
        // Looked up by its hash in an index built at the record's
        // revision, and kept while the record stays as it is.
        let built = grants.index.built_at().expect("built for the first read");
        assert_eq!(built, w.store.skills_rev().unwrap());
        assert!(authorized_entry(&w.store, &grants.index, &held(&grants, &studio), &sha(&notes)).unwrap().is_some());
        assert_eq!(grants.index.built_at(), Some(built), "the record unchanged: not built again");
        // A write to anything but a skill: not built again.
        let before = w.store.revision();
        w.project("Elsewhere");
        assert!(w.store.revision() > before);
        assert!(authorized_entry(&w.store, &grants.index, &held(&grants, &studio), &sha(&notes)).unwrap().is_some());
        assert_eq!(grants.index.built_at(), Some(built), "no skill changed: not built again");
        assert_eq!(authorized_entry(&w.store, &grants.index, &held(&grants, &laptop), &sha(&notes)).unwrap(), None, "another node");
        assert_eq!(authorized_entry(&w.store, &grants.index, &held(&grants, &studio), &sha(&secret)).unwrap(), None, "a skill kept but never given to it");
        assert_eq!(authorized_entry(&w.store, &grants.index, &held(&grants, &studio), &"0".repeat(64)).unwrap(), None, "a hash no skill holds");
        assert_eq!(authorized_entry(&w.store, &grants.index, &held(&grants, &studio), "../../etc").unwrap(), None, "no hash at all");
        assert_eq!(authorized_entry(&w.store, &grants.index, &[], &sha(&notes)).unwrap(), None, "no thread held there");

        // Narrowed since the turn was sent: no longer served.
        let other = w.project("Other");
        w.send(w.me.clone(), Command::SkillUpdate(SkillUpdate { id: notes.id.clone(), slug: None, name: None, description: None, on: None, access: Some(policy(scoped(&[&other], false), RuntimeScope::All)) }));
        assert_eq!(authorized_entry(&w.store, &grants.index, &held(&grants, &studio), &sha(&notes)).unwrap(), None, "access narrowed");
        assert!(grants.index.built_at() > Some(built), "the record moved: built again for the read");
        w.send(w.me.clone(), Command::SkillUpdate(SkillUpdate { id: notes.id.clone(), slug: None, name: None, description: None, on: None, access: Some(AccessPolicy::open()) }));
        assert!(authorized_entry(&w.store, &grants.index, &held(&grants, &studio), &sha(&notes)).unwrap().is_some(), "opened again");
        w.send(w.me.clone(), Command::SkillUpdate(SkillUpdate { id: notes.id.clone(), slug: None, name: None, description: None, on: Some(false), access: None }));
        assert_eq!(authorized_entry(&w.store, &grants.index, &held(&grants, &studio), &sha(&notes)).unwrap(), None, "switched off");
        w.send(w.me.clone(), Command::SkillUpdate(SkillUpdate { id: notes.id.clone(), slug: None, name: None, description: None, on: Some(true), access: None }));
        assert!(authorized_entry(&w.store, &grants.index, &held(&grants, &studio), &sha(&notes)).unwrap().is_some());

        // The thread archived: no longer served.
        w.send(w.me.clone(), Command::ThreadArchive(OnThread { thread: writer.id.clone() }));
        assert_eq!(authorized_entry(&w.store, &grants.index, &held(&grants, &studio), &sha(&notes)).unwrap(), None, "an archived thread");

        // A later turn given nothing forgets what the last was given.
        grants.give(&studio, &writer.id, Some(&on_studio), &[]);
        assert!(held(&grants, &studio).is_empty());
        // The skill deleted: never served, whatever was noted.
        let fresh = w.thread(Some(&docs));
        grants.give(&studio, &fresh.id, Some(&on_studio), &given);
        let held_fresh = grants.given_on(&studio, std::slice::from_ref(&fresh.id));
        assert!(authorized_entry(&w.store, &grants.index, &held_fresh, &sha(&notes)).unwrap().is_some());
        w.send(w.me.clone(), Command::SkillDelete(pill_proto::SkillDelete { id: notes.id.clone() }));
        assert_eq!(authorized_entry(&w.store, &grants.index, &held_fresh, &sha(&notes)).unwrap(), None, "deleted");
    }

    #[test]
    fn grants_are_bounded_and_speaking_is_noted_per_node() {
        let grants = SkillGrants::default();
        let node: NodeId = "nod_01ARZ3NDEKTSV4RRFFQ69G5F01".parse().unwrap();
        assert!(!grants.speaks(&node));
        grants.note_speaks(&node, true);
        assert!(grants.speaks(&node));
        grants.note_speaks(&node, false);
        assert!(!grants.speaks(&node));
        let skill = ResolvedSkill { id: "skl_01ARZ3NDEKTSV4RRFFQ69G5F01".parse().unwrap(), slug: "a".into(), bundle_hash: String::new(), files: Vec::new() };
        let runtime = EffectiveRuntime::Node { node: node.clone() };
        let mut ids = pill_proto::IdGen::new();
        let threads: Vec<ThreadId> = (0..GIVEN_MOST + 2).map(|n| ids.id(n as i64)).collect();
        for thread in &threads {
            grants.give(&node, thread, Some(&runtime), std::slice::from_ref(&skill));
        }
        assert!(grants.given_on(&node, &threads[..2]).is_empty(), "the oldest went");
        assert_eq!(grants.given_on(&node, &threads[2..]).len(), GIVEN_MOST);
        grants.give(&node, &threads[5], None, std::slice::from_ref(&skill));
        assert!(grants.given_on(&node, &threads[5..6]).is_empty(), "no runtime: nothing noted");
    }

    #[test]
    fn a_piece_is_read_checked_and_bounded() {
        let dir = std::env::temp_dir().join(format!("pill-hub-skills-{}-{}", std::process::id(), NOW));
        let blobs = crate::skill_blobs::SkillBlobs::new(dir.clone());
        let bytes: Vec<u8> = (0..(SKILL_BLOB_PIECE_MOST as usize + 10)).map(|n| (n % 251) as u8).collect();
        let sha256 = blobs.put(&bytes).unwrap();
        let entry = SkillFileEntry { path: "data.bin".into(), sha256: sha256.clone(), size: bytes.len() as u64, executable: false };
        let req = |offset: u64, length: u64| ReadSkillBlob { id: "r".into(), sha256: sha256.clone(), offset, length };
        let first = read_piece(&blobs, &entry, &req(0, 0));
        assert_eq!((first.error.clone(), first.length, first.size), (None, SKILL_BLOB_PIECE_MOST, bytes.len() as u64), "at most a piece's worth");
        let rest = read_piece(&blobs, &entry, &req(SKILL_BLOB_PIECE_MOST, 4 * SKILL_BLOB_PIECE_MOST));
        assert_eq!(rest.length, 10);
        let mut whole = crate::pictures::base64_decode(&first.base64).unwrap();
        whole.extend(crate::pictures::base64_decode(&rest.base64).unwrap());
        assert_eq!(whole, bytes);
        assert_eq!(read_piece(&blobs, &entry, &req(bytes.len() as u64, 0)).length, 0, "at the end: nothing more");
        assert!(read_piece(&blobs, &entry, &req(bytes.len() as u64 + 1, 0)).error.is_some(), "past the end");
        // Not the bytes the hash names: refused, never sent.
        std::fs::write(dir.join(&sha256), b"swapped").unwrap();
        let swapped = read_piece(&blobs, &entry, &req(0, 0));
        assert_eq!((swapped.error.as_deref(), swapped.base64.as_str()), (Some(NOT_KEPT), ""));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
