package vnet

import (
	"errors"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	log "github.com/sirupsen/logrus"
)

func addrs(s ...string) []netip.Addr {
	out := make([]netip.Addr, len(s))
	for i, a := range s {
		out[i] = netip.MustParseAddr(a)
	}
	return out
}

func TestAdapterNameservers(t *testing.T) {
	for _, tc := range []struct {
		name     string
		adapters []adapter
		want     []string
	}{
		{"none", nil, nil},
		{
			"ipv4 and ipv6 in adapter order",
			[]adapter{
				{Up: true, HasGateway: true, DNSServers: addrs("192.0.2.53", "2001:db8::53")},
				{Up: true, HasGateway: true, DNSServers: addrs("198.51.100.53")},
			},
			[]string{"192.0.2.53:53", "[2001:db8::53]:53", "198.51.100.53:53"},
		},
		{
			"duplicates across adapters are listed once, first place kept",
			[]adapter{
				{Up: true, HasGateway: true, DNSServers: addrs("192.0.2.53", "198.51.100.53")},
				{Up: true, HasGateway: true, DNSServers: addrs("198.51.100.53", "192.0.2.53", "203.0.113.53")},
			},
			[]string{"192.0.2.53:53", "198.51.100.53:53", "203.0.113.53:53"},
		},
		{
			"windows' default fec0:0:0:ffff::1-3 servers are skipped",
			[]adapter{{Up: true, HasGateway: true, DNSServers: addrs("fec0:0:0:ffff::1", "fec0:0:0:ffff::2%7", "fec0:0:0:ffff::3", "192.0.2.53")}},
			[]string{"192.0.2.53:53"},
		},
		{
			"adapters that are down, loopback or without a gateway are skipped",
			[]adapter{
				{Up: false, HasGateway: true, DNSServers: addrs("192.0.2.1")},
				{Up: true, Loopback: true, HasGateway: true, DNSServers: addrs("192.0.2.2")},
				{Up: true, HasGateway: false, DNSServers: addrs("192.0.2.3")},
				{Up: true, HasGateway: true, DNSServers: addrs("192.0.2.4")},
			},
			[]string{"192.0.2.4:53"},
		},
		{
			"unspecified and invalid addresses are skipped",
			[]adapter{{Up: true, HasGateway: true, DNSServers: []netip.Addr{{}, netip.IPv4Unspecified(), netip.IPv6Unspecified(), netip.MustParseAddr("192.0.2.53")}}},
			[]string{"192.0.2.53:53"},
		},
		{
			"ipv4-mapped ipv6 is listed as ipv4",
			[]adapter{{Up: true, HasGateway: true, DNSServers: addrs("::ffff:192.0.2.53", "192.0.2.53")}},
			[]string{"192.0.2.53:53"},
		},
		{
			"a link-local ipv6 server keeps its interface as zone, others lose theirs",
			[]adapter{{Up: true, HasGateway: true, DNSServers: addrs("fe80::1%12", "2001:db8::53%12")}},
			[]string{"[fe80::1%12]:53", "[2001:db8::53]:53"},
		},
		{
			// The host picks its servers; the guest's egress policy is
			// not applied to them (see nameservers.go). Loopback, LAN and
			// tailnet servers are kept, as resolv.conf's are on Unix.
			"loopback, lan and magicdns servers are the host's and kept",
			[]adapter{{Up: true, HasGateway: true, DNSServers: addrs("127.0.0.1", "192.168.1.1", "100.100.100.100")}},
			[]string{"127.0.0.1:53", "192.168.1.1:53", "100.100.100.100:53"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := adapterNameservers(tc.adapters); !slices.Equal(got, tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
}

// captureLog sends logrus output to a buffer for the test.
func captureLog(t *testing.T) *syncBuffer {
	t.Helper()
	buf := &syncBuffer{}
	out, level := log.StandardLogger().Out, log.GetLevel()
	log.SetOutput(buf)
	log.SetLevel(log.InfoLevel)
	t.Cleanup(func() {
		log.SetOutput(out)
		log.SetLevel(level)
	})
	return buf
}

func TestAdapterSource(t *testing.T) {
	logs := captureLog(t)
	calls := 0
	var next []adapter
	var nextErr error
	list := func() ([]adapter, error) {
		calls++
		return next, nextErr
	}
	up := func(s ...string) []adapter { return []adapter{{Up: true, HasGateway: true, DNSServers: addrs(s...)}} }

	// Nothing at startup: one warning, no forwarding.
	src := newAdapterSource(0, list)
	if got := src.nameservers(); len(got) != 0 {
		t.Fatalf("no adapters: %v", got)
	}
	if n := strings.Count(logs.String(), "no DNS servers found on the network adapters"); n != 1 {
		t.Fatalf("%d warnings, want 1:\n%s", n, logs.String())
	}
	if strings.Contains(logs.String(), "resolv.conf") {
		t.Fatalf("mentions resolv.conf:\n%s", logs.String())
	}

	// A network comes up.
	next = up("192.0.2.53")
	if got := src.nameservers(); !slices.Equal(got, []string{"192.0.2.53:53"}) {
		t.Fatalf("got %v", got)
	}
	if !strings.Contains(logs.String(), "using DNS servers [192.0.2.53:53]") {
		t.Fatalf("no info line:\n%s", logs.String())
	}

	// Errors and empty reads keep the last good list.
	next, nextErr = nil, errors.New("boom")
	if got := src.nameservers(); !slices.Equal(got, []string{"192.0.2.53:53"}) {
		t.Fatalf("after error: %v", got)
	}
	nextErr = nil
	if got := src.nameservers(); !slices.Equal(got, []string{"192.0.2.53:53"}) {
		t.Fatalf("after empty read: %v", got)
	}

	// Another network.
	next = up("198.51.100.53")
	if got := src.nameservers(); !slices.Equal(got, []string{"198.51.100.53:53"}) {
		t.Fatalf("after change: %v", got)
	}

	// Within the TTL, the adapters are not read again.
	cached := newAdapterSource(time.Hour, list)
	before := calls
	next = up("203.0.113.53")
	if got := cached.nameservers(); !slices.Equal(got, []string{"198.51.100.53:53"}) {
		t.Fatalf("cached: %v", got)
	}
	if calls != before {
		t.Fatalf("adapters read %d times within the ttl", calls-before)
	}
}

// TestAdapterSourceReadsOutsideTheLock checks that a slow read of the
// adapters does not hold up other forwarded queries: while one caller reads,
// the others get the servers from the last read at once, and only one read
// runs at a time.
func TestAdapterSourceReadsOutsideTheLock(t *testing.T) {
	captureLog(t)
	var (
		mu      sync.Mutex
		gate    chan struct{}
		reads   int
		started = make(chan struct{}, 1)
	)
	list := func() ([]adapter, error) {
		mu.Lock()
		reads++
		g := gate
		mu.Unlock()
		if g != nil {
			started <- struct{}{}
			<-g
			return []adapter{{Up: true, HasGateway: true, DNSServers: addrs("198.51.100.53")}}, nil
		}
		return []adapter{{Up: true, HasGateway: true, DNSServers: addrs("192.0.2.53")}}, nil
	}
	src := newAdapterSource(0, list)

	// The next read blocks until the gate opens.
	mu.Lock()
	gate = make(chan struct{})
	mu.Unlock()
	slow := make(chan []string)
	go func() { slow <- src.nameservers() }()
	<-started

	for range 3 {
		done := make(chan []string)
		go func() { done <- src.nameservers() }()
		select {
		case got := <-done:
			if !slices.Equal(got, []string{"192.0.2.53:53"}) {
				t.Fatalf("during the read: %v", got)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("a query waited for the adapter read")
		}
	}
	mu.Lock()
	if reads != 2 {
		t.Fatalf("%d reads, want 2 (startup and the slow one)", reads)
	}
	mu.Unlock()

	close(gate)
	if got := <-slow; !slices.Equal(got, []string{"198.51.100.53:53"}) {
		t.Fatalf("the slow read: %v", got)
	}
	mu.Lock()
	gate = nil
	mu.Unlock()
	if got := src.nameservers(); !slices.Equal(got, []string{"192.0.2.53:53"}) {
		t.Fatalf("after the read: %v", got)
	}
}
