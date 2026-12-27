//! How strictly a thread is kept follows the turn that runs, whatever its
//! target became since: a turn in an Isolated VM is held there to its end
//! (and past it, while its harness still works there), a first turn placed
//! in a cloud sandbox as its target was changed is held as in one, and so is
//! a row that says only half of it. A helper is held beside whom it helps.
//!
//! Run with `cargo test -p pill-record --test walls turn_containment::`.

use crate::common;

use common::*;
use pill_proto::command::*;
use pill_proto::*;
use pill_record::Kept;

struct Lab {
    w: World,
    mac: NodeId,
    provider: SandboxProviderId,
}

fn lab() -> Lab {
    let mut w = World::new();
    let mac: NodeId = made(&w.ok(w.member(), Command::NodePair(NodePair { id: None, name: "MacBook Pro".into(), public_key: format!("sha256:{}", "01".repeat(32)) })));
    let report = pill_proto::vm::VmReport { available: true, reason: None, driver: pill_proto::vm::VmDriverKind::VirtualizationFramework, settings: pill_proto::vm::VmSettings::default(), active: Vec::new() };
    w.hub(Command::HubNodeVmReported(NodeVmReported { node: mac.clone(), report })).unwrap();
    w.ok(
        w.member(),
        Command::SandboxProviderAdd(SandboxProviderAdd {
            kind: SandboxKind::Custom,
            plugin: "/opt/pill-sandbox-lab".into(),
            name: Some("Lab".into()),
            credential: None,
            fields: Some(SandboxFields::default()),
            capabilities: Some(SandboxCapabilities { endpoint: true, resume: true, isolated: true, closed_inbound: None, endpoint_revoke: false }),
            key: None,
            setup_url: None,
            tier: None,
            use_for_heavy_jobs: false,
        }),
    );
    let provider = w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().sandbox_providers[0].id.clone();
    Lab { w, mac, provider }
}

impl Lab {
    fn on(&self) -> ExecTarget {
        ExecTarget::Node { node: self.mac.clone() }
    }

    fn vm(&self) -> ExecTarget {
        ExecTarget::Vm { node: self.mac.clone() }
    }

    fn thread(&mut self, target: Option<ExecTarget>) -> ThreadId {
        let thread = self.w.thread(None, "Print quotes");
        if target.is_some() {
            self.set(&thread, target);
        }
        thread
    }

    fn set(&mut self, thread: &ThreadId, target: Option<ExecTarget>) {
        self.w.ok(self.w.member(), Command::ThreadSetTarget(ThreadSetTarget { thread: thread.clone(), target, continue_with: None }));
    }

    fn row(&self, thread: &ThreadId) -> Thread {
        self.w.store.find::<Thread>(thread.as_str()).unwrap().unwrap()
    }

    fn kept(&self, thread: &ThreadId) -> Option<Kept> {
        self.w.store.thread_kept(&self.row(thread)).unwrap()
    }

    fn with_helped(&self, thread: &ThreadId) -> Option<Kept> {
        self.w.store.thread_kept_with_helped(&self.row(thread)).unwrap()
    }

    fn wanted(&mut self, thread: &ThreadId) {
        self.w.hub(Command::HubTurnWanted(TurnWanted { thread: thread.clone(), person_waiting: true, move_up_only_if_queued: false })).unwrap();
        assert_eq!(self.row(thread).state, ThreadState::Running, "the premise: its turn is let in");
    }

    fn start(&self, thread: &ThreadId) -> TurnStart {
        let turn = self.row(thread).turn.expect("a turn, running");
        TurnStart { thread: thread.clone(), turn, node: None, harness: None, model: None, after: None, place: None, message: None, sandbox_provider: None, sandbox_workspace: None, in_vm: false, node_begun: false }
    }

    /// The hub says the running turn is on the machine, in its VM or not.
    fn on_mac(&mut self, thread: &ThreadId, in_vm: bool) {
        let start = TurnStart { node: Some(self.mac.clone()), in_vm, ..self.start(thread) };
        self.w.hub(Command::HubTurnStarted(start)).unwrap();
    }

    /// The hub says the running turn is in the lab's cloud sandbox.
    fn in_sandbox(&mut self, thread: &ThreadId) {
        let start = TurnStart { sandbox_provider: Some(self.provider.clone()), ..self.start(thread) };
        self.w.hub(Command::HubTurnStarted(start)).unwrap();
    }

    fn begun(&mut self, thread: &ThreadId, in_vm: bool) {
        let begun = TurnBegun { thread: thread.clone(), person_waiting: false, node: Some(self.mac.clone()), sandbox_provider: None, sandbox_workspace: None, in_vm };
        self.w.hub(Command::HubTurnBegun(begun)).unwrap();
        assert_eq!(self.row(thread).state, ThreadState::Running, "the premise: let in");
    }

    fn ends(&mut self, thread: &ThreadId) {
        self.w.hub(Command::HubTurnEnded(OnThread { thread: thread.clone() })).unwrap();
    }

    fn works(&mut self, thread: &ThreadId, holds_work: bool, sandbox_provider: Option<SandboxProviderId>) {
        self.w.hub(Command::HubThreadHoldsWork(ThreadHoldsWork { thread: thread.clone(), holds_work, drains: false, sandbox_provider, sandbox_workspace: None })).unwrap();
    }

    /// A helper `parent`'s harness starts in its turn.
    fn helper_of(&mut self, parent: &ThreadId) -> ThreadId {
        let before: Vec<ThreadId> = self.w.store.all::<Thread>().unwrap().into_iter().map(|t| t.id).collect();
        let wanted = HelperWanted { id: None, parent: parent.clone(), title: "Helps".into(), role: None, role_name: None, harness: None, model: None, item: None, no_queue: false, wait_mode: None };
        self.w.ok(Actor::Hub, Command::HubHelperWanted(wanted));
        self.w.store.all::<Thread>().unwrap().into_iter().find(|t| !before.contains(&t.id)).expect("a helper").id
    }
}

