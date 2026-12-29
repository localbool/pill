//! Standalone terminals: real, persistent PTY shells on a member's machines
//! and active cloud sandboxes, reached from any client through the hub.
//!
//! Three hops, each its own frames, none of them ever kept in the record:
//!
//! - **client ↔ hub**: a client asks with [`crate::client::Wanted`]'s
//!   `Terminal*` asks and is answered with [`TerminalOpened`],
//!   [`TerminalListed`], [`TerminalSubscribed`], [`TerminalStatusGot`] and
//!   [`TerminalAck`]; a subscribed line is pushed [`TerminalEventFrame`]s as
//!   they come.
//! - **hub ↔ node**: [`HubTerminalFrame`] orders, answered by
//!   [`NodeTerminalFrame::Reply`] under the hub's `req`; a node pushes
//!   [`NodeTerminalFrame::Event`] while the hub has a viewer of that
//!   terminal.
//! - **node ↔ PTY**: the engine's terminals (`portable-pty`), behind the
//!   node's engine seam.
//!
//! A node says [`TERMINAL_PTY_FEATURE`] in its hello; one that does not is
//! never sent a terminal frame, and a client asking for one there is told
//! to update it ([`TERMINAL_NODE_TOO_OLD`]).
//!
//! Output is numbered per terminal (`seq`, from 1). A viewer that comes
//! back names the last `seq` it has (`after_seq`) and is replayed what it
//! lacks from the node's window of the last [`TERMINAL_REPLAY_BYTES`]. A
//! line that cannot keep up is never sent output with a hole in it: it is
//! told [`TerminalEventKind::Lagged`], and resets and subscribes again.

use serde::{Deserialize, Serialize};

use crate::ids::{Millis, NodeId};

/// The node feature: it opens, lists and streams standalone terminals
/// ([`HubTerminalFrame`]). In [`crate::wire::WIRE_FEATURES`].
pub const TERMINAL_PTY_FEATURE: &str = "terminal_pty";

/// The client feature: the client asks for terminals and reads their
/// frames. In [`crate::client::CLIENT_FEATURES`].
pub const TERMINAL_PTY_CLIENT_FEATURE: &str = "terminal_pty";

/// The feature a node says when it reads its machine's clipboard for the
/// owner ([`HubTerminalFrame::ClipboardRead`]), a hub when it asks a node
/// for it ([`crate::client::Wanted::TerminalClipboardRead`]), and a client
/// when it reads the answer. In [`crate::wire::WIRE_FEATURES`] and
/// [`crate::client::CLIENT_FEATURES`]. Only ever read because the owner
/// asked, by a control of theirs: nothing a terminal prints asks for it.
pub const TERMINAL_CLIPBOARD_FEATURE: &str = "terminal_clipboard";

/// The most bytes of text a machine's clipboard is read for (1 MiB): more
/// is refused whole ([`TERMINAL_CLIPBOARD_TOO_LARGE`]), never cut.
pub const TERMINAL_CLIPBOARD_MOST: usize = 1024 * 1024;

/// How long a node gives the machine's clipboard tool: past it the tool is
/// killed ([`TERMINAL_CLIPBOARD_DID_NOT_ANSWER`]).
pub const TERMINAL_CLIPBOARD_WAIT_MS: u64 = 3_000;

/// Why no clipboard was read: it holds no text.
pub const TERMINAL_CLIPBOARD_EMPTY: &str = "This machine's clipboard is empty";

/// Why no clipboard was read: the machine has none to read (no desktop, no
/// tool for it, a cloud sandbox).
pub const TERMINAL_CLIPBOARD_UNAVAILABLE: &str = "This machine's clipboard is unavailable";

/// Why no clipboard was read: it holds more than [`TERMINAL_CLIPBOARD_MOST`].
pub const TERMINAL_CLIPBOARD_TOO_LARGE: &str = "This machine's clipboard holds more than 1 MB";

