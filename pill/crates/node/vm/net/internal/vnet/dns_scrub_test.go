package vnet

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/miekg/dns"

	"pill.dev/pill/vm/net/internal/policy"
)

// scrubbed runs answers (A and AAAA, given as addresses, plus extra records)
// through scrub with the policy (lan, tailnet) and returns the reply and the
// denial log.
func scrubbed(t *testing.T, lan, tailnet bool, answer []dns.RR, extra []dns.RR) (*dns.Msg, string) {
	t.Helper()
	var log syncBuffer
	h := &dnsHandler{policy: &policy.Policy{LAN: lan, Tailnet: tailnet}, denials: NewDenyLog(&log, 100, 100)}
	m := new(dns.Msg)
	m.SetQuestion("q."+testZone, dns.TypeA)
	m.Response = true
	m.Answer = answer
	m.Extra = extra
	h.scrub(m, netip.MustParseAddrPort(GuestIP+":40000"))
	return m, log.String()
}

func addrRR(name, addr string) dns.RR {
	hdr := dns.RR_Header{Name: name, Class: dns.ClassINET, Ttl: 60}
	ip := net.ParseIP(addr)
	if ip4 := ip.To4(); ip4 != nil {
		hdr.Rrtype = dns.TypeA
		return &dns.A{Hdr: hdr, A: ip4}
	}
	hdr.Rrtype = dns.TypeAAAA
	return &dns.AAAA{Hdr: hdr, AAAA: ip}
}

func addrsOf(rrs []dns.RR) []string {
	var out []string
	for _, rr := range rrs {
		if a, ok := recordAddr(rr); ok {
			out = append(out, a.String())
		}
	}
	return out
}

func TestScrubAnswers(t *testing.T) {
	name := "q." + testZone
	cases := []struct {
		what         string
		lan, tailnet bool
		addrs        []string
		rcode        int
		kept         []string
		denied       string // a reason in the log, "" for none
	}{
		{"public A and AAAA pass", false, false, []string{"93.184.216.34", "2606:2800:220:1::1"}, dns.RcodeSuccess, []string{"93.184.216.34", "2606:2800:220:1::1"}, ""},
		{"loopback refused", false, false, []string{"127.0.0.1"}, dns.RcodeRefused, nil, policy.ReasonLoopback},
		{"loopback v6 refused", true, true, []string{"::1"}, dns.RcodeRefused, nil, policy.ReasonLoopback},
		{"cloud metadata refused", true, true, []string{"169.254.169.254"}, dns.RcodeRefused, nil, policy.ReasonLinkLocal},
		{"link-local v6 refused", true, true, []string{"fe80::1"}, dns.RcodeRefused, nil, policy.ReasonLinkLocal},
		{"this network refused", true, true, []string{"0.0.0.0"}, dns.RcodeRefused, nil, policy.ReasonThisNetwork},
		{"virtual network refused", true, true, []string{"192.168.127.1"}, dns.RcodeRefused, nil, policy.ReasonVirtualNetwork},
		{"LAN off refuses 10/8", false, false, []string{"10.1.2.3"}, dns.RcodeRefused, nil, policy.ReasonLAN},
		{"LAN off refuses 192.168/16", false, false, []string{"192.168.1.10"}, dns.RcodeRefused, nil, policy.ReasonLAN},
		{"LAN on allows them", true, false, []string{"10.1.2.3", "192.168.1.10"}, dns.RcodeSuccess, []string{"10.1.2.3", "192.168.1.10"}, ""},
		{"tailnet off refuses", true, false, []string{"100.100.100.100"}, dns.RcodeRefused, nil, policy.ReasonTailnet},
		{"tailnet on allows", false, true, []string{"100.100.100.100", "fd7a:115c:a1e0::1"}, dns.RcodeSuccess, []string{"100.100.100.100", "fd7a:115c:a1e0::1"}, ""},
		{"NAT64 of loopback refused", true, true, []string{"64:ff9b::7f00:1"}, dns.RcodeRefused, nil, policy.ReasonLoopback},
		{"mapped loopback refused", true, true, []string{"::ffff:127.0.0.1"}, dns.RcodeRefused, nil, policy.ReasonLoopback},
		{"mixed: denied ones stripped", false, false, []string{"93.184.216.34", "10.1.2.3", "2606:2800:220:1::1", "::1"}, dns.RcodeSuccess, []string{"93.184.216.34", "2606:2800:220:1::1"}, policy.ReasonLAN},
	}
	for _, c := range cases {
		t.Run(c.what, func(t *testing.T) {
			var answer []dns.RR
			for _, a := range c.addrs {
				answer = append(answer, addrRR(name, a))
			}
			m, log := scrubbed(t, c.lan, c.tailnet, answer, nil)
			if m.Rcode != c.rcode {
				t.Fatalf("rcode %s, want %s", dns.RcodeToString[m.Rcode], dns.RcodeToString[c.rcode])
			}
			if got := addrsOf(m.Answer); strings.Join(got, ",") != strings.Join(c.kept, ",") {
				t.Fatalf("kept %v, want %v", got, c.kept)
			}
			if c.denied == "" && log != "" {
				t.Fatalf("logged %q", log)
			}
			if c.denied != "" && (!strings.Contains(log, "deny dns "+GuestIP+":40000 -> ") || !strings.Contains(log, "("+c.denied+" in the answer for "+name+")")) {
				t.Fatalf("log %q, want a dns denial for %s", log, c.denied)
			}
			if c.rcode == dns.RcodeRefused && (len(m.Answer) != 0 || len(m.Extra) != 0 || len(m.Ns) != 0) {
				t.Fatalf("a refused reply carries records: %v", m)
			}
		})
	}
}

