package vnet

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/insomniacslk/dhcp/dhcpv4"

	"github.com/miekg/dns"

	"pill.dev/pill/vm/net/internal/guesttest"
	"pill.dev/pill/vm/net/internal/policy"
)

const testMAC = "5a:94:ef:e4:0c:ee"

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

// hostIP picks one of the host's own non-loopback IPv4 addresses that is
// neither link-local nor in the tailnet, so that only --lan decides about it.
func hostIP(t *testing.T) netip.Addr {
	t.Helper()
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		t.Fatal(err)
	}
	tailnet := netip.MustParsePrefix("100.64.0.0/10")
	for _, a := range addrs {
		ipn, ok := a.(*net.IPNet)
		if !ok {
			continue
		}
		ip, ok := netip.AddrFromSlice(ipn.IP)
		if !ok {
			continue
		}
		ip = ip.Unmap()
		if !ip.Is4() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || tailnet.Contains(ip) || policy.VirtualNetwork.Contains(ip) {
			continue
		}
		return ip
	}
	t.Skip("no non-loopback IPv4 address on this host")
	return netip.Addr{}
}

type testNet struct {
	net     *Network
	guest   *guesttest.Guest
	vmEnd   net.Conn
	mac     net.HardwareAddr
	ip      netip.Addr
	ack     *dhcpv4.DHCPv4
	offer   *dhcpv4.DHCPv4
	denials *syncBuffer
}

func startNetwork(t *testing.T, lan, tailnet bool) *testNet {
	return startNetworkWith(t, lan, tailnet, true)
}

// startNetworkWith runs a network on a socketpair and does DHCP from the VM
// end. With withGuest, a guest stack then owns the VM end; without it, the
// test sends raw frames.
func startNetworkWith(t *testing.T, lan, tailnet, withGuest bool) *testNet {
	return startNetworkEgress(t, lan, tailnet, withGuest, "")
}

func startNetworkEgress(t *testing.T, lan, tailnet, withGuest bool, egress string) *testNet {
	return startNetworkOn(t, defaultLink, lan, tailnet, withGuest, egress)
}

// link is how the VM's end reaches the network in a test.
type link int

const (
	// dgramLink is a SOCK_DGRAM socketpair served by Network.Serve (--fd;
	// Linux and macOS).
	dgramLink link = iota
	// streamLink is an AF_UNIX stream in QemuProtocol framing served by
	// Network.ServeStream (--unix-stream; everywhere).
	streamLink
)

func (l link) String() string {
	if l == streamLink {
		return "stream"
	}
	return "dgram"
}

// pair makes a fresh link: the network's end and the VM's end.
func (l link) pair(t *testing.T) (netEnd, vmEnd net.Conn) {
	t.Helper()
	if l == dgramLink {
		return dgramPair(t)
	}
	netEnd, framed, cleanup, err := guesttest.StreamPair()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(cleanup)
	return netEnd, framed
}

// serve is how n serves the link's network end.
func (l link) serve(n *Network) func(context.Context, net.Conn) error {
	if l == streamLink {
		return n.ServeStream
	}
	return n.Serve
}

// forEachLink runs f for every link this system has.
func forEachLink(t *testing.T, f func(t *testing.T, l link)) {
	for _, l := range allLinks {
		t.Run(l.String(), func(t *testing.T) { f(t, l) })
	}
}

func startNetworkOn(t *testing.T, l link, lan, tailnet, withGuest bool, egress string) *testNet {
	t.Helper()
	return startNetworkConfig(t, l, lan, tailnet, withGuest, egress, nil)
}