/// Why no clipboard was read: its tool took longer than
/// [`TERMINAL_CLIPBOARD_WAIT_MS`].
pub const TERMINAL_CLIPBOARD_DID_NOT_ANSWER: &str = "This machine's clipboard did not answer in time";

/// Why no clipboard was read: the machine's node has terminals, and is from
/// before [`TERMINAL_CLIPBOARD_FEATURE`]. It begins as
/// [`TERMINAL_NODE_TOO_OLD`] does, which clients know it by.
pub const TERMINAL_CLIPBOARD_NODE_TOO_OLD: &str = "Update this machine's Pill Node to get its clipboard";

/// Why a terminal can't be opened on a machine whose node is from before
/// [`TERMINAL_PTY_FEATURE`].
pub const TERMINAL_NODE_TOO_OLD: &str = "Update this machine's Pill Node to use the interactive terminal";

/// Why a terminal can't be opened, or typed in, on a paired machine whose
/// member has remote commands off.
pub const TERMINAL_REMOTE_OFF: &str = "Remote commands are off on this machine";

/// Why a terminal can't be reached: the node has none by that id (closed,
/// or gone with its exit long ago).
pub const TERMINAL_NOT_FOUND: &str = "Terminal not found";

/// Why a machine can't be reached for a terminal: it is not connected now.
pub const TERMINAL_MACHINE_OFFLINE: &str = "This machine is offline";

/// The most bytes one [`HubTerminalFrame::Input`] carries, decoded.
pub const TERMINAL_INPUT_MOST: usize = 64 * 1024;

/// The most output bytes one [`TerminalEventKind::Data`] carries, decoded,
/// live or replayed: a node splits what it reads into events no larger.
pub const TERMINAL_EVENT_BYTES_MOST: usize = 64 * 1024;

/// Why input numbered `0` is refused: a viewer numbers its input from 1.
pub const TERMINAL_INPUT_SEQ_ZERO: &str = "A terminal's input is numbered from 1";

/// How long a node gives one of its terminal's orders before it answers
/// [`TERMINAL_DID_NOT_ANSWER`]: a terminal whose program reads nothing
/// never holds up another, or the node's line.
pub const TERMINAL_ORDER_WAIT_MS: u64 = 5_000;

/// Why a terminal's order failed: its PTY did not answer in time.
pub const TERMINAL_DID_NOT_ANSWER: &str = "The terminal did not answer in time";

/// Why input was not written: the terminal's program has read none of
/// what was typed before, and more waits than its node holds.
pub const TERMINAL_INPUT_FULL: &str = "The terminal's program is reading no input";

/// The most output bytes a node keeps of each terminal for replay.
pub const TERMINAL_REPLAY_BYTES: usize = 1024 * 1024;

/// How long the hub waits for each node of a list of every machine's
/// terminals ([`TerminalListReq`] with no node): one slow node never holds
/// the list up.
pub const TERMINAL_LIST_WAIT_MS: u64 = 3_000;

/// Columns a terminal may have.
pub const TERMINAL_COLS_MIN: u16 = 2;
pub const TERMINAL_COLS_MAX: u16 = 500;
/// Rows a terminal may have.
pub const TERMINAL_ROWS_MIN: u16 = 1;
pub const TERMINAL_ROWS_MAX: u16 = 200;

/// `cols` held to what a terminal may have.
pub fn clamp_cols(cols: u16) -> u16 {
    cols.clamp(TERMINAL_COLS_MIN, TERMINAL_COLS_MAX)
}

/// `rows` held to what a terminal may have.
pub fn clamp_rows(rows: u16) -> u16 {
    rows.clamp(TERMINAL_ROWS_MIN, TERMINAL_ROWS_MAX)
}

