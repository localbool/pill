//go:build windows

package vnet

import (
	"net"
	"net/netip"
	"strings"
	"testing"
)

// TestReadAdapters reads this host's real adapters: the call works and
// every server it yields is a usable ip:53.
func TestReadAdapters(t *testing.T) {
	adapters, err := readAdapters()
	if err != nil {
		t.Fatal(err)
	}
	if len(adapters) == 0 {
		t.Fatal("no network adapters")
	}
	servers := adapterNameservers(adapters)
	t.Logf("%d adapters, DNS servers %v", len(adapters), servers)
	for _, s := range servers {
		host, port, err := net.SplitHostPort(s)
		if err != nil || port != "53" {
			t.Fatalf("server %q: %v", s, err)
		}
		ip, err := netip.ParseAddr(host)
		if err != nil {
			t.Fatalf("server %q: %v", s, err)
		}
		if siteLocalDNS.Contains(ip.WithZone("")) || ip.IsUnspecified() {
			t.Fatalf("server %q should have been skipped", s)
		}
	}
}

// TestHostNameserversWithoutResolvConf is the Windows bug: the gateway's DNS
// server used to look for /etc/resolv.conf and warn that it was missing.
func TestHostNameserversWithoutResolvConf(t *testing.T) {
	logs := captureLog(t)
	servers := hostNameservers()()
	if strings.Contains(logs.String(), "resolv.conf") {
		t.Fatalf("logged about resolv.conf:\n%s", logs.String())
	}
	if len(servers) == 0 {
		t.Logf("this host has no adapter with a gateway and a DNS server:\n%s", logs.String())
	}
}
