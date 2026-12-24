// Package guesttest plays the VM in tests: raw DHCP frames and a small gVisor
// stack on the guest's end of the VM's link, a SOCK_DGRAM socketpair (Unix,
// Socketpair) or an AF_UNIX stream framed as QemuProtocol (everywhere,
// StreamPair and QemuFramedConn). It is only imported by tests.
package guesttest

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"sync"
	"time"

	"github.com/containers/gvisor-tap-vsock/pkg/tap"
	"github.com/google/gopacket"
	"github.com/google/gopacket/layers"
	"github.com/insomniacslk/dhcp/dhcpv4"
	"github.com/miekg/dns"
	"gvisor.dev/gvisor/pkg/buffer"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/network/arp"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"
)

// DHCPExchange sends a DISCOVER and then a REQUEST as raw frames from mac,
// and returns the OFFER and the ACK.
func DHCPExchange(conn net.Conn, mac net.HardwareAddr, timeout time.Duration) (offer, ack *dhcpv4.DHCPv4, err error) {
	discover, err := dhcpv4.NewDiscovery(mac)
	if err != nil {
		return nil, nil, err
	}
	offer, err = dhcpRoundTrip(conn, mac, discover, timeout)
	if err != nil {
		return nil, nil, fmt.Errorf("discover: %w", err)
	}
	if offer.MessageType() != dhcpv4.MessageTypeOffer {
		return nil, nil, fmt.Errorf("got %v, want OFFER", offer.MessageType())
	}
	request, err := dhcpv4.NewRequestFromOffer(offer)
	if err != nil {
		return nil, nil, err
	}
	ack, err = dhcpRoundTrip(conn, mac, request, timeout)
	if err != nil {
		return nil, nil, fmt.Errorf("request: %w", err)
	}
	if ack.MessageType() != dhcpv4.MessageTypeAck {
		return nil, nil, fmt.Errorf("got %v, want ACK", ack.MessageType())
	}
	return offer, ack, nil
}

func dhcpRoundTrip(conn net.Conn, mac net.HardwareAddr, m *dhcpv4.DHCPv4, timeout time.Duration) (*dhcpv4.DHCPv4, error) {
	eth := &layers.Ethernet{SrcMAC: mac, DstMAC: layers.EthernetBroadcast, EthernetType: layers.EthernetTypeIPv4}
	ip := &layers.IPv4{Version: 4, TTL: 64, Protocol: layers.IPProtocolUDP, SrcIP: net.IPv4zero.To4(), DstIP: net.IPv4bcast.To4()}
	u := &layers.UDP{SrcPort: 68, DstPort: 67}
	if err := u.SetNetworkLayerForChecksum(ip); err != nil {
		return nil, err
	}
	buf := gopacket.NewSerializeBuffer()
	if err := gopacket.SerializeLayers(buf, gopacket.SerializeOptions{FixLengths: true, ComputeChecksums: true},
		eth, ip, u, gopacket.Payload(m.ToBytes())); err != nil {
		return nil, err
	}
	if _, err := conn.Write(buf.Bytes()); err != nil {
		return nil, err
	}
	deadline := time.Now().Add(timeout)
	_ = conn.SetReadDeadline(deadline)
	defer conn.SetReadDeadline(time.Time{})
	frame := make([]byte, 65536)
	for {
		n, err := conn.Read(frame)
		if err != nil {
			return nil, err
		}
		pkt := gopacket.NewPacket(frame[:n], layers.LayerTypeEthernet, gopacket.Default)
		ul, ok := pkt.Layer(layers.LayerTypeUDP).(*layers.UDP)
		if !ok || ul.SrcPort != 67 || ul.DstPort != 68 {
			continue
		}
		reply, err := dhcpv4.FromBytes(ul.Payload)
		if err != nil || reply.TransactionID != m.TransactionID {
			continue
		}
		return reply, nil
	}
}

// Guest is a gVisor stack on the VM's end of the socketpair, configured
// statically (after DHCPExchange) with a default route through the gateway.
type Guest struct {
	Stack   *stack.Stack
	conn    net.Conn
	gateway netip.Addr
	once    sync.Once
}