/// A second sandbox provider of the workspace's.
fn other_cloud(lab: &mut Lab) -> SandboxProviderId {
    let add = SandboxProviderAdd { kind: SandboxKind::Integrated, plugin: "boat.dev".into(), name: None, credential: Some("boat-api-key".into()), fields: None, capabilities: None, key: None, setup_url: None, tier: None, use_for_heavy_jobs: false };
    lab.w.ok(lab.w.member(), Command::SandboxProviderAdd(add));
    let providers = lab.w.store.find::<Workspace>(WORKSPACE_KEY).unwrap().unwrap().sandbox_providers;
    providers.into_iter().map(|p| p.id).find(|id| *id != lab.provider).expect("the other provider")
}

/// A turn in an Isolated VM whose thread the member sets to run on the bare
/// machine is held in the VM to its end; its next turn, on the machine, is
/// held by nothing.
#[test]
fn a_turn_in_a_vm_is_held_there_to_its_end_whatever_its_target_becomes() {
    let mut lab = lab();
    let t = lab.thread(Some(lab.vm()));
    lab.wanted(&t);
    lab.on_mac(&t, true);
    assert!(lab.row(&t).turn_in_vm, "{:?}", lab.row(&t));
    for target in [Some(lab.on()), None, Some(ExecTarget::SandboxAuto)] {
        lab.set(&t, target.clone());
        assert_eq!(lab.kept(&t), Some(Kept::Vm), "set to {target:?} while its turn runs");
    }
    lab.set(&t, Some(lab.on()));

    lab.ends(&t);
    assert!(!lab.row(&t).turn_in_vm, "gone with the turn");
    assert_eq!(lab.kept(&t), None, "between turns, set to run on the machine");
    lab.wanted(&t);
    lab.on_mac(&t, false);
    assert_eq!(lab.kept(&t), None, "its next turn runs on the machine itself");
}

/// Work its harness still holds in the VM keeps the thread held there past
/// the turn, through a turn that harness begins by itself, until the work is
/// over.
#[test]
fn work_held_in_a_vm_keeps_its_thread_held_there() {
    let mut lab = lab();
    let t = lab.thread(Some(lab.vm()));
    lab.wanted(&t);
    lab.on_mac(&t, true);
    lab.works(&t, true, None);
    lab.set(&t, Some(lab.on()));
    lab.ends(&t);
    assert_eq!(lab.kept(&t), Some(Kept::Vm), "its work runs on in the VM");
    // Woken by it: the hub that restarted since does not say where.
    lab.begun(&t, false);
    assert_eq!(lab.kept(&t), Some(Kept::Vm), "the same harness began it");
    lab.ends(&t);
    assert_eq!(lab.kept(&t), Some(Kept::Vm));
    lab.works(&t, false, None);
    assert_eq!(lab.kept(&t), None, "its work over, nothing of it is in the VM");
}

/// With no work held between, the hub says a turn its node began by itself
/// is in the VM the turn before ran in; one it does not say so of is not.
#[test]
fn a_turn_its_node_begins_in_a_vm_is_held_there() {
    for in_vm in [true, false] {
        let mut lab = lab();
        let t = lab.thread(Some(lab.vm()));
        lab.wanted(&t);
        lab.on_mac(&t, true);
        lab.set(&t, Some(lab.on()));
        lab.ends(&t);
        lab.begun(&t, in_vm);
        assert_eq!((lab.row(&t).turn_in_vm, lab.kept(&t)), (in_vm, in_vm.then_some(Kept::Vm)));
    }
}

/// The same turn placed again on the machine itself is held there no more.
#[test]
fn a_vm_turn_placed_again_on_the_machine_is_on_the_machine() {
    let mut lab = lab();
    let t = lab.thread(Some(lab.vm()));
    lab.wanted(&t);
    lab.on_mac(&t, true);
    lab.set(&t, Some(lab.on()));
    lab.on_mac(&t, false);
    assert_eq!((lab.row(&t).turn_in_vm, lab.kept(&t)), (false, None));
}

/// A first turn let in for a cloud sandbox and set to run elsewhere before
/// the hub said it placed it there: still to be sent, it is refused, nothing
/// written; already running there, it is held as in a sandbox, though the
/// record takes no sandbox for its own.
#[test]
fn a_first_turn_in_a_sandbox_its_thread_was_moved_off_is_never_taken_for_the_machine() {
    for to_the_machine in [true, false] {
        let mut lab = lab();
        let t = lab.thread(Some(ExecTarget::SandboxAuto));
        lab.wanted(&t);
        lab.set(&t, to_the_machine.then(|| lab.on()));
        let before = lab.row(&t);
        assert!(before.node.is_none() && before.place.is_none() && before.turn_unsaid, "the premise: placed nowhere yet: {before:?}");

        let unsent = TurnStart { message: Some("msg_unsent".into()), sandbox_provider: Some(lab.provider.clone()), ..lab.start(&t) };
        let refused = lab.w.hub(Command::HubTurnStarted(unsent));
        assert!(matches!(&refused, Err(Rejected::Invalid { reason }) if reason.starts_with(pill_record::TURN_PLACEMENT_REFUSED)), "{refused:?}");
        assert_eq!(lab.row(&t).rev, before.rev, "nothing written");

        lab.in_sandbox(&t);
        let row = lab.row(&t);
        assert_eq!((row.turn_in_sandbox, row.sandbox_provider.clone(), row.node.clone(), row.turn_unsaid), (false, None, None, false), "the premise: nothing on the row says a sandbox");
        assert_eq!(lab.kept(&t), Some(Kept::Sandbox), "to the machine {to_the_machine}");
        // Its harness works on there past the turn's end: held still.
        lab.works(&t, true, Some(lab.provider.clone()));
        lab.ends(&t);
        assert_eq!(lab.kept(&t), Some(Kept::Sandbox), "its work runs on in the sandbox");
        lab.works(&t, false, None);
        assert_eq!(lab.kept(&t), None, "gone with the turn and its work");
    }
}