// startNetworkConfig is startNetworkOn with the Config changed by edit (if
// not nil) before the network is built.
func startNetworkConfig(t *testing.T, l link, lan, tailnet, withGuest bool, egress string, edit func(*Config)) *testNet {
	t.Helper()
	c, vmEnd := l.pair(t)
	denials := &syncBuffer{}
	hosts := &policy.HostAddrCache{TTL: time.Second}
	cfg := Config{
		MTU:      DefaultMTU,
		GuestMAC: testMAC,
		Policy:   &policy.Policy{LAN: lan, Tailnet: tailnet, HostAddrs: hosts.Addrs},
		Denials:  NewDenyLog(denials, 1000, 1000),

		EgressSocket: egress,
	}
	if edit != nil {
		edit(&cfg)
	}
	n, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	served := make(chan struct{})
	go func() {
		_ = l.serve(n)(ctx, c)
		close(served)
	}()

	mac, _ := net.ParseMAC(testMAC)
	offer, ack, err := guesttest.DHCPExchange(vmEnd, mac, 5*time.Second)
	if err != nil {
		t.Fatalf("dhcp: %v", err)
	}
	ip, _ := netip.AddrFromSlice(ack.YourIPAddr.To4())
	ones, _ := ack.SubnetMask().Size()
	router, _ := netip.AddrFromSlice(ack.Router()[0].To4())
	var g *guesttest.Guest
	if withGuest {
		g, err = guesttest.New(vmEnd, mac, netip.PrefixFrom(ip, ones), router, DefaultMTU)
		if err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() {
		if g != nil {
			g.Close()
		}
		cancel()
		vmEnd.Close()
		c.Close()
		<-served
	})
	return &testNet{net: n, guest: g, vmEnd: vmEnd, mac: mac, ip: ip, ack: ack, offer: offer, denials: denials}
}

func TestDHCP(t *testing.T) {
	forEachLink(t, func(t *testing.T, l link) {
		tn := startNetworkOn(t, l, true, false, true, "")
		for name, m := range map[string]*dhcpv4.DHCPv4{"offer": tn.offer, "ack": tn.ack} {
			if got := m.YourIPAddr.String(); got != GuestIP {
				t.Errorf("%s: address %s, want %s", name, got, GuestIP)
			}
			if got := m.SubnetMask().String(); got != "ffffff00" {
				t.Errorf("%s: mask %s", name, got)
			}
			if r := m.Router(); len(r) != 1 || r[0].String() != GatewayIP {
				t.Errorf("%s: router %v", name, r)
			}
			if d := m.DNS(); len(d) != 1 || d[0].String() != GatewayIP {
				t.Errorf("%s: dns %v", name, d)
			}
			if h := m.HostName(); h != Hostname {
				t.Errorf("%s: hostname %q", name, h)
			}
			mtu := m.Options.Get(dhcpv4.OptionInterfaceMTU)
			if len(mtu) != 2 || int(mtu[0])<<8|int(mtu[1]) != DefaultMTU {
				t.Errorf("%s: mtu option %v", name, mtu)
			}
			if s := m.ServerIdentifier(); s == nil || s.String() != GatewayIP {
				t.Errorf("%s: server identifier %v", name, s)
			}
		}
	})
}

// TestDNSThroughGateway asks the gateway, with the host's own resolver, for
// localhost: answered (no timeout), and refused, as the guest may never reach
// the host's loopback, LAN allowed or not.
func TestDNSThroughGateway(t *testing.T) {
	forEachLink(t, func(t *testing.T, l link) {
		tn := startNetworkOn(t, l, true, false, true, "")
		m := new(dns.Msg)
		m.SetQuestion("localhost.", dns.TypeA)
		r, err := tn.guest.Exchange(m, netip.MustParseAddrPort(GatewayIP+":53"), 5*time.Second)
		if err != nil {
			t.Fatalf("lookup localhost through the gateway: %v", err)
		}
		if r.Rcode != dns.RcodeRefused || len(r.Answer) != 0 {
			t.Fatalf("localhost: %s %v, want REFUSED", dns.RcodeToString[r.Rcode], r.Answer)
		}
		expectDenialLogged(t, tn, "(loopback in the answer for localhost.)")
	})
}

