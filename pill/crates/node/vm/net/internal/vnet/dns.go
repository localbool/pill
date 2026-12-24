package vnet

// The gateway's DNS server, adapted from gvisor-tap-vsock pkg/services/dns
// (v0.9.1, Apache-2.0) without zones and without the HTTP API.
//
// The library's server cannot be told where to forward the record types Go's
// resolver has no lookup for (SOA, PTR, CAA, ...): it always reads
// /etc/resolv.conf, which Windows does not have, so there those queries were
// answered empty. Here the upstream servers come from a nameserverSource:
// /etc/resolv.conf on Linux and macOS (as before) and the host's network
// adapters on Windows.
//
// Forwarding also differs from the library's: queries go upstream with EDNS0
// (and again without it to a server that rejects it) and are retried over TCP
// when the answer is truncated, an answer that stays truncated is passed on
// with TC, an extended response code is answered as SERVFAIL, the whole
// forwarding has one deadline, and TCP replies are no longer cut to the
// query's EDNS0 UDP payload size.

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"time"

	"github.com/miekg/dns"
	log "github.com/sirupsen/logrus"

	"pill.dev/pill/vm/net/internal/policy"
)

// upstreamResolver is the part of *net.Resolver the server uses.
type upstreamResolver interface {
	LookupIPAddr(ctx context.Context, host string) ([]net.IPAddr, error)
	LookupCNAME(ctx context.Context, host string) (string, error)
	LookupMX(ctx context.Context, name string) ([]*net.MX, error)
	LookupNS(ctx context.Context, name string) ([]*net.NS, error)
	LookupSRV(ctx context.Context, service, proto, name string) (string, []*net.SRV, error)
	LookupTXT(ctx context.Context, name string) ([]string, error)
}

const (
	// forwardTimeout bounds one exchange with one upstream server of a
	// forwarded query (miekg/dns's own default is 2s per read, write and
	// dial).
	forwardTimeout = 2 * time.Second
	// forwardDeadline bounds a whole forwarded query: every server tried
	// and the TCP retry of a truncated answer. Without it, servers that
	// silently drop queries would cost forwardTimeout each, and a guest
	// (musl and glibc wait 5s) would give up before the gateway answered.
	forwardDeadline = 4 * time.Second
	// forwardUDPSize is the EDNS0 payload size offered to the upstream
	// servers, so that they answer up to that size over UDP instead of
	// cutting the answer at 512 bytes. 1232 bytes (DNS Flag Day 2020, and
	// Go's resolver) fits in one packet on links with a small MTU, such as
	// VPNs and tailnets, where a larger answer would be fragmented and the
	// fragments often dropped; larger answers come over TCP instead.
	forwardUDPSize = 1232
)

type dnsHandler struct {
	// upstream resolves the types Go's resolver can look up, on the host.
	upstream upstreamResolver
	// nameservers returns the host's DNS servers ("ip:port") that queries
	// of every other type are forwarded to verbatim. It is called for each
	// forwarded query so that changes to the host's DNS servers are
	// followed.
	nameservers func() []string
	udp, tcp    *dns.Client
	// timeout and deadline are forwardTimeout and forwardDeadline, fields
	// so that tests can shorten them.
	timeout, deadline time.Duration
	// policy, if set, is the guest's egress policy that every address in
	// an answer is checked against (see scrub); denials logs each one
	// taken out.
	policy  *policy.Policy
	denials *DenyLog
}

func newDNSHandler(upstream upstreamResolver, nameservers func() []string) *dnsHandler {
	return &dnsHandler{
		upstream:    upstream,
		nameservers: nameservers,
		udp:         &dns.Client{Net: "udp", Timeout: forwardTimeout},
		tcp:         &dns.Client{Net: "tcp", Timeout: forwardTimeout},
		timeout:     forwardTimeout,
		deadline:    forwardDeadline,
	}
}

