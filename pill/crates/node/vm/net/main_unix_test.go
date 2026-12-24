//go:build linux || darwin

package main

import (
	"bytes"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"pill.dev/pill/vm/net/internal/guesttest"
	"pill.dev/pill/vm/net/internal/vnet"
)

// The --fd socketpair and the signals, on Linux and macOS.

// start runs pill-vm-net with the network end of a fresh socketpair as fd 3.
func start(t *testing.T, args ...string) *proc {
	t.Helper()
	netEnd, vmEnd, err := guesttest.Socketpair()
	if err != nil {
		t.Fatal(err)
	}
	p := launch(t, []*os.File{netEnd}, append([]string{"--fd", "3"}, args...)...)
	p.vmEnd = vmEnd
	netEnd.Close()
	return p
}

func TestExitsWhenVMEndCloses(t *testing.T) {
	p := start(t, "--mac", "5a:94:ef:e4:0c:ee")
	if ip := dhcp(t, p); ip.String() != vnet.GuestIP {
		t.Fatalf("leased %s, want %s", ip, vnet.GuestIP)
	}
	time.Sleep(1500 * time.Millisecond) // a probe or two while the VM end is open
	select {
	case err := <-p.done:
		t.Fatalf("exited (%v) while the VM end was open:\n%s", err, p.log())
	default:
	}
	closed := time.Now()
	p.vmEnd.Close()
	if code := p.wait(t, 6*time.Second); code != 0 {
		t.Fatalf("exit code %d, want 0", code)
	}
	t.Logf("exited %v after the VM end closed", time.Since(closed).Round(time.Millisecond))
	if p.stdout.Len() != 0 {
		t.Fatalf("wrote to stdout: %q", p.stdout)
	}
	log := p.log()
	if !strings.Contains(log, "exiting:") {
		t.Fatalf("no exit reason in the log:\n%s", log)
	}
	if strings.Contains(log, "keepalive") {
		t.Logf("peer probe unavailable here, the keepalive fallback ended it")
	} else if !strings.Contains(log, "the VM closed its end of the socket") {
		t.Fatalf("unexpected exit reason:\n%s", log)
	}
}

func TestExitsWhenParentExits(t *testing.T) {
	netEnd, vmEnd, err := guesttest.Socketpair()
	if err != nil {
		t.Fatal(err)
	}
	defer vmEnd.Close()
	// sh starts pill-vm-net in the background, prints its pid, and exits a
	// second later (once pill-vm-net is surely past its start-up).
	var out bytes.Buffer
	sh := exec.Command("/bin/sh", "-c", `"$0" --fd 3 >/dev/null 2>&1 & echo $!; sleep 1`, testBinary)
	sh.ExtraFiles = []*os.File{netEnd}
	sh.Stdout = &out
	if err := sh.Run(); err != nil {
		t.Fatal(err)
	}
	netEnd.Close()
	pid, err := strconv.Atoi(strings.TrimSpace(out.String()))
	if err != nil {
		t.Fatalf("pid %q: %v", out.String(), err)
	}
	defer syscall.Kill(pid, syscall.SIGKILL)
	deadline := time.Now().Add(5 * time.Second)
	for alive(pid) {
		if time.Now().After(deadline) {
			t.Fatalf("pill-vm-net (pid %d) outlived its parent", pid)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// alive reports whether pid runs (a zombie is not running).
func alive(pid int) bool {
	if err := syscall.Kill(pid, 0); err != nil {
		return false
	}
	if b, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid)); err == nil {
		if i := strings.LastIndexByte(string(b), ')'); i > 0 && i+2 < len(b) && b[i+2] == 'Z' {
			return false
		}
	}
	if out, err := exec.Command("ps", "-o", "stat=", "-p", strconv.Itoa(pid)).Output(); err == nil {
		s := strings.TrimSpace(string(out))
		return s != "" && !strings.HasPrefix(s, "Z")
	}
	return true
}

func TestUnixStreamExitsOnSignalWhileWaiting(t *testing.T) {
	for _, sig := range []syscall.Signal{syscall.SIGTERM, syscall.SIGINT} {
		t.Run(sig.String(), func(t *testing.T) {
			p := startStream(t, false)
			time.Sleep(200 * time.Millisecond) // waiting in Accept
			if err := p.cmd.Process.Signal(sig); err != nil {
				t.Fatal(err)
			}
			if code := p.wait(t, 5*time.Second); code != 0 {
				t.Fatalf("exit code %d, want 0", code)
			}
			if _, err := os.Lstat(p.socket); !os.IsNotExist(err) {
				t.Fatalf("%s left behind: %v", p.socket, err)
			}
			if log := p.log(); !strings.Contains(log, "exiting: got") {
				t.Fatalf("no exit reason in the log:\n%s", log)
			}
		})
	}
}

func TestUnixStreamSocketIsOwnerOnly(t *testing.T) {
	p := startStream(t, false)
	// Made owner only before the start is logged.
	waitFor(t, 10*time.Second, func() bool { return strings.Contains(p.log(), "pill-vm-net started") }, "start")
	info, err := os.Lstat(p.socket)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("%s: %v %v", p.socket, info, err)
	}
}

