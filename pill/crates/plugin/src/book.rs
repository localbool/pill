//! What the host needs from the record, and no more: the channels it runs,
//! the secrets they name, and where what they receive and how they are
//! goes. The record's `plugin` and `channel` rows stand behind this trait;
//! a test stands a list in for them.

use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::time::Duration;

use serde_json::Value;

use crate::manifest::Permissions;
use crate::protocol::{Health, Membership, Received, Status, Target, Typing};

pub type Fut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Where a package comes from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Source {
    /// Shipped with pill.dev: the only packages believed `built_in`.
    BuiltIn,
    File,
    Git,
    Url,
    /// Written by an agent in a thread of the workspace.
    MadeHere,
}

/// One configured channel: a plugin, its settings, the names of its
/// secrets, and what its member approved.
#[derive(Clone, Debug)]
pub struct ChannelSpec {
    pub id: String,
    /// The installed package's folder.
    pub package: PathBuf,
    pub source: Source,
    /// What the member approved at install: never more than the manifest
    /// asks, and the host gives no more than this.
    pub approved: Permissions,
    pub settings: Value,
    /// The manifest's auth names, each to the name of a kept secret.
    pub secrets: Vec<(String, String)>,
    /// The channel's own line, when it has one: the number it sends from,
    /// or the speaker it speaks on.
    pub own_address: Option<Target>,
    /// A folder of its own it may write in.
    pub data_dir: PathBuf,
}

pub trait Book: Send + Sync {
    /// The channels to run.
    fn channels(&self) -> Fut<'_, Result<Vec<ChannelSpec>, String>>;
    /// A kept secret's value, by its name. Asked only to configure.
    fn secret(&self, name: &str) -> Option<String>;
    /// What a channel received, to become a message in its thread.
    fn received(&self, channel: &str, received: Received) -> Fut<'_, Result<(), String>>;
    /// How a channel is: each time that changes, and each time it is asked
    /// (on the host's cadence, at start, after a failed send). `next`: how
    /// long until it is asked again, when an ask is due.
    fn health(&self, channel: &str, health: Health, next: Option<Duration>) -> Fut<'_, ()>;
    /// The public address webhooks for a channel are posted to, when the
    /// hub has one.
    fn webhook_url(&self, _channel: &str) -> Option<String> {
        None
    }
    /// Whether a channel is one of [`Book::channels`] and may take webhooks
    /// (its approved permissions say so), running or not: asked when a
    /// webhook comes for a channel that is not running, to tell one still to
    /// start from one there is not. True when the record cannot be read: the
    /// provider asks again, rather than take the channel as gone.
    fn takes_webhooks(&self, channel: &str) -> Fut<'_, bool> {
        let channel = channel.to_owned();
        Box::pin(async move { self.channels().await.map_or(true, |all| all.iter().any(|spec| spec.id == channel && spec.approved.public_webhook)) })
    }
    /// Spec 2: a message's fate, as the provider told it.
    fn status(&self, _channel: &str, _status: Status) -> Fut<'_, ()> {
        Box::pin(async {})
    }
    /// Spec 2: a group's members or name, as last seen.
    fn membership(&self, _channel: &str, _membership: Membership) -> Fut<'_, ()> {
        Box::pin(async {})
    }
    /// Spec 2: someone typing, or stopped. Only from a plugin that emits
    /// typing.
    fn typing(&self, _channel: &str, _typing: Typing) -> Fut<'_, ()> {
        Box::pin(async {})
    }
    /// Spec 2: from when a backfill the host starts itself (a webhook it
    /// could not verify said something came) asks; none when nothing has
    /// come in on the channel yet.
    fn backfill_since(&self, _channel: &str) -> Fut<'_, Option<i64>> {
        Box::pin(async { None })
    }
    /// The host this book serves, given once when the host is made, so the
    /// book can ask the plugins for what it needs (`fetch_media`).
    fn bound(&self, _host: std::sync::Weak<crate::host::Host>) {}
}