// handle answers r. A reply over UDP is cut to the size the query allows
// (512 bytes, or its EDNS0 payload size), with TC set so that the guest asks
// again over TCP; the EDNS0 payload size is a UDP limit only, so a reply over
// TCP is only cut at the largest message size.
func (h *dnsHandler) handle(w dns.ResponseWriter, r *dns.Msg, udp bool) {
	m := new(dns.Msg)
	m.SetReply(r)
	m.RecursionAvailable = true
	h.addAnswers(m)
	h.scrub(m, guestAddr(w))
	size := dns.MaxMsgSize
	if udp {
		size = dns.MinMsgSize
		if edns0 := r.IsEdns0(); edns0 != nil {
			size = int(edns0.UDPSize())
		}
	}
	m.Truncate(size)
	if err := w.WriteMsg(m); err != nil {
		log.Error(err)
	}
}

func (h *dnsHandler) handleTCP(w dns.ResponseWriter, r *dns.Msg) {
	h.handle(w, r, false)
}

func (h *dnsHandler) handleUDP(w dns.ResponseWriter, r *dns.Msg) {
	h.handle(w, r, true)
}

// scrub takes out of m every A and AAAA record whose address the guest's
// egress policy forbids, in the answer, authority and additional sections:
// loopback, link-local and cloud metadata, the virtual network, the host's
// own addresses and, unless allowed, LAN and tailnet addresses (DNS
// rebinding: a public name answered with 127.0.0.1 or 169.254.169.254 must
// not lead the guest there). Records of other types (CNAME, TXT, MX, ...)
// stay, as do NXDOMAIN and NODATA answers. If the answer had addresses and
// none is allowed, m is refused (REFUSED, nothing in it), so that the guest
// does not take it as a name without addresses. Each address taken out is
// logged as a denial (proto dns).
//
// A forwarded reply that does not unpack never gets here: the exchange fails
// and the guest is answered SERVFAIL.
func (h *dnsHandler) scrub(m *dns.Msg, guest netip.AddrPort) {
	if h.policy == nil {
		return
	}
	var hadAddrs, keptAddrs bool
	m.Answer, hadAddrs, keptAddrs = h.allowedRecords(m.Answer, guest)
	m.Ns, _, _ = h.allowedRecords(m.Ns, guest)
	m.Extra, _, _ = h.allowedRecords(m.Extra, guest)
	if hadAddrs && !keptAddrs {
		m.Rcode = dns.RcodeRefused
		m.Answer, m.Ns, m.Extra = nil, nil, nil
	}
}

// allowedRecords returns rrs without the A and AAAA records the policy
// denies (logging each), and whether rrs had any and whether any is left.
// SVCB and HTTPS records stay, without the address hints the policy denies.
func (h *dnsHandler) allowedRecords(rrs []dns.RR, guest netip.AddrPort) (kept []dns.RR, hadAddrs, keptAddrs bool) {
	if len(rrs) == 0 {
		return rrs, false, false
	}
	kept = rrs[:0]
	for _, rr := range rrs {
		addr, ok := recordAddr(rr)
		if !ok {
			switch rr := rr.(type) {
			case *dns.SVCB:
				rr.Value = h.allowedHints(rr.Value, rr.Hdr.Name, guest)
			case *dns.HTTPS:
				rr.Value = h.allowedHints(rr.Value, rr.Hdr.Name, guest)
			}
			kept = append(kept, rr)
			continue
		}
		hadAddrs = true
		if allowed, reason := h.policy.Check(addr); !allowed {
			h.denials.Deny("dns", guest, netip.AddrPortFrom(addr, 0), reason+" in the answer for "+rr.Header().Name)
			continue
		}
		keptAddrs = true
		kept = append(kept, rr)
	}
	return kept, hadAddrs, keptAddrs
}

// allowedHints returns an SVCB or HTTPS record's parameters with the ipv4hint
// and ipv6hint addresses the policy denies taken out (logging each), and a
// hint left with no address dropped: a client may connect to a hint before it
// looks the name up, so a hint must never lead it where an A record may not.
func (h *dnsHandler) allowedHints(values []dns.SVCBKeyValue, name string, guest netip.AddrPort) []dns.SVCBKeyValue {
	kept := values[:0]
	for _, kv := range values {
		switch hint := kv.(type) {
		case *dns.SVCBIPv4Hint:
			if hint.Hint = h.allowedIPs(hint.Hint, name, guest); len(hint.Hint) == 0 {
				continue
			}
		case *dns.SVCBIPv6Hint:
			if hint.Hint = h.allowedIPs(hint.Hint, name, guest); len(hint.Hint) == 0 {
				continue
			}
		}
		kept = append(kept, kv)
	}
	return kept
}