/// A turn whose message its node has already, before the hub said where it
/// runs, is taken for no sandbox's: nothing said it is in one.
#[test]
fn a_turn_the_hub_has_not_said_where_it_runs_is_taken_for_no_sandboxs() {
    let mut lab = lab();
    let t = lab.thread(None);
    lab.w.ok(lab.w.member(), Command::ThreadSend(ThreadText { thread: t.clone(), text: "Print them".into(), mentions: Vec::new(), execution_target: None, draft: None }));
    lab.wanted(&t);
    let head = lab.row(&t).queued[0].id.clone();
    lab.w.hub(Command::HubQueuedSent(QueuedOne { thread: t.clone(), message: head })).unwrap();
    let row = lab.row(&t);
    assert!(!row.turn_unsaid && row.node.is_none(), "the premise: {row:?}");
    assert_eq!(lab.kept(&t), None);
}

/// A thread that lived on the machine, set to run in a sandbox and then back
/// as its turn was being placed there: that turn is never started.
#[test]
fn a_turn_moved_back_to_its_machine_is_never_started_in_the_sandbox() {
    let mut lab = lab();
    let t = lab.thread(Some(lab.on()));
    lab.wanted(&t);
    lab.on_mac(&t, false);
    lab.ends(&t);
    lab.set(&t, Some(ExecTarget::SandboxAuto));
    lab.wanted(&t);
    lab.set(&t, Some(lab.on()));
    let start = TurnStart { message: Some("msg_unsent".into()), sandbox_provider: Some(lab.provider.clone()), ..lab.start(&t) };
    let refused = lab.w.hub(Command::HubTurnStarted(start));
    assert!(matches!(&refused, Err(Rejected::Invalid { reason }) if reason.starts_with(pill_record::TURN_PLACEMENT_REFUSED)), "{refused:?}");
}

/// A row from before `sandbox_provider` was kept says only that its turn is
/// in a sandbox, or only whose: either is enough.
#[test]
fn a_row_that_says_half_of_its_sandbox_is_kept_in_one() {
    let mut lab = lab();
    let t = lab.thread(None);
    let row = lab.row(&t);
    assert_eq!(lab.kept(&t), None, "the premise");
    let kept = |row: Thread| lab.w.store.thread_kept(&row).unwrap();
    assert_eq!(kept(Thread { turn_in_sandbox: true, ..row.clone() }), Some(Kept::Sandbox));
    assert_eq!(kept(Thread { turn_sandbox_provider: Some(lab.provider.clone()), ..row.clone() }), Some(Kept::Sandbox));
    assert_eq!(kept(Thread { sandbox_provider: Some(lab.provider.clone()), ..row.clone() }), Some(Kept::Sandbox));
    assert_eq!(kept(Thread { turn_in_sandbox: true, turn_in_vm: true, ..row }), Some(Kept::Vm), "the strictest");
}

/// Work told of once its turn's end took the sandbox with it puts back where
/// the thread lives, not only where that work runs.
#[test]
fn work_told_of_in_a_sandbox_says_where_its_thread_lives() {
    let mut lab = lab();
    let t = lab.thread(Some(ExecTarget::SandboxAuto));
    lab.wanted(&t);
    // Placed while it was set elsewhere, so nothing said the sandbox.
    lab.set(&t, None);
    lab.in_sandbox(&t);
    lab.ends(&t);
    lab.set(&t, Some(ExecTarget::SandboxAuto));
    assert_eq!(lab.row(&t).sandbox_provider, None, "the premise");
    lab.works(&t, true, Some(lab.provider.clone()));
    let row = lab.row(&t);
    assert_eq!((row.turn_in_sandbox, row.turn_sandbox_provider.as_ref(), row.sandbox_provider.as_ref()), (true, Some(&lab.provider), Some(&lab.provider)));
    lab.works(&t, false, None);
    assert_eq!(lab.row(&t).sandbox_provider.as_ref(), Some(&lab.provider), "it lives there still");
}

/// A helper its harness runs on the bare machine names no node on its row
/// and is taken for no sandbox's, before or after its node has its message.
#[test]
fn a_helper_on_the_machine_is_kept_nowhere() {
    let mut lab = lab();
    lab.w.hub(Command::HubLocalNode(HubLocalNode { node: lab.mac.clone() })).unwrap();
    let parent = lab.thread(None);
    lab.wanted(&parent);
    lab.on_mac(&parent, false);
    let helps = lab.helper_of(&parent);
    let row = lab.row(&helps);
    assert!(row.state == ThreadState::Running && row.helper_of_turn.is_some(), "the premise: {row:?}");
    let on_none = |unsaid: bool| Thread { node: None, place: None, turn_unsaid: unsaid, ..row.clone() };
    for unsaid in [true, false] {
        assert_eq!(lab.w.store.thread_kept(&on_none(unsaid)).unwrap(), None, "unsaid {unsaid}");
        assert_eq!(lab.w.store.thread_kept_with_helped(&on_none(unsaid)).unwrap(), None, "unsaid {unsaid}");
    }
}