/// The bytes of a terminal's input, from its base64: refused when it is not
/// strict standard base64 (padded, no whitespace) or decodes to more than
/// [`TERMINAL_INPUT_MOST`].
pub fn decode_input(data_b64: &str) -> Result<Vec<u8>, String> {
    // Four characters of base64 for each three bytes: anything longer than
    // the most input's could never decode to within it.
    if data_b64.len() > TERMINAL_INPUT_MOST.div_ceil(3) * 4 {
        return Err(format!("Terminal input is at most {} KiB", TERMINAL_INPUT_MOST / 1024));
    }
    let bytes = base64_decode_strict(data_b64).ok_or_else(|| "Terminal input is not base64".to_owned())?;
    if bytes.len() > TERMINAL_INPUT_MOST {
        return Err(format!("Terminal input is at most {} KiB", TERMINAL_INPUT_MOST / 1024));
    }
    Ok(bytes)
}

/// Strict standard base64 (RFC 4648 §4, padded): none for anything else,
/// whitespace and URL-safe characters included.
fn base64_decode_strict(text: &str) -> Option<Vec<u8>> {
    fn value(c: u8) -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let bytes = text.as_bytes();
    if !bytes.len().is_multiple_of(4) {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    let (quanta, _) = bytes.as_chunks::<4>();
    let chunks = quanta.len();
    for (i, chunk) in quanta.iter().enumerate() {
        let last = i + 1 == chunks;
        let pad = chunk.iter().rev().take_while(|c| **c == b'=').count();
        if pad > 2 || (pad > 0 && !last) {
            return None;
        }
        let mut n = 0u32;
        for (j, c) in chunk.iter().enumerate() {
            let v = if j >= 4 - pad { 0 } else { value(*c)? };
            n = (n << 6) | u32::from(v);
        }
        let three = [(n >> 16) as u8, (n >> 8) as u8, n as u8];
        // Bits a padded quantum leaves over must be zero (canonical form).
        match pad {
            2 if three[1] != 0 || three[2] != 0 => return None,
            1 if three[2] != 0 => return None,
            _ => {}
        }
        out.extend_from_slice(&three[..3 - pad]);
    }
    Some(out)
}

/// A standalone terminal as its node says it is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalSessionInfo {
    pub id: String,
    pub node: NodeId,
    /// The folder its shell is in now (where it opened, while its node
    /// can't tell, and from a node of before that followed it).
    pub cwd: String,
    /// The shell's name (`zsh`, `bash`, `pwsh`).
    pub shell: String,
    pub cols: u16,
    pub rows: u16,
    /// The title its programs last set, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// The program in its foreground other than its shell (`vim`,
    /// `cargo`), if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<String>,
    /// A program other than its shell runs in its foreground: closing it
    /// would end that program.
    #[serde(default)]
    pub busy: bool,
    /// Its shell has exited; its output is still there to read.
    #[serde(default)]
    pub exited: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    pub created_at: Millis,
    /// The node answers the terminal's own queries (device attributes,
    /// cursor position, colours): a viewer's emulator must not answer them
    /// too.
    #[serde(default)]
    pub host_replies: bool,
    /// Its node reads its machine's clipboard when the owner asks
    /// ([`TERMINAL_CLIPBOARD_FEATURE`]): false from a node before that, and
    /// in a cloud sandbox, which has none.
    #[serde(default)]
    pub clipboard_read: bool,
}

