// Package vnet is the guest-facing side of pill-vm-net: a gVisor user-mode
// TCP/IP stack behind a virtual Ethernet switch, with a DHCP server and a DNS
// forwarder on the gateway and NAT of the guest's TCP, UDP and ping traffic
// to ordinary host sockets.
//
// It is built from the pieces of github.com/containers/gvisor-tap-vsock
// (pkg/tap, pkg/services/forwarder) rather than its
// pkg/virtualnetwork, which always installs the HTTP services API and the
// forwarders without a destination hook. The library itself is not patched:
//
//   - The TCP, UDP and ICMP forwarders are the library's, installed behind a
//     wrapper (guard) that checks the destination against the egress policy
//     before the library sees the packet. A denied TCP SYN falls through to
//     gVisor's unknown-destination handling, which answers with a RST; a
//     denied UDP datagram or ping is dropped.
//   - The NAT table is empty, so there is no host-loopback alias (gvproxy's
//     192.168.127.254 -> 127.0.0.1), and no ports are forwarded or exposed.
//   - The DHCP server is our own (adapted from the library's) because the
//     library's handler cannot add the hostname option.
//   - The DNS server is our own (adapted from the library's pkg/services/dns)
//     because the library's always reads the upstream servers of the query
//     types Go's resolver cannot look up from /etc/resolv.conf, which Windows
//     does not have (see dns.go).
//   - createStack and its clock (newClock, clock_*.go) are adapted from
//     pkg/virtualnetwork, which does not export them.
//
// The library's forwarders also refuse 169.254.0.0/16 by themselves when
// Ec2MetadataAccess is false (the default, kept here); the policy denies it
// earlier anyway.
package vnet

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"sync"
	"time"

	"github.com/containers/gvisor-tap-vsock/pkg/services/forwarder"
	"github.com/containers/gvisor-tap-vsock/pkg/tap"
	"github.com/containers/gvisor-tap-vsock/pkg/types"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/network/arp"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/icmp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"

	"pill.dev/pill/vm/net/internal/policy"
)

// The virtual network every pill microVM gets.
const (
	Subnet     = "192.168.127.0/24"
	GatewayIP  = "192.168.127.1"
	GuestIP    = "192.168.127.2"
	GatewayMAC = "5a:94:ef:e4:0c:dd"
	Hostname   = "pill"
	DefaultMTU = 1500
)

var gatewayAddr = netip.MustParseAddr(GatewayIP)

const (
	nicID = 1

	// tcpConnectTimeout bounds an outbound connection attempt to an allowed
	// destination; the guest's SYN goes unanswered until then.
	tcpConnectTimeout = 30 * time.Second
	tcpMaxInFlight    = 256
)

// Config configures a Network.
type Config struct {
	MTU int
	// GuestMAC, if set, gets a static DHCP lease for GuestIP.
	GuestMAC string
	Policy   *policy.Policy
	// Denials receives the rate-limited denial log; nil discards it.
	Denials *DenyLog
	// EgressSocket, if set, is the host's unix socket the gateway's
	// EgressPort relays to (the node's credential-injecting proxy).
	EgressSocket string

	// For tests: the DNS server's resolver (nil: the host's) and its
	// upstream servers for the other query types (nil: the host's).
	resolver    upstreamResolver
	nameservers func() []string
}

// Network is one VM's virtual network.
type Network struct {
	cfg    Config
	stack  *stack.Stack
	sw     *tap.Switch
	ipPool *tap.IPPool
}