/// A helper is held as strictly as whom it helps where it runs beside them,
/// whatever its own row says: one that names no node, and one started from a
/// VM turn whose thread was set to run on the machine since, so its row
/// names the machine. A thread it helps that is not there holds it fully.
#[test]
fn a_helper_is_held_beside_whom_it_helps() {
    // In a VM turn set to the machine meanwhile.
    let mut lab = lab();
    let parent = lab.thread(Some(lab.vm()));
    lab.wanted(&parent);
    lab.on_mac(&parent, true);
    lab.set(&parent, Some(lab.on()));
    let helps = lab.helper_of(&parent);
    let deeper = lab.helper_of(&helps);
    for thread in [&helps, &deeper] {
        assert_eq!(lab.with_helped(thread), Some(Kept::Vm), "{:?}", lab.row(thread));
        let named = Thread { node: Some(lab.mac.clone()), target: None, ..lab.row(thread) };
        assert_eq!(lab.w.store.thread_kept_with_helped(&named).unwrap(), Some(Kept::Vm), "its row naming the VM's machine");
    }
    // A turn of its own since, on the machine, is its own.
    let moved = Thread { node: Some(lab.mac.clone()), turn_node: Some(lab.mac.clone()), target: None, helper_of_turn: None, ..lab.row(&helps) };
    assert_eq!(lab.w.store.thread_kept_with_helped(&moved).unwrap(), None);

    // In a cloud sandbox, whatever the helper is set to.
    let parent = lab.thread(Some(ExecTarget::SandboxAuto));
    lab.wanted(&parent);
    lab.in_sandbox(&parent);
    let helps = lab.helper_of(&parent);
    let set_to_the_machine = Thread { node: None, place: None, target: Some(lab.on()), sandbox_provider: None, turn_in_sandbox: false, turn_sandbox_provider: None, ..lab.row(&helps) };
    assert_eq!(lab.w.store.thread_kept(&set_to_the_machine).unwrap(), None, "the premise: its row alone says the machine");
    assert_eq!(lab.w.store.thread_kept_with_helped(&set_to_the_machine).unwrap(), Some(Kept::Sandbox));

    // Whom it helps is not there.
    let nobody = ThreadParent { thread: ThreadId::from_ulid(ulid::Ulid::new()), parent_as: ParentAs::Helper };
    let orphan = Thread { parent: Some(nobody), ..set_to_the_machine };
    assert_eq!(lab.w.store.thread_kept_with_helped(&orphan).unwrap(), Some(Kept::Vm), "fails closed");
}

/// A sandbox's harness begins a turn by itself after its thread was set to
/// run on a machine with a place: let in at that place, and told of by the
/// hub or not, it runs in the sandbox, work held there or not. So does a turn
/// let in on the machine that the hub says runs in a sandbox.
#[test]
fn a_turn_a_sandbox_begins_is_held_there_whatever_machine_its_row_names() {
    // Held in a sandbox, and what it may use is never the machine's: which
    // sandbox, nothing on its row says, so it is told none.
    let in_a_sandbox = |lab: &Lab, t: &ThreadId, what: &str| {
        assert_eq!(lab.kept(t), Some(Kept::Sandbox), "{what}");
        assert_eq!(pill_record::runtime_of(&lab.w.store, &lab.row(t)).unwrap(), None, "{what}: its runtime");
    };
    let on_the_machine = |lab: &Lab, t: &ThreadId| {
        assert_eq!(lab.kept(t), None, "its next turn runs on the machine");
        assert_eq!(pill_record::runtime_of(&lab.w.store, &lab.row(t)).unwrap(), Some(EffectiveRuntime::Node { node: lab.mac.clone() }));
    };
    for works_on in [false, true] {
        let mut lab = lab();
        let t = lab.thread(Some(ExecTarget::SandboxAuto));
        lab.wanted(&t);
        lab.in_sandbox(&t);
        if works_on {
            lab.works(&t, true, Some(lab.provider.clone()));
        }
        lab.ends(&t);
        lab.set(&t, Some(lab.on()));
        assert_eq!(lab.kept(&t), Some(Kept::Sandbox), "it lives there still");

        let begun = TurnBegun { thread: t.clone(), person_waiting: false, node: None, sandbox_provider: Some(lab.provider.clone()), sandbox_workspace: None, in_vm: false };
        lab.w.hub(Command::HubTurnBegun(begun)).unwrap();
        let row = lab.row(&t);
        assert!(row.state == ThreadState::Running && row.place.is_some() && !row.turn_in_sandbox && row.sandbox_provider.is_none(), "the premise: let in at the machine's place, and nothing else says a sandbox: {row:?}");
        in_a_sandbox(&lab, &t, &format!("works on {works_on}: as it is let in"));
        lab.in_sandbox(&t);
        assert!(lab.row(&t).place.is_some(), "the premise: its place kept");
        in_a_sandbox(&lab, &t, &format!("works on {works_on}: as the hub says so"));
        // Set to that machine's VM, or a provider's sandbox, while it runs.
        lab.set(&t, Some(lab.vm()));
        assert_eq!(pill_record::runtime_of(&lab.w.store, &lab.row(&t)).unwrap(), None, "never the VM it is only set to");
        for provider in [lab.provider.clone(), other_cloud(&mut lab)] {
            lab.set(&t, Some(ExecTarget::Sandbox { provider: provider.clone() }));
            in_a_sandbox(&lab, &t, "never the sandbox it is only set to, which may be another provider's");
        }
        lab.set(&t, Some(lab.on()));

        lab.ends(&t);
        assert_eq!(lab.kept(&t), works_on.then_some(Kept::Sandbox), "works on {works_on}: its turn over");
        if works_on {
            in_a_sandbox(&lab, &t, "its turn over, its work not");
            lab.works(&t, false, None);
            assert_eq!(lab.kept(&t), None, "and its work");
        }
        lab.wanted(&t);
        lab.on_mac(&t, false);
        on_the_machine(&lab, &t);
    }

    // On the machine, by its row too.
    let mut lab = lab();
    let t = lab.thread(Some(lab.on()));
    lab.wanted(&t);
    lab.on_mac(&t, false);
    lab.ends(&t);
    lab.wanted(&t);
    lab.in_sandbox(&t);
    let row = lab.row(&t);
    assert!(row.node.is_some() && !row.turn_in_sandbox, "the premise: {row:?}");
    in_a_sandbox(&lab, &t, "its row naming the machine");
    lab.ends(&t);
    lab.wanted(&t);
    lab.on_mac(&t, false);
    on_the_machine(&lab, &t);
}