/// What happened in a terminal, pushed live to its viewers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TerminalEventKind {
    /// Output: raw PTY bytes in base64 (they need not be UTF-8).
    Data { seq: u64, data_b64: String },
    /// Its shell exited. The last event of a terminal.
    Exit {
        seq: u64,
        exit_code: i32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signal: Option<String>,
    },
    /// How it stands now, said when that changes.
    Status {
        busy: bool,
        exited: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        program: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
    },
    /// Output from `earliest_seq` on could not be sent this viewer whole:
    /// it resets its screen and subscribes again with no `after_seq`, for
    /// the node's whole replay window. Nothing more of the terminal is sent
    /// it until it does.
    Lagged { earliest_seq: u64 },
    /// The terminal's node went away (`online: false`) or came back. Once
    /// it is back the viewer subscribes again from the last `seq` it has.
    NodeState { online: bool },
    /// Input `viewer_id` numbered `seq` was not written, and never will be:
    /// `reason` says why (remote commands off, the terminal's program reads
    /// no input, the terminal is gone, the write failed). Input sent again
    /// under a number already written is no refusal: it was written once.
    InputRefused { viewer_id: String, seq: u64, reason: String },
    /// An event from a newer node or hub: passed over.
    #[serde(other)]
    Unknown,
}

impl TerminalEventKind {
    /// The output number of a `Data` or `Exit`.
    pub fn seq(&self) -> Option<u64> {
        match self {
            TerminalEventKind::Data { seq, .. } | TerminalEventKind::Exit { seq, .. } => Some(*seq),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------
// Client to hub (inside `Wanted`)
// ---------------------------------------------------------------------------

/// Open a terminal on `node`: a login shell in `cwd` (the machine's home
/// when none; `/workspace` in a sandbox), `cols` × `rows` (held to what a
/// terminal may have).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalOpenReq {
    pub node: NodeId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    pub cols: u16,
    pub rows: u16,
    /// A shell of the member's choosing, by its absolute path.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<String>,
}

// ---------------------------------------------------------------------------
// Hub to client
// ---------------------------------------------------------------------------

/// A terminal opened, for `Wanted::TerminalOpen`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalOpened {
    pub req: u64,
    pub session: TerminalSessionInfo,
}

/// A machine a list of terminals could not hear from, and why.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalNodeNote {
    pub node: NodeId,
    pub reason: String,
}

/// The terminals of one machine or every one, for `Wanted::TerminalList`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalListed {
    pub req: u64,
    pub sessions: Vec<TerminalSessionInfo>,
    /// The machines that did not answer, or can't open terminals.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<TerminalNodeNote>,
}

/// A line subscribed to a terminal, for `Wanted::TerminalSubscribe`. The
/// output it lacks was sent it before this, as events.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalSubscribed {
    pub req: u64,
    pub session: TerminalSessionInfo,
}

/// How a terminal stands, for `Wanted::TerminalStatus`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalStatusGot {
    pub req: u64,
    pub session: TerminalSessionInfo,
}

/// An ask that only needs saying it was taken (input, a resize, an
/// unsubscribe, a close).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalAck {
    pub req: u64,
}

/// The text on a machine's clipboard, for `Wanted::TerminalClipboardRead`:
/// only to the line that asked, kept nowhere, and in no log (its `Debug`
/// says its length alone: it may be a password).
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalClipboardGot {
    pub req: u64,
    pub text: String,
}

impl std::fmt::Debug for TerminalClipboardGot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TerminalClipboardGot").field("req", &self.req).field("bytes", &self.text.len()).finish()
    }
}

/// One terminal's event, to a line that subscribed to it. Kept nowhere.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalEventFrame {
    pub node: NodeId,
    pub terminal_id: String,
    pub event: TerminalEventKind,
}

// ---------------------------------------------------------------------------
// Hub to node, node to hub
// ---------------------------------------------------------------------------

