//go:build linux || darwin || windows

// pill-vm-net is the user-mode network of one pill microVM.
//
//	pill-vm-net (--fd <n> | --unix-stream <path>) [--mac <aa:bb:cc:dd:ee:ff>]
//	            [--lan=true|false] [--tailnet=true|false] [--log <path>]
//	            [--mtu 1500] [--egress-socket <path>|none]
//
// The VM's virtio-net device is backed by one of two links:
//
//   - --fd (Linux and macOS): a SOCK_DGRAM unix socketpair, one datagram one
//     raw Ethernet frame (no virtio-net header, no length prefix, no
//     handshake). The VM helper (libkrun's krun_add_net_unixgram, or
//     Virtualization.framework's VZFileHandleNetworkDeviceAttachment) holds
//     one end; pill-vm-net inherits the other as --fd.
//   - --unix-stream (Linux, macOS and Windows): pill-vm-net listens on an
//     AF_UNIX stream socket at the path and serves the one VMM that connects
//     (libkrun's krun_net_device_new_unixstream_path), each raw Ethernet frame
//     after its length as 4 big-endian bytes (gvisor-tap-vsock's "qemu"
//     framing). It then closes the listener and removes the path, so no
//     second client can attach. A stale socket at the path is replaced; any
//     other file there is refused, never removed.
//
// The guest sees 192.168.127.0/24: the gateway and DNS server at
// 192.168.127.1 and itself at 192.168.127.2 by DHCP (a static lease for
// --mac). Its TCP and UDP connections, and pings, leave through ordinary host
// sockets after the egress policy (internal/policy) allows the destination.
// There is no host-loopback alias, no port forwarding and no API socket.
//
// The one exception is the gateway's egress port (192.168.127.1:7422): its
// connections are relayed to the host's unix socket --egress-socket, where
// the node's credential-injecting proxy listens while a harness runs in the
// VM. Without the flag it is egress/proxy.sock beside --log (in the VM's
// folder, as the helpers start pill-vm-net); "none" turns the port off.
// A folder of its own, so that Landlock lets pill-vm-net reach that socket
// and no other (the VM's exec socket sits in the VM's folder).
//
// pill-vm-net exits 0 when the VM's end of the socket goes away (a failed
// read or write, the stream's EOF, or the peer probe finding it closed), its
// parent exits, or a signal ends it (also while it still waits for the VMM to
// connect).
// It never writes to stdout; errors go to stderr and --log, denials to --log
// (stderr without --log).
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"time"

	log "github.com/sirupsen/logrus"
	gvlog "gvisor.dev/gvisor/pkg/log"

	"pill.dev/pill/vm/net/internal/policy"
	"pill.dev/pill/vm/net/internal/vnet"
)