// allowedIPs returns ips without those the policy denies, logging each.
func (h *dnsHandler) allowedIPs(ips []net.IP, name string, guest netip.AddrPort) []net.IP {
	kept := ips[:0]
	for _, ip := range ips {
		addr, _ := netip.AddrFromSlice(ip) // not an address: invalid, denied
		if allowed, reason := h.policy.Check(addr); !allowed {
			h.denials.Deny("dns", guest, netip.AddrPortFrom(addr, 0), reason+" in the hints for "+name)
			continue
		}
		kept = append(kept, ip)
	}
	return kept
}

// recordAddr is the address of an A or AAAA record, and whether rr is one.
// An A or AAAA record whose address is not one (a malformed length) gives
// the zero address, which the policy denies as invalid: it is taken out, never
// passed on unchecked.
func recordAddr(rr dns.RR) (netip.Addr, bool) {
	switch rr := rr.(type) {
	case *dns.A:
		addr, _ := netip.AddrFromSlice(rr.A.To4())
		return addr, true
	case *dns.AAAA:
		addr, _ := netip.AddrFromSlice(rr.AAAA.To16())
		return addr, true
	}
	return netip.Addr{}, false
}

// guestAddr is the address a query came from, for the denial log.
func guestAddr(w dns.ResponseWriter) netip.AddrPort {
	if w == nil || w.RemoteAddr() == nil {
		return netip.AddrPort{}
	}
	ap, err := netip.ParseAddrPort(w.RemoteAddr().String())
	if err != nil {
		return netip.AddrPort{}
	}
	return ap
}

func splitTxt(s string) []string {
	const k = 255
	var c []string
	if len(s) <= k {
		return []string{s}
	}
	for len(s) > k {
		c = append(c, s[:k])
		s = s[k:]
	}
	if len(s) > 0 {
		c = append(c, s)
	}
	return c
}

// rcodeForLookupError maps an error of the upstream resolver to a response
// code. Only a definitive "not found" is NXDOMAIN; anything else (timeouts,
// unreachable servers, malformed answers) is SERVFAIL, so that clients retry
// instead of caching a negative answer for a name that exists.
//
// Go's resolver says "no such host" both for a name that does not exist and
// for one without records of the type asked. The latter must be NOERROR with
// no answers (NODATA), or clients that ask for several types, like host(1),
// take the whole name as nonexistent. So for types other than A and AAAA, not
// found is only NXDOMAIN if the name has no addresses either.
func (h *dnsHandler) rcodeForLookupError(q dns.Question, err error) int {
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) && dnsErr.IsNotFound {
		if q.Qtype != dns.TypeA && q.Qtype != dns.TypeAAAA && h.hasAddresses(q.Name) {
			return dns.RcodeSuccess
		}
		return dns.RcodeNameError
	}
	log.Debugf("upstream lookup of %s %s failed: %v", q.Name, dns.TypeToString[q.Qtype], err)
	return dns.RcodeServerFailure
}

// hasAddresses reports whether the upstream resolver knows an A or AAAA
// record for name, which proves that the name exists.
func (h *dnsHandler) hasAddresses(name string) bool {
	ips, err := h.upstream.LookupIPAddr(context.TODO(), name)
	return err == nil && len(ips) > 0
}

func header(q dns.Question, rrtype uint16) dns.RR_Header {
	return dns.RR_Header{Name: q.Name, Rrtype: rrtype, Class: dns.ClassINET, Ttl: 0}
}