// expectRefused dials from the guest and wants a quick refusal.
func expectRefused(t *testing.T, g *guesttest.Guest, ap netip.AddrPort) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	start := time.Now()
	c, err := g.DialTCP(ctx, ap)
	elapsed := time.Since(start)
	if err == nil {
		c.Close()
		t.Fatalf("connection to %s was not refused", ap)
	}
	if !strings.Contains(err.Error(), "refused") {
		t.Fatalf("connection to %s: %v, want refused", ap, err)
	}
	if elapsed > 2*time.Second {
		t.Fatalf("refusal of %s took %v", ap, elapsed)
	}
}

func expectDenialLogged(t *testing.T, tn *testNet, want string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for !strings.Contains(tn.denials.String(), want) {
		if time.Now().After(deadline) {
			t.Fatalf("denial log has no %q:\n%s", want, tn.denials.String())
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// tcpServer listens on addr and answers each connection with "hello".
func tcpServer(t *testing.T, addr string) (netip.AddrPort, *atomic.Int32) {
	t.Helper()
	ln, err := net.Listen("tcp4", addr)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	var accepted atomic.Int32
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			accepted.Add(1)
			_, _ = c.Write([]byte("hello"))
			c.Close()
		}
	}()
	return netip.MustParseAddrPort(ln.Addr().String()), &accepted
}

// udpEcho echoes datagrams on addr.
func udpEcho(t *testing.T, addr string) netip.AddrPort {
	t.Helper()
	pc, err := net.ListenPacket("udp4", addr)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pc.Close() })
	go func() {
		buf := make([]byte, 2048)
		for {
			n, from, err := pc.ReadFrom(buf)
			if err != nil {
				return
			}
			_, _ = pc.WriteTo(buf[:n], from)
		}
	}()
	return netip.MustParseAddrPort(pc.LocalAddr().String())
}

func udpRoundTrip(t *testing.T, g *guesttest.Guest, ap netip.AddrPort, timeout time.Duration) error {
	t.Helper()
	c, err := g.DialUDP(ap)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(timeout))
	if _, err := c.Write([]byte("ping")); err != nil {
		return err
	}
	buf := make([]byte, 64)
	n, err := c.Read(buf)
	if err != nil {
		return err
	}
	if string(buf[:n]) != "ping" {
		t.Fatalf("udp echo from %s: %q", ap, buf[:n])
	}
	return nil
}

func TestHostLANAddress(t *testing.T) {
	forEachLink(t, func(t *testing.T, l link) {
		ip := hostIP(t)
		for _, lan := range []bool{true, false} {
			name := "lan=true"
			if !lan {
				name = "lan=false"
			}
			t.Run(name, func(t *testing.T) {
				tn := startNetworkOn(t, l, lan, false, true, "")
				server, accepted := tcpServer(t, net.JoinHostPort(ip.String(), "0"))
				echo := udpEcho(t, net.JoinHostPort(ip.String(), "0"))
				if lan {
					ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
					defer cancel()
					c, err := tn.guest.DialTCP(ctx, server)
					if err != nil {
						t.Fatalf("tcp to host %s: %v", server, err)
					}
					_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
					got, err := io.ReadAll(c)
					c.Close()
					if err != nil || string(got) != "hello" {
						t.Fatalf("tcp to host %s: read %q, %v", server, got, err)
					}
					if err := udpRoundTrip(t, tn.guest, echo, 5*time.Second); err != nil {
						t.Fatalf("udp to host %s: %v", echo, err)
					}
					return
				}
				expectRefused(t, tn.guest, server)
				if accepted.Load() != 0 {
					t.Fatalf("host server accepted %d connections with lan=false", accepted.Load())
				}
				if err := udpRoundTrip(t, tn.guest, echo, time.Second); err == nil {
					t.Fatalf("udp to host %s answered with lan=false", echo)
				}
				expectDenialLogged(t, tn, "deny tcp "+GuestIP)
				expectDenialLogged(t, tn, "-> "+server.String()+" (host-address)")
				expectDenialLogged(t, tn, "deny udp "+GuestIP)
			})
		}
	})
}

