//go:build linux || darwin || windows

package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/miekg/dns"

	"pill.dev/pill/vm/net/internal/guesttest"
	"pill.dev/pill/vm/net/internal/vnet"
)

var testBinary string

// TestMain builds pill-vm-net the way build.sh does (static, CGO off) and
// runs the tests against that testBinary. With PILL_VM_NET_BIN it uses that
// prebuilt pill-vm-net instead, so that a prebuilt test binary runs on its
// own, with no Go toolchain or source tree (as on a Windows test machine).
func TestMain(m *testing.M) {
	// The self-re-exec helpers first: they never need pill-vm-net built.
	if os.Getenv("PILL_VM_NET_LANDLOCK_CHILD") != "" || os.Getenv("PILL_VM_NET_HARDEN_CHILD") != "" {
		os.Exit(m.Run())
	}
	if os.Getenv(parentHelperEnv) != "" {
		os.Exit(parentHelper(os.Args[1:]))
	}
	if bin := os.Getenv("PILL_VM_NET_BIN"); bin != "" {
		// Absolute, so that a bare name (PILL_VM_NET_BIN=pill-vm-net.exe)
		// is the file here, never a PATH lookup that exec refuses.
		abs, err := filepath.Abs(bin)
		if err != nil {
			fmt.Fprintf(os.Stderr, "PILL_VM_NET_BIN=%s: %v\n", bin, err)
			os.Exit(1)
		}
		info, err := os.Stat(abs)
		if err == nil && info.IsDir() {
			err = errors.New("is a folder, not a pill-vm-net binary")
		}
		if err != nil {
			fmt.Fprintf(os.Stderr, "PILL_VM_NET_BIN=%s: %v\n", bin, err)
			os.Exit(1)
		}
		testBinary = abs
		os.Exit(m.Run())
	}
	dir, err := os.MkdirTemp("", "pill-vm-net-test-")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	testBinary = filepath.Join(dir, "pill-vm-net")
	if runtime.GOOS == "windows" {
		testBinary += ".exe"
	}
	build := exec.Command("go", "build", "-trimpath", "-o", testBinary, ".")
	build.Env = append(os.Environ(), "CGO_ENABLED=0")
	build.Stdout, build.Stderr = os.Stderr, os.Stderr
	if err := build.Run(); err != nil {
		fmt.Fprintln(os.Stderr, "build:", err)
		os.RemoveAll(dir)
		os.Exit(1)
	}
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}

// parentHelperEnv makes the test binary parentHelper: an intermediate
// parent a test can kill while its pill-vm-net child runs on.
const parentHelperEnv = "PILL_VM_NET_PARENT_HELPER"

// parentHelper starts args (a pill-vm-net binary and its arguments) with no
// stdio, prints the child's pid on a line, then waits to be killed. The
// child is not in a job object of the helper's, so it outlives the kill.
// It sleeps rather than blocks forever: with every goroutine blocked, the
// runtime would end it as a deadlock (exit 2).
func parentHelper(args []string) int {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "parent helper: no command")
		return 2
	}
	child := exec.Command(args[0], args[1:]...)
	if err := child.Start(); err != nil {
		fmt.Fprintln(os.Stderr, "parent helper:", err)
		return 1
	}
	fmt.Println(child.Process.Pid)
	for {
		time.Sleep(time.Hour)
	}
}

type proc struct {
	cmd            *exec.Cmd
	vmEnd          net.Conn
	stdout, stderr *bytes.Buffer
	logPath        string
	socket         string // --unix-stream's path; "" for --fd
	done           chan error
}

// launch starts pill-vm-net with args, its log in a fresh folder.
func launch(t *testing.T, extra []*os.File, args ...string) *proc {
	t.Helper()
	logPath := filepath.Join(t.TempDir(), "net.log")
	p := &proc{stdout: &bytes.Buffer{}, stderr: &bytes.Buffer{}, logPath: logPath, done: make(chan error, 1)}
	p.cmd = exec.Command(testBinary, append([]string{"--log", logPath}, args...)...)
	p.cmd.ExtraFiles = extra
	p.cmd.Stdout, p.cmd.Stderr = p.stdout, p.stderr
	if err := p.cmd.Start(); err != nil {
		t.Fatal(err)
	}
	go func() { p.done <- p.cmd.Wait() }()
	t.Cleanup(func() {
		_ = p.cmd.Process.Kill()
		<-p.done
		if p.vmEnd != nil {
			p.vmEnd.Close()
		}
		if t.Failed() {
			b, _ := os.ReadFile(logPath)
			t.Logf("log:\n%s\nstderr:\n%s", b, p.stderr)
		}
	})
	return p
}

