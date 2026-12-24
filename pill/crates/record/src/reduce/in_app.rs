//! The In-app channel (`dev.pill.inapp`), the record's part.
//!
//! The member texts his assistant right inside Pill: no plugin runs it and
//! nothing of it leaves the hub. Added, it is his assistant line like any
//! other (`assistant`, reached at his own address, written in `texting`),
//! never one being set up. What he sends on it (`channel.in_app_send`) goes
//! the way a message on any of his lines goes (`channel::received`), into
//! his assistant thread at once, under an id of its own (`inapp_…`) that
//! the thread may answer, react to or quote; and is kept on that thread
//! (`channel.in_app_received`) with its files and the message it answers,
//! so the chat reads it back. A tapback he puts on a message
//! (`channel.in_app_react`) is kept there too and told to the thread as a
//! reaction on a line is.

use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

use crate::ctx::{self, conflict, invalid, not_allowed, Ctx, R};

/// The most files one message carries.
const FILES_MOST: usize = 10;
/// The longest an id named (`reply_to`, `message_id`, `client_msg_id`) is.
const ID_MOST: usize = 128;
/// The longest an emoji given for a tapback is, in characters.
const EMOJI_MOST: usize = 8;

/// The member's own address on his In-app channel.
pub(crate) fn member_address(member: &MemberId) -> ChannelAddress {
    ChannelAddress { kind: "user_id".into(), address: format!("member:{member}") }
}

/// A `channel.add` of the In-app plugin, as the record keeps it: the
/// member's assistant line at his own address, written in `texting`, with
/// notifications, typing and tapbacks on unless he said otherwise; never
/// set up, never run at a place and never given a secret. One a member.
/// None for any other plugin's.
pub(crate) fn added(ctx: &Ctx, a: &ChannelAdd) -> R<Option<ChannelAdd>> {
    if !a.plugin.as_deref().is_some_and(is_in_app_plugin) {
        return Ok(None);
    }
    let Some(member) = ctx.actor.member().cloned() else {
        return not_allowed("an In-app channel is a member's own");
    };
    if ctx.list::<Channel>("1", &[])?.iter().any(|c| c.is_in_app() && c.member.as_ref() == Some(&member)) {
        return conflict("you have an In-app channel already");
    }
    let mut add = a.clone();
    add.assistant = true;
    add.setting_up = false;
    add.place = None;
    add.secrets.clear();
    add.own_address = None;
    add.member_address = Some(member_address(&member));
    add.style.get_or_insert(ChannelStyle { preset: StylePreset::Texting, instructions: None });
    for key in ["notifications", "typing_indicators", "reactions"] {
        add.settings.adapter.entry(key).or_insert(json!(true));
    }
    Ok(Some(add))
}

/// The In-app channel moved on: its row is written again, so every screen
/// reading the chat reads it again on that alone, and never on its
/// thread's progress. Nothing for any other channel.
pub(crate) fn touch(ctx: &mut Ctx, channel: &str) -> R<()> {
    if let Some(mut row) = ctx.get::<Channel>(channel)? {
        if row.is_in_app() {
            ctx.put(&mut row)?;
        }
    }
    Ok(())
}

/// What the assistant sent on the In-app channel went out: kept whole on
/// the thread that sent it (`channel.in_app_delivered`, never compacted),
/// with the ids the chat knows each message and file by and what each
/// said, and the channel's row moved on.
pub(crate) fn delivered(ctx: &mut Ctx, row: RowRef, a: &ChannelDelivered) -> R<()> {
    let in_app = ctx.get::<Channel>(&a.channel)?.is_some_and(|c| c.is_in_app());
    if !in_app || a.ids.is_empty() {
        return Ok(());
    }
    // Sealed work never writes there (`sealed_wall`): one told of all the
    // same (sent before its project was sealed) is never copied out to
    // the chat, which an open thread reads, nor pushed.
    if let Some(sender) = a.thread.as_ref() {
        if let Some(sender) = super::registry::any_thread(ctx.conn, sender.as_str())? {
            if walled(ctx, &sender)? {
                return Ok(());
            }
        }
    }
    // Kept where the chat is read, whichever thread sent it: the assistant
    // thread's own, a routine's run, a helper or Hive.
    let row = chat_row(ctx, row)?;
    ctx.emit(
        EventKind::ChannelInAppDelivered,
        row,
        json!({ "channel": a.channel, "send": a.send, "thread": a.thread, "ids": a.ids, "previews": a.previews, "at": ctx.now }),
    );
    seed_read_marks(ctx, &a.channel)?;
    touch(ctx, &a.channel)
}