func TestBadArguments(t *testing.T) {
	file, err := os.CreateTemp(t.TempDir(), "notasocket")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
	if err != nil {
		t.Fatal(err)
	}
	stream := os.NewFile(uintptr(fds[0]), "stream")
	defer stream.Close()
	defer syscall.Close(fds[1])

	cases := []struct {
		name  string
		extra []*os.File
		args  []string
		want  string
	}{
		{"no link", nil, nil, "one of --fd or --unix-stream is required"},
		{"both links", nil, []string{"--fd", "3", "--unix-stream", "/tmp/x.sock"}, "mutually exclusive"},
		{"closed fd", nil, []string{"--fd", "9"}, "not a socket"},
		{"regular file", []*os.File{file}, []string{"--fd", "3"}, "not a socket"},
		{"stream socket", []*os.File{stream}, []string{"--fd", "3"}, "is not SOCK_DGRAM"},
		{"bad mac", nil, []string{"--fd", "3", "--mac", "zz"}, "--mac"},
		{"multicast mac", nil, []string{"--fd", "3", "--mac", "01:00:5e:00:00:01"}, "--mac"},
		{"bad bool", nil, []string{"--fd", "3", "--lan=maybe"}, "invalid boolean"},
		{"extra arg", nil, []string{"--fd", "3", "x"}, "unexpected argument"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			code, stdout, stderr := runBinary(t, tc.extra, tc.args...)
			if code != exitUsage {
				t.Errorf("exit %d, want %d; stderr: %s", code, exitUsage, stderr)
			}
			if stdout != "" {
				t.Errorf("wrote to stdout: %q", stdout)
			}
			if !strings.Contains(stderr, tc.want) {
				t.Errorf("stderr %q has no %q", stderr, tc.want)
			}
		})
	}
	t.Run("bad mtu", func(t *testing.T) {
		netEnd, vmEnd, err := guesttest.Socketpair()
		if err != nil {
			t.Fatal(err)
		}
		defer netEnd.Close()
		defer vmEnd.Close()
		code, stdout, stderr := runBinary(t, []*os.File{netEnd}, "--fd", "3", "--mtu", "100")
		if code != exitError || stdout != "" || !strings.Contains(stderr, "mtu") {
			t.Fatalf("exit %d, stdout %q, stderr %q", code, stdout, stderr)
		}
	})
}

// TestSmokeHTTPS fetches https://example.com from a guest stack through the
// pill-vm-net testBinary. It needs the internet: set PILL_VM_NET_SMOKE=1.
func TestSmokeHTTPS(t *testing.T) {
	if os.Getenv("PILL_VM_NET_SMOKE") == "" {
		t.Skip("set PILL_VM_NET_SMOKE=1 to fetch https://example.com through pill-vm-net")
	}
	for _, lan := range []string{"true", "false"} {
		t.Run("lan="+lan, func(t *testing.T) {
			p := start(t, "--mac", "5a:94:ef:e4:0c:ee", "--lan="+lan)
			ip := dhcp(t, p)
			mac, _ := net.ParseMAC("5a:94:ef:e4:0c:ee")
			g, err := guesttest.New(p.vmEnd, mac, netip.PrefixFrom(ip, 24), netip.MustParseAddr(vnet.GatewayIP), vnet.DefaultMTU)
			if err != nil {
				t.Fatal(err)
			}
			defer g.Close()
			resp, err := g.HTTPClient(30 * time.Second).Get("https://example.com/")
			if err != nil {
				t.Fatalf("GET https://example.com/: %v", err)
			}
			body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
			resp.Body.Close()
			t.Logf("GET https://example.com/ through pill-vm-net (lan=%s): %s, %d bytes", lan, resp.Status, len(body))
			if resp.StatusCode != 200 {
				t.Fatalf("status %d", resp.StatusCode)
			}
			if p.stdout.Len() != 0 {
				t.Fatalf("wrote to stdout: %q", p.stdout)
			}
		})
	}
}

func TestEnsureEgressDirMakesItOwnerOnly(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "vm-1", "egress", "proxy.sock")
	dir, err := ensureEgressDir(sock)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0o700 {
		t.Fatalf("%s: %v %v", dir, info, err)
	}
	if _, err := ensureEgressDir(sock); err != nil {
		t.Fatalf("again: %v", err)
	}
}