const (
	exitOK    = 0
	exitError = 1
	exitUsage = 2
)

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	// First, so that a parent dying from here on takes us with it.
	ppid := setParentDeathSignal()

	// Timestamps in UTC; this also keeps the time package from reading
	// /etc/localtime after the file system is restricted.
	time.Local = time.UTC
	// A closed stderr must not kill the process through SIGPIPE.
	ignoreSigpipe()

	flags := flag.NewFlagSet("pill-vm-net", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	fd := flags.Int("fd", -1, "inherited SOCK_DGRAM unix socket `fd` of the VM's network device (Linux and macOS)")
	unixStream := flags.String("unix-stream", "", "listen at this unix socket `path` for the VMM's stream (4-byte big-endian length per frame) and serve the one that connects")
	mac := flags.String("mac", "", "guest `MAC` address that gets a static DHCP lease for "+vnet.GuestIP)
	lan := flags.Bool("lan", true, "allow the LAN (private ranges and the host's own addresses)")
	tailnet := flags.Bool("tailnet", false, "allow the tailnet (100.64.0.0/10, fd7a:115c:a1e0::/48)")
	logPath := flags.String("log", "", "append the log, including denied connections, to `path`")
	mtu := flags.Int("mtu", vnet.DefaultMTU, "MTU announced by DHCP and used by the gateway")
	egress := flags.String("egress-socket", "", "the host's unix socket `path` the gateway's egress port relays to; \"none\" for no egress port (default: egress/proxy.sock beside --log)")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return exitOK
		}
		return exitUsage
	}
	if flags.NArg() > 0 {
		fmt.Fprintf(os.Stderr, "pill-vm-net: unexpected argument %q\n", flags.Arg(0))
		return exitUsage
	}
	if msg := checkTransport(runtime.GOOS, *fd, *unixStream); msg != "" {
		fmt.Fprintf(os.Stderr, "pill-vm-net: %s\n", msg)
		return exitUsage
	}
	if *mac != "" {
		hw, err := net.ParseMAC(*mac)
		if err != nil || len(hw) != 6 || hw[0]&1 != 0 {
			fmt.Fprintf(os.Stderr, "pill-vm-net: --mac %q is not a unicast Ethernet address\n", *mac)
			return exitUsage
		}
		*mac = hw.String()
	}

	denyOut, err := setupLogging(*logPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "pill-vm-net: %v\n", err)
		return exitError
	}

	// Signals and the parent's exit end the process from here on, also while
	// it waits for the VMM to connect.
	done := make(chan string, 4)
	go watchParent(ppid, done)
	watchSignals(done)

	var conn net.Conn
	var ln net.Listener
	if *unixStream != "" {
		if ln, err = listenStream(*unixStream); err != nil {
			log.Errorf("--unix-stream %s: %v", *unixStream, err)
			if errors.Is(err, errNotSocket) {
				return exitUsage
			}
			return exitError
		}
		defer removeStaleSocket(*unixStream)
		defer ln.Close()
	} else if conn, err = openFD(*fd, done); err != nil {
		log.Errorf("--fd %d: %v", *fd, err)
		return exitUsage
	}

	egressSocket := egressSocketPath(*egress, *logPath)

	hostAddrs := &policy.HostAddrCache{TTL: 2 * time.Second}
	pol := &policy.Policy{LAN: *lan, Tailnet: *tailnet, HostAddrs: hostAddrs.Addrs}
	network, err := vnet.New(vnet.Config{
		MTU:      *mtu,
		GuestMAC: *mac,
		Policy:   pol,
		Denials:  vnet.NewDenyLog(denyOut, 20, 2),

		EgressSocket: egressSocket,
	})
	if err != nil {
		log.Errorf("cannot build the network: %v", err)
		return exitError
	}
	log.Infof("pill-vm-net started: fd=%d unix-stream=%q mac=%q lan=%v tailnet=%v mtu=%d egress=%q", *fd, *unixStream, *mac, *lan, *tailnet, *mtu, egressSocket)

	serve := network.Serve
	if ln != nil {
		// The one VMM, before the file system is restricted: closing the
		// listener removes its path, which Landlock would forbid after. The
		// guest can send nothing before it is accepted.
		c, why, err := acceptOne(ln, done)
		if err != nil {
			log.Errorf("--unix-stream %s: %v", *unixStream, err)
			return exitError
		}
		if c == nil {
			log.Infof("exiting: %s", why)
			return exitOK
		}
		conn = c
		defer conn.Close()
		log.Infof("the VM connected to %s", *unixStream)
		serve = network.ServeStream
	}

	var unixDirs []string
	if egressSocket != "" && runtime.GOOS == "linux" {
		// The folder must be there before the file system is sealed: a rule
		// for a folder that does not exist yet is no rule, and the relay
		// could then never reach a proxy that starts later. Landlock is
		// Linux's; on macOS the helper's Seatbelt profile decides, and the
		// node makes the folder before each boot anyway.
		dir, err := ensureEgressDir(egressSocket)
		if err != nil {
			log.Warnf("egress: %v", err)
		} else {
			unixDirs = append(unixDirs, dir)
		}
	}
	if msg, err := restrictFileSystem(unixDirs...); err != nil {
		// Not every restriction took: what was applied before the error
		// (on Windows, an earlier mitigation policy) stays in force.
		log.Warnf("process not fully restricted (what was already applied stays): %v", err)
	} else {
		log.Info(msg)
	}

	go func() {
		err := serve(context.Background(), conn)
		done <- fmt.Sprintf("the VM connection closed: %v", err)
	}()

	log.Infof("exiting: %s", <-done)
	return exitOK
}

// maxSocketPath is the longest unix socket path the OS takes: sun_path
// holds 108 bytes with its NUL on Linux and in Winsock, 104 on macOS.
func maxSocketPath(goos string) int {
	if goos == "darwin" {
		return 103
	}
	return 107
}

// checkTransport says what is wrong with the VM link's flags on goos, or "".
func checkTransport(goos string, fd int, unixStream string) string {
	switch {
	case goos == "windows" && fd >= 0:
		return "--fd is not supported on Windows; use --unix-stream"
	case goos == "windows" && unixStream == "":
		return "--unix-stream is required"
	case fd >= 0 && unixStream != "":
		return "--fd and --unix-stream are mutually exclusive"
	case fd < 0 && unixStream == "":
		return "one of --fd or --unix-stream is required"
	case len(unixStream) > maxSocketPath(goos):
		return fmt.Sprintf("--unix-stream path is %d bytes, over the %d a unix socket path may have here", len(unixStream), maxSocketPath(goos))
	}
	return ""
}

