//go:build windows

package vnet

import (
	"net"
	"testing"
)

// Windows has no SOCK_DGRAM socketpair: its one link is the --unix-stream
// stream.
const defaultLink = streamLink

var allLinks = []link{streamLink}

func dgramPair(t *testing.T) (netEnd, vmEnd net.Conn) {
	t.Helper()
	t.Skip("no SOCK_DGRAM socketpair on Windows")
	return nil, nil
}
