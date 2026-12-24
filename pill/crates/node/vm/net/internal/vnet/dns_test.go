package vnet

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/miekg/dns"
)

const testZone = "pill.test."

// mockUpstream is a DNS server on the host's loopback that stands in for the
// host's DNS servers: it answers the queries the gateway forwards verbatim
// (SOA, PTR, CAA) and those the host's resolver makes for the typed lookups
// (TXT, SRV, MX, NS, CNAME, A).
type mockUpstream struct {
	addr string
	// udpQueries and tcpQueries count the queries asked over each.
	udpQueries, tcpQueries atomic.Int32
	// silentAccepts counts the TCP connections accepted with silentTCP,
	// which never reach the DNS handler, so tcpQueries does not count them.
	silentAccepts atomic.Int32
	// edns0Size is the EDNS0 payload size of the last query, 0 if it had
	// no EDNS0.
	edns0Size atomic.Int32
}

// Names whose CAA answer (uncompressed, as the mock answers) is larger than
// a plain UDP message (512 B): mid's fits in the gateway's upstream and dig's
// EDNS0 payload size (1232 B), big's does not but fits in miekg/dns's default
// (4096 B), and huge's fits in none.
const (
	midName      = "mid." + testZone
	midRecords   = 20
	bigName      = "big." + testZone
	bigRecords   = 40
	hugeName     = "huge." + testZone
	hugeRecords  = 150
	digEDNS0Size = 1232
)

// Names the mock answers with an extended response code, which only an OPT
// record can carry, and one it answers FORMERR, without an OPT record, with
// or without EDNS0.
const (
	badVersName   = "badvers." + testZone
	badCookieName = "badcookie." + testZone
	formErrName   = "formerr." + testZone
)

// rebindAddrs are the mock's answers (A and AAAA) for names that point at
// addresses the guest's egress policy forbids.
var rebindAddrs = map[string][]string{
	"loopback." + testZone: {"127.0.0.1", "::1"},
	"metadata." + testZone: {"169.254.169.254"},
	"vnet." + testZone:     {"192.168.127.1"},
	"lan." + testZone:      {"10.1.2.3", "fd00::1"},
	"tail." + testZone:     {"100.100.100.100"},
	"nat64." + testZone:    {"64:ff9b::7f00:1"},
	"mixed." + testZone:    {"93.184.216.34", "10.1.2.3", "2606:2800:220:1::1", "::1"},
}

// mockOptions changes how the mock serves.
type mockOptions struct {
	// tcp serves TCP too, on the UDP port.
	tcp bool
	// silentTCP accepts TCP connections, on the UDP port, and never
	// answers on them.
	silentTCP bool
	// rejectEDNS0, if not 0, is the response code (without an OPT record)
	// to every query with EDNS0, as servers that do not support it answer.
	rejectEDNS0 int
}

func caaRecords(name string, n int) []dns.RR {
	out := make([]dns.RR, n)
	for i := range out {
		out[i] = &dns.CAA{
			Hdr:   dns.RR_Header{Name: name, Rrtype: dns.TypeCAA, Class: dns.ClassINET, Ttl: 60},
			Tag:   "issue",
			Value: fmt.Sprintf("ca-%03d.example.net", i),
		}
	}
	return out
}

// startMockUpstream starts the mock on UDP and TCP, on the same port, as a
// real server listens.
func startMockUpstream(t *testing.T) *mockUpstream {
	return startMockUpstreamOn(t, true)
}

// startMockUpstreamOn starts the mock on UDP, and on TCP if tcp. Over UDP it
// cuts its answers to 512 bytes, or to the query's EDNS0 payload size, and
// sets TC, as real servers do.
func startMockUpstreamOn(t *testing.T, tcp bool) *mockUpstream {
	t.Helper()
	return startMockUpstreamWith(t, mockOptions{tcp: tcp})
}

