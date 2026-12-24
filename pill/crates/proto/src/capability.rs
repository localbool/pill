//! What a machine can do for one OS-level part of Pill (its private files,
//! its process trees, its sealed folders, its terminals, its Isolated VMs
//! …), as the node says it on the wire and a screen shows it.
//!
//! Every contract of `pill-platform` answers with one
//! [`PlatformCapability`]. Only [`PlatformCapability::Available`] means the
//! part may be used; every other state names why not and, where a person
//! can act, what to do. Nothing here is a guess: a part that compiles on a
//! platform but is not yet safe there says
//! [`PlatformCapability::BlockedBySecurityPolicy`], never `Available`.
//!
//! On the wire: an object tagged by `state` in snake case, its optional
//! fields left out when empty:
//!
//! ```json
//! {"state":"available"}
//! {"state":"blocked_by_security_policy","reason":"no sealed walker on Windows yet"}
//! {"state":"requires_administrator_setup","reason":"Hyper-V is off","remediation":"Turn on Windows Hypervisor Platform"}
//! ```
//!
//! A state from a newer peer is read as [`PlatformCapability::Unknown`],
//! which is not available (fails closed).
//!
//! Evolving it: a new state is safe to add (older readers see `Unknown`; a
//! hub that relays one re-sends it as `{"state":"unknown"}`, its reason
//! lost). A new field must be optional. A required field (`reason` of
//! `Unavailable` and `BlockedBySecurityPolicy`) stays required for good: an
//! older reader would refuse the whole frame that left it out, not fall back
//! to `Unknown`.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Whether one OS-level part of Pill can be used on this machine, and if
/// not, why. See the [module](self) for the wire shape.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum PlatformCapability {
    /// Ready to use.
    Available,
    /// Not on this machine (a missing program, hardware or OS feature).
    Unavailable {
        reason: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        remediation: Option<String>,
    },
    /// Needs a signed-in desktop session (a visible window station), not a
    /// service or a headless login.
    RequiresInteractiveSession {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    /// Needs a one-time setup only an administrator can do (an OS feature
    /// turned on, a driver or helper installed).
    RequiresAdministratorSetup {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        remediation: Option<String>,
    },
    /// Set up, but takes effect only after the machine restarts.
    RequiresRestart {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    /// Never on this CPU architecture (`arch`, e.g. `aarch64`).
    UnsupportedOnThisArchitecture {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        arch: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    /// Held off on purpose: Pill cannot yet keep its guarantees here (a
    /// sealed wall, a sandbox), or a policy on the machine forbids it.
    BlockedBySecurityPolicy {
        reason: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        remediation: Option<String>,
    },
    /// A state from a newer peer. Never produced here; not available.
    #[serde(other)]
    Unknown,
}

impl PlatformCapability {
    /// Ready to use. The only state that is.
    pub fn is_available(&self) -> bool {
        matches!(self, Self::Available)
    }

    /// Held off by a security policy (Pill's own or the machine's).
    pub fn is_blocked(&self) -> bool {
        matches!(self, Self::BlockedBySecurityPolicy { .. })
    }

    /// One of the states a person clears by doing what it names, after which
    /// the part is expected to be available: an administrator's setup, a
    /// restart, or signing in to a desktop.
    ///
    /// Narrower than [`PlatformCapability::remediation`] being `Some`: an
    /// `Unavailable` or `BlockedBySecurityPolicy` state may carry a
    /// remediation (install a program, change a policy) and still not be
    /// actionable in this sense, since what it asks is outside Pill's flow and
    /// may not be enough. A screen shows a remediation whenever there is one;
    /// it offers a "do it now" step only when this is true.
    pub fn is_actionable(&self) -> bool {
        matches!(
            self,
            Self::RequiresInteractiveSession { .. }
                | Self::RequiresAdministratorSetup { .. }
                | Self::RequiresRestart { .. }
        )
    }

    /// The `state` tag, as on the wire.
    pub fn state(&self) -> &'static str {
        match self {
            Self::Available => "available",
            Self::Unavailable { .. } => "unavailable",
            Self::RequiresInteractiveSession { .. } => "requires_interactive_session",
            Self::RequiresAdministratorSetup { .. } => "requires_administrator_setup",
            Self::RequiresRestart { .. } => "requires_restart",
            Self::UnsupportedOnThisArchitecture { .. } => "unsupported_on_this_architecture",
            Self::BlockedBySecurityPolicy { .. } => "blocked_by_security_policy",
            Self::Unknown => "unknown",
        }
    }

    /// Why it is not available, when one was given.
    pub fn reason(&self) -> Option<&str> {
        match self {
            Self::Available | Self::Unknown => None,
            Self::Unavailable { reason, .. } | Self::BlockedBySecurityPolicy { reason, .. } => {
                Some(reason)
            }
            Self::RequiresInteractiveSession { reason }
            | Self::RequiresAdministratorSetup { reason, .. }
            | Self::RequiresRestart { reason }
            | Self::UnsupportedOnThisArchitecture { reason, .. } => reason.as_deref(),
        }
    }

    /// What a person can do about it, when one was given.
    pub fn remediation(&self) -> Option<&str> {
        match self {
            Self::Unavailable { remediation, .. }
            | Self::RequiresAdministratorSetup { remediation, .. }
            | Self::BlockedBySecurityPolicy { remediation, .. } => remediation.as_deref(),
            _ => None,
        }
    }

    /// [`PlatformCapability::Unavailable`] with a reason.
    pub fn unavailable(reason: impl Into<String>) -> Self {
        Self::Unavailable { reason: reason.into(), remediation: None }
    }

    /// [`PlatformCapability::BlockedBySecurityPolicy`] with a reason.
    pub fn blocked(reason: impl Into<String>) -> Self {
        Self::BlockedBySecurityPolicy { reason: reason.into(), remediation: None }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn all() -> Vec<PlatformCapability> {
        use PlatformCapability::*;
        vec![
            Available,
            Unavailable { reason: "no hypervisor".into(), remediation: Some("install one".into()) },
            RequiresInteractiveSession { reason: Some("service session".into()) },
            RequiresAdministratorSetup { reason: Some("Hyper-V off".into()), remediation: Some("turn it on".into()) },
            RequiresRestart { reason: None },
            UnsupportedOnThisArchitecture { arch: Some("aarch64".into()), reason: None },
            BlockedBySecurityPolicy { reason: "no sealed walker yet".into(), remediation: None },
        ]
    }

    #[test]
    fn round_trips_every_state() {
        for cap in all() {
            let text = serde_json::to_string(&cap).unwrap();
            let back: PlatformCapability = serde_json::from_str(&text).unwrap();
            assert_eq!(back, cap, "{text}");
            let value: serde_json::Value = serde_json::from_str(&text).unwrap();
            assert_eq!(value["state"], cap.state(), "{text}");
        }
    }

    #[test]
    fn tag_names_are_locked() {
        let tags: Vec<&str> = all().iter().map(PlatformCapability::state).collect();
        assert_eq!(
            tags,
            [
                "available",
                "unavailable",
                "requires_interactive_session",
                "requires_administrator_setup",
                "requires_restart",
                "unsupported_on_this_architecture",
                "blocked_by_security_policy",
            ]
        );
    }

    #[test]
    fn exact_wire_shapes() {
        assert_eq!(serde_json::to_value(PlatformCapability::Available).unwrap(), json!({"state": "available"}));
        assert_eq!(
            serde_json::to_value(PlatformCapability::blocked("not yet")).unwrap(),
            json!({"state": "blocked_by_security_policy", "reason": "not yet"})
        );
        assert_eq!(
            serde_json::to_value(PlatformCapability::RequiresRestart { reason: None }).unwrap(),
            json!({"state": "requires_restart"})
        );
        assert_eq!(
            serde_json::to_value(PlatformCapability::UnsupportedOnThisArchitecture {
                arch: Some("aarch64".into()),
                reason: None
            })
            .unwrap(),
            json!({"state": "unsupported_on_this_architecture", "arch": "aarch64"})
        );
    }

    #[test]
    fn optional_fields_may_be_left_out() {
        let cap: PlatformCapability =
            serde_json::from_value(json!({"state": "requires_administrator_setup"})).unwrap();
        assert_eq!(cap, PlatformCapability::RequiresAdministratorSetup { reason: None, remediation: None });
        let cap: PlatformCapability =
            serde_json::from_value(json!({"state": "requires_interactive_session"})).unwrap();
        assert_eq!(cap, PlatformCapability::RequiresInteractiveSession { reason: None });
    }

    #[test]
    fn required_reason_is_required() {
        assert!(serde_json::from_value::<PlatformCapability>(json!({"state": "unavailable"})).is_err());
        assert!(serde_json::from_value::<PlatformCapability>(json!({"state": "blocked_by_security_policy"})).is_err());
    }

    #[test]
    fn a_newer_state_fails_closed() {
        let cap: PlatformCapability =
            serde_json::from_value(json!({"state": "requires_quantum_entanglement", "reason": "x"})).unwrap();
        assert_eq!(cap, PlatformCapability::Unknown);
        assert!(!cap.is_available());
    }

    #[test]
    fn predicates() {
        for cap in all() {
            assert_eq!(cap.is_available(), cap == PlatformCapability::Available, "{cap:?}");
            assert_eq!(cap.is_blocked(), cap.state() == "blocked_by_security_policy", "{cap:?}");
        }
        assert!(PlatformCapability::RequiresRestart { reason: None }.is_actionable());
        assert!(!PlatformCapability::blocked("x").is_actionable());
        assert!(!PlatformCapability::Available.is_actionable());
        assert_eq!(PlatformCapability::blocked("why").reason(), Some("why"));
        assert_eq!(PlatformCapability::Available.reason(), None);
        assert_eq!(
            PlatformCapability::Unavailable { reason: "r".into(), remediation: Some("fix".into()) }.remediation(),
            Some("fix")
        );
    }
}
