//! A read whose answer is a file's bytes, answered on a line that takes them
//! as they are ([`pill_proto::client::BINARY_BYTES_FEATURE`]): the hub's read
//! offers the bytes here ([`offer`]) instead of writing them into its JSON
//! as base64, and the feed sends them after the answer's JSON
//! ([`pill_proto::client::FLAG_BINARY`]). Only a read the feed answers for
//! such a line ([`scope`]) takes them; any other (an agent's tool call, a
//! line that did not say so) gets them back to write as base64.

use std::future::Future;
use std::sync::Mutex;

tokio::task_local! {
    static SINK: Mutex<Option<Vec<u8>>>;
}

/// Hands a read's `bytes` to the line it is answered on: `Ok(())` when that
/// line takes them as they are (the answer then leaves them out), else they
/// come back (`Err`), for the answer to carry as base64. At most one offer a
/// read is taken.
pub fn offer(bytes: Vec<u8>) -> Result<(), Vec<u8>> {
    let mut held = Some(bytes);
    let _ = SINK.try_with(|sink| {
        let mut sink = sink.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if sink.is_none() {
            *sink = held.take();
        }
    });
    match held {
        None => Ok(()),
        Some(bytes) => Err(bytes),
    }
}

/// Whether a read now runs where [`offer`] would take its bytes (a line
/// that takes them as they are, nothing offered yet): a read whose bytes
/// come as base64 (a node's piece) decodes them only then, never for a
/// line that would get them back to write as base64 again.
pub fn takes() -> bool {
    SINK.try_with(|sink| sink.lock().unwrap_or_else(std::sync::PoisonError::into_inner).is_none()).unwrap_or(false)
}

/// Runs a read where [`offer`] is taken: its output, and the bytes it
/// offered, if any.
pub async fn scope<F: Future>(read: F) -> (F::Output, Option<Vec<u8>>) {
    let sink = Mutex::new(None);
    SINK.scope(sink, async move {
        let out = read.await;
        let raw = SINK.with(|sink| sink.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take());
        (out, raw)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_a_read_in_scope_takes_its_bytes_and_only_once() {
        assert_eq!(offer(vec![1, 2]), Err(vec![1, 2]), "no line in scope: base64 as ever");
        assert!(!takes(), "no line in scope takes bytes");
        let (out, raw) = scope(async {
            assert!(takes(), "a line in scope takes them");
            assert_eq!(offer(vec![3; 4]), Ok(()));
            assert!(!takes(), "only once");
            assert_eq!(offer(vec![5]), Err(vec![5]), "a second offer goes as base64");
            7
        })
        .await;
        assert_eq!((out, raw), (7, Some(vec![3; 4])));
        let (_, none) = scope(async {}).await;
        assert_eq!(none, None);
    }
}