// startMockUpstreamWith starts the mock as opts says.
func startMockUpstreamWith(t *testing.T, opts mockOptions) *mockUpstream {
	t.Helper()
	pc, ln := listenUDPAndTCP(t, opts.tcp || opts.silentTCP)
	up := &mockUpstream{addr: pc.LocalAddr().String()}
	soa := func(name string) *dns.SOA {
		return &dns.SOA{
			Hdr:     dns.RR_Header{Name: name, Rrtype: dns.TypeSOA, Class: dns.ClassINET, Ttl: 60},
			Ns:      "ns1." + testZone,
			Mbox:    "hostmaster." + testZone,
			Serial:  2026122201,
			Refresh: 3600, Retry: 600, Expire: 86400, Minttl: 60,
		}
	}
	hdr := func(name string, rrtype uint16) dns.RR_Header {
		return dns.RR_Header{Name: name, Rrtype: rrtype, Class: dns.ClassINET, Ttl: 60}
	}
	mux := dns.NewServeMux()
	mux.HandleFunc(".", func(w dns.ResponseWriter, r *dns.Msg) {
		udp := w.LocalAddr().Network() == "udp"
		if udp {
			up.udpQueries.Add(1)
		} else {
			up.tcpQueries.Add(1)
		}
		up.edns0Size.Store(0)
		if opt := r.IsEdns0(); opt != nil {
			up.edns0Size.Store(int32(opt.UDPSize()))
		}
		m := new(dns.Msg)
		m.SetReply(r)
		if opts.rejectEDNS0 != 0 && r.IsEdns0() != nil {
			m.Rcode = opts.rejectEDNS0
			_ = w.WriteMsg(m)
			return
		}
		q := r.Question[0]
		name := strings.ToLower(q.Name)
		switch {
		case name == formErrName:
			m.Rcode = dns.RcodeFormatError
		case name == badVersName || name == badCookieName:
			m.SetEdns0(dns.DefaultMsgSize, false)
			m.Rcode = dns.RcodeBadVers
			if name == badCookieName {
				m.Rcode = dns.RcodeBadCookie
			}
		case name == midName && q.Qtype == dns.TypeCAA:
			m.Answer = caaRecords(q.Name, midRecords)
		case name == bigName && q.Qtype == dns.TypeCAA:
			m.Answer = caaRecords(q.Name, bigRecords)
		case name == hugeName && q.Qtype == dns.TypeCAA:
			m.Answer = caaRecords(q.Name, hugeRecords)
		case name == testZone && q.Qtype == dns.TypeSOA:
			m.Answer = append(m.Answer, soa(testZone))
		case name == "2.0.192.in-addr.arpa." && q.Qtype == dns.TypePTR:
			m.Answer = append(m.Answer, &dns.PTR{Hdr: hdr(q.Name, dns.TypePTR), Ptr: "host." + testZone})
		case name == testZone && q.Qtype == dns.TypeCAA:
			m.Answer = append(m.Answer, &dns.CAA{Hdr: hdr(q.Name, dns.TypeCAA), Tag: "issue", Value: "letsencrypt.org"})
		case name == testZone && q.Qtype == dns.TypeTXT:
			m.Answer = append(m.Answer, &dns.TXT{Hdr: hdr(q.Name, dns.TypeTXT), Txt: []string{"v=pill1"}})
		case name == "_pill._tcp."+testZone && q.Qtype == dns.TypeSRV:
			m.Answer = append(m.Answer, &dns.SRV{Hdr: hdr(q.Name, dns.TypeSRV), Priority: 10, Weight: 5, Port: 8443, Target: "host." + testZone})
		case name == testZone && q.Qtype == dns.TypeMX:
			m.Answer = append(m.Answer, &dns.MX{Hdr: hdr(q.Name, dns.TypeMX), Preference: 10, Mx: "mail." + testZone})
		case name == testZone && q.Qtype == dns.TypeNS:
			m.Answer = append(m.Answer, &dns.NS{Hdr: hdr(q.Name, dns.TypeNS), Ns: "ns1." + testZone})
		case name == "www."+testZone:
			// An alias, answered with its chain as real servers do.
			m.Answer = append(m.Answer, &dns.CNAME{Hdr: hdr(q.Name, dns.TypeCNAME), Target: "host." + testZone})
			if q.Qtype == dns.TypeA {
				m.Answer = append(m.Answer, &dns.A{Hdr: hdr("host."+testZone, dns.TypeA), A: net.IPv4(192, 0, 2, 2)})
			}
		case rebindAddrs[name] != nil:
			// Names a rebinding server would answer with addresses the
			// guest may not reach, alone or beside a public one.
			for _, a := range rebindAddrs[name] {
				ip := net.ParseIP(a)
				if ip4 := ip.To4(); ip4 != nil && q.Qtype == dns.TypeA {
					m.Answer = append(m.Answer, &dns.A{Hdr: hdr(q.Name, dns.TypeA), A: ip4})
				} else if ip.To4() == nil && q.Qtype == dns.TypeAAAA {
					m.Answer = append(m.Answer, &dns.AAAA{Hdr: hdr(q.Name, dns.TypeAAAA), AAAA: ip})
				}
			}
			if len(m.Answer) == 0 {
				m.Ns = append(m.Ns, soa(testZone))
			}
		case (name == testZone || name == "host."+testZone) && q.Qtype == dns.TypeA:
			m.Answer = append(m.Answer, &dns.A{Hdr: hdr(q.Name, dns.TypeA), A: net.IPv4(192, 0, 2, 2)})
		case name == testZone || name == "host."+testZone:
			// The name exists without records of this type: NODATA.
			m.Ns = append(m.Ns, soa(testZone))
		default:
			m.Rcode = dns.RcodeNameError
			m.Ns = append(m.Ns, soa(testZone))
		}
		if udp {
			size := dns.MinMsgSize
			if opt := r.IsEdns0(); opt != nil {
				size = int(opt.UDPSize())
			}
			m.Truncate(size)
		}
		_ = w.WriteMsg(m)
	})
	srv := &dns.Server{PacketConn: pc, Handler: mux}
	go func() { _ = srv.ActivateAndServe() }()
	t.Cleanup(func() { _ = srv.Shutdown() })
	switch {
	case opts.silentTCP:
		serveSilently(t, ln, &up.silentAccepts)
	case ln != nil:
		tcpSrv := &dns.Server{Listener: ln, Handler: mux}
		go func() { _ = tcpSrv.ActivateAndServe() }()
		t.Cleanup(func() { _ = tcpSrv.Shutdown() })
	}
	return up
}

