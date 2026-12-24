//! OpenCode 2.x's own logins. 2.x keeps every login in its own database
//! (`opencode.db`; `auth.json` is imported once and never read again), so
//! what `auth.json` holds is not what it uses. Its logins are read live
//! through its own command, `opencode auth list --standalone --format json`
//! (a private server for the one command: without `--standalone` OpenCode
//! starts its background service in the person's home and leaves it
//! running), which prints
//! each integration and the names of its logins, never a secret; zeron
//! never opens the database for them. Like Hermes' pool they are rows only:
//! never saved as slots, never switched here (`opencode auth switch` does),
//! and not probed for usage (zeron holds no token of theirs).

use std::collections::HashSet;

use super::*;

/// How long `opencode auth list` may run.
const LIST_WAIT: Duration = Duration::from_secs(30);
/// How long a read of the logins serves later lists.
const FRESH: Duration = Duration::from_secs(60);

/// One login, as `opencode auth list --format json` prints it.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct OwnLogin {
    pub integration: String,
    pub integration_name: String,
    pub credential: String,
    pub label: String,
    pub method: String,
}

/// The logins in what `opencode auth list --format json` printed: a list of
/// integrations, each with its `connections`. A connection that is not a
/// credential (an environment variable, say) is no login of its own.
pub(super) fn parse_auth_list(printed: &[u8]) -> Result<Vec<OwnLogin>, String> {
    let start = printed.iter().position(|b| *b == b'[').ok_or_else(|| "it printed no list".to_string())?;
    let integrations: Vec<serde_json::Value> = serde_json::from_slice(&printed[start..]).map_err(|err| format!("it printed no list of integrations: {err}"))?;
    let mut logins = Vec::new();
    for integration in &integrations {
        let Some(id) = str_field(integration, "id") else {
            continue;
        };
        let name = str_field(integration, "name").unwrap_or_else(|| id.clone());
        for connection in integration.get("connections").and_then(|c| c.as_array()).into_iter().flatten() {
            if str_field(connection, "type").as_deref() != Some("credential") {
                continue;
            }
            let Some(credential) = str_field(connection, "id") else {
                continue;
            };
            logins.push(OwnLogin {
                integration: id.clone(),
                integration_name: name.clone(),
                credential,
                label: str_field(connection, "label").unwrap_or_default(),
                method: str_field(connection, "method").unwrap_or_default(),
            });
        }
    }
    Ok(logins)
}

/// The logins as rows, and the account keys in use: an integration's login
/// when it is its only one (with more, `opencode auth list` does not say
/// which is active, so none is said to be).
pub(super) fn own_slots(logins: &[OwnLogin]) -> (Vec<Slot>, HashSet<String>) {
    let mut active = HashSet::new();
    let slots = logins
        .iter()
        .map(|login| {
            let account_key = format!("{}:{}", login.integration, login.credential);
            if logins.iter().filter(|other| other.integration == login.integration).count() == 1 {
                active.insert(account_key.clone());
            }
            let label = if login.label.is_empty() { login.integration_name.clone() } else { login.label.clone() };
            Slot {
                id: slot_id_for(HarnessId::Opencode, &account_key),
                harness: HarnessId::Opencode,
                account_key,
                profile: SlotProfile {
                    email: label,
                    display_name: None,
                    organization: None,
                    plan: Some(login.integration_name.clone()),
                    auth_kind: if login.method == "oauth" { AgentAuthKind::Oauth } else { AgentAuthKind::ApiKey },
                },
                // Names only: OpenCode keeps the secret.
                credentials: serde_json::json!({ "credential": login.credential, "method": login.method }),
                claude_config: None,
                saved_at: 0,
                created_at: None,
                store_key: Some(login.integration.clone()),
            }
        })
        .collect();
    (slots, active)
}

impl AgentAccounts {
    /// OpenCode's command: the one [`Self::override_cli`] names, else the one
    /// OpenCode's harness finds.
    fn opencode_cli(&self) -> Result<PathBuf, String> {
        if let Some(path) = lock(&self.inner.cli_overrides).get(&HarnessId::Opencode) {
            return Ok(path.clone());
        }
        zeron_harness::OpencodeHarness::new().resolve_executable().map_err(|err| err.to_string())
    }

    /// OpenCode 2.x's logins, read through its own command at most once a
    /// minute.
    pub(super) async fn opencode_own_logins(&self) -> Result<Vec<OwnLogin>, String> {
        if let Some((at, logins)) = lock(&self.inner.opencode_logins).as_ref()
            && at.elapsed() < FRESH
        {
            return Ok(logins.clone());
        }
        let cli = self.opencode_cli()?;
        let mut command = tokio::process::Command::new(&cli);
        command
            .args(["auth", "list", "--standalone", "--format", "json"])
            .env("OPENCODE_DISABLE_AUTOUPDATE", "1")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        let done = tokio::time::timeout(LIST_WAIT, command.output())
            .await
            .map_err(|_| format!("`opencode auth list` did not finish in {} s", LIST_WAIT.as_secs()))?
            .map_err(|err| format!("`opencode auth list` could not be run: {err}"))?;
        if !done.status.success() {
            let said = String::from_utf8_lossy(&done.stderr);
            let said: String = said.trim().chars().rev().take(300).collect::<Vec<_>>().into_iter().rev().collect();
            return Err(format!("`opencode auth list` failed ({}): {said}", done.status));
        }
        let logins = parse_auth_list(&done.stdout)?;
        *lock(&self.inner.opencode_logins) = Some((Instant::now(), logins.clone()));
        Ok(logins)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opencode_2s_list_of_integrations_reads_as_its_logins_by_name_only() {
        let printed = br#"Using the background service
[
 {"id": "exa", "name": "Exa", "connections": [{"type": "credential", "id": "cred_01", "label": "Work", "method": "key"}]},
 {"id": "openai", "name": "OpenAI", "connections": [
    {"type": "credential", "id": "cred_02", "label": "me@example.com", "method": "oauth"},
    {"type": "credential", "id": "cred_03", "label": "", "method": "oauth"},
    {"type": "env", "id": "OPENAI_API_KEY", "label": "OPENAI_API_KEY", "method": "key"}]},
 {"name": "no id"}
]"#;
        let logins = parse_auth_list(printed).unwrap();
        assert_eq!(logins.iter().map(|l| l.credential.as_str()).collect::<Vec<_>>(), ["cred_01", "cred_02", "cred_03"]);
        let (slots, active) = own_slots(&logins);
        assert_eq!(slots[0].account_key, "exa:cred_01");
        assert_eq!(slots[0].profile.email, "Work");
        assert_eq!(slots[0].profile.auth_kind, AgentAuthKind::ApiKey);
        assert_eq!(slots[1].profile.auth_kind, AgentAuthKind::Oauth);
        assert_eq!(slots[2].profile.email, "OpenAI", "no label: the integration's name");
        assert_eq!(slots[1].store_key.as_deref(), Some("openai"));
        // The only login of its integration is the one in use; of two, none is said to be.
        assert_eq!(active, HashSet::from(["exa:cred_01".to_string()]));
        assert!(parse_auth_list(b"no integrations").is_err());
    }
}
