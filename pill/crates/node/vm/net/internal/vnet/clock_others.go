//go:build !windows

// Adapted from gvisor-tap-vsock v0.9.1 pkg/virtualnetwork/clock_others.go
// (Copyright the gvisor-tap-vsock authors, Apache License 2.0), with
// modifications: the package is vnet instead of virtualnetwork.

package vnet

import "gvisor.dev/gvisor/pkg/tcpip"

// newClock returns nil, so the gVisor stack uses its default clock: Go's
// monotonic clock is fine-grained outside Windows (see clock_windows.go).
func newClock() tcpip.Clock {
	return nil
}