// serveSilently accepts connections on ln and keeps them open without
// reading or answering, as a server whose TCP is firewalled into a black
// hole after the handshake, until the test ends. It counts the connections
// in accepted.
func serveSilently(t *testing.T, ln net.Listener, accepted *atomic.Int32) {
	var (
		mu    sync.Mutex
		conns []net.Conn
	)
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			accepted.Add(1)
			mu.Lock()
			conns = append(conns, c)
			mu.Unlock()
		}
	}()
	t.Cleanup(func() {
		ln.Close()
		mu.Lock()
		defer mu.Unlock()
		for _, c := range conns {
			c.Close()
		}
	})
}

// listenUDPAndTCP listens on UDP on a free loopback port and, if tcp, on TCP
// on the same port.
func listenUDPAndTCP(t *testing.T, tcp bool) (net.PacketConn, net.Listener) {
	t.Helper()
	for range 20 {
		pc, err := net.ListenPacket("udp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		if !tcp {
			return pc, nil
		}
		ln, err := net.Listen("tcp", pc.LocalAddr().String())
		if err == nil {
			return pc, ln
		}
		// The port is taken on TCP: try another.
		pc.Close()
	}
	t.Fatal("no loopback port free on both UDP and TCP")
	return nil, nil
}

// resolver is a resolver of the host that asks only the mock.
func (u *mockUpstream) resolver() *net.Resolver {
	return &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "udp", u.addr)
		},
	}
}

// dropServer is a loopback UDP address that reads queries and never
// answers, as a server behind a firewall that drops them.
func dropServer(t *testing.T) string {
	t.Helper()
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { pc.Close() })
	go func() {
		buf := make([]byte, 65535)
		for {
			if _, _, err := pc.ReadFrom(buf); err != nil {
				return
			}
		}
	}()
	return pc.LocalAddr().String()
}

// deadServer is a loopback UDP address nothing answers on.
func deadServer(t *testing.T) string {
	t.Helper()
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := pc.LocalAddr().String()
	pc.Close()
	return addr
}