// TestScrubKeepsOtherRecords: a CNAME, TXT or MX stays; an alias whose only
// address is denied is refused; glue in the additional section is checked
// too; NXDOMAIN and NODATA pass untouched.
func TestScrubKeepsOtherRecords(t *testing.T) {
	name := "q." + testZone
	hdr := func(rrtype uint16) dns.RR_Header {
		return dns.RR_Header{Name: name, Rrtype: rrtype, Class: dns.ClassINET, Ttl: 60}
	}
	cname := &dns.CNAME{Hdr: hdr(dns.TypeCNAME), Target: "t." + testZone}

	m, _ := scrubbed(t, false, false, []dns.RR{cname, addrRR("t."+testZone, "93.184.216.34")}, nil)
	if m.Rcode != dns.RcodeSuccess || len(m.Answer) != 2 {
		t.Fatalf("alias to a public address: %v", m)
	}
	m, _ = scrubbed(t, false, false, []dns.RR{cname, addrRR("t."+testZone, "127.0.0.1")}, nil)
	if m.Rcode != dns.RcodeRefused || len(m.Answer) != 0 {
		t.Fatalf("alias to loopback: %v", m)
	}
	txt := &dns.TXT{Hdr: hdr(dns.TypeTXT), Txt: []string{"v=pill1"}}
	mx := &dns.MX{Hdr: hdr(dns.TypeMX), Preference: 10, Mx: "mail." + testZone}
	m, log := scrubbed(t, false, false, []dns.RR{txt, mx}, []dns.RR{addrRR("mail."+testZone, "10.0.0.25"), addrRR("mail."+testZone, "93.184.216.35")})
	if m.Rcode != dns.RcodeSuccess || len(m.Answer) != 2 {
		t.Fatalf("TXT and MX: %v", m)
	}
	if got := addrsOf(m.Extra); len(got) != 1 || got[0] != "93.184.216.35" {
		t.Fatalf("glue kept %v, want only the public one", got)
	}
	if !strings.Contains(log, "(lan in the answer for mail."+testZone+")") {
		t.Fatalf("the stripped glue is not logged: %q", log)
	}
	m, _ = scrubbed(t, false, false, nil, []dns.RR{addrRR("ns."+testZone, "127.0.0.1")})
	if m.Rcode != dns.RcodeSuccess || len(m.Extra) != 0 {
		t.Fatalf("NODATA with loopback glue: %v", m)
	}
	nx := new(dns.Msg)
	nx.SetQuestion(name, dns.TypeA)
	nx.Rcode = dns.RcodeNameError
	(&dnsHandler{policy: &policy.Policy{}}).scrub(nx, netip.AddrPort{})
	if nx.Rcode != dns.RcodeNameError {
		t.Fatalf("NXDOMAIN became %s", dns.RcodeToString[nx.Rcode])
	}
	// No policy (a handler not wired to a network): nothing is touched.
	plain := &dns.Msg{Answer: []dns.RR{addrRR(name, "127.0.0.1")}}
	(&dnsHandler{}).scrub(plain, netip.AddrPort{})
	if len(plain.Answer) != 1 {
		t.Fatal("scrubbed without a policy")
	}
}