func TestAlwaysDenied(t *testing.T) {
	forEachLink(t, func(t *testing.T, l link) {
		tn := startNetworkOn(t, l, true, false, true, "")
		expectRefused(t, tn.guest, netip.MustParseAddrPort("169.254.169.254:80"))
		expectDenialLogged(t, tn, "-> 169.254.169.254:80 (link-local)")
		expectRefused(t, tn.guest, netip.MustParseAddrPort("100.100.100.100:53"))
		expectDenialLogged(t, tn, "deny tcp "+GuestIP)
		expectDenialLogged(t, tn, "-> 100.100.100.100:53 (tailnet)")

		// A DNS query over UDP straight to MagicDNS is dropped.
		_, err := tn.guest.LookupA("example.com", netip.MustParseAddrPort("100.100.100.100:53"), time.Second)
		if err == nil {
			t.Fatal("udp to 100.100.100.100:53 was answered")
		}
		expectDenialLogged(t, tn, "deny udp "+GuestIP)
		expectDenialLogged(t, tn, "-> 100.100.100.100:53 (tailnet)")
	})
}

func TestNoHostLoopback(t *testing.T) {
	tn := startNetwork(t, true, true)
	server, accepted := tcpServer(t, "127.0.0.1:0")
	port := server.Port()
	// The gateway and gvproxy's usual host alias: no such NAT here.
	for _, ip := range []string{GatewayIP, "192.168.127.254"} {
		expectRefused(t, tn.guest, netip.AddrPortFrom(netip.MustParseAddr(ip), port))
	}
	echo := udpEcho(t, "127.0.0.1:0")
	for _, ip := range []string{GatewayIP, "192.168.127.254"} {
		if err := udpRoundTrip(t, tn.guest, netip.AddrPortFrom(netip.MustParseAddr(ip), echo.Port()), 500*time.Millisecond); err == nil {
			t.Fatalf("udp to %s:%d reached the host loopback", ip, echo.Port())
		}
	}
	expectDenialLogged(t, tn, "(virtual-network)")
	if n := accepted.Load(); n != 0 {
		t.Fatalf("the host loopback server accepted %d connections", n)
	}
}