func startDNSNetwork(t *testing.T, l link, resolver upstreamResolver, nameservers []string) *testNet {
	t.Helper()
	// LAN and tailnet off: the gateway's upstream servers are the host's
	// choice and are not subject to the guest's egress policy (the mock
	// is on the host's loopback, which the guest itself may never reach).
	return startNetworkConfig(t, l, false, false, true, "", func(c *Config) {
		c.resolver = resolver
		c.nameservers = func() []string { return nameservers }
	})
}

var gatewayDNS = netip.MustParseAddrPort(GatewayIP + ":53")

func query(t *testing.T, tn *testNet, tcp bool, name string, qtype uint16) *dns.Msg {
	t.Helper()
	return queryEDNS0(t, tn, tcp, name, qtype, 0)
}

// queryEDNS0 is query with an EDNS0 payload size of udpSize, or without
// EDNS0 if udpSize is 0.
func queryEDNS0(t *testing.T, tn *testNet, tcp bool, name string, qtype uint16, udpSize uint16) *dns.Msg {
	t.Helper()
	m := new(dns.Msg)
	m.SetQuestion(name, qtype)
	if udpSize != 0 {
		m.SetEdns0(udpSize, false)
	}
	var (
		r   *dns.Msg
		err error
	)
	if tcp {
		r, err = tn.guest.ExchangeTCP(m, gatewayDNS, 10*time.Second)
	} else {
		r, err = tn.guest.Exchange(m, gatewayDNS, 10*time.Second)
	}
	if err != nil {
		t.Fatalf("%s %s: %v", name, dns.TypeToString[qtype], err)
	}
	return r
}

func wantAnswer(t *testing.T, r *dns.Msg, qtype uint16, want string) {
	t.Helper()
	if r.Rcode != dns.RcodeSuccess {
		t.Fatalf("%s: rcode %s, want NOERROR", dns.TypeToString[qtype], dns.RcodeToString[r.Rcode])
	}
	for _, rr := range r.Answer {
		if rr.Header().Rrtype == qtype && strings.Contains(rr.String(), want) {
			return
		}
	}
	t.Fatalf("%s: no answer with %q in %v", dns.TypeToString[qtype], want, r.Answer)
}

// TestDNSForwardsOtherTypes checks every query type through the gateway on
// every link and over UDP and TCP: the typed lookups (through the host's
// resolver) and the types forwarded verbatim to the host's DNS servers,
// which on Windows used to be answered empty for want of /etc/resolv.conf.
func TestDNSForwardsOtherTypes(t *testing.T) {
	up := startMockUpstream(t)
	forEachLink(t, func(t *testing.T, l link) {
		tn := startDNSNetwork(t, l, up.resolver(), []string{up.addr})
		for _, tcp := range []bool{false, true} {
			proto := "udp"
			if tcp {
				proto = "tcp"
			}
			t.Run(proto, func(t *testing.T) {
				wantAnswer(t, query(t, tn, tcp, testZone, dns.TypeSOA), dns.TypeSOA, "2026122201")
				wantAnswer(t, query(t, tn, tcp, "2.0.192.in-addr.arpa.", dns.TypePTR), dns.TypePTR, "host."+testZone)
				wantAnswer(t, query(t, tn, tcp, testZone, dns.TypeCAA), dns.TypeCAA, "letsencrypt.org")
				wantAnswer(t, query(t, tn, tcp, testZone, dns.TypeTXT), dns.TypeTXT, "v=pill1")
				wantAnswer(t, query(t, tn, tcp, "_pill._tcp."+testZone, dns.TypeSRV), dns.TypeSRV, "8443")
				wantAnswer(t, query(t, tn, tcp, testZone, dns.TypeMX), dns.TypeMX, "mail."+testZone)
				wantAnswer(t, query(t, tn, tcp, testZone, dns.TypeNS), dns.TypeNS, "ns1."+testZone)
				wantAnswer(t, query(t, tn, tcp, "www."+testZone, dns.TypeCNAME), dns.TypeCNAME, "host."+testZone)
				wantAnswer(t, query(t, tn, tcp, "host."+testZone, dns.TypeA), dns.TypeA, "192.0.2.2")
			})
		}
	})
}

