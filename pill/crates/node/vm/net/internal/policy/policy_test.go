package policy

import (
	"errors"
	"net"
	"net/netip"
	"testing"
	"time"
)

var hostAddr = netip.MustParseAddr("203.0.113.7")
var hostAddr6 = netip.MustParseAddr("2001:db8::7")

func hostAddrs() []netip.Addr { return []netip.Addr{hostAddr, hostAddr6} }

type flags struct{ lan, tailnet bool }

var allFlags = []flags{{false, false}, {false, true}, {true, false}, {true, true}}

func TestPolicy(t *testing.T) {
	// want maps each flag combination to (allowed, reason).
	type want struct {
		allowed bool
		reason  string
	}
	always := func(reason string) map[flags]want {
		m := map[flags]want{}
		for _, f := range allFlags {
			m[f] = want{false, reason}
		}
		return m
	}
	allow := map[flags]want{}
	for _, f := range allFlags {
		allow[f] = want{true, ""}
	}
	lanOnly := func(reason string) map[flags]want {
		return map[flags]want{
			{false, false}: {false, reason},
			{false, true}:  {false, reason},
			{true, false}:  {true, ""},
			{true, true}:   {true, ""},
		}
	}
	tailnetOnly := map[flags]want{
		{false, false}: {false, ReasonTailnet},
		{false, true}:  {true, ""},
		{true, false}:  {false, ReasonTailnet},
		{true, true}:   {true, ""},
	}

	cases := []struct {
		addr string
		want map[flags]want
	}{
		// always denied, IPv4
		{"0.0.0.0", always(ReasonThisNetwork)},
		{"0.255.1.2", always(ReasonThisNetwork)},
		{"127.0.0.1", always(ReasonLoopback)},
		{"127.255.255.254", always(ReasonLoopback)},
		{"169.254.169.254", always(ReasonLinkLocal)},
		{"169.254.0.1", always(ReasonLinkLocal)},
		{"224.0.0.1", always(ReasonMulticast)},
		{"239.255.255.250", always(ReasonMulticast)},
		{"255.255.255.255", always(ReasonBroadcast)},
		{"192.168.127.1", always(ReasonVirtualNetwork)},
		{"192.168.127.254", always(ReasonVirtualNetwork)},
		{"192.168.127.255", always(ReasonVirtualNetwork)},
		// always denied, IPv6
		{"::", always(ReasonThisNetwork)},
		{"::1", always(ReasonLoopback)},
		{"fe80::1", always(ReasonLinkLocal)},
		{"fe80::1%eth0", always(ReasonLinkLocal)},
		{"febf:ffff::1", always(ReasonLinkLocal)},
		{"ff02::1", always(ReasonMulticast)},
		{"ff05::1:3", always(ReasonMulticast)},
		// IPv4-mapped IPv6 is checked as IPv4
		{"::ffff:127.0.0.1", always(ReasonLoopback)},
		{"::ffff:169.254.169.254", always(ReasonLinkLocal)},
		{"::ffff:10.1.2.3", lanOnly(ReasonLAN)},
		{"::ffff:100.100.100.100", tailnetOnly},
		{"::ffff:1.1.1.1", allow},
		// NAT64 is checked as itself and as the embedded IPv4 address
		{"64:ff9b::7f00:1", always(ReasonLoopback)},
		{"64:ff9b::a9fe:a9fe", always(ReasonLinkLocal)},
		{"64:ff9b::a01:203", lanOnly(ReasonLAN)},
		// Local-use NAT64: a site's own translator, its LAN behind it.
		{"64:ff9b:1::808:808", lanOnly(ReasonLAN)},
		{"64:ff9b:1:ffff::1", lanOnly(ReasonLAN)},
		{"64:ff9b::6464:6464", tailnetOnly},
		{"64:ff9b::101:101", allow},
		// tailnet
		{"100.64.0.1", tailnetOnly},
		{"100.100.100.100", tailnetOnly},
		{"100.127.255.255", tailnetOnly},
		{"fd7a:115c:a1e0::1", tailnetOnly},
		{"fd7a:115c:a1e0:ffff::1", tailnetOnly},
		// just outside the tailnet
		{"100.63.255.255", allow},
		{"100.128.0.0", allow},
		{"fd7a:115c:a1e1::1", lanOnly(ReasonLAN)},
		// LAN
		{"10.0.0.1", lanOnly(ReasonLAN)},
		{"10.255.255.255", lanOnly(ReasonLAN)},
		{"172.16.0.1", lanOnly(ReasonLAN)},
		{"172.31.255.255", lanOnly(ReasonLAN)},
		{"192.168.0.1", lanOnly(ReasonLAN)},
		{"192.168.1.10", lanOnly(ReasonLAN)},
		{"192.168.128.1", lanOnly(ReasonLAN)},
		{"fc00::1", lanOnly(ReasonLAN)},
		{"fd12:3456::1", lanOnly(ReasonLAN)},
		// just outside LAN ranges
		{"11.0.0.1", allow},
		{"172.15.255.255", allow},
		{"172.32.0.0", allow},
		{"192.167.255.255", allow},
		{"192.169.0.0", allow},
		{"fe00::1", allow},
		// the host's own addresses
		{hostAddr.String(), lanOnly(ReasonHost)},
		{hostAddr6.String(), lanOnly(ReasonHost)},
		{"::ffff:" + hostAddr.String(), lanOnly(ReasonHost)},
		// the internet
		{"1.1.1.1", allow},
		{"93.184.215.14", allow},
		{"8.8.8.8", allow},
		{"2606:4700:4700::1111", allow},
		{"2001:4860:4860::8888", allow},
	}
	for _, tc := range cases {
		addr := netip.MustParseAddr(tc.addr)
		for _, f := range allFlags {
			p := &Policy{LAN: f.lan, Tailnet: f.tailnet, HostAddrs: hostAddrs}
			allowed, reason := p.Check(addr)
			w := tc.want[f]
			if allowed != w.allowed || reason != w.reason {
				t.Errorf("Check(%s) lan=%v tailnet=%v = (%v, %q), want (%v, %q)",
					tc.addr, f.lan, f.tailnet, allowed, reason, w.allowed, w.reason)
			}
		}
	}
}

