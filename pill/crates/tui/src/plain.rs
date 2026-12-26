//! The same said in printed lines: for scripts, screen readers and serial
//! consoles.

use std::io::Write;
use std::process::ExitCode;
use std::time::Duration;

use serde_json::json;

use crate::app::{hub_of, Watched};
use crate::host::{Act, Host, What};
use crate::hub::Way;
use crate::join::{read, Failed, Join, Pasted};
use crate::text::lasted;
use crate::{now_ms, run, setup, term, Given};

/// `pill status`: 0 when what is set up here runs.
pub fn status(host: &Host, given: &Given) -> ExitCode {
    let watched = run::look(host, given);
    let runs = watched.hub.is_ok() || watched.node_service.running;
    if given.json {
        println!("{}", as_json(host, given, &watched));
    } else {
        for (name, value) in lines(host, given, &watched) {
            println!("{name:<15}{value}");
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
    let has_hub = watched.hub.is_ok() || watched.hub_service.written.is_some() || crate::app::data_of(given, host, &watched.hub_service).join("record.db").exists();
    if has_hub {
        lines.push(("Hub", match &watched.hub {
            Ok(now) => format!("Running, {}, v{}", lasted(now.up_ms), given.version),
            Err(_) => "Stopped".into(),
        }));
        lines.push(("Mode", if only(watched) { "Hub only" } else { "Hub + Node" }.into()));
        lines.push(("Service", service(watched.hub_service.written.is_some())));
        if let Ok(now) = &watched.hub {
            lines.push(("Connection", now.connection().replace(" · ", ", ").to_lowercase().replacen("tailscale", "Tailscale", 1).replacen("this machine", "This machine", 1)));
            lines.push(("Devices", now.devices.len().to_string()));
            lines.push(("Machines", now.machines.len().to_string()));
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
            "nodes_address": now.nodes,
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
    match word {
        "logs" => {
            let data = host.written(What::Node).and_then(|w| w.env.get("PILL_NODE_DATA").cloned()).map_or_else(|| host.node_data(), Into::into);
            let data = if given.node { data } else { crate::app::data_of(given, host, &host.service(What::Hub, 0)) };
            for line in host.log(what, &data, 100) {
                println!("{line}");
            }
            return Ok(());
        }
        "enable" if !there && given.node => return Err("join a hub first: pill join".into()),
        "enable" if !there => {
            if !host.manager() {
                return Err(format!("{} isn't running here", host.manager_name()));
            }
            let form = setup::Form::of(host, true, given);
            if !form.folder(host).join("record.db").exists() {
                return Err("there's no hub here yet: pill setup".into());
            }
            let failed = std::cell::RefCell::new(None);
            setup::provision(
                host,
                &form,
                &|said| match said {
                    setup::Said::Failed { why, log, .. } => {
                        for line in log {
                            eprintln!("{line}");
                        }
                        *failed.borrow_mut() = Some(why);
                    }
                    setup::Said::NeedsAdmin => println!("To keep it running after you log out: sudo loginctl enable-linger {}", host.me.name),
                    _ => {}
                },
                &|_| {},
            );
            if let Some(why) = failed.into_inner() {
                return Err(why);
            }
        }
        "enable" | "start" if given.node => host.act(what, Act::Start)?,
        "enable" | "start" => setup::start(host)?,
        "stop" => host.act(what, Act::Stop)?,
        "restart" => host.act(what, Act::Restart)?,
        _ => host.act(what, Act::Remove)?,
    }
    println!(
        "The {name}'s service is {}.",
        match word {
            "stop" => "stopped",
            "disable" => "removed. Its data stays",
            _ => "running",
        }
    );
    Ok(())
}

fn ask(question: &str) -> Option<String> {
    print!("{question} ");
    let _ = std::io::stdout().flush();
    let mut line = String::new();
    // Ended, not answered: that is no yes.
    (std::io::stdin().read_line(&mut line).ok()? > 0).then(|| line.trim().to_owned())
}

/// `pill pair --plain`.
pub fn pair(host: &Host, given: &Given) -> Result<(), String> {
    let watched = run::look(host, given);
    let now = watched.hub.as_ref().map_err(crate::hub::Error::said)?;
    let hub = hub_of(given, host, &watched.hub_service);
    let via = given.via.unwrap_or_else(|| now.way());
    if !now.ready(via) {
        return Err(format!("{} isn't ready. Turn it on first: pill", via.name()));
    }
    let link = hub.pair_link(via, None).map_err(|why| why.said())?;
    println!("Open this link on the new device. It expires in 15 minutes.\n{}", link.url);
    if via == Way::Local {
        println!("It opens on this machine alone.");
    }
    loop {
        std::thread::sleep(Duration::from_millis(750));
        let now = hub.now().map_err(|why| why.said())?;
        // The link printed here alone: another screen's device is answered
        // there, or on a screen that shows them all.
        if let Some(device) = now.waiting.iter().find(|w| w.enrollment == link.enrollment) {
            let about = device.about.replace(" · ", ", ");
            let about = if about.is_empty() { String::new() } else { format!(" ({about})") };
            // What was typed ahead of the question is no answer to it.
            // SAFETY: drops input not yet read on our own terminal.
            unsafe { libc::tcflush(0, libc::TCIFLUSH) };
            let yes = ask(&format!("{} wants to sign in as {}{about}. Approve? [y/N]", device.name(), now.owner));
            let yes = matches!(yes.as_deref(), Some("y" | "Y" | "yes"));
            hub.answer(&device.id, yes).map_err(|why| why.said())?;
            println!("{} {}.", device.name(), if yes { "paired" } else { "denied" });
            return Ok(());
        }
        if now_ms() >= link.expires_at {
            return Err("the link expired".into());
        }
    }
}

/// `pill join --plain`.
pub fn join(host: &Host, _given: &Given) -> Result<(), String> {
    println!("Paste the join command from Settings, Places, Add machine. It isn't shown.");
    let (mut hub, mut token) = (None, None);
    while hub.is_none() || token.is_none() {
        print!("{} ", if token.is_none() { "Join command:" } else { "Hub address:" });
        let _ = std::io::stdout().flush();
        let line = term::unseen_line().map_err(|err| err.to_string())?;
        if line.is_empty() {
            return Err("nothing was joined".into());
        }
        match read(&line) {
            Pasted::Join { hub: h, token: t } => {
                hub = h.or(hub);
                token = t.or(token);
            }
            Pasted::Device => println!("That link signs in a device. Copy the join command from Add machine."),
            Pasted::Loopback => println!("That address only works on the hub's own machine."),
            Pasted::Nothing => println!("There's no join command in that."),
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
    crate::join::join(host, &join, &|_| {}, &|_| {}).map_err(|(_, why)| match why {
        Failed::NoAnswer => format!("No answer from {to}"),
        Failed::Token => "This command was used or has expired".into(),
        Failed::Other(why) => why,
    })?;
    println!("{} joined {to}.", host.name);
    Ok(())
}