func (h *dnsHandler) addAnswers(m *dns.Msg) {
	ctx := context.TODO()
	for _, q := range m.Question {
		switch q.Qtype {
		case dns.TypeA, dns.TypeAAAA:
			ips, err := h.upstream.LookupIPAddr(ctx, q.Name)
			if err != nil {
				m.Rcode = h.rcodeForLookupError(q, err)
				return
			}
			for _, ip := range ips {
				if q.Qtype == dns.TypeA {
					if ip4 := ip.IP.To4(); ip4 != nil {
						m.Answer = append(m.Answer, &dns.A{Hdr: header(q, dns.TypeA), A: ip4})
					}
					continue
				}
				if ip.IP.To4() == nil && ip.IP.To16() != nil {
					m.Answer = append(m.Answer, &dns.AAAA{Hdr: header(q, dns.TypeAAAA), AAAA: ip.IP.To16()})
				}
			}
		case dns.TypeCNAME:
			cname, err := h.upstream.LookupCNAME(ctx, q.Name)
			if err != nil {
				m.Rcode = h.rcodeForLookupError(q, err)
				return
			}
			m.Answer = append(m.Answer, &dns.CNAME{Hdr: header(q, dns.TypeCNAME), Target: cname})
		case dns.TypeMX:
			records, err := h.upstream.LookupMX(ctx, q.Name)
			if err != nil {
				m.Rcode = h.rcodeForLookupError(q, err)
				return
			}
			for _, mx := range records {
				m.Answer = append(m.Answer, &dns.MX{Hdr: header(q, dns.TypeMX), Mx: mx.Host, Preference: mx.Pref})
			}
		case dns.TypeNS:
			records, err := h.upstream.LookupNS(ctx, q.Name)
			if err != nil {
				m.Rcode = h.rcodeForLookupError(q, err)
				return
			}
			for _, ns := range records {
				m.Answer = append(m.Answer, &dns.NS{Hdr: header(q, dns.TypeNS), Ns: ns.Host})
			}
		case dns.TypeSRV:
			_, records, err := h.upstream.LookupSRV(ctx, "", "", q.Name)
			if err != nil {
				m.Rcode = h.rcodeForLookupError(q, err)
				return
			}
			for _, srv := range records {
				m.Answer = append(m.Answer, &dns.SRV{
					Hdr:      header(q, dns.TypeSRV),
					Port:     srv.Port,
					Priority: srv.Priority,
					Target:   srv.Target,
					Weight:   srv.Weight,
				})
			}
		case dns.TypeTXT:
			txts, err := h.upstream.LookupTXT(ctx, q.Name)
			if err != nil {
				m.Rcode = h.rcodeForLookupError(q, err)
				return
			}
			for _, txt := range txts {
				m.Answer = append(m.Answer, &dns.TXT{Hdr: header(q, dns.TypeTXT), Txt: splitTxt(txt)})
			}
		default:
			// SOA, PTR, CAA, ...: Go's resolver has no generic query, so
			// these go verbatim to the host's DNS servers.
			h.addAnswersFromNameservers(m, q)
		}
	}
}

// addAnswersFromNameservers forwards q to the host's DNS servers in order
// and copies the first response into m, all within h.deadline.
func (h *dnsHandler) addAnswersFromNameservers(m *dns.Msg, q dns.Question) {
	nameservers := h.nameservers()
	if len(nameservers) == 0 {
		// No server known: an empty NOERROR, as the library answers.
		return
	}

	req := new(dns.Msg)
	req.SetQuestion(q.Name, q.Qtype)
	req.RecursionDesired = true
	req.SetEdns0(forwardUDPSize, false)

	ctx, cancel := context.WithTimeout(context.Background(), h.deadline)
	defer cancel()
	for _, ns := range nameservers {
		resp, err := h.exchange(ctx, req, ns)
		if err != nil {
			log.Debugf("forwarding %s %s to %s: %v", q.Name, dns.TypeToString[q.Qtype], ns, err)
			if ctx.Err() != nil {
				break
			}
			continue
		}
		// Answer and authority (a NODATA answer carries the zone's SOA in
		// the authority section). Not Extra: it holds the upstream's OPT
		// record, which would conflict with the EDNS handling in handle.
		m.Answer = append(m.Answer, resp.Answer...)
		m.Ns = append(m.Ns, resp.Ns...)
		m.Rcode = resp.Rcode
		if m.Rcode > 0xF {
			// An extended response code (BADVERS, BADCOOKIE, ...) only
			// fits in an OPT record, which m has not got: m would not
			// pack, and the guest would get no answer at all.
			log.Debugf("forwarding %s %s to %s: extended rcode %s", q.Name, dns.TypeToString[q.Qtype], ns, dns.RcodeToString[resp.Rcode])
			m.Rcode = dns.RcodeServerFailure
		}
		// An answer still truncated after the TCP retry is passed on as
		// truncated, so that the guest does not take it as complete.
		m.Truncated = m.Truncated || resp.Truncated
		return
	}
	// The servers are known but none answered in time.
	m.Rcode = dns.RcodeServerFailure
}