const nicID = 1

// writer is the guest NIC's way out: every frame goes to the socket.
type writer struct{ conn net.Conn }

func (w writer) DeliverNetworkPacket(_ tcpip.NetworkProtocolNumber, pkt *stack.PacketBuffer) {
	_, _ = w.conn.Write(pkt.ToView().AsSlice())
}

// New starts a guest stack with address ip/prefix on mac, routing everything
// through gateway.
func New(conn net.Conn, mac net.HardwareAddr, ip netip.Prefix, gateway netip.Addr, mtu int) (*Guest, error) {
	link, err := tap.NewLinkEndpoint(false, uint32(mtu), mac.String(), ip.Addr().String(), nil)
	if err != nil {
		return nil, err
	}
	link.Connect(writer{conn})
	s := stack.New(stack.Options{
		NetworkProtocols:   []stack.NetworkProtocolFactory{ipv4.NewProtocol, arp.NewProtocol},
		TransportProtocols: []stack.TransportProtocolFactory{tcp.NewProtocol, udp.NewProtocol},
	})
	if terr := s.CreateNIC(nicID, link); terr != nil {
		return nil, errors.New(terr.String())
	}
	if terr := s.AddProtocolAddress(nicID, tcpip.ProtocolAddress{
		Protocol:          ipv4.ProtocolNumber,
		AddressWithPrefix: tcpip.AddressWithPrefix{Address: tcpip.AddrFrom4(ip.Addr().As4()), PrefixLen: ip.Bits()},
	}, stack.AddressProperties{}); terr != nil {
		return nil, errors.New(terr.String())
	}
	s.SetRouteTable([]tcpip.Route{{
		Destination: header.IPv4EmptySubnet,
		Gateway:     tcpip.AddrFrom4(gateway.As4()),
		NIC:         nicID,
	}})
	g := &Guest{Stack: s, conn: conn, gateway: gateway}
	go g.readLoop(link)
	return g, nil
}

func (g *Guest) readLoop(link *tap.LinkEndpoint) {
	frame := make([]byte, 65536)
	for {
		n, err := g.conn.Read(frame)
		if err != nil {
			return
		}
		if n < header.EthernetMinimumSize {
			continue
		}
		eth := header.Ethernet(frame[:n])
		if eth.DestinationAddress() != link.LinkAddress() && eth.DestinationAddress() != header.EthernetBroadcastAddress {
			continue
		}
		data := buffer.MakeWithData(append([]byte(nil), frame[header.EthernetMinimumSize:n]...))
		pkt := stack.NewPacketBuffer(stack.PacketBufferOptions{Payload: data})
		link.DeliverNetworkPacket(eth.Type(), pkt)
		pkt.DecRef()
	}
}

// Close stops the guest stack.
func (g *Guest) Close() {
	g.once.Do(func() {
		g.Stack.Close()
	})
}

func fullAddr(ap netip.AddrPort) tcpip.FullAddress {
	return tcpip.FullAddress{NIC: nicID, Addr: tcpip.AddrFrom4(ap.Addr().As4()), Port: ap.Port()}
}

// DialTCP opens a TCP connection from the guest.
func (g *Guest) DialTCP(ctx context.Context, ap netip.AddrPort) (net.Conn, error) {
	return gonet.DialContextTCP(ctx, g.Stack, fullAddr(ap), ipv4.ProtocolNumber)
}

// DialUDP opens a connected UDP socket in the guest.
func (g *Guest) DialUDP(ap netip.AddrPort) (*gonet.UDPConn, error) {
	remote := fullAddr(ap)
	return gonet.DialUDP(g.Stack, nil, &remote, ipv4.ProtocolNumber)
}