/// What a turn in a VM may use is the VM's to its end, on the machine it runs
/// on, whatever its thread is set to since; its next turn's is the machine's.
#[test]
fn a_turn_in_a_vm_keeps_the_vms_runtime_to_its_end() {
    let mut lab = lab();
    let studio: NodeId = made(&lab.w.ok(lab.w.member(), Command::NodePair(NodePair { id: None, name: "Studio".into(), public_key: format!("sha256:{}", "02".repeat(32)) })));
    let report = pill_proto::vm::VmReport { available: true, reason: None, driver: pill_proto::vm::VmDriverKind::VirtualizationFramework, settings: pill_proto::vm::VmSettings::default(), active: Vec::new() };
    lab.w.hub(Command::HubNodeVmReported(NodeVmReported { node: studio.clone(), report })).unwrap();
    let t = lab.thread(Some(lab.vm()));
    lab.wanted(&t);
    lab.on_mac(&t, true);
    let runtime = |lab: &Lab| pill_record::runtime_of(&lab.w.store, &lab.row(&t)).unwrap();
    let in_vm = Some(EffectiveRuntime::Vm { host_node: lab.mac.clone() });
    for target in [Some(lab.vm()), Some(ExecTarget::Vm { node: studio }), Some(ExecTarget::SandboxAuto), None, Some(lab.on())] {
        lab.set(&t, target.clone());
        assert_eq!(runtime(&lab), in_vm, "set to {target:?}");
    }
    lab.ends(&t);
    lab.wanted(&t);
    lab.on_mac(&t, false);
    assert_eq!(runtime(&lab), Some(EffectiveRuntime::Node { node: lab.mac.clone() }));
}

/// A helper still at work in its parent's VM is held there past the parent's
/// turn, while the parent's harness works on, though its own row names only
/// the machine; and in its parent's sandbox the same.
#[test]
fn a_helper_is_held_beside_its_parents_work_past_its_parents_turn() {
    let mut lab = lab();
    let parent = lab.thread(Some(lab.vm()));
    lab.wanted(&parent);
    lab.on_mac(&parent, true);
    lab.set(&parent, Some(lab.on()));
    let helps = lab.helper_of(&parent);
    assert_eq!(lab.row(&helps).target, Some(lab.vm()), "its later turns run in its parent's VM too");
    // Its row as one started before it was given that target.
    let named = |lab: &Lab| Thread { node: Some(lab.mac.clone()), target: None, ..lab.row(&helps) };
    let held = |lab: &Lab| lab.w.store.thread_kept_with_helped(&named(lab)).unwrap();
    assert_eq!(lab.w.store.thread_kept(&named(&lab)).unwrap(), None, "the premise: its row alone says the machine");
    assert_eq!(held(&lab), Some(Kept::Vm), "while its parent's turn runs");
    lab.works(&parent, true, None);
    lab.ends(&parent);
    assert!(lab.row(&parent).turn.is_none() && lab.row(&parent).turn_in_vm, "the premise: the turn over, its work not");
    assert_eq!(held(&lab), Some(Kept::Vm), "past its parent's turn");
    lab.works(&parent, false, None);
    assert_eq!(held(&lab), Some(Kept::Vm), "its parent's work over, its next turn placed nowhere yet");
    lab.wanted(&parent);
    lab.on_mac(&parent, false);
    assert_eq!(held(&lab), None, "its parent on the machine");

    let parent = lab.thread(Some(ExecTarget::SandboxAuto));
    lab.wanted(&parent);
    lab.in_sandbox(&parent);
    let helps = lab.helper_of(&parent);
    let named = Thread { node: Some(lab.mac.clone()), place: None, target: Some(lab.on()), sandbox_provider: None, turn_in_sandbox: false, turn_sandbox_provider: None, ..lab.row(&helps) };
    assert_eq!(lab.w.store.thread_kept(&named).unwrap(), None, "the premise");
    assert_eq!(lab.w.store.thread_kept_with_helped(&named).unwrap(), Some(Kept::Sandbox));
}

/// A turn in a VM whose thread the member set to run on the machine puts no
/// work outside the VM to its end: it starts no thread there, nor moves
/// itself; one it starts with no target named runs in its VM. Its next turn,
/// on the machine, starts one there.
#[test]
fn a_turn_in_a_vm_puts_no_work_outside_it_whatever_its_target_becomes() {
    use pill_proto::targets::VM_CONFINED;
    let mut lab = lab();
    lab.w.ok(lab.w.member(), Command::NodeRemoteCommandsConfigure(NodeRemoteCommandsConfigure { node: lab.mac.clone(), enabled: true }));
    let web = lab.w.project("Web");
    let talk = lab.w.discussion(&web, "Set up");
    let workhorse = lab.w.project_role(&web, ProjectRole::Workhorse);
    lab.set(&talk, Some(lab.vm()));
    lab.wanted(&talk);
    lab.on_mac(&talk, true);
    let create = |target: Option<ExecTarget>| Command::ThreadCreate(ThreadCreate { role: Some(workhorse.clone()), target, ..new_thread(Some(&web), "Print quotes") });
    let refused = |lab: &mut Lab, what: &str, command: Command| {
        let why = lab.w.refused(World::agent(&talk), command);
        assert!(matches!(&why, Rejected::NotAllowed { reason } if reason == VM_CONFINED), "{what}: {why:?}");
    };
    let on = lab.on();
    refused(&mut lab, "the premise: before it is moved", create(Some(on.clone())));
    lab.set(&talk, Some(on.clone()));
    refused(&mut lab, "a thread on the machine", create(Some(on.clone())));
    refused(&mut lab, "a thread in a sandbox", create(Some(ExecTarget::SandboxAuto)));
    refused(&mut lab, "itself moved", Command::ThreadSetTarget(ThreadSetTarget { thread: talk.clone(), target: Some(ExecTarget::SandboxAuto), continue_with: None }));
    let unnamed: ThreadId = made(&lab.w.ok(World::agent(&talk), create(None)));
    assert_eq!(lab.row(&unnamed).target, Some(lab.vm()), "in its own VM");

    lab.ends(&talk);
    lab.wanted(&talk);
    lab.on_mac(&talk, false);
    let there: ThreadId = made(&lab.w.ok(World::agent(&talk), create(Some(on.clone()))));
    assert_eq!(lab.row(&there).target, Some(on));
}

