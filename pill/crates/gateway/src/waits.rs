//! How long each part waits, as one chain.
//!
//! A caller must wait longer than the gateway, and the gateway
//! longer than it lets a provider take. If the order is ever the other way
//! round, the part in front gives up first and blames the wrong thing. So
//! the times live in one place, are checked together when the gateway
//! starts, and the times a caller is to be given are worked out from them
//! and never set by hand.

use std::time::Duration;

use serde::{Deserialize, Serialize};

/// Every wait, in milliseconds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Waits {
    /// A caller has this long from accept to send a first request's head,
    /// and a request's body may go this long without a byte of it
    /// arriving. Counted only while the gateway is waiting on the caller:
    /// never while it asks the hub whose the token is, nor while it reaches
    /// an account to pass the body on to.
    pub head_ms: u64,
    /// However steadily a request's body arrives, all of it must have come
    /// within this long of the gateway starting to read it. A caller that
    /// trickles a byte at a time cannot hold a connection for ever.
    pub upload_ms: u64,
    /// A caller's connection with no request on it is closed after this.
    pub rest_ms: u64,
    /// To reach an account's address.
    pub connect_ms: u64,
    /// A streamed answer's first byte.
    pub first_byte_ms: u64,
    /// The first byte of an answer that is not streamed, which is all of it.
    pub first_byte_plain_ms: u64,
    /// Between two pieces of a streamed answer.
    pub silence_ms: u64,
    /// After this much silence in a streamed answer the gateway sends
    /// something of its own to keep the line open.
    pub keep_alive_ms: u64,
    /// A caller that takes nothing of an answer for this long is let go.
    pub caller_stall_ms: u64,
    /// A lock that ends within this long is waited for.
    pub lock_ms: u64,
    /// The whole request, from accept.
    pub total_ms: u64,
    /// How far past a deadline the outside clock lets the loop go before it
    /// closes the sockets itself.
    pub grace_ms: u64,
    /// How much longer than the gateway a caller is to wait.
    pub margin_ms: u64,
}

impl Default for Waits {
    fn default() -> Self {
        Self {
            head_ms: 30_000,
            upload_ms: 600_000,
            rest_ms: 120_000,
            connect_ms: 10_000,
            first_byte_ms: 300_000,
            first_byte_plain_ms: 1_200_000,
            silence_ms: 300_000,
            keep_alive_ms: 15_000,
            caller_stall_ms: 60_000,
            lock_ms: 120_000,
            total_ms: 1_500_000,
            grace_ms: 250,
            margin_ms: 60_000,
        }
    }
}

/// The times a caller is to be given, each longer than the gateway's own.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct CallerWaits {
    /// The whole request.
    pub total_ms: u64,
    /// Until the first byte of an answer.
    pub first_byte_ms: u64,
    /// Between two pieces of a streamed answer.
    pub silence_ms: u64,
}

impl Waits {
    /// Checks that the chain is in order. The gateway does not start
    /// otherwise.
    pub fn check(&self) -> Result<(), String> {
        let all = [
            ("head_ms", self.head_ms),
            ("upload_ms", self.upload_ms),
            ("rest_ms", self.rest_ms),
            ("connect_ms", self.connect_ms),
            ("first_byte_ms", self.first_byte_ms),
            ("first_byte_plain_ms", self.first_byte_plain_ms),
            ("silence_ms", self.silence_ms),
            ("keep_alive_ms", self.keep_alive_ms),
            ("caller_stall_ms", self.caller_stall_ms),
            ("total_ms", self.total_ms),
            ("margin_ms", self.margin_ms),
        ];
        if let Some((name, _)) = all.iter().find(|(_, v)| *v == 0) {
            return Err(format!("{name} is 0: every wait must have an end"));
        }
        let before = |a: &str, x: u64, b: &str, y: u64| {
            if x < y {
                Ok(())
            } else {
                Err(format!("{a} ({x}) must be shorter than {b} ({y})"))
            }
        };
        // What the gateway lets a provider take is less than what the
        // gateway itself takes.
        before(
            "connect_ms",
            self.connect_ms,
            "first_byte_ms",
            self.first_byte_ms,
        )?;
        before(
            "first_byte_ms",
            self.first_byte_ms,
            "total_ms",
            self.total_ms,
        )?;
        before(
            "first_byte_plain_ms",
            self.first_byte_plain_ms,
            "total_ms",
            self.total_ms,
        )?;
        before("silence_ms", self.silence_ms, "total_ms", self.total_ms)?;
        before("lock_ms", self.lock_ms, "total_ms", self.total_ms)?;
        before("head_ms", self.head_ms, "total_ms", self.total_ms)?;
        // A pause in a body is given up on before the whole of it is. The
        // whole is never given longer than the request: past `total_ms` the
        // request's own end comes first.
        before("head_ms", self.head_ms, "upload_ms", self.upload_ms)?;
        // Something is sent before a silence is given up on.
        before(
            "keep_alive_ms",
            self.keep_alive_ms,
            "silence_ms",
            self.silence_ms,
        )?;
        Ok(())
    }