// LookupA asks the DNS server at server (the gateway) for name's A records
// over UDP from the guest.
func (g *Guest) LookupA(name string, server netip.AddrPort, timeout time.Duration) ([]netip.Addr, error) {
	m := new(dns.Msg)
	m.SetQuestion(dns.Fqdn(name), dns.TypeA)
	r, err := g.Exchange(m, server, timeout)
	if err != nil {
		return nil, err
	}
	if r.Rcode != dns.RcodeSuccess {
		return nil, fmt.Errorf("dns %s: %s", name, dns.RcodeToString[r.Rcode])
	}
	var out []netip.Addr
	for _, rr := range r.Answer {
		if a, ok := rr.(*dns.A); ok {
			if ip, ok := netip.AddrFromSlice(a.A.To4()); ok {
				out = append(out, ip)
			}
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("dns %s: no A records", name)
	}
	return out, nil
}

// Exchange sends m to the DNS server at server over UDP from the guest and
// returns the response, whatever its response code.
func (g *Guest) Exchange(m *dns.Msg, server netip.AddrPort, timeout time.Duration) (*dns.Msg, error) {
	c, err := g.DialUDP(server)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	q, err := m.Pack()
	if err != nil {
		return nil, err
	}
	_ = c.SetDeadline(time.Now().Add(timeout))
	if _, err := c.Write(q); err != nil {
		return nil, err
	}
	buf := make([]byte, 65535)
	n, err := c.Read(buf)
	if err != nil {
		return nil, err
	}
	r := new(dns.Msg)
	if err := r.Unpack(buf[:n]); err != nil {
		return nil, err
	}
	return r, nil
}

// ExchangeTCP sends m to the DNS server at server over TCP from the guest
// and returns the response, whatever its response code.
func (g *Guest) ExchangeTCP(m *dns.Msg, server netip.AddrPort, timeout time.Duration) (*dns.Msg, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	c, err := g.DialTCP(ctx, server)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(timeout))
	conn := &dns.Conn{Conn: c}
	if err := conn.WriteMsg(m); err != nil {
		return nil, err
	}
	return conn.ReadMsg()
}

// HTTPClient is an HTTP client whose connections go through the guest, with
// names resolved by the gateway's DNS server.
func (g *Guest) HTTPClient(timeout time.Duration) *http.Client {
	dnsServer := netip.AddrPortFrom(g.gateway, 53)
	tr := &http.Transport{
		DialContext: func(ctx context.Context, _, addr string) (net.Conn, error) {
			host, portStr, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			port, err := strconv.Atoi(portStr)
			if err != nil {
				return nil, err
			}
			ip, err := netip.ParseAddr(host)
			if err != nil {
				ips, lerr := g.LookupA(host, dnsServer, 5*time.Second)
				if lerr != nil {
					return nil, lerr
				}
				ip = ips[0]
			}
			return g.DialTCP(ctx, netip.AddrPortFrom(ip, uint16(port)))
		},
		ForceAttemptHTTP2: false,
	}
	return &http.Client{Transport: tr, Timeout: timeout}
}

// RawResult is what came back for a raw packet.
type RawResult struct {
	RST, SYNACK bool // TCP flags of the reply
	UDP         []byte
}

// RawTCPSYN sends one TCP SYN as a raw frame from (mac, src) through the
// gateway to dst, and reports the reply, if any arrives within timeout. A
// guest's own stack will not send to 127/8 or 0/8; a raw frame can, so this
// is how such destinations are tested. conn must not be read by anything
// else meanwhile.
func RawTCPSYN(conn net.Conn, mac net.HardwareAddr, src netip.AddrPort, dst netip.AddrPort, timeout time.Duration) (RawResult, error) {
	t := &layers.TCP{SrcPort: layers.TCPPort(src.Port()), DstPort: layers.TCPPort(dst.Port()), SYN: true, Seq: 1000, Window: 65535}
	return rawExchange(conn, mac, src, dst, layers.IPProtocolTCP, t, nil, timeout)
}

// RawUDP sends one UDP datagram as a raw frame and returns any reply.
func RawUDP(conn net.Conn, mac net.HardwareAddr, src netip.AddrPort, dst netip.AddrPort, payload []byte, timeout time.Duration) (RawResult, error) {
	u := &layers.UDP{SrcPort: layers.UDPPort(src.Port()), DstPort: layers.UDPPort(dst.Port())}
	return rawExchange(conn, mac, src, dst, layers.IPProtocolUDP, u, payload, timeout)
}