/// A helper's row naming a machine from an earlier turn says nothing of where
/// its parent's harness runs it now: held as its parent is. One the hub placed
/// on that machine itself is there, though it helps a thread in a sandbox and
/// was asked for in the turn that runs; but not while that turn is in a VM of
/// that machine's.
#[test]
fn a_helper_is_on_its_own_node_only_where_the_hub_placed_it() {
    for (in_vm, kept) in [(false, Kept::Sandbox), (true, Kept::Vm)] {
        let mut lab = lab();
        let target = if in_vm { lab.vm() } else { ExecTarget::SandboxAuto };
        let parent = lab.thread(Some(target));
        lab.wanted(&parent);
        if in_vm {
            lab.on_mac(&parent, true);
        } else {
            lab.in_sandbox(&parent);
        }
        let helps = lab.helper_of(&parent);
        let on_mac = Thread { node: Some(lab.mac.clone()), place: None, target: Some(lab.on()), sandbox_provider: None, turn_in_sandbox: false, turn_sandbox_provider: None, ..lab.row(&helps) };
        assert!(on_mac.turn_node.is_none() && on_mac.helper_of_turn.is_some(), "the premise: {on_mac:?}");
        let held = |row: &Thread| lab.w.store.thread_kept_with_helped(row).unwrap();
        // In the turn it was asked for in, or a later task: `helper_again`
        // lets go of the hub's word.
        assert_eq!(held(&on_mac), Some(kept), "its row names a machine from before");
        assert_eq!(held(&Thread { helper_of_turn: None, ..on_mac.clone() }), Some(kept), "with no turn it was asked for in");
        let placed = Thread { turn_node: Some(lab.mac.clone()), ..on_mac };
        assert_eq!(held(&placed), in_vm.then_some(Kept::Vm), "placed by the hub");
        assert_eq!(held(&Thread { helper_of_turn: None, ..placed }), None, "placed by the hub, in no turn of its parent's");
    }
}

/// A turn its node began by itself, which the hub says it found on the
/// machine, is one the hub placed nowhere: work the turn before left in a
/// sandbox, or its parent's harness in a VM there, may run it. So a helper's
/// is held beside whom it helps, where one the hub sends there is not.
#[test]
fn a_turn_its_node_began_is_placed_nowhere_though_the_hub_names_the_machine() {
    for node_begun in [true, false] {
        let mut lab = lab();
        let parent = lab.thread(Some(ExecTarget::SandboxAuto));
        lab.wanted(&parent);
        lab.in_sandbox(&parent);
        let helps = lab.helper_of(&parent);
        lab.in_sandbox(&helps);
        lab.works(&helps, true, Some(lab.provider.clone()));
        lab.ends(&helps);
        lab.set(&helps, Some(lab.on()));
        lab.wanted(&helps);
        let row = lab.row(&helps);
        assert!(row.holds_work && row.turn_in_sandbox && row.turn_unsaid, "the premise: {row:?}");
        for in_vm in [false, true] {
            let said = TurnStart { node: Some(lab.mac.clone()), in_vm, node_begun, ..lab.start(&helps) };
            lab.w.hub(Command::HubTurnStarted(said)).unwrap();
            let row = lab.row(&helps);
            assert_eq!((row.node.as_ref(), row.turn_node.is_some(), row.turn_in_vm), (Some(&lab.mac), !node_begun, in_vm), "{row:?}");
            let kept = match (in_vm, node_begun) {
                (true, _) => Some(Kept::Vm),
                (false, true) => Some(Kept::Sandbox),
                (false, false) => None,
            };
            assert_eq!(lab.with_helped(&helps), kept, "begun by its node: {node_begun}, in a VM: {in_vm}");
        }
    }
}