// socketPath is a fresh, short --unix-stream path (a unix socket path has
// room for about 100 bytes; t.TempDir's can be longer).
func socketPath(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "pvn")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return filepath.Join(dir, "net.sock")
}

// startStream runs pill-vm-net with --unix-stream and waits for its socket.
// With connect, it dials it as the VMM and frames the stream.
func startStream(t *testing.T, connect bool, args ...string) *proc {
	t.Helper()
	sock := socketPath(t)
	p := launch(t, nil, append([]string{"--unix-stream", sock}, args...)...)
	p.socket = sock
	waitFor(t, 10*time.Second, func() bool {
		info, err := os.Lstat(sock)
		return err == nil && info.Mode().Type() == os.ModeSocket
	}, "the socket at "+sock)
	if connect {
		c, err := net.Dial("unix", sock)
		if err != nil {
			t.Fatalf("dial %s: %v", sock, err)
		}
		p.vmEnd = guesttest.NewQemuFramedConn(c)
	}
	return p
}

// waitFor polls cond until it holds, or fails the test after timeout.
func waitFor(t *testing.T, timeout time.Duration, cond func() bool, what string) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("no %s after %v", what, timeout)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func (p *proc) running() bool {
	select {
	case err := <-p.done:
		p.done <- err
		return false
	default:
		return true
	}
}

func (p *proc) log() string {
	b, _ := os.ReadFile(p.logPath)
	return string(b)
}

func (p *proc) wait(t *testing.T, timeout time.Duration) int {
	t.Helper()
	select {
	case err := <-p.done:
		p.done <- err
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			return ee.ExitCode()
		}
		if err != nil {
			t.Fatal(err)
		}
		return 0
	case <-time.After(timeout):
		t.Fatalf("pill-vm-net still running after %v", timeout)
		return -1
	}
}

func dhcp(t *testing.T, p *proc) netip.Addr {
	t.Helper()
	mac, _ := net.ParseMAC("5a:94:ef:e4:0c:ee")
	_, ack, err := guesttest.DHCPExchange(p.vmEnd, mac, 10*time.Second)
	if err != nil {
		t.Fatalf("dhcp: %v", err)
	}
	ip, _ := netip.AddrFromSlice(ack.YourIPAddr.To4())
	return ip
}

func TestUnixStreamServesTheVMAndExitsWhenItCloses(t *testing.T) {
	p := startStream(t, true, "--mac", "5a:94:ef:e4:0c:ee")
	if ip := dhcp(t, p); ip.String() != vnet.GuestIP {
		t.Fatalf("leased %s, want %s", ip, vnet.GuestIP)
	}
	// Taken: its path is gone, and the VM's stream still carries frames.
	waitFor(t, 5*time.Second, func() bool { _, err := os.Lstat(p.socket); return errors.Is(err, os.ErrNotExist) }, "removal of "+p.socket)
	if ip := dhcp(t, p); ip.String() != vnet.GuestIP {
		t.Fatalf("again: leased %s", ip)
	}
	closed := time.Now()
	p.vmEnd.Close()
	if code := p.wait(t, 6*time.Second); code != 0 {
		t.Fatalf("exit code %d, want 0", code)
	}
	t.Logf("exited %v after the VM's stream closed", time.Since(closed).Round(time.Millisecond))
	if p.stdout.Len() != 0 {
		t.Fatalf("wrote to stdout: %q", p.stdout)
	}
	log := p.log()
	if !strings.Contains(log, "the VM connected to") || !strings.Contains(log, "exiting: the VM connection closed") {
		t.Fatalf("unexpected log:\n%s", log)
	}
}

func TestUnixStreamTakesOneClient(t *testing.T) {
	p := startStream(t, true, "--mac", "5a:94:ef:e4:0c:ee")
	dhcp(t, p) // the first is served
	if c, err := net.DialTimeout("unix", p.socket, 2*time.Second); err == nil {
		// A connection the listener's backlog took would never be served:
		// nothing more is accepted, so it reads nothing but the end.
		_ = c.SetReadDeadline(time.Now().Add(time.Second))
		n, rerr := c.Read(make([]byte, 64))
		c.Close()
		t.Fatalf("a second client connected (read %d, %v)", n, rerr)
	}
	if ip := dhcp(t, p); ip.String() != vnet.GuestIP {
		t.Fatalf("the first client after the second's try: leased %s", ip)
	}
	if !p.running() {
		t.Fatalf("exited after a second client's try:\n%s", p.log())
	}
}

