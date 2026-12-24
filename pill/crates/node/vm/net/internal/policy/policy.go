// Package policy decides which destinations a guest may open TCP and UDP
// connections (and send pings) to.
//
// The order of the checks:
//
//  1. Always denied: this network (0.0.0.0/8, ::/128), loopback (127.0.0.0/8,
//     ::1), link-local (169.254.0.0/16 including cloud metadata
//     169.254.169.254, fe80::/10), multicast (224.0.0.0/4, ff00::/8), the
//     limited broadcast 255.255.255.255, and the VM's own virtual network
//     (192.168.127.0/24). The virtual network is denied because the
//     forwarder would otherwise dial those addresses on the host's real
//     network: a connection to the gateway on a port it does not serve
//     itself must not leave the process.
//  2. With LAN off: the host's own addresses (any interface, any range).
//  3. The tailnet (100.64.0.0/10, fd7a:115c:a1e0::/48, so also MagicDNS at
//     100.100.100.100): denied unless Tailnet is on. It is checked before the
//     LAN ranges, so Tailnet on allows fd7a:115c:a1e0::/48 even though it
//     sits inside fc00::/7.
//  4. With LAN off: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, fc00::/7,
//     and local-use NAT64 (64:ff9b:1::/48).
//  5. Everything else is allowed.
//
// IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) are checked as their IPv4
// address, and NAT64 addresses (64:ff9b::/96) are checked both as themselves
// and as the IPv4 address they embed.
package policy

import (
	"net/netip"
)

// Reasons returned by Check for a denied address.
const (
	ReasonThisNetwork    = "this-network"
	ReasonLoopback       = "loopback"
	ReasonLinkLocal      = "link-local"
	ReasonMulticast      = "multicast"
	ReasonBroadcast      = "broadcast"
	ReasonVirtualNetwork = "virtual-network"
	ReasonHost           = "host-address"
	ReasonTailnet        = "tailnet"
	ReasonLAN            = "lan"
	ReasonInvalid        = "invalid-address"
)

// VirtualNetwork is the guest's virtual network.
var VirtualNetwork = netip.MustParsePrefix("192.168.127.0/24")

type rule struct {
	prefix netip.Prefix
	reason string
}

var alwaysDenied = []rule{
	{netip.MustParsePrefix("0.0.0.0/8"), ReasonThisNetwork},
	{netip.MustParsePrefix("::/128"), ReasonThisNetwork},
	{netip.MustParsePrefix("127.0.0.0/8"), ReasonLoopback},
	{netip.MustParsePrefix("::1/128"), ReasonLoopback},
	{netip.MustParsePrefix("169.254.0.0/16"), ReasonLinkLocal},
	{netip.MustParsePrefix("fe80::/10"), ReasonLinkLocal},
	{netip.MustParsePrefix("224.0.0.0/4"), ReasonMulticast},
	{netip.MustParsePrefix("ff00::/8"), ReasonMulticast},
	{netip.MustParsePrefix("255.255.255.255/32"), ReasonBroadcast},
	{VirtualNetwork, ReasonVirtualNetwork},
}

var tailnet = []netip.Prefix{
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("fd7a:115c:a1e0::/48"),
}

var lan = []netip.Prefix{
	netip.MustParsePrefix("10.0.0.0/8"),
	netip.MustParsePrefix("172.16.0.0/12"),
	netip.MustParsePrefix("192.168.0.0/16"),
	netip.MustParsePrefix("fc00::/7"),
	// Local-use NAT64 (RFC 8215): a site's own translator, which reaches
	// that site's private IPv4 ranges whatever the address embeds.
	netip.MustParsePrefix("64:ff9b:1::/48"),
}

var nat64 = netip.MustParsePrefix("64:ff9b::/96")

// Policy is the egress policy of one VM.
type Policy struct {
	// LAN allows private ranges and the host's own addresses.
	LAN bool
	// Tailnet allows the Tailscale ranges.
	Tailnet bool
	// HostAddrs lists the host's own addresses. It is only consulted when
	// LAN is off. Nil means none.
	HostAddrs func() []netip.Addr
}

// Check reports whether the guest may connect to addr, and if not, why.
func (p *Policy) Check(addr netip.Addr) (allowed bool, reason string) {
	if !addr.IsValid() {
		return false, ReasonInvalid
	}
	addr = addr.Unmap().WithZone("")
	if ok, reason := p.check(addr); !ok {
		return false, reason
	}
	if addr.Is6() && nat64.Contains(addr) {
		b := addr.As16()
		return p.check(netip.AddrFrom4([4]byte{b[12], b[13], b[14], b[15]}))
	}
	return true, ""
}

func (p *Policy) check(addr netip.Addr) (bool, string) {
	for _, r := range alwaysDenied {
		if r.prefix.Contains(addr) {
			return false, r.reason
		}
	}
	if !p.LAN && p.HostAddrs != nil {
		for _, h := range p.HostAddrs() {
			if h.Unmap().WithZone("") == addr {
				return false, ReasonHost
			}
		}
	}
	for _, prefix := range tailnet {
		if prefix.Contains(addr) {
			if p.Tailnet {
				return true, ""
			}
			return false, ReasonTailnet
		}
	}
	if !p.LAN {
		for _, prefix := range lan {
			if prefix.Contains(addr) {
				return false, ReasonLAN
			}
		}
	}
	return true, ""
}
