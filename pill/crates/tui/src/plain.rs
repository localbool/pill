//! The same said in printed lines: for scripts, screen readers and serial
//! consoles.

use std::io::Write;
use std::process::ExitCode;
use std::time::Duration;

use serde_json::json;

use crate::app::{hub_of, Watched};
use crate::host::{Act, Host, What};
use crate::hub::{Error, Way};
use crate::join::{read, Failed, Join, Pasted};
use crate::text::lasted;
use crate::{now_ms, run, say, setup, term, Given};

/// `pill status`: 0 when what is set up here runs.
pub fn status(host: &Host, given: &Given) -> ExitCode {
    let watched = run::look(host, given);
    let runs = watched.hub.is_ok() || watched.node_service.running;
    if given.json {
        say(&as_json(host, given, &watched).to_string());
    } else {
        for (name, value) in lines(host, given, &watched) {
            say(&format!("{name:<15}{value}"));
        }
    }
    if runs { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}

fn starts(host: &Host) -> &'static str {
    if host.mac && !host.root() { "starts when you log in" } else { "starts with the machine" }
}

/// Whether the hub runs with no node beside it, as its service or it says.
fn only(watched: &Watched) -> bool {
    match watched.hub_service.written.as_ref().and_then(|w| w.env.get("PILL_HUB_LOCAL_NODE")) {
        Some(node) => node == "off",
        None => watched.hub.as_ref().is_ok_and(|now| !now.machines.iter().any(|m| m.here && m.held.is_none())),
    }
}

fn lines(host: &Host, given: &Given, watched: &Watched) -> Vec<(&'static str, String)> {
    let mut lines = Vec::new();
    let service = |on: bool| if on { format!("{}, {}", host.manager_name(), starts(host)) } else { "Off".into() };
    let has_hub = watched.hub.is_ok() || watched.hub_service.written.is_some() || crate::app::data_of(given, host, &watched.hub_service).join("record.db").symlink_metadata().is_ok();
    if has_hub {
        lines.push(("Hub", match &watched.hub {
            Ok(now) if now.version.is_empty() => format!("Running, {}", lasted(now.up_ms)),
            Ok(now) => format!("Running, {}, v{}", lasted(now.up_ms), now.version),
            Err(Error::Down(_)) if !watched.hub_service.running => "Stopped".into(),
            // Its service runs, or it answered: that is not stopped.
            Err(Error::Down(_) | Error::Slow) => "Not answering".into(),
            Err(why) => why.said(),
        }));
        lines.push(("Mode", if only(watched) { "Hub only" } else { "Hub + Node" }.into()));
        lines.push(("Service", service(watched.hub_service.written.is_some())));
        if let Ok(now) = &watched.hub {
            lines.push(("Connection", now.connection().replace(" · ", ", ").to_lowercase().replacen("tailscale", "Tailscale", 1).replacen("this machine", "This machine", 1)));
            lines.push(("Devices", now.devices.len().to_string()));
            lines.push(("Machines", match &now.nodes {
                Some(at) if now.nodes_waiting => format!("{}, others wait for {at}", now.machines.len()),
                _ => now.machines.len().to_string(),
            }));
        }
    }
    if let Some(node) = &watched.node_service.written {
        let state = if !watched.node_service.running { "Stopped" } else if watched.node_connected { "Connected" } else { "Reconnecting" };
        lines.push(("Node", format!("{state}, {}", node.env.get("PILL_HUB").map(|hub| crate::text::clean(hub)).unwrap_or_default())));
        if !has_hub {
            lines.push(("Service", service(true)));
        }
    }
    if lines.is_empty() {
        lines.push(("Hub", "Not set up. Run pill setup".into()));
    }
    lines
}

fn as_json(host: &Host, given: &Given, watched: &Watched) -> serde_json::Value {
    let hub = watched.hub.as_ref().ok().map(|now| {
        json!({
            "up_ms": now.up_ms,
            "clients_address": now.clients,
            "version": now.version,
            "nodes_address": now.nodes,
            "nodes_waiting": now.nodes_waiting,
            "way": now.way().word(),
            "relay": now.relay.said().to_lowercase(),
            "tailscale": now.tailscale,
            "custom": now.custom,
            "devices": now.devices.len(),
            "machines": now.machines.len(),
            "waiting": now.waiting.len(),
        })
    });
    let service = |service: &crate::host::Service| json!({ "installed": service.written.is_some(), "running": service.running, "keeps_running_after_logout": service.lingers });
    json!({
        "version": given.version,
        "hub": hub,
        "mode": if only(watched) { "hub_only" } else { "hub_and_node" },
        "manager": host.manager_name(),
        "hub_service": service(&watched.hub_service),
        "node_service": service(&watched.node_service),
        "node_connected": watched.node_connected,
    })
}

