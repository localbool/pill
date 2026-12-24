//! Load the existing Zeron delegation tools into this Pi process only.
use crate::{HarnessError, process::Command, scratch::ScratchDir};

/// The bridge extension reads its server from this variable.
const CONFIG_ENV: &str = "ZERON_PI_MCP";

/// The bridge's config for `config`: the server as it is, with `codeMode`
/// beside it when the run uses Pi's Code Mode (the bridge then offers the
/// server's listed tools to scripts, `exposure: "codemode"`). Off, the
/// server alone, as before Code Mode.
fn bridge_config(config: &zeron_proto::McpServer, code_mode: bool) -> String {
    let mut value = serde_json::to_value(config).expect("serializable MCP config");
    if code_mode && let Some(fields) = value.as_object_mut() {
        fields.insert("codeMode".into(), serde_json::Value::Bool(true));
    }
    serde_json::to_string(&value).expect("serializable MCP config")
}

pub(super) fn configure(
    cmd: &mut Command,
    config: &zeron_proto::McpServer,
    code_mode: bool,
) -> Result<ScratchDir, HarnessError> {
    let scratch = ScratchDir::new("pi-mcp")?;
    let extension = scratch.path().join("zeron-mcp.mjs");
    std::fs::write(&extension, include_str!("mcp.mjs"))?;
    cmd.arg("--extension").arg(extension).env(CONFIG_ENV, bridge_config(config, code_mode));
    Ok(scratch)
}

/// [`configure`] for Zeron's own server plus the plugins' native servers
/// ([`zeron_proto::RunRequest::extra_mcp`]). The bridge drives one server
/// per extension, so each extra gets its own copy reading its own variable
/// (`ZERON_PI_MCP_1`, …). `None` when there is no server at all.
pub(super) fn configure_all(
    cmd: &mut Command,
    mcp: Option<&zeron_proto::McpServer>,
    extras: &[zeron_proto::McpServer],
    code_mode: bool,
) -> Result<Option<ScratchDir>, HarnessError> {
    let mut servers = mcp.into_iter().chain(extras);
    let Some(first) = servers.next() else {
        return Ok(None);
    };
    let scratch = configure(cmd, first, code_mode)?;
    for (index, config) in servers.enumerate().map(|(i, c)| (i + 1, c)) {
        let var = format!("{CONFIG_ENV}_{index}");
        let source = include_str!("mcp.mjs").replace(
            &format!("process.env.{CONFIG_ENV}"),
            &format!("process.env.{var}"),
        );
        let extension = scratch.path().join(format!("zeron-mcp-{index}.mjs"));
        std::fs::write(&extension, source)?;
        cmd.arg("--extension").arg(extension).env(var, bridge_config(config, code_mode));
    }
    Ok(Some(scratch))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn configure_all_loads_one_bridge_per_plugin_server() {
        assert!(
            include_str!("mcp.mjs").contains("process.env.ZERON_PI_MCP)"),
            "the bridge reads its config from ZERON_PI_MCP"
        );
        let zeron = zeron_proto::McpServer {
            name: "zeron".into(),
            command: "/opt/zeron/zeron".into(),
            args: vec!["mcp".into()],
            env: Default::default(),
            ..Default::default()
        };
        let extra = zeron_proto::McpServer {
            name: "plugin-focus".into(),
            command: "/data/plugins/.loaded/focus/0123/bin/server".into(),
            args: vec![],
            env: Default::default(),
            ..Default::default()
        };
        let mut cmd = Command::new("pi");
        let scratch = configure_all(&mut cmd, Some(&zeron), std::slice::from_ref(&extra), false)
            .unwrap()
            .expect("two servers");
        let args: Vec<String> = cmd
            .as_std()
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(args.iter().filter(|a| *a == "--extension").count(), 2);
        let envs: std::collections::HashMap<String, String> = cmd
            .as_std()
            .get_envs()
            .filter_map(|(k, v)| {
                Some((
                    k.to_string_lossy().into_owned(),
                    v?.to_string_lossy().into_owned(),
                ))
            })
            .collect();
        let first: zeron_proto::McpServer = serde_json::from_str(&envs["ZERON_PI_MCP"]).unwrap();
        assert_eq!(first, zeron);
        let second: zeron_proto::McpServer = serde_json::from_str(&envs["ZERON_PI_MCP_1"]).unwrap();
        assert_eq!(second, extra);
        let copy = std::fs::read_to_string(scratch.path().join("zeron-mcp-1.mjs")).unwrap();
        assert!(copy.contains("process.env.ZERON_PI_MCP_1)"));
        assert!(!copy.contains("process.env.ZERON_PI_MCP)"));

        assert!(!envs["ZERON_PI_MCP"].contains("codeMode"), "off: the server alone, as before");

        let mut bare = Command::new("pi");
        assert!(configure_all(&mut bare, None, &[], true).unwrap().is_none());
        assert_eq!(bare.as_std().get_args().count(), 0);
    }

    /// On, every bridge's config says `codeMode` beside its server, which
    /// still reads as the server it is.
    #[test]
    fn code_mode_rides_every_bridges_config() {
        let server = |name: &str| zeron_proto::McpServer { name: name.into(), command: "x".into(), ..Default::default() };
        let (pill, extra) = (server("pill"), server("plugin-focus"));
        let mut cmd = Command::new("pi");
        let _scratch = configure_all(&mut cmd, Some(&pill), std::slice::from_ref(&extra), true).unwrap().expect("two servers");
        let envs: std::collections::HashMap<String, String> = cmd
            .as_std()
            .get_envs()
            .filter_map(|(k, v)| Some((k.to_string_lossy().into_owned(), v?.to_string_lossy().into_owned())))
            .collect();
        for (var, want) in [("ZERON_PI_MCP", &pill), ("ZERON_PI_MCP_1", &extra)] {
            let raw: serde_json::Value = serde_json::from_str(&envs[var]).unwrap();
            assert_eq!(raw["codeMode"], true, "{var}");
            let read: zeron_proto::McpServer = serde_json::from_str(&envs[var]).unwrap();
            assert_eq!(&read, want, "{var}");
        }
        assert!(!bridge_config(&pill, false).contains("codeMode"));
    }
}