/// Set to run on the machine while its turn is in the VM there, a thread still
/// does nothing on that machine: it registers no file of it, makes no
/// connection checked on it, and no job runs on it for the thread, whoever
/// starts it. Once a turn of it runs on the machine, none is held from it.
#[test]
fn a_vm_turn_set_to_the_machine_since_reaches_nothing_on_it() {
    let mut lab = lab();
    let t = lab.thread(Some(lab.vm()));
    lab.wanted(&t);
    lab.on_mac(&t, true);
    lab.set(&t, Some(lab.on()));
    let me = World::agent(&t);
    let register = Command::DeliverableRegister(DeliverableRegister {
        name: Some("Notes".into()),
        media_type: Some("text/markdown".into()),
        source: Some(DeliverableSource::Node { node: lab.mac.clone(), place: None, path: "/srv/site/notes.md".into() }),
        ..Default::default()
    });
    let connect: Command = serde_json::from_value(serde_json::json!({ "name": "connection.make", "args": { "name": "tracker", "runs_on": { "on": "kind", "kind": "any" }, "backend": { "type": "mcp", "server": "tracker" }, "summary": "" } })).unwrap();
    let job = Command::JobStart(JobStart { secrets: Default::default(), id: None, thread: t.clone(), command: "ls".into(), place: None, sandbox: None, notify_on_end: None, node: None, folder: None });
    let held = [
        (me.clone(), register, "registers no file on a machine"),
        (me.clone(), connect, "inside an Isolated VM never sends"),
        (me, job.clone(), "run only in its Isolated VM"),
        (lab.w.member(), job, "run only in its Isolated VM"),
    ];
    for (by, command, why) in &held {
        let refused = lab.w.refused(by.clone(), command.clone());
        assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason.contains(why)), "`{}`: {refused:?}", command.name());
    }

    lab.ends(&t);
    lab.wanted(&t);
    lab.on_mac(&t, false);
    for (by, command, why) in held {
        let name = command.name();
        if let Err(refused) = lab.w.send(by, command) {
            assert!(!refused.to_string().contains(why), "`{name}`, on the machine: {refused}");
        }
    }
}

/// A turn a paired node begins is on that node, whatever sandbox is named
/// with it: beside work held in its VM there, it is in the VM too. One begun
/// over a sandbox's link, no node named, is not.
#[test]
fn a_turn_begun_beside_a_vms_work_is_in_the_vm_whatever_sandbox_is_named_with_it() {
    for on_its_node in [true, false] {
        let mut lab = lab();
        let t = lab.thread(Some(lab.vm()));
        lab.wanted(&t);
        lab.on_mac(&t, true);
        lab.works(&t, true, None);
        lab.set(&t, Some(lab.on()));
        lab.ends(&t);
        assert!(lab.row(&t).holds_work && lab.row(&t).turn_in_vm, "the premise: its work goes on in the VM");
        let begun = TurnBegun { thread: t.clone(), person_waiting: false, node: on_its_node.then(|| lab.mac.clone()), sandbox_provider: Some(lab.provider.clone()), sandbox_workspace: None, in_vm: false };
        lab.w.hub(Command::HubTurnBegun(begun)).unwrap();
        let row = lab.row(&t);
        assert_eq!((row.state, row.turn_in_vm, row.turn_off_machines.is_some()), (ThreadState::Running, on_its_node, !on_its_node), "{row:?}");
        assert_eq!(lab.kept(&t), Some(if on_its_node { Kept::Vm } else { Kept::Sandbox }));
    }
}

/// A thread whose last turn ran in an Isolated VM, idle and set to run on the
/// machine since, is held in the VM for what may be left of it there, as one
/// left in a cloud sandbox is, until the hub places a turn of it outside; one
/// a turn is wanted for, or ends placed nowhere, is held still.
#[test]
fn a_thread_left_in_a_vm_is_held_there_until_its_next_turn_is_placed_outside() {
    let mut lab = lab();
    let t = lab.thread(Some(lab.vm()));
    lab.wanted(&t);
    lab.on_mac(&t, true);
    let ran = lab.row(&t).turn;
    lab.set(&t, Some(lab.on()));
    lab.ends(&t);
    let row = lab.row(&t);
    assert!(!row.turn_in_vm && !row.holds_work && row.turn_placed_in_vm.is_some() && row.turn_placed_in_vm == ran, "the premise: only where it was last placed says the VM: {row:?}");
    assert_eq!((lab.kept(&t), lab.with_helped(&t)), (None, Some(Kept::Vm)), "idle");
    lab.wanted(&t);
    assert_eq!(lab.with_helped(&t), Some(Kept::Vm), "its next not placed yet");
    lab.ends(&t);
    assert_eq!(lab.with_helped(&t), Some(Kept::Vm), "its next over, placed nowhere");

    // Begun by its node, which says the VM or not.
    for (in_vm, kept) in [(true, Some(Kept::Vm)), (false, None)] {
        lab.begun(&t, in_vm);
        assert_eq!((lab.row(&t).turn_placed_in_vm.is_some(), lab.with_helped(&t)), (in_vm, kept), "begun in the VM: {in_vm}");
        lab.ends(&t);
        assert_eq!(lab.with_helped(&t), kept, "and that one over");
    }

    lab.set(&t, Some(lab.vm()));
    lab.wanted(&t);
    lab.on_mac(&t, true);
    lab.set(&t, Some(lab.on()));
    lab.ends(&t);
    assert_eq!(lab.with_helped(&t), Some(Kept::Vm), "the premise: left there again");
    lab.wanted(&t);
    lab.on_mac(&t, false);
    assert_eq!(lab.with_helped(&t), None, "placed on the machine");
    lab.ends(&t);
    assert_eq!(lab.with_helped(&t), None, "and between turns");
}

/// A row kept before where its last VM turn was placed was: it reads, says
/// none, and is written without it, so an older hub reads what this one does.
#[test]
fn a_row_from_before_the_last_vm_turn_was_kept_says_none() {
    let mut lab = lab();
    let t = lab.thread(None);
    let row = serde_json::to_value(lab.row(&t)).unwrap();
    assert!(row.get("turn_placed_in_vm").is_none(), "left out where none: {row}");
    let read: Thread = serde_json::from_value(row).unwrap();
    assert_eq!(read.turn_placed_in_vm, None);
}