/// What the hub asks of a node's terminals. Each with a `req` is answered by
/// [`NodeTerminalFrame::Reply`] under it; `Input`, `Resize` and
/// `Unsubscribe` are not answered, so typing never waits on the line.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum HubTerminalFrame {
    Open {
        req: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
        cols: u16,
        rows: u16,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        shell: Option<String>,
    },
    List { req: u64 },
    /// The hub has a viewer of the terminal: its live events go to the hub
    /// from now on, and the reply carries the output after `after_seq` the
    /// node still holds (all of it when none).
    Subscribe {
        req: u64,
        terminal_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        after_seq: Option<u64>,
    },
    /// The hub has no viewer of the terminal any longer: its events stay on
    /// the node. The shell keeps running.
    Unsubscribe { terminal_id: String },
    /// Input a viewer numbered: written once, however often it comes.
    ///
    /// The contract: `viewer_id` names one screen of one client for as
    /// long as it types into this terminal, and its `seq`s start at 1 and
    /// only ever grow. Input under a `seq` at or below the last written of
    /// that `viewer_id` is taken as sent again (a reconnect's resend) and
    /// passed over in silence; a screen that starts its numbering over
    /// takes a new `viewer_id`. Input that is not written for any other
    /// reason is said to the viewers as [`TerminalEventKind::InputRefused`].
    Input { terminal_id: String, viewer_id: String, seq: u64, data_b64: String },
    Resize { terminal_id: String, cols: u16, rows: u16 },
    /// End the shell and let go of its output.
    Close { req: u64, terminal_id: String },
    Status { req: u64, terminal_id: String },
    /// The text on the machine's clipboard, for the owner who asked for it.
    /// Sent only to a node that says [`TERMINAL_CLIPBOARD_FEATURE`].
    ClipboardRead { req: u64 },
    /// An order from a newer hub: passed over.
    #[serde(other)]
    Unknown,
}

/// What a node says of its terminals.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum NodeTerminalFrame {
    /// The answer to a [`HubTerminalFrame`] with a `req`.
    Reply { req: u64, reply: TerminalReply },
    /// A terminal's event, while the hub has a viewer of it.
    Event { terminal_id: String, event: TerminalEventKind },
    /// One piece of the output a `Subscribe` under `req` lacks (each at
    /// most [`TERMINAL_EVENT_BYTES_MOST`]), in order, all of them before
    /// its [`NodeTerminalFrame::Reply`]: a replay goes in bounded frames,
    /// never as one.
    Replay { req: u64, terminal_id: String, event: TerminalEventKind },
    /// A frame from a newer node: passed over.
    #[serde(other)]
    Unknown,
}

/// Text read off a machine's clipboard, on its way to the owner who asked:
/// its `Debug` says its length alone (it may be a password).
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ClipboardText(pub String);

impl std::fmt::Debug for ClipboardText {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "ClipboardText({} bytes)", self.0.len())
    }
}