func TestDNSForwardedNegativeAnswers(t *testing.T) {
	up := startMockUpstream(t)
	tn := startDNSNetwork(t, defaultLink, up.resolver(), []string{up.addr})

	// NXDOMAIN from upstream, with its SOA.
	r := query(t, tn, false, "missing."+testZone, dns.TypePTR)
	if r.Rcode != dns.RcodeNameError || len(r.Ns) == 0 {
		t.Fatalf("missing name: rcode %s, authority %v", dns.RcodeToString[r.Rcode], r.Ns)
	}
	// NODATA: NOERROR, no answer, the zone's SOA in the authority section.
	r = query(t, tn, false, "host."+testZone, dns.TypeCAA)
	if r.Rcode != dns.RcodeSuccess || len(r.Answer) != 0 || len(r.Ns) == 0 {
		t.Fatalf("nodata: rcode %s, answer %v, authority %v", dns.RcodeToString[r.Rcode], r.Answer, r.Ns)
	}
}

func TestDNSForwardingFallsBackToNextServer(t *testing.T) {
	up := startMockUpstream(t)
	tn := startDNSNetwork(t, defaultLink, up.resolver(), []string{deadServer(t), up.addr})
	wantAnswer(t, query(t, tn, false, testZone, dns.TypeSOA), dns.TypeSOA, "2026122201")
}

func TestDNSForwardingWithoutReachableServer(t *testing.T) {
	up := startMockUpstream(t)
	tn := startDNSNetwork(t, defaultLink, up.resolver(), []string{deadServer(t)})
	if r := query(t, tn, false, testZone, dns.TypeSOA); r.Rcode != dns.RcodeServerFailure {
		t.Fatalf("rcode %s, want SERVFAIL", dns.RcodeToString[r.Rcode])
	}
}

// wantCAA checks that r is a complete, untruncated answer of n CAA records.
func wantCAA(t *testing.T, r *dns.Msg, n int) {
	t.Helper()
	if r.Rcode != dns.RcodeSuccess || r.Truncated || len(r.Answer) != n {
		t.Fatalf("rcode %s, tc %v, %d answers, want NOERROR, no tc, %d answers", dns.RcodeToString[r.Rcode], r.Truncated, len(r.Answer), n)
	}
}

// wantTruncated checks that r is marked truncated, so that the guest asks
// again over TCP instead of taking a partial answer as complete.
func wantTruncated(t *testing.T, r *dns.Msg, n int) {
	t.Helper()
	if !r.Truncated || len(r.Answer) >= n {
		t.Fatalf("tc %v, %d of %d answers, want tc and fewer", r.Truncated, len(r.Answer), n)
	}
}