/// `pill service <word>`.
pub fn service(host: &Host, given: &Given, word: &str) -> Result<(), String> {
    let what = if given.node { What::Node } else { What::Hub };
    let name = if given.node { "node" } else { "hub" };
    let there = host.written(what).is_some();
    if !there && word != "enable" {
        return Err(format!("the {name} has no service here"));
    }
    // Where its data is, said once its service is gone: a folder of the
    // person's own is named again for it to come back.
    let data = host.written(what).filter(|_| word == "disable" && what == What::Hub).map(|written| setup::current(&written, host).data).filter(|data| *data != host.hub_data());
    match word {
        "logs" => {
            let data = host.written(What::Node).and_then(|w| w.env.get("PILL_NODE_DATA").cloned()).map_or_else(|| host.node_data(), Into::into);
            let data = if given.node { data } else { crate::app::data_of(given, host, &host.service(What::Hub, 0)) };
            for line in host.log(what, &data, 100) {
                say(&line);
            }
            return Ok(());
        }
        "enable" if !there && given.node => return Err("join a hub first: pill join".into()),
        "enable" if !there => {
            if !host.manager() {
                return Err(format!("{} isn't running here", host.manager_name()));
            }
            let form = setup::Form::of(host, true, given);
            if std::fs::symlink_metadata(form.folder(host).join("record.db")).is_err() {
                return Err("there's no hub here yet: pill setup".into());
            }
            let failed = std::cell::RefCell::new(None);
            setup::provision(
                host,
                &form,
                false,
                &|said| match said {
                    setup::Said::Failed { why, log, .. } => {
                        for line in log {
                            eprintln!("{line}");
                        }
                        *failed.borrow_mut() = Some(why);
                    }
                    setup::Said::Warned(warning) => say(&format!("Warning: {warning}")),
                    setup::Said::NeedsAdmin => say(&format!("To keep it running after you log out: {}", host.linger_command())),
                    _ => {}
                },
                // It is started where none is: nothing runs here to stop.
                &|_| true,
                &|_| {},
            );
            if let Some(why) = failed.into_inner() {
                return Err(why);
            }
        }
        // Said, not done: changing it stops the agents that run here.
        "enable" if given.hub_only && !host.written(what).is_some_and(|written| setup::current(&written, host).only) => {
            return Err("the hub has a service here already, with a node: pill setup --hub-only changes it".into());
        }
        "enable" | "start" => setup::act(host, what, Act::Start)?,
        "stop" => setup::act(host, what, Act::Stop)?,
        "restart" => setup::act(host, what, Act::Restart)?,
        _ => setup::act(host, what, Act::Remove)?,
    }
    let now = match word {
        "stop" => "stopped",
        "disable" => "removed. Its data stays",
        _ => "running",
    };
    if let Some(data) = data {
        let data = crate::text::clean(&data.display().to_string());
        say(&format!("The {name}'s service is {now} in {data}\nTo run it again: pill service enable --data {}", crate::text::shell_word(&data)));
        return Ok(());
    }
    let how = host.written(what).filter(|_| word == "enable" && what == What::Hub).map(|written| setup::current(&written, host));
    let how = how.map(|hub| format!(": {}, at {}", if hub.only { "Hub only" } else { "Hub + Node" }, crate::text::clean(&hub.clients))).unwrap_or_default();
    say(&format!("The {name}'s service is {now}{how}."));
    Ok(())
}

fn ask(question: &str) -> Option<String> {
    let mut out = std::io::stdout();
    let _ = write!(out, "{question} ").and_then(|()| out.flush());
    // Ended or stopped, not answered: that is no yes.
    term::line(false).ok().flatten()
}

/// `pill pair --plain`.
pub fn pair(host: &Host, given: &Given) -> Result<(), String> {
    // Ctrl-C ends the link as well as the wait.
    term::hears_signals();
    let watched = run::look(host, given);
    let now = watched.hub.as_ref().map_err(Error::said)?;
    let hub = hub_of(given, host, &watched.hub_service);
    let via = given.via.unwrap_or_else(|| now.way());
    if !now.ready(via) {
        return Err(format!("{} isn't ready. Turn it on first: pill", via.name()));
    }
    let link = setup::pair_link(&hub, via, None).map_err(|why| why.said())?;
    say(&format!("Open this link on the new device. It expires in 15 minutes.\n{}", link.url));
    if via == Way::Local {
        say("It opens on this machine alone.");
    }
    let (held, done) = wait_and_answer(&hub, &link);
    // Used or not, it is no use to anyone after this; but one a device
    // still waits on is that device's, and ends by its own time.
    if !held {
        let _ = hub.revoke(&link.enrollment);
    }
    done
}