func TestUnixStreamReplacesAStaleSocketAndRefusesOtherFiles(t *testing.T) {
	t.Run("stale socket", func(t *testing.T) {
		sock := socketPath(t)
		ln, err := net.Listen("unix", sock)
		if err != nil {
			t.Fatal(err)
		}
		ln.(*net.UnixListener).SetUnlinkOnClose(false)
		ln.Close()
		if info, err := os.Lstat(sock); err != nil || info.Mode().Type() != os.ModeSocket {
			t.Fatalf("no stale socket to test with: %v %v", info, err)
		}
		p := launch(t, nil, "--unix-stream", sock)
		p.socket = sock
		waitFor(t, 10*time.Second, func() bool { return strings.Contains(p.log(), "pill-vm-net started") }, "start")
		c, err := net.Dial("unix", sock)
		if err != nil {
			t.Fatalf("dial the replaced socket: %v\n%s", err, p.log())
		}
		p.vmEnd = guesttest.NewQemuFramedConn(c)
		dhcp(t, p)
	})
	for _, tc := range []struct {
		name string
		make func(path string) error
		want string
	}{
		{"regular file", func(path string) error { return os.WriteFile(path, []byte("keep"), 0o600) }, "a regular file"},
		{"folder", func(path string) error { return os.Mkdir(path, 0o700) }, "a folder"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := socketPath(t)
			if err := tc.make(path); err != nil {
				t.Fatal(err)
			}
			code, stdout, stderr := runBinary(t, nil, "--unix-stream", path)
			if code != exitUsage || stdout != "" || !strings.Contains(stderr, tc.want) || !strings.Contains(stderr, "not replaced") {
				t.Fatalf("exit %d, stdout %q, stderr %q", code, stdout, stderr)
			}
			info, err := os.Lstat(path)
			if err != nil {
				t.Fatalf("%s is gone: %v", path, err)
			}
			if info.Mode().IsRegular() {
				if b, _ := os.ReadFile(path); string(b) != "keep" {
					t.Fatalf("%s was changed: %q", path, b)
				}
			}
		})
	}
}

func TestTransportArguments(t *testing.T) {
	long := filepath.Join(os.TempDir(), strings.Repeat("x", 120)+".sock")
	type tc struct {
		name string
		args []string
		want string
	}
	cases := []tc{
		{"long path", []string{"--unix-stream", long}, "over the"},
		{"extra arg", []string{"--unix-stream", "/tmp/x.sock", "x"}, "unexpected argument"},
	}
	if runtime.GOOS == "windows" {
		cases = append(cases,
			tc{"no link", nil, "--unix-stream is required"},
			tc{"fd", []string{"--fd", "3"}, "--fd is not supported on Windows; use --unix-stream"},
			tc{"fd and stream", []string{"--fd", "3", "--unix-stream", `C:\x.sock`}, "--fd is not supported on Windows"},
		)
	} else {
		cases = append(cases,
			tc{"no link", nil, "one of --fd or --unix-stream is required"},
			tc{"fd and stream", []string{"--fd", "3", "--unix-stream", "/tmp/x.sock"}, "--fd and --unix-stream are mutually exclusive"},
		)
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			code, stdout, stderr := runBinary(t, nil, c.args...)
			if code != exitUsage || stdout != "" || !strings.Contains(stderr, c.want) {
				t.Fatalf("exit %d, stdout %q, stderr %q; want exit %d and %q", code, stdout, stderr, exitUsage, c.want)
			}
		})
	}
}

func TestCheckTransport(t *testing.T) {
	for _, c := range []struct {
		goos   string
		fd     int
		stream string
		want   string
	}{
		{"linux", 3, "", ""},
		{"linux", -1, "/run/x.sock", ""},
		{"linux", -1, "", "one of --fd or --unix-stream is required"},
		{"darwin", 3, "/x.sock", "mutually exclusive"},
		{"windows", -1, `C:\vm\net.sock`, ""},
		{"windows", 3, "", "--fd is not supported on Windows"},
		{"windows", -1, "", "--unix-stream is required"},
		{"linux", -1, "/" + strings.Repeat("a", 106), ""},
		{"linux", -1, "/" + strings.Repeat("a", 107), "over the 107"},
		{"darwin", -1, "/" + strings.Repeat("a", 103), "over the 103"},
	} {
		got := checkTransport(c.goos, c.fd, c.stream)
		if (c.want == "") != (got == "") || !strings.Contains(got, c.want) {
			t.Errorf("checkTransport(%s, %d, %q) = %q, want %q", c.goos, c.fd, c.stream, got, c.want)
		}
	}
}

