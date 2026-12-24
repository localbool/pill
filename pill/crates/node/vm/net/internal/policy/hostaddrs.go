package policy

import (
	"net"
	"net/netip"
	"sync"
	"time"
)

// HostAddrCache lists the host's own non-loopback addresses, read again at
// most once per TTL so that address changes (a new DHCP lease, a VPN coming
// up) are followed without a lookup per connection.
type HostAddrCache struct {
	TTL time.Duration
	// List returns the addresses; nil means net.InterfaceAddrs.
	List func() ([]net.Addr, error)

	mu      sync.Mutex
	addrs   []netip.Addr
	fetched time.Time
}

// Addrs returns the host's addresses. If they cannot be read, the last good
// list is kept.
func (c *HostAddrCache) Addrs() []netip.Addr {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.fetched.IsZero() && time.Since(c.fetched) < c.TTL {
		return c.addrs
	}
	list := c.List
	if list == nil {
		list = net.InterfaceAddrs
	}
	raw, err := list()
	c.fetched = time.Now()
	if err != nil {
		return c.addrs
	}
	addrs := make([]netip.Addr, 0, len(raw))
	for _, a := range raw {
		var ip net.IP
		switch v := a.(type) {
		case *net.IPNet:
			ip = v.IP
		case *net.IPAddr:
			ip = v.IP
		}
		addr, ok := netip.AddrFromSlice(ip)
		if !ok {
			continue
		}
		addr = addr.Unmap()
		if addr.IsLoopback() {
			continue
		}
		addrs = append(addrs, addr)
	}
	c.addrs = addrs
	return addrs
}