/// The first In-app delivery a member's read mark sees sets it just before
/// itself: what came before (the chat's history from before the mark was
/// kept) never reads as unread, and what comes from now on does. Only a
/// member with no mark yet, and quietly: no event, so nothing is taken off
/// his devices. The channel's member, else (an older row naming none)
/// every member not revoked.
fn seed_read_marks(ctx: &mut Ctx, channel: &str) -> R<()> {
    let Some(line) = ctx.get::<Channel>(channel)? else { return Ok(()) };
    let members: Vec<Member> = match &line.member {
        Some(member) => ctx.get::<Member>(member.as_str())?.into_iter().collect(),
        None => ctx.list::<Member>("1", &[])?,
    };
    let seed = ctx.now - 1;
    for mut member in members.into_iter().filter(|m| !m.revoked && m.in_app_read_at.is_none()) {
        member.in_app_read_at = Some(seed);
        ctx.put(&mut member)?;
    }
    Ok(())
}

/// `member.mark_in_app_read`: the member has read his In-app chat up to
/// `read_at`, kept on his own member row so every device of his reads the
/// same unread count. Only ever the acting member's own row. A time ahead
/// of the hub's clock is kept as now (a device's clock running fast never
/// marks read what has not come yet); the mark only moves forward, so a
/// late or repeated mark from a slower device is skipped.
pub(crate) fn mark_read(ctx: &mut Ctx, a: &MemberMarkInAppRead) -> R<Output> {
    let member = ctx.member("member.mark_in_app_read")?;
    if a.read_at < 0 {
        return invalid("`read_at` is a time in milliseconds, never negative");
    }
    let mut row: Member = ctx.need(member.as_str())?;
    if row.revoked {
        return invalid("a revoked member marks nothing read");
    }
    let read_at = a.read_at.min(ctx.now);
    if row.in_app_read_at.is_some_and(|held| held >= read_at) {
        return Ok(Output::Skipped { reason: "already read that far".into() });
    }
    row.in_app_read_at = Some(read_at);
    ctx.put(&mut row)?;
    ctx.emit(EventKind::MemberInAppRead, ctx::row_ref(&row), json!({ "member": member, "read_at": read_at }));
    Ok(Output::Done)
}

/// The row the In-app chat is kept on: the member's assistant thread, else
/// (none yet) `fallback`, where it was said.
fn chat_row(ctx: &Ctx, fallback: RowRef) -> R<RowRef> {
    let Some(thread) = ctx.get::<Workspace>(WORKSPACE_KEY)?.and_then(|w| w.assistant_thread) else { return Ok(fallback) };
    Ok(match ctx.get::<Thread>(thread.as_str())? {
        Some(row) => ctx::row_ref(&row),
        None => fallback,
    })
}

/// Where a change on a channel (a tapback, an edit, a message taken back)
/// is kept: on the In-app channel, the chat's own row ([`chat_row`]),
/// whichever thread made it; on any other, `row`.
/// A thread of sealed work changes nothing there ([`sealed_wall`]).
pub(crate) fn row_for(ctx: &Ctx, channel: &Channel, row: RowRef) -> R<RowRef> {
    if channel.is_in_app() {
        if let Actor::Thread { thread } = &ctx.actor {
            if let Some(thread) = super::registry::any_thread(ctx.conn, thread.as_str())? {
                sealed_wall(ctx, channel, &thread)?;
            }
        }
        return chat_row(ctx, row);
    }
    Ok(row)
}

/// What a thread of sealed work is told when it would write on the In-app
/// channel: the chat is kept on the member's assistant thread, outside
/// every sealed compartment, so nothing of sealed work goes there, however
/// the channel's reach is set. Names no project.
pub(crate) const SEALED_REFUSED: &str =
    "this thread's work is in a sealed compartment: the In-app chat is kept outside it, on the member's assistant thread, so nothing is written there from sealed work; reach the member on another line";