// exchange sends req to the server ns as exchangeRetryingTCP does and, if
// the server rejects EDNS0 (FORMERR or NOTIMP without an OPT record, RFC 6891
// section 7), as some home routers' DNS proxies do, once more without it.
func (h *dnsHandler) exchange(ctx context.Context, req *dns.Msg, ns string) (*dns.Msg, error) {
	resp, err := h.exchangeRetryingTCP(ctx, req, ns)
	if err != nil || !rejectsEDNS0(req, resp) {
		return resp, err
	}
	log.Debugf("%s rejects EDNS0 (%s): asking again without it", ns, dns.RcodeToString[resp.Rcode])
	return h.exchangeRetryingTCP(ctx, withoutEDNS0(req), ns)
}

// rejectsEDNS0 reports whether resp, the answer to req, says that the server
// does not understand req's EDNS0. A server that does answers with an OPT
// record of its own, whatever its response code.
func rejectsEDNS0(req, resp *dns.Msg) bool {
	return req.IsEdns0() != nil && resp.IsEdns0() == nil &&
		(resp.Rcode == dns.RcodeFormatError || resp.Rcode == dns.RcodeNotImplemented)
}

// withoutEDNS0 returns a copy of req without its OPT record.
func withoutEDNS0(req *dns.Msg) *dns.Msg {
	plain := req.Copy()
	extra := plain.Extra[:0]
	for _, rr := range plain.Extra {
		if rr.Header().Rrtype != dns.TypeOPT {
			extra = append(extra, rr)
		}
	}
	plain.Extra = extra
	return plain
}

// exchangeRetryingTCP sends req to the server ns over UDP and, if the answer is
// truncated, again over TCP. If the TCP retry fails, the truncated answer is
// returned, with Truncated set.
func (h *dnsHandler) exchangeRetryingTCP(ctx context.Context, req *dns.Msg, ns string) (*dns.Msg, error) {
	resp, err := h.exchangeOnce(ctx, h.udp, req, ns)
	if resp == nil || !resp.Truncated {
		return resp, err
	}
	full, err := h.exchangeOnce(ctx, h.tcp, req, ns)
	if err != nil {
		log.Debugf("retrying the truncated answer from %s over tcp: %v", ns, err)
		return resp, nil
	}
	return full, nil
}

// exchangeOnce sends req to the server ns with c, within h.timeout and ctx.
// Like dns.Client.Exchange, it may return a response with an error.
func (h *dnsHandler) exchangeOnce(ctx context.Context, c *dns.Client, req *dns.Msg, ns string) (*dns.Msg, error) {
	ctx, cancel := context.WithTimeout(ctx, h.timeout)
	defer cancel()
	resp, _, err := c.ExchangeContext(ctx, req, ns)
	if err == nil && resp == nil {
		err = errors.New("no response")
	}
	return resp, err
}

// serveDNS answers DNS on udpConn and tcpLn until they are closed.
func serveDNS(h *dnsHandler, udpConn net.PacketConn, tcpLn net.Listener) {
	udpMux := dns.NewServeMux()
	udpMux.HandleFunc(".", h.handleUDP)
	tcpMux := dns.NewServeMux()
	tcpMux.HandleFunc(".", h.handleTCP)
	go func() {
		srv := &dns.Server{PacketConn: udpConn, Handler: udpMux}
		if err := srv.ActivateAndServe(); err != nil {
			log.Errorf("dns (udp): %v", err)
		}
	}()
	go func() {
		srv := &dns.Server{Listener: tcpLn, Handler: tcpMux}
		if err := srv.ActivateAndServe(); err != nil {
			log.Errorf("dns (tcp): %v", err)
		}
	}()
}
