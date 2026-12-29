//! The gateway every model request goes through.
//!
//! A harness is given one address for model requests. It sends each
//! request there in its provider's own format, with its thread's token as
//! the key. The gateway finds the thread, picks an account, sends the
//! request on, and streams the answer back as it arrives, unchanged.
//!
//! - [`hub`]: what a hub supplies, as traits, and what the gateway tells it.
//! - [`memory`]: in-memory versions of all of it.
//! - [`format`]: the request formats, one small module each.
//! - [`pick`]: picking an account, as one pure function.
//! - [`credentials`]: one renewal of a credential at a time.
//! - [`waits`]: how long each part waits, as one chain.
//! - [`error`]: the gateway's own refusals, and where an answer came from.
//! - [`server`]: the gateway as it runs: its threads and what each does.
//! - [`link`]: the link between the gateway and the hub, both ends: the
//!   six traits asked over one local socket, and a server that is given any
//!   implementation of them.
//! - [`standalone`]: the hub's part as a lone process can supply it, for
//!   the program `pill-gateway`.
//! - [`trial`]: a key tried at its address before its account is added.
//!
//! Inside, and not part of what a hub sees: the clock outside the loops
//! (`watch`), liveness on its own thread (`live`), one request from its
//! arrival to its last byte (`relay`), the client that calls an account
//! (`upstream`), the thread that writes records and reports (`ledger`), and
//! the probe that asks an address that stopped answering on its own
//! (`reprobe`).
//!
//! Nothing here is specific to one person, one kind of work or one tool. A
//! provider's name, a model's name and a harness's name are data.

mod connect;
pub mod credentials;
pub mod error;
pub mod format;
pub mod guard;
pub mod heap;
pub mod hub;
mod ledger;
pub mod link;
mod live;
pub mod memory;
pub mod pick;
mod relay;
mod reprobe;
pub mod server;
pub mod standalone;
pub mod subscription;
pub mod tls;
pub mod trial;
mod upstream;
pub mod usage;
pub mod waits;
mod watch;

pub use ledger::THREAD_NAME as LEDGER_THREAD;
pub use relay::STRIKE_CAUSE;
pub use server::{Config, FailedListener, Gateway, Snapshot};
