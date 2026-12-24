//go:build windows

package vnet

import (
	"net/netip"
	"os"
	"strconv"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// adapterTTL is how long one read of the adapters' DNS servers is used.
const adapterTTL = 5 * time.Second

// hostNameservers is the host's DNS server list: Windows has no
// /etc/resolv.conf, so it comes from the network adapters, as Go's resolver
// gets it.
func hostNameservers() func() []string {
	return newAdapterSource(adapterTTL, readAdapters).nameservers
}

// readAdapters lists the host's network adapters with GetAdaptersAddresses
// (iphlpapi.dll, which Go's net package loads too, from System32).
func readAdapters() ([]adapter, error) {
	const flags = windows.GAA_FLAG_SKIP_UNICAST | windows.GAA_FLAG_SKIP_ANYCAST |
		windows.GAA_FLAG_SKIP_MULTICAST | windows.GAA_FLAG_SKIP_FRIENDLY_NAME |
		windows.GAA_FLAG_INCLUDE_GATEWAYS
	size := uint32(15000) // the recommended first size
	var buf []byte
	for {
		buf = make([]byte, size)
		err := windows.GetAdaptersAddresses(windows.AF_UNSPEC, flags, 0, (*windows.IpAdapterAddresses)(unsafe.Pointer(&buf[0])), &size)
		if err == nil {
			if size == 0 {
				return nil, nil
			}
			break
		}
		if err != windows.ERROR_BUFFER_OVERFLOW || size <= uint32(len(buf)) {
			return nil, os.NewSyscallError("getadaptersaddresses", err)
		}
	}
	var out []adapter
	for aa := (*windows.IpAdapterAddresses)(unsafe.Pointer(&buf[0])); aa != nil; aa = aa.Next {
		a := adapter{
			Up:         aa.OperStatus == windows.IfOperStatusUp,
			Loopback:   aa.IfType == windows.IF_TYPE_SOFTWARE_LOOPBACK,
			HasGateway: aa.FirstGatewayAddress != nil,
		}
		for d := aa.FirstDnsServerAddress; d != nil; d = d.Next {
			if ip, ok := socketAddr(&d.Address); ok {
				a.DNSServers = append(a.DNSServers, ip)
			}
		}
		out = append(out, a)
	}
	return out, nil
}

// socketAddr is the address of sa, with the scope of an IPv6 one as its zone.
func socketAddr(sa *windows.SocketAddress) (netip.Addr, bool) {
	if sa.Sockaddr == nil {
		return netip.Addr{}, false
	}
	switch {
	case sa.Sockaddr.Addr.Family == windows.AF_INET && uintptr(sa.SockaddrLength) >= unsafe.Sizeof(windows.RawSockaddrInet4{}):
		in4 := (*windows.RawSockaddrInet4)(unsafe.Pointer(sa.Sockaddr))
		return netip.AddrFrom4(in4.Addr), true
	case sa.Sockaddr.Addr.Family == windows.AF_INET6 && uintptr(sa.SockaddrLength) >= unsafe.Sizeof(windows.RawSockaddrInet6{}):
		in6 := (*windows.RawSockaddrInet6)(unsafe.Pointer(sa.Sockaddr))
		ip := netip.AddrFrom16(in6.Addr)
		if in6.Scope_id != 0 {
			ip = ip.WithZone(strconv.FormatUint(uint64(in6.Scope_id), 10))
		}
		return ip, true
	}
	return netip.Addr{}, false
}