// TestDNSRefusesRebindingThroughGateway asks the gateway, from the guest, over
// UDP and TCP and on every link, for names the upstream answers with
// addresses the guest's policy (LAN and tailnet off) forbids.
func TestDNSRefusesRebindingThroughGateway(t *testing.T) {
	up := startMockUpstream(t)
	forEachLink(t, func(t *testing.T, l link) {
		tn := startDNSNetwork(t, l, up.resolver(), []string{up.addr})
		for _, tcp := range []bool{false, true} {
			for _, name := range []string{"loopback.", "metadata.", "vnet.", "lan.", "tail.", "nat64."} {
				for _, qtype := range []uint16{dns.TypeA, dns.TypeAAAA} {
					if len(rebindAddrs[name+testZone]) == 0 {
						continue
					}
					r := query(t, tn, tcp, name+testZone, qtype)
					has := false
					for _, a := range rebindAddrs[name+testZone] {
						if strings.Contains(a, ":") == (qtype == dns.TypeAAAA) {
							has = true
						}
					}
					if !has {
						continue
					}
					if r.Rcode != dns.RcodeRefused || len(r.Answer) != 0 {
						t.Fatalf("tcp=%v %s %s: %s %v, want REFUSED", tcp, name, dns.TypeToString[qtype], dns.RcodeToString[r.Rcode], r.Answer)
					}
				}
			}
			r := query(t, tn, tcp, "mixed."+testZone, dns.TypeA)
			if got := addrsOf(r.Answer); r.Rcode != dns.RcodeSuccess || strings.Join(got, ",") != "93.184.216.34" {
				t.Fatalf("tcp=%v mixed A: %s %v", tcp, dns.RcodeToString[r.Rcode], got)
			}
			r = query(t, tn, tcp, "mixed."+testZone, dns.TypeAAAA)
			if got := addrsOf(r.Answer); r.Rcode != dns.RcodeSuccess || strings.Join(got, ",") != "2606:2800:220:1::1" {
				t.Fatalf("tcp=%v mixed AAAA: %s %v", tcp, dns.RcodeToString[r.Rcode], got)
			}
			wantAnswer(t, query(t, tn, tcp, "host."+testZone, dns.TypeA), dns.TypeA, "192.0.2.2")
		}
		expectDenialLogged(t, tn, "deny dns ")
		expectDenialLogged(t, tn, "(loopback in the answer for loopback."+testZone+")")
	})
}

// TestDNSScrubsEveryQueryOfATCPStream sends several queries down one TCP
// connection (2-byte length-prefixed messages), as a resolver keeping its
// connection does: each answer is scrubbed on its own.
func TestDNSScrubsEveryQueryOfATCPStream(t *testing.T) {
	up := startMockUpstream(t)
	tn := startDNSNetwork(t, defaultLink, up.resolver(), []string{up.addr})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	c, err := tn.guest.DialTCP(ctx, gatewayDNS)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(10 * time.Second))
	conn := &dns.Conn{Conn: c}
	for i, want := range []struct {
		name  string
		rcode int
		addrs string
	}{
		{"host.", dns.RcodeSuccess, "192.0.2.2"},
		{"loopback.", dns.RcodeRefused, ""},
		{"mixed.", dns.RcodeSuccess, "93.184.216.34"},
		{"metadata.", dns.RcodeRefused, ""},
		{"host.", dns.RcodeSuccess, "192.0.2.2"},
	} {
		m := new(dns.Msg)
		m.SetQuestion(want.name+testZone, dns.TypeA)
		if err := conn.WriteMsg(m); err != nil {
			t.Fatalf("query %d: %v", i, err)
		}
		r, err := conn.ReadMsg()
		if err != nil {
			t.Fatalf("answer %d: %v", i, err)
		}
		if r.Id != m.Id || r.Rcode != want.rcode || strings.Join(addrsOf(r.Answer), ",") != want.addrs {
			t.Fatalf("query %d (%s): id %d/%d %s %v", i, want.name, r.Id, m.Id, dns.RcodeToString[r.Rcode], addrsOf(r.Answer))
		}
	}
}

// svcb is an SVCB (or, with https, an HTTPS) record for name with an alpn
// and the given address hints.
func svcb(name string, https bool, hints ...string) dns.RR {
	var v4, v6 []net.IP
	for _, h := range hints {
		ip := net.ParseIP(h)
		if ip.To4() != nil {
			v4 = append(v4, ip.To4())
		} else {
			v6 = append(v6, ip)
		}
	}
	values := []dns.SVCBKeyValue{&dns.SVCBAlpn{Alpn: []string{"h2"}}}
	if v4 != nil {
		values = append(values, &dns.SVCBIPv4Hint{Hint: v4})
	}
	if v6 != nil {
		values = append(values, &dns.SVCBIPv6Hint{Hint: v6})
	}
	rrtype := dns.TypeSVCB
	if https {
		rrtype = dns.TypeHTTPS
	}
	rec := dns.SVCB{Hdr: dns.RR_Header{Name: name, Rrtype: rrtype, Class: dns.ClassINET, Ttl: 60}, Priority: 1, Target: ".", Value: values}
	if https {
		return &dns.HTTPS{SVCB: rec}
	}
	return &rec
}