// New builds the network. Serve connects the VM to it.
func New(cfg Config) (*Network, error) {
	if cfg.MTU == 0 {
		cfg.MTU = DefaultMTU
	}
	if cfg.MTU < 576 || cfg.MTU > 65535 {
		return nil, fmt.Errorf("mtu %d is out of range (576-65535)", cfg.MTU)
	}
	if cfg.Policy == nil {
		return nil, errors.New("no egress policy")
	}

	ipPool, err := tap.NewIPPool(Subnet)
	if err != nil {
		return nil, err
	}
	if err := ipPool.Reserve(GatewayIP, GatewayMAC); err != nil {
		return nil, err
	}
	if cfg.GuestMAC != "" {
		mac, err := net.ParseMAC(cfg.GuestMAC)
		if err != nil {
			return nil, fmt.Errorf("guest mac: %w", err)
		}
		if err := ipPool.Reserve(GuestIP, mac.String()); err != nil {
			return nil, err
		}
	}

	link, err := tap.NewLinkEndpoint(false, uint32(cfg.MTU), GatewayMAC, GatewayIP, nil)
	if err != nil {
		return nil, err
	}
	sw := tap.NewSwitch(false)
	link.Connect(sw)
	sw.Connect(link)

	s, err := createStack(link)
	if err != nil {
		return nil, err
	}
	n := &Network{cfg: cfg, stack: s, sw: sw, ipPool: ipPool}
	n.installForwarders()
	if err := n.startDNS(); err != nil {
		return nil, fmt.Errorf("dns: %w", err)
	}
	if err := n.startDHCP(); err != nil {
		return nil, fmt.Errorf("dhcp: %w", err)
	}
	if cfg.EgressSocket != "" {
		if err := n.startEgress(cfg.EgressSocket); err != nil {
			return nil, fmt.Errorf("egress: %w", err)
		}
	}
	return n, nil
}

// Serve moves frames between the VM and the network until conn fails. conn
// carries one raw Ethernet frame per datagram (gvproxy's "vfkit" framing).
func (n *Network) Serve(ctx context.Context, conn net.Conn) error {
	return n.sw.Accept(ctx, conn, types.VfkitProtocol)
}

// ServeStream moves frames between the VM and the network until conn fails
// (the VM closing its end is an EOF). conn is a stream carrying each raw
// Ethernet frame after its length as 4 big-endian bytes (gvproxy's "qemu"
// framing): what libkrun's unixstream network device speaks, on Windows and
// wherever a VMM connects to a unix socket path instead of inheriting a
// socketpair.
func (n *Network) ServeStream(ctx context.Context, conn net.Conn) error {
	return n.sw.Accept(ctx, conn, types.QemuProtocol)
}

// Leases returns the DHCP leases, IP to MAC.
func (n *Network) Leases() map[string]string { return n.ipPool.Leases() }

// Adapted from gvisor-tap-vsock v0.9.1 pkg/virtualnetwork createStack
// (Apache-2.0), with modifications: the gateway address, subnet and NIC ID
// are this package's constants instead of a types.Configuration's fields.
// The clock (newClock, adapted from the library's clock_*.go), protocols,
// NIC, gateway address, spoofing, promiscuous mode and route table are set
// up as the library sets them up: on Windows the stack reads its monotonic
// time from QueryPerformanceCounter (clock_windows.go), elsewhere it keeps
// gVisor's default clock.
func createStack(endpoint stack.LinkEndpoint) (*stack.Stack, error) {
	s := stack.New(stack.Options{
		// nil outside Windows: gVisor's default clock.
		Clock: newClock(),
		NetworkProtocols: []stack.NetworkProtocolFactory{
			ipv4.NewProtocol,
			arp.NewProtocol,
		},
		TransportProtocols: []stack.TransportProtocolFactory{
			tcp.NewProtocol,
			udp.NewProtocol,
			icmp.NewProtocol4,
		},
	})
	if err := s.CreateNIC(nicID, endpoint); err != nil {
		return nil, errors.New(err.String())
	}
	if err := s.AddProtocolAddress(nicID, tcpip.ProtocolAddress{
		Protocol:          ipv4.ProtocolNumber,
		AddressWithPrefix: tcpip.AddrFrom4(netip.MustParseAddr(GatewayIP).As4()).WithPrefix(),
	}, stack.AddressProperties{}); err != nil {
		return nil, errors.New(err.String())
	}
	// Accept packets for, and answer from, any address: this is how
	// connections to the internet end up in the forwarders.
	s.SetSpoofing(nicID, true)
	s.SetPromiscuousMode(nicID, true)

	prefix := netip.MustParsePrefix(Subnet)
	mask := net.CIDRMask(prefix.Bits(), 32)
	subnet, err := tcpip.NewSubnet(tcpip.AddrFrom4(prefix.Addr().As4()), tcpip.MaskFromBytes(mask))
	if err != nil {
		return nil, err
	}
	s.SetRouteTable([]tcpip.Route{{Destination: subnet, NIC: nicID}})
	return s, nil
}