// TestRawFrames sends packets a guest's own stack would not (to 127/8 and
// 0/8), as a hostile guest could with a raw socket.
func TestRawFrames(t *testing.T) {
	tn := startNetworkWith(t, true, false, false)
	src := func(port uint16) netip.AddrPort { return netip.AddrPortFrom(tn.ip, port) }

	// Positive control: the raw path reaches an allowed host service.
	lanServer, lanAccepted := tcpServer(t, net.JoinHostPort(hostIP(t).String(), "0"))
	r, err := guesttest.RawTCPSYN(tn.vmEnd, tn.mac, src(40000), lanServer, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if !r.SYNACK {
		t.Fatalf("raw SYN to the allowed %s: %+v, want SYN-ACK", lanServer, r)
	}

	// Denied by the policy: a RST at once.
	for i, dst := range []netip.AddrPort{
		netip.MustParseAddrPort("169.254.169.254:80"),
		netip.MustParseAddrPort("100.100.100.100:53"),
	} {
		r, err := guesttest.RawTCPSYN(tn.vmEnd, tn.mac, src(uint16(41000+i)), dst, 2*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		if !r.RST || r.SYNACK {
			t.Fatalf("raw SYN to %s: %+v, want RST", dst, r)
		}
	}
	// 127/8 and 0.0.0.0 never get that far: gVisor drops packets to them as
	// martians before any transport handler (the policy denies them too).
	// No reply is fine; a connection is not.
	loop, loopAccepted := tcpServer(t, "127.0.0.1:0")
	echo := udpEcho(t, "127.0.0.1:0")
	for i, ip := range []string{"127.0.0.1", "127.1.2.3", "0.0.0.0"} {
		dst := netip.AddrPortFrom(netip.MustParseAddr(ip), loop.Port())
		r, err := guesttest.RawTCPSYN(tn.vmEnd, tn.mac, src(uint16(42000+i)), dst, time.Second)
		if err != nil {
			t.Fatal(err)
		}
		if r.SYNACK {
			t.Fatalf("raw SYN to %s was accepted", dst)
		}
	}
	for i, dst := range []netip.AddrPort{
		netip.AddrPortFrom(netip.MustParseAddr("127.0.0.1"), echo.Port()),
		netip.AddrPortFrom(netip.MustParseAddr("0.0.0.0"), echo.Port()),
		netip.MustParseAddrPort("169.254.169.254:53"),
	} {
		r, err := guesttest.RawUDP(tn.vmEnd, tn.mac, src(uint16(43000+i)), dst, []byte("ping"), time.Second)
		if err != nil {
			t.Fatal(err)
		}
		if r.UDP != nil {
			t.Fatalf("raw udp to %s answered %q", dst, r.UDP)
		}
	}
	time.Sleep(200 * time.Millisecond)
	if n := loopAccepted.Load(); n != 0 {
		t.Fatalf("the host loopback server accepted %d connections", n)
	}
	_ = lanAccepted
	expectDenialLogged(t, tn, "-> 169.254.169.254:80 (link-local)")
	expectDenialLogged(t, tn, "-> 100.100.100.100:53 (tailnet)")
	expectDenialLogged(t, tn, "deny udp "+tn.ip.String()+":43002 -> 169.254.169.254:53 (link-local)")
}

func TestDenyLogRateLimit(t *testing.T) {
	var out syncBuffer
	d := NewDenyLog(&out, 3, 1)
	now := time.Unix(1000, 0)
	d.now = func() time.Time { return now }
	src := netip.MustParseAddrPort("192.168.127.2:1000")
	dst := netip.MustParseAddrPort("127.0.0.1:80")
	for range 10 {
		d.Deny("tcp", src, dst, "loopback")
	}
	if got := strings.Count(out.String(), "\n"); got != 3 {
		t.Fatalf("burst logged %d lines, want 3:\n%s", got, out.String())
	}
	now = now.Add(time.Second)
	d.Deny("tcp", src, dst, "loopback")
	if !strings.Contains(out.String(), "[7 more denials not logged]") {
		t.Fatalf("no suppressed count:\n%s", out.String())
	}
	if d.Total() != 11 {
		t.Fatalf("total %d", d.Total())
	}
	var nilLog *DenyLog
	nilLog.Deny("tcp", src, dst, "x") // must not panic
}

func TestConfigValidation(t *testing.T) {
	p := &policy.Policy{}
	if _, err := New(Config{MTU: 100, Policy: p}); err == nil {
		t.Error("mtu 100 accepted")
	}
	if _, err := New(Config{MTU: 70000, Policy: p}); err == nil {
		t.Error("mtu 70000 accepted")
	}
	if _, err := New(Config{GuestMAC: "nope", Policy: p}); err == nil {
		t.Error("bad mac accepted")
	}
	if _, err := New(Config{}); err == nil {
		t.Error("no policy accepted")
	}
}

// TestEgressRelay: the gateway's egress port reaches the host's proxy
// socket (and nothing else of the host), both ways, with a half-close; with
// no socket listening the guest's connection just ends; with no socket
// configured the port is refused like any other.
func TestEgressRelay(t *testing.T) {
	forEachLink(t, func(t *testing.T, l link) {
		dir, err := os.MkdirTemp("", "egress")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { os.RemoveAll(dir) })
		sock := filepath.Join(dir, "p.sock")
		ln, err := net.Listen("unix", sock)
		if err != nil {
			t.Fatal(err)
		}
		got := make(chan string, 1)
		go func() {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			defer c.Close()
			body, _ := io.ReadAll(c)
			got <- string(body)
			_, _ = c.Write([]byte("answer:" + string(body)))
		}()
		tn := startNetworkOn(t, l, false, false, true, sock)
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		c, err := tn.guest.DialTCP(ctx, netip.AddrPortFrom(netip.MustParseAddr(GatewayIP), EgressPort))
		if err != nil {
			t.Fatalf("egress port: %v", err)
		}
		if _, err := c.Write([]byte("GET /x")); err != nil {
			t.Fatal(err)
		}
		if cw, ok := c.(interface{ CloseWrite() error }); ok {
			_ = cw.CloseWrite()
		}
		select {
		case body := <-got:
			if body != "GET /x" {
				t.Fatalf("the proxy got %q", body)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("the proxy got nothing")
		}
		_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
		answer, _ := io.ReadAll(c)
		c.Close()
		if string(answer) != "answer:GET /x" {
			t.Fatalf("the guest got %q", answer)
		}

		// Nothing listens now: the connection is taken and ends with nothing.
		ln.Close()
		c, err = tn.guest.DialTCP(ctx, netip.AddrPortFrom(netip.MustParseAddr(GatewayIP), EgressPort))
		if err == nil {
			_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
			b, _ := io.ReadAll(c)
			c.Close()
			if len(b) != 0 {
				t.Fatalf("got %q with no proxy listening", b)
			}
		}

		// No socket configured: the port is refused.
		off := startNetworkOn(t, l, false, false, true, "")
		expectRefused(t, off.guest, netip.AddrPortFrom(netip.MustParseAddr(GatewayIP), EgressPort))
	})
}

// TestEgressDialFailuresAreRateLimited: a guest dialing the egress port in a
// loop while nothing listens adds at most the denial log's burst of lines,
// and the port still answers afterwards.
func TestEgressDialFailuresAreRateLimited(t *testing.T) {
	dir, err := os.MkdirTemp("", "egress")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	sock := filepath.Join(dir, "p.sock")
	c, vmEnd := defaultLink.pair(t)
	logged := &syncBuffer{}
	n, err := New(Config{
		MTU:          DefaultMTU,
		GuestMAC:     testMAC,
		Policy:       &policy.Policy{},
		Denials:      NewDenyLog(logged, 3, 0.001),
		EgressSocket: sock,
	})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	served := make(chan struct{})
	go func() { _ = defaultLink.serve(n)(ctx, c); close(served) }()
	t.Cleanup(func() { cancel(); vmEnd.Close(); c.Close(); <-served })
	mac, _ := net.ParseMAC(testMAC)
	_, ack, err := guesttest.DHCPExchange(vmEnd, mac, 5*time.Second)
	if err != nil {
		t.Fatalf("dhcp: %v", err)
	}
	ip, _ := netip.AddrFromSlice(ack.YourIPAddr.To4())
	ones, _ := ack.SubnetMask().Size()
	g, err := guesttest.New(vmEnd, mac, netip.PrefixFrom(ip, ones), netip.MustParseAddr(GatewayIP), DefaultMTU)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(g.Close)
	port := netip.AddrPortFrom(netip.MustParseAddr(GatewayIP), EgressPort)
	for i := 0; i < 40; i++ {
		dctx, dcancel := context.WithTimeout(context.Background(), 5*time.Second)
		conn, err := g.DialTCP(dctx, port)
		dcancel()
		if err != nil {
			t.Fatalf("dial %d: %v", i, err)
		}
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		_, _ = io.ReadAll(conn)
		conn.Close()
	}
	deadline := time.Now().Add(2 * time.Second)
	for strings.Count(logged.String(), "egress-proxy-not-listening") < 3 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if lines := strings.Count(logged.String(), "\n"); lines > 3 {
		t.Fatalf("%d lines logged for 40 failed dials, want at most the burst of 3:\n%s", lines, logged.String())
	}
	if total := n.cfg.Denials.Total(); total < 40 {
		t.Fatalf("%d failures counted, want 40", total)
	}
	// The listener survived: a proxy that starts listening now is reached.
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		if c, err := ln.Accept(); err == nil {
			_, _ = c.Write([]byte("up"))
			c.Close()
		}
	}()
	dctx, dcancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer dcancel()
	conn, err := g.DialTCP(dctx, port)
	if err != nil {
		t.Fatal(err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	b, _ := io.ReadAll(conn)
	conn.Close()
	if string(b) != "up" {
		t.Fatalf("got %q after the failures, want the proxy's answer", b)
	}
}

// TestEgressAcceptSurvivesErrors: an Accept error that is not the listener
// closing is retried, and the loop ends only when it is closed.
func TestEgressAcceptSurvivesErrors(t *testing.T) {
	old := egressAcceptPause
	egressAcceptPause = time.Millisecond
	t.Cleanup(func() { egressAcceptPause = old })
	ln := &flakyListener{fails: 5, conns: make(chan net.Conn)}
	done := make(chan struct{})
	go func() { serveEgress(ln, "/nonexistent/p.sock", nil); close(done) }()
	a, b := net.Pipe()
	defer b.Close()
	select {
	case ln.conns <- a:
	case <-time.After(5 * time.Second):
		t.Fatal("the loop stopped accepting after errors")
	}
	ln.Close()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the loop did not end when its listener closed")
	}
}

type flakyListener struct {
	mu     sync.Mutex
	fails  int
	closed bool
	conns  chan net.Conn
}

func (l *flakyListener) Accept() (net.Conn, error) {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return nil, net.ErrClosed
	}
	if l.fails > 0 {
		l.fails--
		l.mu.Unlock()
		return nil, errors.New("a transient error")
	}
	l.mu.Unlock()
	select {
	case c := <-l.conns:
		return c, nil
	case <-time.After(20 * time.Millisecond):
		return l.Accept()
	}
}

func (l *flakyListener) Close() error {
	l.mu.Lock()
	l.closed = true
	l.mu.Unlock()
	return nil
}

func (l *flakyListener) Addr() net.Addr { return &net.UnixAddr{Name: "flaky", Net: "unix"} }

// TestBulkTCPNoSpuriousRetransmits sends a bulk download from the host to the
// guest through the gateway's stack (the egress relay) over a link that loses
// nothing. Every segment the gateway resends is then spurious: on Windows
// they come from RACK when the stack's clock is too coarse to tell segments'
// transmit times apart (see clock_windows.go).
func TestBulkTCPNoSpuriousRetransmits(t *testing.T) {
	const size = 16 << 20
	dir, err := os.MkdirTemp("", "bulk")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	ln, err := net.Listen("unix", filepath.Join(dir, "p.sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		_, _ = c.Write(make([]byte, size))
	}()

	tn := startNetworkEgress(t, false, false, true, ln.Addr().String())
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	c, err := tn.guest.DialTCP(ctx, netip.AddrPortFrom(netip.MustParseAddr(GatewayIP), EgressPort))
	if err != nil {
		t.Fatalf("egress port: %v", err)
	}
	defer c.Close()
	_ = c.SetReadDeadline(time.Now().Add(30 * time.Second))
	start := time.Now()
	n, err := io.Copy(io.Discard, c)
	if err != nil || n != size {
		t.Fatalf("the guest got %d of %d bytes: %v", n, size, err)
	}
	elapsed := time.Since(start)

	st := tn.net.stack.Stats().TCP
	sent, resent := st.SegmentsSent.Value(), st.Retransmits.Value()
	t.Logf("%d MiB in %v; gateway TCP: %d segments sent, %d retransmits (%d fast, %d timeouts, %d spurious recoveries)",
		size>>20, elapsed.Round(time.Millisecond), sent, resent, st.FastRetransmit.Value(), st.Timeouts.Value(),
		st.SpuriousRecovery.Value())
	// A few resends (a tail loss probe at the end) can happen on any clock;
	// RACK on a coarse clock resends a large share of the segments.
	if resent*100 > sent {
		t.Fatalf("%d of %d segments resent over a link that loses nothing", resent, sent)
	}
}