// hintsOf lists a record's hint addresses, and whether it still has its alpn.
func hintsOf(rr dns.RR) (hints []string, alpn bool) {
	var values []dns.SVCBKeyValue
	switch rr := rr.(type) {
	case *dns.SVCB:
		values = rr.Value
	case *dns.HTTPS:
		values = rr.Value
	}
	for _, kv := range values {
		switch kv := kv.(type) {
		case *dns.SVCBAlpn:
			alpn = true
		case *dns.SVCBIPv4Hint:
			for _, ip := range kv.Hint {
				hints = append(hints, ip.String())
			}
		case *dns.SVCBIPv6Hint:
			for _, ip := range kv.Hint {
				hints = append(hints, ip.String())
			}
		}
	}
	return hints, alpn
}

// TestScrubSVCBHints: the address hints of SVCB and HTTPS records are checked
// like A and AAAA records; denied ones go (logged), an emptied hint is
// dropped, and the record and its other parameters stay.
func TestScrubSVCBHints(t *testing.T) {
	name := "svc." + testZone
	for _, https := range []bool{false, true} {
		for _, c := range []struct {
			what   string
			hints  []string
			kept   string
			denied string
		}{
			{"public hints pass", []string{"93.184.216.34", "2606:2800:220:1::1"}, "93.184.216.34,2606:2800:220:1::1", ""},
			{"loopback hints go", []string{"127.0.0.1", "::1"}, "", policy.ReasonLoopback},
			{"metadata hint goes", []string{"169.254.169.254"}, "", policy.ReasonLinkLocal},
			{"mixed: denied ones go", []string{"93.184.216.34", "10.1.2.3", "::1", "2606:2800:220:1::1"}, "93.184.216.34,2606:2800:220:1::1", policy.ReasonLAN},
		} {
			t.Run(fmt.Sprintf("https=%v/%s", https, c.what), func(t *testing.T) {
				m, log := scrubbed(t, false, false, []dns.RR{svcb(name, https, c.hints...)}, []dns.RR{svcb(name, https, c.hints...)})
				if m.Rcode != dns.RcodeSuccess || len(m.Answer) != 1 || len(m.Extra) != 1 {
					t.Fatalf("the record is kept: %v", m)
				}
				for _, rr := range []dns.RR{m.Answer[0], m.Extra[0]} {
					hints, alpn := hintsOf(rr)
					if strings.Join(hints, ",") != c.kept || !alpn {
						t.Fatalf("hints %v (alpn %v), want %q and the alpn", hints, alpn, c.kept)
					}
				}
				if c.denied == "" && log != "" {
					t.Fatalf("logged %q", log)
				}
				if c.denied != "" && !strings.Contains(log, "deny dns ") || c.denied != "" && !strings.Contains(log, "("+c.denied+" in the hints for "+name+")") {
					t.Fatalf("log %q, want a dns denial for %s", log, c.denied)
				}
			})
		}
	}
	// A malformed hint (not 4 or 16 bytes) is invalid, and goes.
	bad := &dns.SVCB{Hdr: dns.RR_Header{Name: name, Rrtype: dns.TypeSVCB, Class: dns.ClassINET}, Priority: 1, Target: ".",
		Value: []dns.SVCBKeyValue{&dns.SVCBIPv4Hint{Hint: []net.IP{{1, 2, 3}}}}}
	m, log := scrubbed(t, true, true, []dns.RR{bad}, nil)
	if hints, _ := hintsOf(m.Answer[0]); len(hints) != 0 || !strings.Contains(log, policy.ReasonInvalid) {
		t.Fatalf("malformed hint: %v, log %q", hints, log)
	}
}

// TestScrubMalformedAddressRecords: an A or AAAA record whose address has a
// wrong length is taken out as invalid, never passed on unchecked.
func TestScrubMalformedAddressRecords(t *testing.T) {
	name := "q." + testZone
	malformed := &dns.A{Hdr: dns.RR_Header{Name: name, Rrtype: dns.TypeA, Class: dns.ClassINET}, A: net.IP{1, 2, 3}}
	m, log := scrubbed(t, true, true, []dns.RR{malformed}, nil)
	if m.Rcode != dns.RcodeRefused || len(m.Answer) != 0 || !strings.Contains(log, "("+policy.ReasonInvalid+" in the answer for "+name+")") {
		t.Fatalf("malformed A alone: %v, log %q", m, log)
	}
	badV6 := &dns.AAAA{Hdr: dns.RR_Header{Name: name, Rrtype: dns.TypeAAAA, Class: dns.ClassINET}, AAAA: net.IP{1, 2, 3, 4, 5}}
	m, _ = scrubbed(t, true, true, []dns.RR{badV6, addrRR(name, "93.184.216.34")}, nil)
	if m.Rcode != dns.RcodeSuccess || strings.Join(addrsOf(m.Answer), ",") != "93.184.216.34" {
		t.Fatalf("malformed AAAA beside a public A: %v", m)
	}
}