func TestRemoveStaleSocket(t *testing.T) {
	dir := t.TempDir()
	if err := removeStaleSocket(filepath.Join(dir, "missing")); err != nil {
		t.Fatalf("missing: %v", err)
	}
	file := filepath.Join(dir, "file")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := removeStaleSocket(file); !errors.Is(err, errNotSocket) {
		t.Fatalf("regular file: %v", err)
	}
	if err := removeStaleSocket(dir); !errors.Is(err, errNotSocket) {
		t.Fatalf("folder: %v", err)
	}
	if _, err := os.Stat(file); err != nil {
		t.Fatalf("the regular file is gone: %v", err)
	}
}

// guestOn builds a guest stack on p's VM end after DHCP.
func guestOn(t *testing.T, p *proc) *guesttest.Guest {
	t.Helper()
	ip := dhcp(t, p)
	mac, _ := net.ParseMAC("5a:94:ef:e4:0c:ee")
	g, err := guesttest.New(p.vmEnd, mac, netip.PrefixFrom(ip, 24), netip.MustParseAddr(vnet.GatewayIP), vnet.DefaultMTU)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(g.Close)
	return g
}

func TestUnixStreamDNS(t *testing.T) {
	p := startStream(t, true, "--mac", "5a:94:ef:e4:0c:ee")
	g := guestOn(t, p)
	// localhost resolves on every host; the gateway answers it, refused:
	// the guest may never be pointed at the host's loopback.
	m := new(dns.Msg)
	m.SetQuestion("localhost.", dns.TypeA)
	r, err := g.Exchange(m, netip.MustParseAddrPort(vnet.GatewayIP+":53"), 5*time.Second)
	if err != nil || r.Rcode != dns.RcodeRefused || len(r.Answer) != 0 {
		t.Fatalf("lookup localhost through the gateway: %v %v, want REFUSED", r, err)
	}
	// Windows has no /etc/resolv.conf: the gateway takes the host's DNS
	// servers from its network adapters, and must not go looking for it.
	if runtime.GOOS == "windows" && strings.Contains(p.log(), "resolv.conf") {
		t.Fatalf("the log mentions resolv.conf:\n%s", p.log())
	}
}

// TestUnixStreamForwardsToTheHostsDNS asks the real pill-vm-net for record
// types Go's resolver cannot look up (SOA, PTR), which the gateway forwards
// to the host's own DNS servers. It needs the internet, so it only runs with
// PILL_VM_NET_LIVE_DNS=1 (the Windows dogfood machine's live check).
func TestUnixStreamForwardsToTheHostsDNS(t *testing.T) {
	if os.Getenv("PILL_VM_NET_LIVE_DNS") != "1" {
		t.Skip("set PILL_VM_NET_LIVE_DNS=1 to ask the host's DNS servers")
	}
	p := startStream(t, true, "--mac", "5a:94:ef:e4:0c:ee")
	g := guestOn(t, p)
	gw := netip.MustParseAddrPort(vnet.GatewayIP + ":53")
	for _, q := range []struct {
		name  string
		qtype uint16
	}{
		{"example.com.", dns.TypeSOA},
		{"8.8.8.8.in-addr.arpa.", dns.TypePTR},
		{"google.com.", dns.TypeTXT},
	} {
		m := new(dns.Msg)
		m.SetQuestion(q.name, q.qtype)
		r, err := g.Exchange(m, gw, 10*time.Second)
		if err != nil {
			t.Fatalf("%s %s: %v", q.name, dns.TypeToString[q.qtype], err)
		}
		found := false
		for _, rr := range r.Answer {
			found = found || rr.Header().Rrtype == q.qtype
		}
		if r.Rcode != dns.RcodeSuccess || !found {
			t.Fatalf("%s %s: rcode %s, answer %v\n%s", q.name, dns.TypeToString[q.qtype], dns.RcodeToString[r.Rcode], r.Answer, p.log())
		}
		t.Logf("%s %s: %v", q.name, dns.TypeToString[q.qtype], r.Answer[0])
	}
	t.Logf("log:\n%s", p.log())
}