/// A node's answer to one of the hub's terminal orders.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TerminalReply {
    /// `Open`, `Status` and `Close`: the terminal as it stands.
    Session { session: TerminalSessionInfo },
    /// `List`: every terminal the node holds.
    Sessions { sessions: Vec<TerminalSessionInfo> },
    /// `Subscribe`: the terminal, the output after `after_seq` it holds (in
    /// order), and whether that is not all of it (`gap`: output after
    /// `after_seq` is no longer held, so the viewer must start over). A
    /// node of this build sends that output ahead as
    /// [`NodeTerminalFrame::Replay`] pieces and `replay` empty; the hub
    /// takes both.
    Subscribed {
        session: TerminalSessionInfo,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        replay: Vec<TerminalEventKind>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        gap: bool,
    },
    /// `ClipboardRead`: the text on the machine's clipboard.
    Clipboard { text: ClipboardText },
    /// Refused, or failed, in words for the member.
    Failed { error: String },
    /// An answer from a newer node.
    #[serde(other)]
    Unknown,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn node() -> NodeId {
        NodeId::parse("nod_01JD0000000000000000000008").unwrap()
    }

    fn session() -> TerminalSessionInfo {
        TerminalSessionInfo {
            id: "t1".into(),
            node: node(),
            cwd: "/home/a".into(),
            shell: "zsh".into(),
            cols: 80,
            rows: 24,
            title: None,
            program: Some("vim".into()),
            busy: true,
            exited: false,
            exit_code: None,
            created_at: 1_794_873_600_000,
            host_replies: true,
            clipboard_read: true,
        }
    }

    #[test]
    fn sizes_are_held_to_what_a_terminal_may_have() {
        assert_eq!((clamp_cols(0), clamp_cols(80), clamp_cols(9_000)), (2, 80, 500));
        assert_eq!((clamp_rows(0), clamp_rows(24), clamp_rows(9_000)), (1, 24, 200));
    }

    #[test]
    fn input_is_strict_base64_and_at_most_64_kib() {
        assert_eq!(decode_input("aGk=").unwrap(), b"hi");
        assert_eq!(decode_input("AwQ=").unwrap(), [3, 4]);
        assert_eq!(decode_input("").unwrap(), b"");
        assert_eq!(decode_input("YWJj").unwrap(), b"abc");
        for bad in ["aGk", "aG k=", "aGk=\n", "a-_=", "a===", "aG=k", "aGl=", "====", "YQ=a"] {
            assert!(decode_input(bad).is_err(), "{bad:?}");
        }
        let most = "QUFB".repeat(TERMINAL_INPUT_MOST / 3) + "QQ==";
        assert_eq!(decode_input(&most).unwrap().len(), TERMINAL_INPUT_MOST / 3 * 3 + 1);
        let over = "QUFB".repeat(TERMINAL_INPUT_MOST / 3 + 1);
        assert!(decode_input(&over).unwrap_err().contains("64 KiB"));
    }

    #[test]
    fn the_hubs_orders_and_the_nodes_frames_read_back_as_written() {
        let orders = [
            HubTerminalFrame::Open { req: 1, cwd: Some("~/src".into()), cols: 80, rows: 24, shell: None },
            HubTerminalFrame::List { req: 2 },
            HubTerminalFrame::Subscribe { req: 3, terminal_id: "t1".into(), after_seq: Some(9) },
            HubTerminalFrame::Unsubscribe { terminal_id: "t1".into() },
            HubTerminalFrame::Input { terminal_id: "t1".into(), viewer_id: "v".into(), seq: 4, data_b64: "aGk=".into() },
            HubTerminalFrame::Resize { terminal_id: "t1".into(), cols: 100, rows: 30 },
            HubTerminalFrame::Close { req: 5, terminal_id: "t1".into() },
            HubTerminalFrame::Status { req: 6, terminal_id: "t1".into() },
            HubTerminalFrame::ClipboardRead { req: 7 },
        ];
        for order in orders {
            let text = serde_json::to_string(&order).unwrap();
            assert_eq!(serde_json::from_str::<HubTerminalFrame>(&text).unwrap(), order, "{text}");
        }
        let frames = [
            NodeTerminalFrame::Reply { req: 1, reply: TerminalReply::Session { session: session() } },
            NodeTerminalFrame::Reply { req: 2, reply: TerminalReply::Sessions { sessions: vec![session()] } },
            NodeTerminalFrame::Reply {
                req: 3,
                reply: TerminalReply::Subscribed { session: session(), replay: vec![TerminalEventKind::Data { seq: 10, data_b64: "aGk=".into() }], gap: true },
            },
            NodeTerminalFrame::Reply { req: 4, reply: TerminalReply::Failed { error: TERMINAL_REMOTE_OFF.into() } },
            NodeTerminalFrame::Reply { req: 7, reply: TerminalReply::Clipboard { text: ClipboardText("a\nb".into()) } },
            NodeTerminalFrame::Event { terminal_id: "t1".into(), event: TerminalEventKind::Exit { seq: 11, exit_code: 130, signal: Some("SIGINT".into()) } },
            NodeTerminalFrame::Event { terminal_id: "t1".into(), event: TerminalEventKind::InputRefused { viewer_id: "tab".into(), seq: 4, reason: TERMINAL_INPUT_FULL.into() } },
            NodeTerminalFrame::Replay { req: 3, terminal_id: "t1".into(), event: TerminalEventKind::Data { seq: 9, data_b64: "aGk=".into() } },
        ];
        for frame in frames {
            let text = serde_json::to_string(&frame).unwrap();
            assert_eq!(serde_json::from_str::<NodeTerminalFrame>(&text).unwrap(), frame, "{text}");
        }
    }

    #[test]
    fn what_a_newer_side_says_reads_as_unknown() {
        assert_eq!(serde_json::from_value::<HubTerminalFrame>(json!({"op": "detach_all", "req": 1})).unwrap(), HubTerminalFrame::Unknown);
        assert_eq!(serde_json::from_value::<NodeTerminalFrame>(json!({"op": "bell", "terminal_id": "t"})).unwrap(), NodeTerminalFrame::Unknown);
        assert_eq!(serde_json::from_value::<TerminalReply>(json!({"kind": "moved", "to": "x"})).unwrap(), TerminalReply::Unknown);
        assert_eq!(serde_json::from_value::<TerminalEventKind>(json!({"kind": "bell"})).unwrap(), TerminalEventKind::Unknown);
    }

    /// What was on a clipboard is in no log, whatever prints a frame of it;
    /// a terminal from a node before it says it can't be read there.
    #[test]
    fn a_clipboards_text_is_never_printed_and_an_older_node_reads_none() {
        let secret = "hunter2-\u{e9}";
        let reply = NodeTerminalFrame::Reply { req: 7, reply: TerminalReply::Clipboard { text: ClipboardText(secret.into()) } };
        assert_eq!(serde_json::to_value(&reply).unwrap(), json!({"op": "reply", "req": 7, "reply": {"kind": "clipboard", "text": secret}}));
        let got = TerminalClipboardGot { req: 7, text: secret.into() };
        for said in [format!("{reply:?}"), format!("{got:?}"), format!("{:#?}", crate::client::FeedFrame::TerminalClipboard(got.clone()))] {
            assert!(!said.contains("hunter2"), "{said}");
            assert!(said.contains(&secret.len().to_string()), "{said}");
        }
        let mut older = serde_json::to_value(session()).unwrap();
        older.as_object_mut().unwrap().remove("clipboard_read");
        assert!(!serde_json::from_value::<TerminalSessionInfo>(older).unwrap().clipboard_read);
        assert!(crate::wire::WIRE_FEATURES.contains(&TERMINAL_CLIPBOARD_FEATURE));
        assert!(crate::client::CLIENT_FEATURES.contains(&TERMINAL_CLIPBOARD_FEATURE));
    }

    #[test]
    fn events_are_written_as_the_client_reads_them() {
        let data = TerminalEventKind::Data { seq: 3, data_b64: "aGk=".into() };
        assert_eq!(serde_json::to_value(&data).unwrap(), json!({"kind": "data", "seq": 3, "data_b64": "aGk="}));
        assert_eq!(data.seq(), Some(3));
        let status = TerminalEventKind::Status { busy: false, exited: false, program: None, cwd: None, title: None };
        assert_eq!(serde_json::to_value(&status).unwrap(), json!({"kind": "status", "busy": false, "exited": false}));
        assert_eq!(status.seq(), None);
        assert_eq!(serde_json::to_value(TerminalEventKind::Lagged { earliest_seq: 7 }).unwrap(), json!({"kind": "lagged", "earliest_seq": 7}));
        assert_eq!(serde_json::to_value(TerminalEventKind::NodeState { online: false }).unwrap(), json!({"kind": "node_state", "online": false}));
        let refused = TerminalEventKind::InputRefused { viewer_id: "tab".into(), seq: 3, reason: TERMINAL_REMOTE_OFF.into() };
        assert_eq!(serde_json::to_value(&refused).unwrap(), json!({"kind": "input_refused", "viewer_id": "tab", "seq": 3, "reason": TERMINAL_REMOTE_OFF}));
        assert_eq!(refused.seq(), None, "a refusal is no output");
    }
}
