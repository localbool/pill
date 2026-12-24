package vnet

import (
	"fmt"
	"io"
	"net/netip"
	"sync"
	"time"
)

// DenyLog writes one line per denied connection, rate-limited with a token
// bucket so a guest retrying in a loop cannot flood the log. Lines dropped by
// the limit are counted and reported with the next line that gets through.
type DenyLog struct {
	out   io.Writer
	burst float64
	rate  float64 // tokens per second
	now   func() time.Time

	mu         sync.Mutex
	tokens     float64
	last       time.Time
	suppressed uint64
	total      uint64
}

// NewDenyLog logs to out: up to burst lines at once, then perSecond lines a
// second.
func NewDenyLog(out io.Writer, burst int, perSecond float64) *DenyLog {
	return &DenyLog{out: out, burst: float64(burst), rate: perSecond, tokens: float64(burst), now: time.Now}
}

// Deny records one denied connection attempt.
func (d *DenyLog) Deny(proto string, src, dst netip.AddrPort, reason string) {
	if d == nil {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.total++
	now := d.now()
	if !d.last.IsZero() {
		d.tokens += now.Sub(d.last).Seconds() * d.rate
		if d.tokens > d.burst {
			d.tokens = d.burst
		}
	}
	d.last = now
	if d.tokens < 1 {
		d.suppressed++
		return
	}
	d.tokens--
	line := fmt.Sprintf("%s pill-vm-net: deny %s %s -> %s (%s)",
		now.UTC().Format(time.RFC3339), proto, src, dst, reason)
	if d.suppressed > 0 {
		line += fmt.Sprintf(" [%d more denials not logged]", d.suppressed)
		d.suppressed = 0
	}
	_, _ = io.WriteString(d.out, line+"\n")
}

// Total is the number of denials recorded, logged or not.
func (d *DenyLog) Total() uint64 {
	if d == nil {
		return 0
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.total
}