    /// What a caller must be set to: longer than the gateway at every
    /// step, so the gateway's answer always comes first.
    pub fn for_callers(&self) -> CallerWaits {
        CallerWaits {
            total_ms: self.total_ms + self.grace_ms + self.margin_ms,
            first_byte_ms: self.lock_ms
                + self.first_byte_ms.max(self.first_byte_plain_ms)
                + self.margin_ms,
            silence_ms: self.silence_ms + self.margin_ms,
        }
    }

    pub fn head(&self) -> Duration {
        Duration::from_millis(self.head_ms)
    }
    pub fn upload(&self) -> Duration {
        Duration::from_millis(self.upload_ms)
    }
    pub fn rest(&self) -> Duration {
        Duration::from_millis(self.rest_ms)
    }
    pub fn connect(&self) -> Duration {
        Duration::from_millis(self.connect_ms)
    }
    pub fn first_byte(&self, streamed: bool) -> Duration {
        Duration::from_millis(if streamed {
            self.first_byte_ms
        } else {
            self.first_byte_plain_ms
        })
    }
    pub fn silence(&self) -> Duration {
        Duration::from_millis(self.silence_ms)
    }
    pub fn keep_alive(&self) -> Duration {
        Duration::from_millis(self.keep_alive_ms)
    }
    pub fn caller_stall(&self) -> Duration {
        Duration::from_millis(self.caller_stall_ms)
    }
    pub fn total(&self) -> Duration {
        Duration::from_millis(self.total_ms)
    }
    pub fn grace(&self) -> Duration {
        Duration::from_millis(self.grace_ms)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_defaults_are_in_order() {
        Waits::default().check().unwrap();
    }

    #[test]
    fn a_chain_out_of_order_is_refused() {
        let mut waits = Waits::default();
        waits.first_byte_ms = waits.total_ms + 1;
        assert!(waits.check().unwrap_err().contains("first_byte_ms"));

        let mut waits = Waits::default();
        waits.keep_alive_ms = waits.silence_ms;
        assert!(waits.check().unwrap_err().contains("keep_alive_ms"));

        let waits = Waits {
            silence_ms: 0,
            ..Waits::default()
        };
        assert!(waits.check().unwrap_err().contains("silence_ms"));

        let waits = Waits {
            upload_ms: Waits::default().head_ms,
            ..Waits::default()
        };
        assert!(waits.check().unwrap_err().contains("upload_ms"));
    }

    #[test]
    fn an_upload_cap_past_the_whole_request_is_allowed() {
        // The request's own end caps it then.
        let waits = Waits {
            upload_ms: Waits::default().total_ms * 2,
            ..Waits::default()
        };
        waits.check().unwrap();
    }

    #[test]
    fn a_caller_waits_longer_than_the_gateway_at_every_step() {
        let waits = Waits::default();
        let callers = waits.for_callers();
        assert!(callers.total_ms > waits.total_ms + waits.grace_ms);
        assert!(callers.first_byte_ms > waits.first_byte_plain_ms + waits.lock_ms - 1);
        assert!(callers.silence_ms > waits.silence_ms);
    }
}
