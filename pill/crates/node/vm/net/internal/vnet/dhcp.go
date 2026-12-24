package vnet

import (
	"errors"
	"net"
	"net/netip"
	"time"

	"github.com/insomniacslk/dhcp/dhcpv4"
	"github.com/insomniacslk/dhcp/dhcpv4/server4"
	log "github.com/sirupsen/logrus"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"
	"gvisor.dev/gvisor/pkg/waiter"
)

const leaseTime = 24 * time.Hour

// startDHCP serves DHCP on the gateway. Adapted from gvisor-tap-vsock
// pkg/services/dhcp (Apache-2.0): same leases (from the shared IP pool, so a
// static lease for --mac holds), plus the hostname option and without the
// HTTP API.
func (n *Network) startDHCP() error {
	var wq waiter.Queue
	ep, terr := n.stack.NewEndpoint(udp.ProtocolNumber, ipv4.ProtocolNumber, &wq)
	if terr != nil {
		return errors.New(terr.String())
	}
	ep.SocketOptions().SetBroadcast(true)
	if terr := ep.Bind(tcpip.FullAddress{NIC: nicID, Port: 67}); terr != nil {
		ep.Close()
		return errors.New(terr.String())
	}
	conn := gonet.NewUDPConn(&wq, ep)
	server, err := server4.NewServer("", nil, n.dhcpHandler, server4.WithConn(conn))
	if err != nil {
		return err
	}
	go func() {
		if err := server.Serve(); err != nil {
			log.Errorf("dhcp: %v", err)
		}
	}()
	return nil
}

func (n *Network) dhcpHandler(conn net.PacketConn, peer net.Addr, m *dhcpv4.DHCPv4) {
	var reply *dhcpv4.DHCPv4
	var err error
	switch m.MessageType() {
	case dhcpv4.MessageTypeDiscover:
		reply, err = dhcpv4.NewReplyFromRequest(m, dhcpv4.WithMessageType(dhcpv4.MessageTypeOffer))
	case dhcpv4.MessageTypeRequest:
		reply, err = dhcpv4.NewReplyFromRequest(m, dhcpv4.WithMessageType(dhcpv4.MessageTypeAck))
	default:
		// RELEASE, DECLINE, INFORM: the lease stays; nothing to answer.
		log.Debugf("dhcp: ignoring %v", m.MessageType())
		return
	}
	if err != nil {
		log.Errorf("dhcp: cannot build reply: %v", err)
		return
	}
	ip, err := n.ipPool.GetOrAssign(m.ClientHWAddr.String())
	if err != nil {
		log.Errorf("dhcp: cannot assign an address to %s: %v", m.ClientHWAddr, err)
		return
	}
	gateway := net.IP(netip.MustParseAddr(GatewayIP).AsSlice())
	prefix := netip.MustParsePrefix(Subnet)

	reply.YourIPAddr = net.IP(ip.AsSlice())
	reply.UpdateOption(dhcpv4.OptServerIdentifier(gateway))
	reply.UpdateOption(dhcpv4.OptIPAddressLeaseTime(leaseTime))
	reply.UpdateOption(dhcpv4.OptSubnetMask(net.CIDRMask(prefix.Bits(), 32)))
	reply.UpdateOption(dhcpv4.OptRouter(gateway))
	reply.UpdateOption(dhcpv4.OptDNS(gateway))
	reply.UpdateOption(dhcpv4.OptHostName(Hostname))
	reply.UpdateOption(dhcpv4.Option{Code: dhcpv4.OptionInterfaceMTU, Value: dhcpv4.Uint16(uint16(n.cfg.MTU))})

	if _, err := conn.WriteTo(reply.ToBytes(), peer); err != nil {
		log.Errorf("dhcp: cannot reply to %s: %v", m.ClientHWAddr, err)
	}
}
