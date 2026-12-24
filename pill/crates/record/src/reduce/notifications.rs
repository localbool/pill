//! Notifications as the record keeps them: a member's own choices (on his
//! member row), a project's *Can notify you* (on its settings), a device's
//! push registration (what it is, never its token nor its key), and a
//! member's ask for a test notification. What reaches a device, and when,
//! is the hub's (`pill-hub`'s `notifications`), from the events these emit.

use pill_proto::notifications::{DevicePushMeta, DeviceSetPushMeta, MemberSetNotificationPrefs, NotificationsTest, ProjectNotificationPolicy, ProjectSetNotifications};
use pill_proto::*;
use serde_json::json;

use crate::ctx::{self, invalid, not_allowed, Ctx, R};

/// A member changed his own notification choices: kept on his own member
/// row, which every device of his reads (`member.notification_prefs_set`).
/// Only ever the acting member's own row. A patch; nothing changed, nothing
/// is written.
pub(crate) fn set_member_prefs(ctx: &mut Ctx, a: &MemberSetNotificationPrefs) -> R<Output> {
    let member = ctx.member("member.set_notification_prefs")?;
    let mut row: Member = ctx.need(member.as_str())?;
    if row.revoked {
        return invalid("revoked member cannot change notification choices");
    }
    if a.is_empty() {
        return Ok(Output::Skipped { reason: "no choice given".into() });
    }
    // A zone the time zone database does not know would put quiet hours
    // in UTC, hours off the member's own: refused, as `workspace.set_timezone` does.
    if let Some(zone) = a.quiet_hours.as_ref().and_then(|q| q.timezone.as_deref()).map(str::trim).filter(|z| !z.is_empty()) {
        if !crate::zone::known(zone) {
            return invalid(format!("`{zone}` is not a time zone the time zone database knows; use a name such as `Asia/Dubai`, `auto` for the hub's machine's, or leave it out for the workspace's"));
        }
    }
    let prefs = match pill_proto::notifications::apply_patch(row.notification_prefs.as_ref(), a) {
        Ok(prefs) => prefs,
        Err(reason) => return invalid(reason),
    };
    if prefs == row.notification_prefs {
        return Ok(Output::Skipped { reason: "the choices are already so".into() });
    }
    row.notification_prefs = prefs;
    ctx.put(&mut row)?;
    ctx.emit(EventKind::MemberNotificationPrefsSet, ctx::row_ref(&row), json!({}));
    Ok(Output::Done)
}

/// A project's *Can notify you* and its agents' pings, by the member.
pub(crate) fn set_project(ctx: &mut Ctx, a: &ProjectSetNotifications) -> R<Output> {
    ctx.member("project.set_notifications")?;
    let mut row: Project = ctx.need(a.project.as_str())?;
    if a.can_notify.is_none() && a.agent_pings_enabled.is_none() {
        return Ok(Output::Skipped { reason: "no choice given".into() });
    }
    let mut policy = row.settings.notifications.clone().unwrap_or_default();
    if let Some(can) = a.can_notify {
        policy.can_notify = can;
    }
    if let Some(pings) = a.agent_pings_enabled {
        policy.agent_pings_enabled = pings;
    }
    let kept = (policy != ProjectNotificationPolicy::default()).then_some(policy.clone());
    if kept == row.settings.notifications {
        return Ok(Output::Skipped { reason: "the project is already so".into() });
    }
    row.settings.notifications = kept;
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::ProjectNotificationsSet,
        ctx::row_ref(&row),
        json!({ "can_notify": policy.can_notify, "agent_pings_enabled": policy.agent_pings_enabled }),
    );
    Ok(Output::Done)
}

/// Whether a push key id is as kept: 16 lowercase hex characters.
fn key_id_ok(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// A member turns one of his own devices' pushes on or off, or lets its
/// registration go. What a registration is (`meta`) is the hub's alone.
pub(crate) fn set_device(ctx: &mut Ctx, a: &DeviceSetPushMeta) -> R<Output> {
    let member = ctx.member("device.set_push_meta")?;
    let row: Device = ctx.need(a.device.as_str())?;
    if row.member.as_ref() != Some(&member) {
        return not_allowed(format!("{} is not your device", row.name));
    }
    if a.meta.is_some() {
        return invalid("a push registration is kept by the hub as the device registers: send `enabled` or `clear`");
    }
    apply_device(ctx, row, a)
}

/// The hub keeps a device's push registration as it registers on its own
/// line, or lets it go (unregistered, or its token refused by the relay).
pub(crate) fn hub_device(ctx: &mut Ctx, a: &DeviceSetPushMeta) -> R<Output> {
    let row: Device = ctx.need(a.device.as_str())?;
    apply_device(ctx, row, a)
}

fn apply_device(ctx: &mut Ctx, mut row: Device, a: &DeviceSetPushMeta) -> R<Output> {
    if row.revoked && a.meta.is_some() {
        return invalid("a revoked device registers for nothing");
    }
    let mut push: Option<DevicePushMeta> = row.push.clone();
    if a.clear {
        if a.meta.is_some() || a.enabled.is_some() {
            return invalid("`clear` goes alone");
        }
        push = None;
    }
    if let Some(meta) = &a.meta {
        if !key_id_ok(&meta.push_key_id) {
            return invalid("`push_key_id` is 16 lowercase hex characters");
        }
        push = Some(meta.clone());
    }
    if let Some(enabled) = a.enabled {
        match push.as_mut() {
            Some(meta) => meta.enabled = enabled,
            None => return invalid("the device is not registered for pushes"),
        }
    }
    if !a.clear && a.meta.is_none() && a.enabled.is_none() {
        return Ok(Output::Skipped { reason: "nothing to change".into() });
    }
    if push == row.push {
        return Ok(Output::Skipped { reason: "it is already so".into() });
    }
    row.push = push;
    ctx.put(&mut row)?;
    // What the registration is, never a token nor a key.
    let detail = match &row.push {
        Some(meta) => json!({ "provider": meta.provider, "environment": meta.environment, "enabled": meta.enabled }),
        None => json!({ "cleared": true }),
    };
    ctx.emit(EventKind::DevicePushMetaSet, ctx::row_ref(&row), detail);
    Ok(Output::Done)
}

/// A member asks for a test notification on his own devices: the hub sends
/// it, from the event (`notifications.test_asked`).
pub(crate) fn test(ctx: &mut Ctx, _a: &NotificationsTest) -> R<Output> {
    let member = ctx.member("notifications.test")?;
    let row: Member = ctx.need(member.as_str())?;
    if row.revoked {
        return invalid("revoked member is sent nothing");
    }
    ctx.emit(EventKind::NotificationsTestAsked, ctx::row_ref(&row), json!({}));
    Ok(Output::Done)
}
