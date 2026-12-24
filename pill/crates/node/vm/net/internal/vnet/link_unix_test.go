//go:build linux || darwin

package vnet

import (
	"net"
	"testing"

	"pill.dev/pill/vm/net/internal/guesttest"
)

// The links of Linux and macOS: the --fd socketpair (the default) and the
// --unix-stream stream.
const defaultLink = dgramLink

var allLinks = []link{dgramLink, streamLink}

func dgramPair(t *testing.T) (netEnd, vmEnd net.Conn) {
	t.Helper()
	f, vm, err := guesttest.Socketpair()
	if err != nil {
		t.Fatal(err)
	}
	c, err := net.FileConn(f)
	f.Close()
	if err != nil {
		vm.Close()
		t.Fatal(err)
	}
	return c, vm
}
