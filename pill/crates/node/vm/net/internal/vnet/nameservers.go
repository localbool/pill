package vnet

import (
	"errors"
	"net"
	"net/netip"
	"slices"
	"sync"
	"time"

	log "github.com/sirupsen/logrus"
)

// The host's DNS servers that the gateway forwards the query types Go's
// resolver cannot look up (SOA, PTR, CAA, ...) to. Like Go's resolver, and
// like the library on Linux and macOS, the gateway uses whatever servers
// the host is configured with, without the egress policy: the guest cannot
// pick them, its own packets to any DNS server still go through the policy,
// and the A/AAAA/TXT/... lookups of the same names already go to those
// servers through the host's resolver.

// adapter is what the gateway needs to know of one network adapter of a
// Windows host.
type adapter struct {
	Up         bool
	Loopback   bool
	HasGateway bool
	// DNSServers are the adapter's DNS servers in its order, with the zone
	// (the interface index) of link-local IPv6 ones.
	DNSServers []netip.Addr
}

// siteLocalDNS is the deprecated site-local range (RFC 3879) of the
// fec0:0:0:ffff::1-3 servers Windows lists on adapters with no IPv6 DNS
// server configured. Nothing answers there.
var siteLocalDNS = netip.MustParsePrefix("fec0::/10")

// adapterNameservers picks the DNS servers ("ip:53") of the adapters that
// are up, are not loopback and have a gateway, in adapter order and without
// repeats. The rules are those of Go's resolver on Windows (net.dnsReadConfig),
// so the gateway forwards to the servers Go itself would ask.
//
// Like Go's, the gateway rule skips VPN adapters that have no gateway of
// their own (split tunnels, Tailscale): their DNS servers are never asked. On
// such hosts a forwarded query (SOA, PTR, ...) for an internal zone the VPN's
// servers answer may get NXDOMAIN from the other servers, while the typed
// lookups of the same names succeed, since the host's resolver follows the
// system's per-zone rules (NRPT).
func adapterNameservers(adapters []adapter) []string {
	var out []string
	for _, a := range adapters {
		if !a.Up || a.Loopback || !a.HasGateway {
			continue
		}
		for _, ip := range a.DNSServers {
			ip = ip.Unmap()
			// Only a link-local server needs its zone (its interface).
			if !ip.IsLinkLocalUnicast() {
				ip = ip.WithZone("")
			}
			if !ip.IsValid() || ip.IsUnspecified() || siteLocalDNS.Contains(ip.WithZone("")) {
				continue
			}
			s := net.JoinHostPort(ip.String(), "53")
			if !slices.Contains(out, s) {
				out = append(out, s)
			}
		}
	}
	return out
}

// errNoAdapterDNS is the error of reading adapters that list no usable DNS
// server.
var errNoAdapterDNS = errors.New("no adapter that is up and has a gateway lists a DNS server")

// adapterSource lists the DNS servers of the host's network adapters, read
// again at most once per ttl so that network changes (a new DHCP lease, a VPN
// coming up) are followed without asking Windows for every query.
type adapterSource struct {
	ttl  time.Duration
	list func() ([]adapter, error)

	mu      sync.Mutex
	servers []string
	fetched time.Time
	failed  bool
	// reading is set while one caller reads the adapters, outside mu.
	reading bool
}

func newAdapterSource(ttl time.Duration, list func() ([]adapter, error)) *adapterSource {
	s := &adapterSource{ttl: ttl, list: list}
	// Read once now so that the servers, or a problem reading them, are
	// logged at startup.
	s.nameservers()
	return s
}

// nameservers returns the servers. If the adapters cannot be read or list no
// usable server, for example while the network is switching, the servers
// from the last good read are kept, as the library keeps them when
// /etc/resolv.conf is being rewritten. The returned slice must not be
// modified.
//
// The adapters are read outside the lock, so that forwarded queries are not
// held up by the read, and by one caller at a time, because the read is slow:
// while it runs, the other callers get the servers from the last read.
// (resolvConf on Unix also reads outside its lock, but without this guard,
// as reading /etc/resolv.conf again is cheap.)
func (s *adapterSource) nameservers() []string {
	s.mu.Lock()
	if s.reading || (!s.fetched.IsZero() && time.Since(s.fetched) < s.ttl) {
		servers := s.servers
		s.mu.Unlock()
		return servers
	}
	s.reading = true
	s.mu.Unlock()

	adapters, err := s.list()

	s.mu.Lock()
	defer s.mu.Unlock()
	s.reading = false
	s.fetched = time.Now()
	var servers []string
	if err == nil {
		if servers = adapterNameservers(adapters); len(servers) == 0 {
			err = errNoAdapterDNS
		}
	}
	if err != nil {
		if !s.failed {
			s.failed = true
			if len(s.servers) == 0 {
				log.Warnf("no DNS servers found on the network adapters, DNS queries for SOA/PTR and other unhandled types will not be forwarded: %v", err)
			} else {
				log.Warnf("no DNS servers found on the network adapters, DNS queries for SOA/PTR and other unhandled types are still forwarded to %v: %v", s.servers, err)
			}
		}
		return s.servers
	}
	if s.failed || !slices.Equal(servers, s.servers) {
		log.Infof("using DNS servers %v of the network adapters for SOA/PTR and other unhandled query types", servers)
	}
	s.servers, s.failed = servers, false
	return s.servers
}