func (n *Network) installForwarders() {
	// An empty NAT table: no address of the virtual network is translated to
	// the host (no 192.168.127.254 -> 127.0.0.1 alias).
	var natLock sync.Mutex
	nat := map[tcpip.Address]tcpip.Address{}
	const ec2MetadataAccess = false

	tcpFwd := forwarder.TCP(n.stack, nat, &natLock, ec2MetadataAccess, tcpMaxInFlight, tcpConnectTimeout)
	n.stack.SetTransportProtocolHandler(tcp.ProtocolNumber, n.guard("tcp", tcpFwd.HandlePacket, false))

	udpFwd := forwarder.UDP(n.stack, nat, &natLock, ec2MetadataAccess)
	n.stack.SetTransportProtocolHandler(udp.ProtocolNumber, n.guard("udp", udpFwd.HandlePacket, true))

	icmpFwd := forwarder.ICMP(n.stack, nat, &natLock)
	n.stack.SetTransportProtocolHandler(icmp.ProtocolNumber4, n.guard("icmp", icmpFwd.HandlePacket, true))
}

// guard puts the egress policy in front of a forwarder. The stack calls a
// transport protocol handler for packets that no local endpoint (DNS, DHCP)
// takes: for TCP the first SYN of a connection, for UDP the first datagram of
// a flow (later ones go to the endpoint the forwarder made).
//
// For a denied destination it returns handledOnDeny. false for TCP lets
// gVisor reply with a RST, so the guest's connect fails at once; true for
// UDP and ICMP drops the packet.
func (n *Network) guard(proto string, next transportHandler, handledOnDeny bool) transportHandler {
	return func(id stack.TransportEndpointID, pkt *stack.PacketBuffer) bool {
		dst, _ := netip.AddrFromSlice(id.LocalAddress.AsSlice())
		if allowed, reason := n.cfg.Policy.Check(dst); !allowed {
			src, _ := netip.AddrFromSlice(id.RemoteAddress.AsSlice())
			// The DHCP server's own broadcast replies loop back into the
			// stack with nothing listening: dropped, not the guest's doing.
			if src == gatewayAddr && reason == policy.ReasonBroadcast {
				return handledOnDeny
			}
			n.cfg.Denials.Deny(proto, netip.AddrPortFrom(src, id.RemotePort), netip.AddrPortFrom(dst, id.LocalPort), reason)
			return handledOnDeny
		}
		return next(id, pkt)
	}
}

// Adapted from gvisor-tap-vsock pkg/virtualnetwork dnsServer (Apache-2.0),
// without zones and without the HTTP API. Names are resolved on the host with
// its resolver; other record types go to the host's DNS servers
// (/etc/resolv.conf, or the network adapters on Windows). Either way the host
// picks the upstream, not the guest.
func (n *Network) startDNS() error {
	addr := tcpip.FullAddress{
		NIC:  nicID,
		Addr: tcpip.AddrFrom4(netip.MustParseAddr(GatewayIP).As4()),
		Port: 53,
	}
	udpConn, err := gonet.DialUDP(n.stack, &addr, nil, ipv4.ProtocolNumber)
	if err != nil {
		return err
	}
	tcpLn, err := gonet.ListenTCP(n.stack, addr, ipv4.ProtocolNumber)
	if err != nil {
		return err
	}
	resolver := n.cfg.resolver
	if resolver == nil {
		resolver = &net.Resolver{PreferGo: false}
	}
	nameservers := n.cfg.nameservers
	if nameservers == nil {
		nameservers = hostNameservers()
	}
	h := newDNSHandler(resolver, nameservers)
	h.policy, h.denials = n.cfg.Policy, n.cfg.Denials
	serveDNS(h, udpConn, tcpLn)
	return nil
}

type transportHandler = func(stack.TransportEndpointID, *stack.PacketBuffer) bool