func runBinary(t *testing.T, extra []*os.File, args ...string) (code int, stdout, stderr string) {
	t.Helper()
	cmd := exec.Command(testBinary, args...)
	cmd.ExtraFiles = extra
	var o, e bytes.Buffer
	cmd.Stdout, cmd.Stderr = &o, &e
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	go func() {
		<-ctx.Done()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
	}()
	err := cmd.Run()
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return ee.ExitCode(), o.String(), e.String()
	}
	if err != nil {
		t.Fatal(err)
	}
	return 0, o.String(), e.String()
}

func TestEgressSocketPath(t *testing.T) {
	cases := []struct{ flag, log, want string }{
		// Beside the log, with the OS's separators (backslashes on Windows).
		{"", "/data/vm/instances/vm-1/net.log", filepath.FromSlash("/data/vm/instances/vm-1/egress/proxy.sock")},
		{"/x/p.sock", "/data/vm/instances/vm-1/net.log", "/x/p.sock"},
		{"none", "/data/vm/instances/vm-1/net.log", ""},
		{"", "", ""},
	}
	for _, c := range cases {
		if got := egressSocketPath(c.flag, c.log); got != c.want {
			t.Errorf("egressSocketPath(%q, %q) = %q, want %q", c.flag, c.log, got, c.want)
		}
	}
}

// fakeListener is a net.Listener whose Accept fails with err at once, or
// (err nil) blocks until Close.
type fakeListener struct {
	err    error
	closed chan struct{}
}

func newFakeListener(err error) *fakeListener {
	return &fakeListener{err: err, closed: make(chan struct{})}
}

func (l *fakeListener) Accept() (net.Conn, error) {
	if l.err != nil {
		return nil, l.err
	}
	<-l.closed
	return nil, net.ErrClosed
}

func (l *fakeListener) Close() error {
	select {
	case <-l.closed:
	default:
		close(l.closed)
	}
	return nil
}

func (l *fakeListener) Addr() net.Addr { return &net.UnixAddr{Name: "fake", Net: "unix"} }

func (l *fakeListener) isClosed() bool {
	select {
	case <-l.closed:
		return true
	default:
		return false
	}
}

func TestAcceptOneFailedAcceptIsAnError(t *testing.T) {
	boom := errors.New("boom")
	ln := newFakeListener(boom)
	conn, why, err := acceptOne(ln, make(chan string))
	if conn != nil || why != "" || !errors.Is(err, boom) || !strings.Contains(err.Error(), "accepting the VM's stream") {
		t.Fatalf("acceptOne = %v, %q, %v; want nil, \"\", an accept error wrapping %v", conn, why, err, boom)
	}
	if !ln.isClosed() {
		t.Fatal("the listener was left open")
	}
}

func TestAcceptOneEndsWithoutErrorOnDone(t *testing.T) {
	ln := newFakeListener(nil)
	done := make(chan string, 1)
	done <- "got interrupt"
	conn, why, err := acceptOne(ln, done)
	if conn != nil || why != "got interrupt" || err != nil {
		t.Fatalf("acceptOne = %v, %q, %v; want nil, %q, nil", conn, why, err, "got interrupt")
	}
	if !ln.isClosed() {
		t.Fatal("the listener was left open")
	}
}

func TestAcceptOneReturnsTheVMM(t *testing.T) {
	ln, err := net.Listen("unix", socketPath(t))
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	dialed := make(chan net.Conn, 1)
	go func() {
		c, err := net.Dial("unix", ln.Addr().String())
		if err != nil {
			t.Errorf("dial: %v", err)
		}
		dialed <- c
	}()
	// A failed dial must not hang a run without -test.timeout (a standalone
	// net.test): done ends the wait after 10s.
	done := make(chan string, 1)
	guard := time.AfterFunc(10*time.Second, func() {
		select {
		case done <- "timeout":
		default:
		}
	})
	defer guard.Stop()
	conn, why, err := acceptOne(ln, done)
	if c := <-dialed; c != nil {
		defer c.Close()
	}
	if conn == nil || why != "" || err != nil {
		t.Fatalf("acceptOne = %v, %q, %v; want a connection", conn, why, err)
	}
	conn.Close()
	// Closed after the one: nothing more is accepted.
	if _, err := ln.Accept(); !errors.Is(err, net.ErrClosed) {
		t.Fatalf("accept after acceptOne: %v, want net.ErrClosed", err)
	}
}