// TestDNSForwardsLargeAnswers checks forwarded answers larger than 512
// bytes: the gateway asks upstream with an EDNS0 payload size of 1232 bytes,
// retries over TCP when the answer is still truncated, and cuts only UDP
// replies to the guest's size.
func TestDNSForwardsLargeAnswers(t *testing.T) {
	up := startMockUpstream(t)
	// upstreamTCP runs q and reports whether it was retried upstream over
	// TCP.
	upstreamTCP := func(q func() *dns.Msg) (*dns.Msg, bool) {
		before := up.tcpQueries.Load()
		r := q()
		return r, up.tcpQueries.Load() != before
	}
	forEachLink(t, func(t *testing.T, l link) {
		tn := startDNSNetwork(t, l, up.resolver(), []string{up.addr})

		// Over 512 B, under the upstream EDNS0 size: one UDP exchange
		// upstream, then whole over TCP and EDNS0 UDP.
		r, retried := upstreamTCP(func() *dns.Msg { return queryEDNS0(t, tn, true, midName, dns.TypeCAA, 0) })
		wantCAA(t, r, midRecords)
		if retried {
			t.Fatal("an answer under 1232 bytes was retried upstream over tcp")
		}
		if got := up.edns0Size.Load(); got != forwardUDPSize || forwardUDPSize != 1232 {
			t.Fatalf("upstream EDNS0 payload size %d, want 1232", got)
		}
		wantCAA(t, queryEDNS0(t, tn, false, midName, dns.TypeCAA, digEDNS0Size), midRecords)
		// A plain UDP query is told to ask again over TCP.
		wantTruncated(t, queryEDNS0(t, tn, false, midName, dns.TypeCAA, 0), midRecords)

		// Over the upstream EDNS0 size: retried upstream over TCP, then
		// whole over TCP and over UDP with a guest's EDNS0 size that fits.
		r, retried = upstreamTCP(func() *dns.Msg { return queryEDNS0(t, tn, true, bigName, dns.TypeCAA, 0) })
		wantCAA(t, r, bigRecords)
		if !retried {
			t.Fatal("an answer over 1232 bytes was not retried upstream over tcp")
		}
		wantCAA(t, queryEDNS0(t, tn, false, bigName, dns.TypeCAA, dns.DefaultMsgSize), bigRecords)
		wantTruncated(t, queryEDNS0(t, tn, false, bigName, dns.TypeCAA, 0), bigRecords)
		// TCP with EDNS0 (dig +tcp): the EDNS0 size limits UDP only.
		wantCAA(t, queryEDNS0(t, tn, true, bigName, dns.TypeCAA, digEDNS0Size), bigRecords)
		wantTruncated(t, queryEDNS0(t, tn, false, bigName, dns.TypeCAA, digEDNS0Size), bigRecords)

		// Over any UDP size: whole over TCP only.
		wantCAA(t, queryEDNS0(t, tn, true, hugeName, dns.TypeCAA, 0), hugeRecords)
		wantCAA(t, queryEDNS0(t, tn, true, hugeName, dns.TypeCAA, digEDNS0Size), hugeRecords)
		wantTruncated(t, queryEDNS0(t, tn, false, hugeName, dns.TypeCAA, dns.DefaultMsgSize), hugeRecords)
	})
}

// TestDNSForwardingPassesOnTruncation checks that an upstream answer that
// stays truncated, because the server cannot be asked over TCP, reaches the
// guest with TC, even over TCP.
func TestDNSForwardingPassesOnTruncation(t *testing.T) {
	up := startMockUpstreamOn(t, false)
	tn := startDNSNetwork(t, defaultLink, up.resolver(), []string{up.addr})
	for _, tcp := range []bool{false, true} {
		wantTruncated(t, queryEDNS0(t, tn, tcp, bigName, dns.TypeCAA, 0), bigRecords)
		wantTruncated(t, queryEDNS0(t, tn, tcp, hugeName, dns.TypeCAA, 0), hugeRecords)
	}
	// Answers that fit are not marked.
	wantCAA(t, queryEDNS0(t, tn, true, midName, dns.TypeCAA, 0), midRecords)
}

// TestDNSForwardingWithoutEDNS0 checks servers that do not support EDNS0
// and answer FORMERR or NOTIMP to a query with it (RFC 6891 section 7): the
// gateway asks them once more without it, and still retries over TCP.
func TestDNSForwardingWithoutEDNS0(t *testing.T) {
	for _, rcode := range []int{dns.RcodeFormatError, dns.RcodeNotImplemented} {
		t.Run(dns.RcodeToString[rcode], func(t *testing.T) {
			up := startMockUpstreamWith(t, mockOptions{tcp: true, rejectEDNS0: rcode})
			tn := startDNSNetwork(t, defaultLink, up.resolver(), []string{up.addr})

			wantAnswer(t, query(t, tn, false, testZone, dns.TypeSOA), dns.TypeSOA, "2026122201")
			if got := up.udpQueries.Load(); got != 2 {
				t.Fatalf("%d udp queries upstream, want 2 (with EDNS0, then without)", got)
			}
			if got := up.edns0Size.Load(); got != 0 {
				t.Fatalf("the retry has EDNS0 (%d bytes)", got)
			}
			// Without EDNS0, answers over 512 bytes come over TCP.
			wantCAA(t, queryEDNS0(t, tn, true, midName, dns.TypeCAA, 0), midRecords)
			if got := up.tcpQueries.Load(); got != 1 {
				t.Fatalf("%d tcp queries upstream, want 1", got)
			}
		})
	}
	// Without EDNS0 in the query, or with an OPT record in the answer (the
	// server understands EDNS0 and the query is malformed otherwise), a
	// FORMERR is not taken as rejecting EDNS0.
	req := new(dns.Msg)
	req.SetQuestion(formErrName, dns.TypeSOA)
	if rejectsEDNS0(req, &dns.Msg{MsgHdr: dns.MsgHdr{Rcode: dns.RcodeFormatError}}) {
		t.Fatal("a FORMERR to a query without EDNS0 was taken as rejecting it")
	}
	req.SetEdns0(forwardUDPSize, false)
	withOPT := new(dns.Msg)
	withOPT.Rcode = dns.RcodeFormatError
	withOPT.SetEdns0(forwardUDPSize, false)
	if rejectsEDNS0(req, withOPT) {
		t.Fatal("a FORMERR with an OPT record was taken as rejecting EDNS0")
	}
	if plain := withoutEDNS0(req); plain.IsEdns0() != nil || req.IsEdns0() == nil {
		t.Fatal("withoutEDNS0 did not remove the OPT record from a copy only")
	}

	// A server that answers FORMERR without EDNS0 too is asked twice, not
	// more, and its FORMERR is passed on.
	up := startMockUpstream(t)
	h := newDNSHandler(up.resolver(), func() []string { return []string{up.addr} })
	resp, err := h.exchange(context.Background(), req, up.addr)
	if err != nil || resp.Rcode != dns.RcodeFormatError {
		t.Fatalf("got %v, %v, want FORMERR", resp, err)
	}
	if got := up.udpQueries.Load(); got != 2 {
		t.Fatalf("%d queries, want 2", got)
	}
}