/// No job runs on the machine for an idle thread its last turn's background
/// work alone holds in a VM: it is told so, and that it ends with that work.
/// One whose turn is in the VM, one set to run there, and one a thread in a VM
/// asks for, are told what they always were.
#[test]
fn a_job_refused_for_work_left_in_a_vm_says_it_is_that_work() {
    let mut lab = lab();
    let t = lab.thread(Some(lab.vm()));
    let job = Command::JobStart(JobStart { secrets: Default::default(), id: None, thread: t.clone(), command: "ls".into(), place: None, sandbox: None, notify_on_end: None, node: None, folder: None });
    let why = |lab: &mut Lab, by: Actor| match lab.w.refused(by, job.clone()) {
        Rejected::NotAllowed { reason } => reason,
        other => panic!("{other:?}"),
    };
    let (member, me) = (lab.w.member(), World::agent(&t));
    let always = "Commands for this thread run only in its Isolated VM";
    lab.wanted(&t);
    lab.on_mac(&t, true);
    lab.works(&t, true, None);
    lab.set(&t, Some(lab.on()));
    assert_eq!(why(&mut lab, member.clone()), always, "its turn is in the VM");
    lab.ends(&t);
    assert!(lab.row(&t).turn_in_vm && lab.row(&t).holds_work, "the premise: only its work is");
    for by in [member.clone(), me] {
        let said = why(&mut lab, by);
        assert!(said.contains("Background work") && said.contains("until it finishes"), "{said}");
    }
    lab.set(&t, Some(lab.vm()));
    assert_eq!(why(&mut lab, member.clone()), always, "set to run in the VM");
    lab.set(&t, Some(lab.on()));
    lab.works(&t, false, None);
    if let Err(refused) = lab.w.send(member, job.clone()) {
        assert!(!refused.to_string().contains("Isolated VM"), "its work over: {refused}");
    }
}

/// A turn let in for one provider's sandbox and set to run in another's before
/// the hub said it placed it: still to be sent, it is refused, nothing
/// written, so it is placed again where the thread runs now. One whose target
/// allows that provider still (`sandbox:auto`, itself named) goes on there.
#[test]
fn a_turn_set_to_another_providers_sandbox_is_not_started_in_the_first() {
    let mut lab = lab();
    let other = other_cloud(&mut lab);
    let of = |provider: &SandboxProviderId| ExecTarget::Sandbox { provider: provider.clone() };
    for (to, starts) in [(of(&other), false), (ExecTarget::SandboxAuto, true), (of(&lab.provider), true), (ExecTarget::SandboxChain { providers: vec![other.clone(), lab.provider.clone()] }, true)] {
        let t = lab.thread(Some(of(&lab.provider)));
        lab.wanted(&t);
        lab.set(&t, Some(to.clone()));
        let before = lab.row(&t);
        let start = TurnStart { message: Some("msg_unsent".into()), sandbox_provider: Some(lab.provider.clone()), ..lab.start(&t) };
        let said = lab.w.hub(Command::HubTurnStarted(start));
        if starts {
            assert!(said.is_ok(), "{to:?}: {said:?}");
            assert_eq!(lab.row(&t).turn_sandbox_provider.as_ref(), Some(&lab.provider), "{to:?}");
        } else {
            assert!(matches!(&said, Err(Rejected::Invalid { reason }) if *reason == format!("{}: {}", pill_record::TURN_PLACEMENT_REFUSED, pill_record::MOVED_OFF_SANDBOX)), "{to:?}: {said:?}");
            assert_eq!(lab.row(&t).rev, before.rev, "nothing written");
            // Its node running it already, it is taken, held in a sandbox.
            lab.in_sandbox(&t);
            assert_eq!(lab.kept(&t), Some(Kept::Sandbox));
        }
        lab.ends(&t);
    }
}

/// A turn in a cloud sandbox whose thread was set to run on the machine since
/// is no turn on that machine: it names no folder there for a thread it
/// starts, its own included. What its harness starts beside it is held in that
/// sandbox with it, but not set to run there: its later turns go to the machine
/// too. Its next turn, on the machine, names its own folder.
#[test]
fn a_sandbox_turn_set_to_the_machine_since_starts_nothing_in_its_folders() {
    // Said while its target allowed the sandbox, or after it did not.
    for said_first in [true, false] {
        let mut lab = lab();
        lab.w.ok(lab.w.member(), Command::NodeRemoteCommandsConfigure(NodeRemoteCommandsConfigure { node: lab.mac.clone(), enabled: true }));
        let web = lab.w.project("Web");
        let folder = "/srv/site";
        let talk: ThreadId = made(&lab.w.ok(lab.w.member(), Command::ThreadCreate(ThreadCreate { folder: Some(folder.into()), target: Some(ExecTarget::SandboxAuto), ..new_thread(Some(&web), "Set up") })));
        lab.wanted(&talk);
        if said_first {
            lab.in_sandbox(&talk);
        }
        lab.set(&talk, Some(lab.on()));
        if !said_first {
            lab.in_sandbox(&talk);
        }
        assert_eq!((lab.row(&talk).turn_in_sandbox, lab.row(&talk).folder.as_deref()), (said_first, Some(folder)), "the premise");
        let on = lab.on();
        let create = |folder: Option<&str>| Command::ThreadCreate(ThreadCreate { folder: folder.map(Into::into), target: Some(on.clone()), ..new_thread(Some(&web), "Print quotes") });
        for named in [folder, "/srv/site/quotes"] {
            let refused = lab.w.refused(World::agent(&talk), create(Some(named)));
            assert!(matches!(&refused, Rejected::NotAllowed { reason } if reason.contains("runs isolated")), "{named}, said first {said_first}: {refused:?}");
        }
        let helps = lab.helper_of(&talk);
        assert_eq!((lab.row(&helps).target, lab.with_helped(&helps)), (None, Some(Kept::Sandbox)), "said first {said_first}");

        lab.ends(&talk);
        lab.wanted(&talk);
        lab.on_mac(&talk, false);
        let made_there: ThreadId = made(&lab.w.ok(World::agent(&talk), create(Some(folder))));
        assert_eq!(lab.row(&made_there).folder.as_deref(), Some(folder), "on the machine, its own");
    }
}