type checksummed interface {
	gopacket.SerializableLayer
	SetNetworkLayerForChecksum(gopacket.NetworkLayer) error
}

func rawExchange(conn net.Conn, mac net.HardwareAddr, src, dst netip.AddrPort, proto layers.IPProtocol, l4 checksummed, payload []byte, timeout time.Duration) (RawResult, error) {
	gw, _ := net.ParseMAC("5a:94:ef:e4:0c:dd")
	eth := &layers.Ethernet{SrcMAC: mac, DstMAC: gw, EthernetType: layers.EthernetTypeIPv4}
	ip := &layers.IPv4{Version: 4, TTL: 64, Protocol: proto, SrcIP: net.IP(src.Addr().AsSlice()), DstIP: net.IP(dst.Addr().AsSlice())}
	if err := l4.SetNetworkLayerForChecksum(ip); err != nil {
		return RawResult{}, err
	}
	buf := gopacket.NewSerializeBuffer()
	if err := gopacket.SerializeLayers(buf, gopacket.SerializeOptions{FixLengths: true, ComputeChecksums: true},
		eth, ip, l4, gopacket.Payload(payload)); err != nil {
		return RawResult{}, err
	}
	if _, err := conn.Write(buf.Bytes()); err != nil {
		return RawResult{}, err
	}
	_ = conn.SetReadDeadline(time.Now().Add(timeout))
	defer conn.SetReadDeadline(time.Time{})
	frame := make([]byte, 65536)
	for {
		n, err := conn.Read(frame)
		if err != nil {
			var ne net.Error
			if errors.As(err, &ne) && ne.Timeout() {
				return RawResult{}, nil
			}
			return RawResult{}, err
		}
		pkt := gopacket.NewPacket(frame[:n], layers.LayerTypeEthernet, gopacket.Default)
		if a, ok := pkt.Layer(layers.LayerTypeARP).(*layers.ARP); ok {
			// The gateway asks who has our address before it replies.
			if a.Operation == layers.ARPRequest && net.IP(a.DstProtAddress).Equal(net.IP(src.Addr().AsSlice())) {
				if err := arpReply(conn, mac, src.Addr(), a); err != nil {
					return RawResult{}, err
				}
			}
			continue
		}
		ipl, ok := pkt.Layer(layers.LayerTypeIPv4).(*layers.IPv4)
		if !ok || !ipl.SrcIP.Equal(net.IP(dst.Addr().AsSlice())) {
			continue
		}
		switch proto {
		case layers.IPProtocolTCP:
			tl, ok := pkt.Layer(layers.LayerTypeTCP).(*layers.TCP)
			if !ok || uint16(tl.DstPort) != src.Port() {
				continue
			}
			return RawResult{RST: tl.RST, SYNACK: tl.SYN && tl.ACK}, nil
		case layers.IPProtocolUDP:
			ul, ok := pkt.Layer(layers.LayerTypeUDP).(*layers.UDP)
			if !ok || uint16(ul.DstPort) != src.Port() {
				continue
			}
			return RawResult{UDP: append([]byte(nil), ul.Payload...)}, nil
		}
	}
}

func arpReply(conn net.Conn, mac net.HardwareAddr, ip netip.Addr, req *layers.ARP) error {
	eth := &layers.Ethernet{SrcMAC: mac, DstMAC: net.HardwareAddr(req.SourceHwAddress), EthernetType: layers.EthernetTypeARP}
	a := &layers.ARP{
		AddrType: layers.LinkTypeEthernet, Protocol: layers.EthernetTypeIPv4, HwAddressSize: 6, ProtAddressSize: 4,
		Operation:       layers.ARPReply,
		SourceHwAddress: mac, SourceProtAddress: ip.AsSlice(),
		DstHwAddress: req.SourceHwAddress, DstProtAddress: req.SourceProtAddress,
	}
	buf := gopacket.NewSerializeBuffer()
	if err := gopacket.SerializeLayers(buf, gopacket.SerializeOptions{FixLengths: true}, eth, a); err != nil {
		return err
	}
	_, err := conn.Write(buf.Bytes())
	return err
}