// TestDNSForwardingExtendedRcode checks upstream answers with an extended
// response code, which comes in the answer's OPT record. The gateway's reply
// has no OPT record to carry it, so it answers SERVFAIL instead of failing
// to pack its reply and leaving the guest without one.
func TestDNSForwardingExtendedRcode(t *testing.T) {
	up := startMockUpstream(t)
	tn := startDNSNetwork(t, defaultLink, up.resolver(), []string{up.addr})
	for _, name := range []string{badVersName, badCookieName} {
		for _, tcp := range []bool{false, true} {
			if r := query(t, tn, tcp, name, dns.TypeSOA); r.Rcode != dns.RcodeServerFailure {
				t.Fatalf("%s: rcode %s, want SERVFAIL", name, dns.RcodeToString[r.Rcode])
			}
		}
		m, _ := forward(newDNSHandler(up.resolver(), func() []string { return []string{up.addr} }), name, dns.TypeSOA)
		if m.Rcode != dns.RcodeServerFailure {
			t.Fatalf("%s: rcode %s, want SERVFAIL", name, dns.RcodeToString[m.Rcode])
		}
		if _, err := m.Pack(); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
	}
}

// forward runs one forwarded query of name's qtype through h, as the gateway
// does for a guest's, and returns the reply and how long it took.
func forward(h *dnsHandler, name string, qtype uint16) (*dns.Msg, time.Duration) {
	m := new(dns.Msg)
	m.SetQuestion(name, qtype)
	start := time.Now()
	h.addAnswersFromNameservers(m, m.Question[0])
	return m, time.Since(start)
}

// TestDNSForwardingDeadline checks servers that silently drop queries: each
// costs at most the exchange timeout, and the whole forwarding stops at its
// deadline, so the guest gets SERVFAIL before it gives up itself.
func TestDNSForwardingDeadline(t *testing.T) {
	up := startMockUpstream(t)

	// A dropping server is skipped after the exchange timeout.
	servers := []string{dropServer(t), up.addr}
	h := newDNSHandler(up.resolver(), func() []string { return servers })
	h.timeout, h.deadline = 200*time.Millisecond, 5*time.Second
	m, took := forward(h, testZone, dns.TypeSOA)
	wantAnswer(t, m, dns.TypeSOA, "2026122201")
	if took > 2*time.Second {
		t.Fatalf("answered after %v", took)
	}

	// Many dropping servers: SERVFAIL at the deadline, not after each
	// server's timeout (5 x 400ms).
	servers = []string{dropServer(t), dropServer(t), dropServer(t), dropServer(t), dropServer(t), up.addr}
	h.timeout, h.deadline = 400*time.Millisecond, 700*time.Millisecond
	m, took = forward(h, testZone, dns.TypeSOA)
	if m.Rcode != dns.RcodeServerFailure {
		t.Fatalf("rcode %s, want SERVFAIL", dns.RcodeToString[m.Rcode])
	}
	if took < h.deadline-50*time.Millisecond || took > 1500*time.Millisecond {
		t.Fatalf("gave up after %v, want about %v", took, h.deadline)
	}

	// The defaults leave a guest (5s) time for its answer.
	if d := newDNSHandler(nil, nil); d.timeout != forwardTimeout || d.deadline != forwardDeadline || forwardDeadline >= 5*time.Second || forwardTimeout > forwardDeadline {
		t.Fatalf("timeout %v, deadline %v", d.timeout, d.deadline)
	}
}