/// Whether a thread's work has a side in a sealed compartment: its own
/// project's, its root's, or one between (a helper under sealed work, a
/// straddler). Such work never writes on the In-app channel.
pub(crate) fn walled(ctx: &Ctx, thread: &Thread) -> R<bool> {
    Ok(super::reach::reaching(ctx, thread)?.sealed())
}

/// A thread's write on `channel` (a send, a tapback, an edit, a message
/// taken back): refused on the In-app channel from sealed work
/// ([`walled`]), which would else copy it onto the member's open assistant
/// thread, read back by it, and push its words unredacted. Any other
/// channel, and any thread of open work, passes.
pub(crate) fn sealed_wall(ctx: &Ctx, channel: &Channel, thread: &Thread) -> R<()> {
    if channel.is_in_app() && walled(ctx, thread)? {
        return not_allowed(SEALED_REFUSED);
    }
    Ok(())
}

/// A `channel.update` that would make an In-app channel something else, or
/// another channel an In-app one, skipping how one is added: refused.
pub(crate) fn update_fits(row: &Channel, a: &ChannelUpdate) -> R<()> {
    let onto = a.plugin.as_deref().map(str::trim).filter(|id| !id.is_empty());
    if !row.is_in_app() {
        if onto.is_some_and(is_in_app_plugin) {
            return invalid("an In-app channel is added as one (`channel.add` with `dev.pill.inapp`), never switched to");
        }
        return Ok(());
    }
    if onto.is_some_and(|id| !is_in_app_plugin(id)) {
        return invalid(format!("{} is the In-app channel: remove it and add another channel instead", row.name));
    }
    if a.place.is_some() {
        return invalid(format!("{} runs in the hub itself, never at a place", row.name));
    }
    if a.assistant == Some(false) {
        return invalid(format!("{} is always the member's assistant line", row.name));
    }
    if a.own_address.is_some() || a.member_address.is_some() {
        return invalid(format!("{}'s addresses are the member's own, set when it is added", row.name));
    }
    if a.setting_up == Some(true) {
        return invalid(format!("{} is never set up", row.name));
    }
    Ok(())
}

/// The caller, a member.
fn caller(ctx: &Ctx) -> R<MemberId> {
    match ctx.actor.member() {
        Some(member) => Ok(member.clone()),
        None => not_allowed("only the member texts on his In-app channel"),
    }
}

/// His In-app channel by its name: one on the In-app plugin, his own (or
/// one no member added), and on.
fn line(ctx: &Ctx, name: &str, member: &MemberId) -> R<Channel> {
    let channel: Channel = ctx.need(name.trim())?;
    if !channel.is_in_app() {
        return invalid(format!("{} is not an In-app channel", channel.name));
    }
    if channel.member.as_ref().is_some_and(|of| of != member) {
        return not_allowed(format!("{} is another member's", channel.name));
    }
    if channel.line.paused {
        return conflict(format!("{} is paused", channel.name));
    }
    Ok(channel)
}

/// An id named in a field: trimmed, on one line and short; left out or
/// blank, none.
fn id_in(value: Option<&str>, field: &str) -> R<Option<String>> {
    let Some(id) = value.map(str::trim).filter(|id| !id.is_empty()) else { return Ok(None) };
    if id.chars().count() > ID_MOST || id.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return invalid(format!("`{field}` is an id of at most {ID_MOST} characters, with no spaces"));
    }
    Ok(Some(id.to_owned()))
}

/// Whether one of the channel's own switches (`notifications`,
/// `typing_indicators`, `reactions`) is on: left out, it is.
pub fn switched_on(channel: &Channel, key: &str) -> bool {
    channel.settings.adapter.get(key).and_then(serde_json::Value::as_bool).unwrap_or(true)
}

