//go:build windows

// The tests are adapted from gvisor-tap-vsock v0.9.1
// pkg/virtualnetwork/clock_windows_test.go (Copyright the gvisor-tap-vsock
// authors, Apache License 2.0), with modifications: the standard testing
// package instead of testify, and createStack's endpoint is the one New builds.

package vnet

import (
	"testing"
	"time"

	"github.com/containers/gvisor-tap-vsock/pkg/tap"
)

func TestStackUsesClock(t *testing.T) {
	endpoint, err := tap.NewLinkEndpoint(false, DefaultMTU, GatewayMAC, GatewayIP, nil)
	if err != nil {
		t.Fatal(err)
	}
	s, err := createStack(endpoint)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if c, ok := s.Clock().(*qpcClock); !ok {
		t.Fatalf("the stack's clock is %T, want *qpcClock", s.Clock())
	} else {
		t.Logf("QueryPerformanceFrequency: %d Hz", c.freq)
	}
}

func TestClockResolution(t *testing.T) {
	// TCP compares transmit times and takes RTT samples from NowMonotonic, so
	// it must move in steps much smaller than a round trip to the VM. Go's
	// monotonic clock mostly moves at the system timer tick on Windows: every
	// 0.5 ms at best. Up to a few hundred steps a second can still be
	// shorter, so the test needs many more fine steps.
	const (
		fineStep  = 50 * time.Microsecond
		wantSteps = 10000
		timeout   = time.Second
	)
	c := newClock()
	if c == nil {
		t.Fatal("newClock returned nil: no QueryPerformanceCounter clock")
	}

	prev := c.NowMonotonic()
	steps := 0
	for deadline := time.Now().Add(timeout); steps < wantSteps && time.Now().Before(deadline); {
		now := c.NowMonotonic()
		if now.Before(prev) {
			t.Fatalf("the clock went backwards: %v after %v", now, prev)
		}
		if step := now.Sub(prev); step > 0 && step < fineStep {
			steps++
		}
		prev = now
	}
	if steps < wantSteps {
		t.Fatalf("%d steps of NowMonotonic under %v in %v, want at least %d", steps, fineStep, timeout, wantSteps)
	}
}

func TestClockKeepsTime(t *testing.T) {
	c := newClock()
	if c == nil {
		t.Fatal("newClock returned nil: no QueryPerformanceCounter clock")
	}

	start, wallStart := c.NowMonotonic(), time.Now()
	time.Sleep(500 * time.Millisecond)
	elapsed, wallElapsed := c.NowMonotonic().Sub(start), time.Since(wallStart)
	// time.Now can be a 15.6 ms timer tick behind, and the runner may pause
	// the test between the two reads.
	if d := elapsed - wallElapsed; d < -50*time.Millisecond || d > 50*time.Millisecond {
		t.Fatalf("the clock measured %v while the wall clock measured %v", elapsed, wallElapsed)
	}
}

func BenchmarkClockNowMonotonic(b *testing.B) {
	c := newClock()
	if c == nil {
		b.Fatal("newClock returned nil: no QueryPerformanceCounter clock")
	}
	b.ReportAllocs()
	for b.Loop() {
		c.NowMonotonic()
	}
}