// errNotSocket: something other than a socket is at the --unix-stream path.
var errNotSocket = errors.New("not a socket")

// removeStaleSocket removes path if it is a socket (left by an earlier run,
// or this one's), and nothing else: a regular file, a folder or a link there
// is refused with errNotSocket. os.Lstat says ModeSocket for an AF_UNIX
// socket on Windows too (its IO_REPARSE_TAG_AF_UNIX reparse point).
func removeStaleSocket(path string) error {
	info, err := os.Lstat(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return nil
	case err != nil:
		return err
	case info.Mode().Type() != fs.ModeSocket:
		return fmt.Errorf("%w: %s is %s, not replaced", errNotSocket, path, describeMode(info.Mode()))
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func describeMode(m fs.FileMode) string {
	switch {
	case m.IsDir():
		return "a folder"
	case m&fs.ModeSymlink != 0:
		return "a link"
	case m.IsRegular():
		return "a regular file"
	default:
		return fmt.Sprintf("a %v file", m.Type())
	}
}

// listenStream listens at path for the VMM's stream, owner only where the
// mode means something, after removing a stale socket there.
func listenStream(path string) (net.Listener, error) {
	if err := removeStaleSocket(path); err != nil {
		return nil, err
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(path, 0o600); err != nil {
			ln.Close()
			return nil, err
		}
	}
	return ln, nil
}

// acceptOne waits for the one VMM to connect, then closes ln (which removes
// its path) so that no second client can. A message on done first (a signal,
// the parent's exit) closes ln, which ends the wait: the connection and the
// error are nil and why says what came. A failed Accept is an error: the VMM
// can then never connect.
func acceptOne(ln net.Listener, done <-chan string) (conn net.Conn, why string, err error) {
	type accepted struct {
		conn net.Conn
		err  error
	}
	got := make(chan accepted, 1)
	go func() {
		c, err := ln.Accept()
		got <- accepted{c, err}
	}()
	select {
	case a := <-got:
		ln.Close()
		if a.err != nil {
			return nil, "", fmt.Errorf("accepting the VM's stream: %w", a.err)
		}
		return a.conn, "", nil
	case why = <-done:
		ln.Close()
		if a := <-got; a.conn != nil {
			a.conn.Close()
		}
		return nil, why, nil
	}
}

// egressSocketPath is the socket the gateway's egress port relays to: the
// flag's, none for "none", else egress/proxy.sock beside the log (none without a
// log).
func egressSocketPath(flagValue, logPath string) string {
	switch {
	case flagValue == "none":
		return ""
	case flagValue != "":
		return flagValue
	case logPath != "":
		return filepath.Join(filepath.Dir(logPath), "egress", "proxy.sock")
	default:
		return ""
	}
}

// ensureEgressDir makes the egress socket's folder, owner only, and says
// which it is.
func ensureEgressDir(socket string) (string, error) {
	dir := filepath.Dir(socket)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", fmt.Errorf("the egress folder %s: %w", dir, err)
	}
	return dir, nil
}

// setupLogging sends the log to --log (errors also to stderr) or to stderr,
// and returns where denials go.
func setupLogging(path string) (io.Writer, error) {
	log.SetFormatter(&log.TextFormatter{DisableColors: true, FullTimestamp: true, TimestampFormat: time.RFC3339})
	log.SetLevel(log.InfoLevel)
	if path == "" {
		log.SetOutput(os.Stderr)
		return os.Stderr, nil
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return nil, fmt.Errorf("--log: %w", err)
	}
	log.SetOutput(f)
	log.AddHook(stderrHook{})
	// gVisor's own (rate-limited) messages, such as dropped martian packets,
	// go to the log file too instead of stderr.
	gvlog.SetTarget(gvlog.GoogleEmitter{Writer: &gvlog.Writer{Next: f}})
	return f, nil
}

// stderrHook copies warnings and errors to stderr when the log goes to a file.
type stderrHook struct{}

func (stderrHook) Levels() []log.Level {
	return []log.Level{log.PanicLevel, log.FatalLevel, log.ErrorLevel, log.WarnLevel}
}

func (stderrHook) Fire(e *log.Entry) error {
	line, err := e.String()
	if err != nil {
		return err
	}
	_, _ = io.WriteString(os.Stderr, line)
	return nil
}