/// `channel.in_app_send`: what the member texts his assistant, into his
/// assistant thread as any line's message goes (debounced by nothing), and
/// kept there for the chat.
pub(crate) fn send(ctx: &mut Ctx, a: &ChannelInAppSend) -> R<Output> {
    let member = caller(ctx)?;
    let channel = line(ctx, &a.channel, &member)?;
    let text = a.text.trim();
    if text.is_empty() && a.attachments.is_empty() {
        return invalid("nothing to send: give its words, or a file");
    }
    if a.attachments.len() > FILES_MOST {
        return invalid(format!("a message carries at most {FILES_MOST} files"));
    }
    // The hub said what it keeps of each file named, in order: a file it
    // does not keep (or one not named) is never passed on.
    if a.stored.len() != a.attachments.len() || a.stored.iter().zip(&a.attachments).any(|(kept, named)| &kept.id != named) {
        return invalid("a file named is not one this hub keeps");
    }
    let reply_to = id_in(a.reply_to.as_deref(), "reply_to")?;
    let client_msg_id = id_in(a.client_msg_id.as_deref(), "client_msg_id")?;
    let message_id = format!("inapp_{}", ctx.ids.ulid(ctx.now));
    let from = channel.member_address.clone().unwrap_or_else(|| member_address(&member));
    let mut received = ChannelReceived::text(channel.name.clone(), from, text, ctx.now);
    received.id = Some(message_id.clone());
    received.attachments = a.stored.clone();
    received.reply_to = reply_to.clone();
    if let Output::Skipped { reason } = super::channel::received(ctx, &received)? {
        return conflict(reason);
    }
    let thread = super::channel::assistant_thread(ctx, &member)?;
    let row: Thread = ctx.need(thread.as_str())?;
    let files: Vec<serde_json::Value> = a
        .stored
        .iter()
        .map(|kept| json!({ "id": kept.id, "name": kept.name, "media_type": kept.mime, "image": kept.class == AttachmentClass::Image }))
        .collect();
    ctx.emit(
        EventKind::ChannelInAppReceived,
        ctx::row_ref(&row),
        json!({
            "channel": channel.name,
            "message_id": message_id,
            "text": text,
            "attachments": files,
            "reply_to": reply_to,
            "client_msg_id": client_msg_id,
            "at": ctx.now,
        }),
    );
    Ok(Output::ChannelInAppSent { channel: channel.name, thread, message_id, at: ctx.now })
}

/// A tapback by name, or one emoji as it is.
fn tapback(emoji: &str) -> R<String> {
    let emoji = emoji.trim();
    let named = emoji.to_ascii_lowercase();
    if IN_APP_TAPBACKS.contains(&named.as_str()) {
        return Ok(named);
    }
    if emoji.is_empty() || emoji.chars().count() > EMOJI_MOST || emoji.chars().any(|c| c.is_control() || c.is_whitespace() || c.is_ascii_alphanumeric()) {
        return invalid(format!("a tapback is one of {}, or one emoji", IN_APP_TAPBACKS.join(", ")));
    }
    Ok(emoji.to_owned())
}

/// `channel.in_app_react`: a tapback the member puts on a message of his
/// In-app channel, or takes off; one put on is told to his assistant as a
/// reaction on a line is.
pub(crate) fn react(ctx: &mut Ctx, a: &ChannelInAppReact) -> R<Output> {
    let member = caller(ctx)?;
    let channel = line(ctx, &a.channel, &member)?;
    if !switched_on(&channel, "reactions") {
        return conflict(format!("tapbacks are off on {}", channel.name));
    }
    let Some(message_id) = id_in(Some(&a.message_id), "message_id")? else {
        return invalid("`message_id` names no message");
    };
    if !message_id.starts_with("inapp_") {
        return invalid(format!("{message_id} is no message of {}", channel.name));
    }
    let emoji = tapback(&a.emoji)?;
    let thread = super::channel::assistant_thread(ctx, &member)?;
    let row: Thread = ctx.need(thread.as_str())?;
    ctx.emit(
        EventKind::ChannelReacted,
        ctx::row_ref(&row),
        json!({
            "channel": channel.name,
            "message_id": message_id,
            "emoji": emoji,
            "by": "member",
            "remove": a.remove,
            "at": ctx.now,
        }),
    );
    touch(ctx, &channel.name)?;
    if a.remove {
        // Nothing is told the thread.
        return Ok(Output::Done);
    }
    let from = channel.member_address.clone().unwrap_or_else(|| member_address(&member));
    let mut received = ChannelReceived::text(channel.name.clone(), from, format!("(reaction {emoji} to {message_id})"), ctx.now);
    received.event = InboundEvent::Reaction;
    received.id = Some(format!("inapp_{}", ctx.ids.ulid(ctx.now)));
    // Told to no turn (skipped), it is kept all the same.
    super::channel::received(ctx, &received)?;
    Ok(Output::Done)
}