// TestDNSForwardingTCPRetryDeadline checks a server that truncates its
// answer over UDP and accepts the TCP retry but never answers it: the retry
// costs at most the exchange timeout and stops at the forwarding's deadline,
// and the guest gets the truncated answer, with TC.
func TestDNSForwardingTCPRetryDeadline(t *testing.T) {
	up := startMockUpstreamWith(t, mockOptions{silentTCP: true})
	h := newDNSHandler(up.resolver(), func() []string { return []string{up.addr} })

	for _, c := range []struct {
		name              string
		timeout, deadline time.Duration
	}{
		{"timeout", 300 * time.Millisecond, 5 * time.Second},
		{"deadline", 5 * time.Second, 500 * time.Millisecond},
	} {
		t.Run(c.name, func(t *testing.T) {
			h.timeout, h.deadline = c.timeout, c.deadline
			before := up.silentAccepts.Load()
			m, took := forward(h, bigName, dns.TypeCAA)
			want := min(c.timeout, c.deadline)
			if took < want-50*time.Millisecond || took > want+time.Second {
				t.Fatalf("gave up after %v, want about %v", took, want)
			}
			if m.Rcode != dns.RcodeSuccess || !m.Truncated || len(m.Answer) == 0 || len(m.Answer) >= bigRecords {
				t.Fatalf("rcode %s, tc %v, %d answers, want the truncated udp answer", dns.RcodeToString[m.Rcode], m.Truncated, len(m.Answer))
			}
			// The time was spent on the TCP retry, not before it: the
			// silent server accepted exactly one connection.
			if got := up.silentAccepts.Load() - before; got != 1 {
				t.Fatalf("the silent tcp server accepted %d connections, want 1", got)
			}
		})
	}
}

func TestDNSForwardingWithoutServers(t *testing.T) {
	up := startMockUpstream(t)
	tn := startDNSNetwork(t, defaultLink, up.resolver(), nil)
	// As the library answers: an empty NOERROR.
	r := query(t, tn, false, testZone, dns.TypeSOA)
	if r.Rcode != dns.RcodeSuccess || len(r.Answer) != 0 {
		t.Fatalf("rcode %s, answer %v", dns.RcodeToString[r.Rcode], r.Answer)
	}
	// The typed lookups do not need the servers.
	wantAnswer(t, query(t, tn, false, testZone, dns.TypeTXT), dns.TypeTXT, "v=pill1")
}

// TestDNSHostDefaults runs the gateway with the host's own resolver and DNS
// servers, as pill-vm-net does, and checks that it starts and still answers
// names.
func TestDNSHostDefaults(t *testing.T) {
	tn := startNetworkOn(t, defaultLink, true, false, true, "")
	// localhost resolves on every host, network or not; its answer is
	// refused to the guest (loopback), which still proves an answer.
	r := query(t, tn, false, "localhost.", dns.TypeA)
	if r.Rcode != dns.RcodeRefused {
		t.Fatalf("localhost: %s %v, want REFUSED", dns.RcodeToString[r.Rcode], r.Answer)
	}
}

func TestSplitTxt(t *testing.T) {
	long := strings.Repeat("a", 600)
	got := splitTxt(long)
	if len(got) != 3 || len(got[0]) != 255 || len(got[1]) != 255 || len(got[2]) != 90 {
		t.Fatalf("split lengths %d", len(got))
	}
	if got := splitTxt("short"); len(got) != 1 || got[0] != "short" {
		t.Fatalf("short = %v", got)
	}
}