/// Waits for the device that opens `link` and lets it in, or not: whether
/// the link is spent or held by it, and how it went.
fn wait_and_answer(hub: &crate::hub::Hub, link: &crate::hub::Link) -> (bool, Result<(), String>) {
    loop {
        for _ in 0..7 {
            if term::stopped() {
                return (false, Err("stopped. The link is ended".into()));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let now = match hub.now() {
            Ok(now) => now,
            Err(why) => return (false, Err(why.said())),
        };
        // The link printed here alone: another screen's device is answered
        // there, or on a screen that shows them all.
        if let Some(device) = now.waiting.iter().find(|w| w.enrollment == link.enrollment) {
            let about = device.about.replace(" · ", ", ");
            let about = if about.is_empty() { String::new() } else { format!(" ({about})") };
            // What was typed ahead of the question is no answer to it.
            // SAFETY: drops input not yet read on our own terminal.
            unsafe { libc::tcflush(0, libc::TCIFLUSH) };
            // The name is its own to choose: cut, never what follows it.
            let name = crate::text::fit(device.name(), 40);
            let Some(answer) = ask(&format!("{name} wants to sign in as {}{about}. Approve? [y/N]", now.owner)) else {
                return (true, Err("stopped. The device was not let in".into()));
            };
            let yes = matches!(answer.as_str(), "y" | "Y" | "yes");
            if let Err(why) = hub.answer(&device.id, yes) {
                return (true, Err(why.said()));
            }
            say(&format!("{name} {}.", if yes { "paired" } else { "denied" }));
            return (true, Ok(()));
        }
        if now_ms() >= link.expires_at {
            return (true, Err("the link expired".into()));
        }
    }
}

/// Why root's `pill join --plain` leaves the node's folder alone: it is a
/// service user's, and here there is no `Run as` to name them in.
fn node_is_theirs(host: &Host) -> Result<(), String> {
    let data = host.node_data();
    match crate::aside::keeper(host.root(), &data, None)? {
        Some(theirs) => Err(format!("{} belongs to {name}, and --plain joins as root alone. Run sudo pill join and set Run as to {name}, or use install.sh --node --service-user {name}", data.display(), name = theirs.name)),
        None => Ok(()),
    }
}

/// `pill join --plain`.
pub fn join(host: &Host, _given: &Given) -> Result<(), String> {
    // Before a token is asked for that could not be used.
    node_is_theirs(host)?;
    say("Paste the join command from Settings, Places, Add machine. It isn't shown.");
    let (mut hub, mut token) = (None, None);
    while hub.is_none() || token.is_none() {
        let mut out = std::io::stdout();
        let _ = write!(out, "{} ", if token.is_none() { "Join command:" } else { "Hub address:" }).and_then(|()| out.flush());
        let Some(line) = term::line(true).map_err(|err| err.to_string())? else {
            return Err("nothing was joined".into());
        };
        match read(&line) {
            Pasted::Join { hub: h, token: t } => {
                hub = h.or(hub);
                token = t.or(token);
            }
            Pasted::Device => say("That link signs in a device. Copy the join command from Add machine."),
            Pasted::Loopback => say("That address only works on the hub's own machine."),
            Pasted::Nothing => say("There's no join command in that."),
        }
    }
    let (Some(hub), Some(token)) = (hub, token) else { return Err("nothing was joined".into()) };
    if !host.manager() {
        return Err(format!("{} isn't running here, so nothing would keep the node running", host.manager_name()));
    }
    if !matches!(ask(&format!("Join {hub} as {}? [y/N]", host.name)).as_deref(), Some("y" | "Y" | "yes")) {
        return Err("nothing was joined".into());
    }
    let to = crate::join::host_of(&hub).to_owned();
    let join = Join { hub, token, data: host.node_data(), user: None, background: true };
    let called_off = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    std::thread::spawn({
        let called_off = called_off.clone();
        move || {
            while !term::stopped() {
                std::thread::sleep(Duration::from_millis(100));
            }
            called_off.store(true, std::sync::atomic::Ordering::Release);
        }
    });
    let stays = crate::join::join(host, &join, &called_off, &|_| {}, &|_| {}).map_err(|(_, why)| match why {
        Failed::NoAnswer => format!("No answer from {to}"),
        Failed::Token => "This command was used or has expired".into(),
        Failed::Other(why) => why,
    })?;
    say(&format!("{} joined {to}.", host.name));
    if !stays {
        say(&format!("To keep it running after you log out: {}", host.linger_command()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_service_users_node_is_refused_in_words_that_plain_has() {
        let root = std::env::temp_dir().join(format!("pill-tui-plain-{}", std::process::id()));
        let mut host = crate::host::tests::host(true, &root);
        assert_eq!(node_is_theirs(&host), Ok(()), "a person's own is theirs");
        // Root's is the machine's own folder: named here, it is not there.
        host.me.uid = 0;
        assert_eq!(node_is_theirs(&host), Ok(()));
    }
}
