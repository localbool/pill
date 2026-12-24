package vnet

import (
	"errors"
	"io"
	"net"
	"net/netip"
	"sync"
	"time"

	log "github.com/sirupsen/logrus"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
)

// EgressPort is the gateway's port for the host's credential-injecting
// egress proxy (pill/docs/microvm.md, "The egress proxy"). A connection
// the guest opens to GatewayIP:EgressPort is relayed, byte for byte, to
// the unix socket Config.EgressSocket on the host, where the node's proxy
// (pill-node, `vm::egress`) listens while a harness runs in the VM. With no
// socket configured nothing listens there: the port is refused like every
// other port of the gateway.
//
// The relay is the only way from the guest to anything the host serves
// itself. It never dials TCP: the egress policy, which still decides every
// other connection, is not consulted, because the destination is fixed
// (the socket) and the proxy behind it reaches only allowlisted origins.
const EgressPort = 7422

// egressDialTimeout bounds connecting to the host's proxy socket.
const egressDialTimeout = 5 * time.Second

// startEgress listens on GatewayIP:EgressPort in the virtual network and
// relays each connection to socket. The listener only ends when the stack
// closes it: a transient Accept error is retried after a pause, never the
// end of the port for the VM's life.
func (n *Network) startEgress(socket string) error {
	addr := tcpip.FullAddress{
		NIC:  nicID,
		Addr: tcpip.AddrFrom4(netip.MustParseAddr(GatewayIP).As4()),
		Port: EgressPort,
	}
	ln, err := gonet.ListenTCP(n.stack, addr, ipv4.ProtocolNumber)
	if err != nil {
		return err
	}
	go serveEgress(ln, socket, n.cfg.Denials)
	return nil
}

// egressAcceptPause is how long the accept loop waits after an error.
var egressAcceptPause = 100 * time.Millisecond

// serveEgress accepts guest connections on ln until it is closed.
func serveEgress(ln net.Listener, socket string, denials *DenyLog) {
	for {
		guest, err := ln.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return
			}
			log.Debugf("egress: accept: %v", err)
			time.Sleep(egressAcceptPause)
			continue
		}
		go relayEgress(guest, socket, denials)
	}
}

// relayEgress passes one guest connection to the host's proxy socket. When
// nothing listens there (no harness runs in the VM now), the guest's
// connection is closed at once, and that goes to the rate-limited denial
// log: a guest dialing in a loop must never grow the host's log without
// bound.
func relayEgress(guest net.Conn, socket string, denials *DenyLog) {
	defer guest.Close()
	host, err := net.DialTimeout("unix", socket, egressDialTimeout)
	if err != nil {
		src, _ := netip.ParseAddrPort(guest.RemoteAddr().String())
		denials.Deny("tcp", src, netip.AddrPortFrom(gatewayAddr, EgressPort), "egress-proxy-not-listening")
		return
	}
	defer host.Close()
	var wg sync.WaitGroup
	wg.Add(2)
	pipe := func(dst, src net.Conn) {
		defer wg.Done()
		_, _ = io.Copy(dst, src)
		// Half-close where the connection can, so a request body's end
		// reaches the proxy while its answer still comes back.
		if cw, ok := dst.(interface{ CloseWrite() error }); ok {
			_ = cw.CloseWrite()
		} else {
			_ = dst.Close()
		}
	}
	go pipe(host, guest)
	go pipe(guest, host)
	wg.Wait()
}
