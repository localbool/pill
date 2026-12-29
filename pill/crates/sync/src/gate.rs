//! What a connection may send before the hub knows who it is from: a
//! screen's line on the feed, and a node's on the hub's own listener. Bytes
//! are counted under the WebSocket, so nobody unknown has the hub hold more
//! than a hello, whatever length a frame says it has.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use tokio::io::{AsyncRead, AsyncWrite};

/// How much of a connection is read before who it is from is known: a
/// device's hello checked, or a node's.
pub struct Gate {
    budget: usize,
    read: AtomicU64,
    open: AtomicBool,
}

impl Gate {
    pub fn new(budget: usize) -> Gate {
        Gate { budget, read: AtomicU64::new(0), open: AtomicBool::new(false) }
    }

    /// Who it is is known: nothing it sends counts from now on.
    pub fn open(&self) {
        self.open.store(true, Ordering::Release);
    }

    /// Whether more was sent than its budget while it was not open: what was
    /// read of it is cut there.
    pub fn spent(&self) -> bool {
        !self.open.load(Ordering::Acquire) && self.read.load(Ordering::Acquire) > self.budget as u64
    }

    /// Whether `more` bytes read keep the connection within its budget.
    fn took(&self, more: usize) -> bool {
        if self.open.load(Ordering::Acquire) {
            return true;
        }
        let read = self.read.fetch_add(more as u64, Ordering::AcqRel) + more as u64;
        read <= self.budget as u64
    }
}

/// A connection's bytes, counted against its [`Gate`] until it opens: past
/// the budget, the read fails and the connection ends.
pub struct Metered<S> {
    io: S,
    gate: Arc<Gate>,
}

impl<S> Metered<S> {
    pub fn new(io: S, gate: Arc<Gate>) -> Metered<S> {
        Metered { io, gate }
    }
}

impl<S: AsyncRead + Unpin> AsyncRead for Metered<S> {
    fn poll_read(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>, buf: &mut tokio::io::ReadBuf<'_>) -> std::task::Poll<std::io::Result<()>> {
        let before = buf.filled().len();
        let polled = std::pin::Pin::new(&mut self.io).poll_read(cx, buf);
        if let std::task::Poll::Ready(Ok(())) = &polled {
            if !self.gate.took(buf.filled().len() - before) {
                return std::task::Poll::Ready(Err(std::io::Error::other("more came before a hello than a hello is")));
            }
        }
        polled
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for Metered<S> {
    fn poll_write(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>, buf: &[u8]) -> std::task::Poll<std::io::Result<usize>> {
        std::pin::Pin::new(&mut self.io).poll_write(cx, buf)
    }
    fn poll_flush(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.io).poll_flush(cx)
    }
    fn poll_shutdown(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.io).poll_shutdown(cx)
    }
    fn poll_write_vectored(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>, bufs: &[std::io::IoSlice<'_>]) -> std::task::Poll<std::io::Result<usize>> {
        std::pin::Pin::new(&mut self.io).poll_write_vectored(cx, bufs)
    }
    fn is_write_vectored(&self) -> bool {
        self.io.is_write_vectored()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn a_connection_is_read_no_further_than_its_budget_until_it_opens() {
        let (mut far, near) = tokio::io::duplex(4096);
        let gate = Arc::new(Gate::new(8));
        let mut near = Metered::new(near, gate.clone());
        let mut got = [0u8; 8];
        far.write_all(b"12345678").await.unwrap();
        near.read_exact(&mut got).await.expect("within its budget");
        far.write_all(b"9").await.unwrap();
        assert!(!gate.spent());
        assert!(near.read_exact(&mut got[..1]).await.is_err() && gate.spent(), "one byte past it");
        gate.open();
        far.write_all(&[7u8; 2048]).await.unwrap();
        let mut more = vec![0u8; 2048];
        near.read_exact(&mut more).await.expect("no budget once it is known");
    }
}
