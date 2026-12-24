//go:build !windows

package vnet

import (
	"fmt"
	"testing"

	"github.com/containers/gvisor-tap-vsock/pkg/tap"
	"gvisor.dev/gvisor/pkg/tcpip"
)

// Outside Windows newClock returns nil, so the stack keeps gVisor's default
// clock (tcpip.NewStdClock).
func TestStackUsesDefaultClock(t *testing.T) {
	if c := newClock(); c != nil {
		t.Fatalf("newClock() = %T, want nil", c)
	}
	endpoint, err := tap.NewLinkEndpoint(false, DefaultMTU, GatewayMAC, GatewayIP, nil)
	if err != nil {
		t.Fatal(err)
	}
	s, err := createStack(endpoint)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	got, want := fmt.Sprintf("%T", s.Clock()), fmt.Sprintf("%T", tcpip.NewStdClock())
	if got != want {
		t.Fatalf("the stack's clock is %s, want gVisor's default %s", got, want)
	}
}