func TestHostAddressInTailnetIsDeniedWithLANOff(t *testing.T) {
	ts := netip.MustParseAddr("100.101.102.103")
	p := &Policy{LAN: false, Tailnet: true, HostAddrs: func() []netip.Addr { return []netip.Addr{ts} }}
	if ok, reason := p.Check(ts); ok || reason != ReasonHost {
		t.Fatalf("host's own tailnet address: got (%v, %q), want denied as %q", ok, reason, ReasonHost)
	}
	if ok, _ := p.Check(netip.MustParseAddr("100.101.102.104")); !ok {
		t.Fatalf("another tailnet address should be allowed with tailnet on")
	}
}

func TestInvalidAddressDenied(t *testing.T) {
	p := &Policy{LAN: true, Tailnet: true}
	if ok, reason := p.Check(netip.Addr{}); ok || reason != ReasonInvalid {
		t.Fatalf("zero address: got (%v, %q)", ok, reason)
	}
}

func TestNilHostAddrs(t *testing.T) {
	p := &Policy{LAN: false}
	if ok, _ := p.Check(netip.MustParseAddr("1.1.1.1")); !ok {
		t.Fatal("internet address denied with no host address list")
	}
}

func TestHostAddrCache(t *testing.T) {
	calls := 0
	var fail bool
	c := &HostAddrCache{TTL: time.Hour, List: func() ([]net.Addr, error) {
		calls++
		if fail {
			return nil, errors.New("boom")
		}
		return []net.Addr{
			&net.IPNet{IP: net.ParseIP("127.0.0.1"), Mask: net.CIDRMask(8, 32)},
			&net.IPNet{IP: net.ParseIP("::1"), Mask: net.CIDRMask(128, 128)},
			&net.IPNet{IP: net.ParseIP("192.168.1.20").To4(), Mask: net.CIDRMask(24, 32)},
			&net.IPNet{IP: net.ParseIP("192.168.1.21"), Mask: net.CIDRMask(24, 32)}, // 16-byte form
			&net.IPAddr{IP: net.ParseIP("2001:db8::20")},
		}, nil
	}}
	got := c.Addrs()
	want := []netip.Addr{
		netip.MustParseAddr("192.168.1.20"),
		netip.MustParseAddr("192.168.1.21"),
		netip.MustParseAddr("2001:db8::20"),
	}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
	c.Addrs()
	if calls != 1 {
		t.Fatalf("list called %d times within the TTL", calls)
	}
	c.TTL = 0
	fail = true
	if got := c.Addrs(); len(got) != 3 {
		t.Fatalf("a failed read should keep the last list, got %v", got)
	}
}
