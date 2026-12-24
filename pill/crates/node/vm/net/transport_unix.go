//go:build linux || darwin

package main

import (
	"errors"
	"fmt"
	"net"
	"os"
	"os/signal"
	"syscall"
	"time"

	log "github.com/sirupsen/logrus"
	"golang.org/x/sys/unix"

	"pill.dev/pill/vm/net/internal/vnet"
)

// The --fd transport, and the process's lifecycle, on Linux and macOS.

// ignoreSigpipe keeps a closed stderr from killing the process through
// SIGPIPE.
func ignoreSigpipe() { signal.Ignore(syscall.SIGPIPE) }

// watchSignals ends the process on SIGTERM, SIGINT or SIGHUP.
func watchSignals(done chan<- string) {
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	go func() { done <- fmt.Sprintf("got %v", <-sigs) }()
}

// openFD takes over the inherited --fd socket and watches for the VM closing
// its end of it (a datagram socket gets no EOF).
func openFD(fd int, done chan<- string) (net.Conn, error) {
	conn, err := vmConn(fd)
	if err != nil {
		return nil, err
	}
	go watchPeer(conn, done)
	return conn, nil
}

// vmAddr names the VM's end of the socketpair, which has no address.
var vmAddr = &net.UnixAddr{Name: "vm", Net: "unixgram"}

// frameConn is the VM's end of the socketpair as the switch wants it: one
// frame per Read/Write, and addresses to print.
type frameConn struct{ *net.UnixConn }

func (c frameConn) LocalAddr() net.Addr  { return vmAddr }
func (c frameConn) RemoteAddr() net.Addr { return vmAddr }

// Read skips empty datagrams, which are no Ethernet frame (and which a
// datagram socket returns as a zero-length read rather than EOF).
func (c frameConn) Read(b []byte) (int, error) {
	for {
		n, err := c.UnixConn.Read(b)
		if n == 0 && err == nil {
			continue
		}
		return n, err
	}
}

// vmConn takes over the inherited fd. It must be a unix SOCK_DGRAM socket
// connected to the VM's end (a socketpair end).
func vmConn(fd int) (frameConn, error) {
	soType, err := unix.GetsockoptInt(fd, unix.SOL_SOCKET, unix.SO_TYPE)
	if err != nil {
		return frameConn{}, fmt.Errorf("not a socket: %w", err)
	}
	if soType != unix.SOCK_DGRAM {
		return frameConn{}, fmt.Errorf("socket type %d is not SOCK_DGRAM", soType)
	}
	if sa, err := unix.Getsockname(fd); err != nil {
		return frameConn{}, fmt.Errorf("getsockname: %w", err)
	} else if _, ok := sa.(*unix.SockaddrUnix); !ok {
		return frameConn{}, fmt.Errorf("not a unix socket (%T)", sa)
	}
	unix.CloseOnExec(fd)
	f := os.NewFile(uintptr(fd), "vm-net")
	c, err := net.FileConn(f) // dups the fd
	f.Close()
	if err != nil {
		return frameConn{}, err
	}
	uc, ok := c.(*net.UnixConn)
	if !ok {
		c.Close()
		return frameConn{}, fmt.Errorf("unexpected connection type %T", c)
	}
	// Room for bursts. On macOS the send buffer also caps the datagram size
	// (net.local.dgram.maxdgram is 2 KiB by default), so it must exceed the
	// largest frame. Best effort: the kernel may clamp both.
	_ = uc.SetWriteBuffer(1 << 20)
	_ = uc.SetReadBuffer(4 << 20)
	return frameConn{uc}, nil
}

// keepaliveFrame is sent to the VM when the peer probe is unavailable, so a
// closed VM end shows up as a failed write. It is addressed to the gateway's
// own MAC with the IEEE local experimental EtherType, so a guest drops it as
// not for itself.
var keepaliveFrame = func() []byte {
	gw, _ := net.ParseMAC(vnet.GatewayMAC)
	f := make([]byte, 60)
	copy(f[0:6], gw)
	copy(f[6:12], gw)
	f[12], f[13] = 0x88, 0xb5
	return f
}()

// watchPeer checks every second whether the VM closed its end. A datagram
// socket gets no EOF: on both Linux and macOS a read on the surviving end
// blocks forever, and only a write fails. So this asks the kernel (see
// peerGone), and if that cannot be done, writes a keepalive frame instead.
func watchPeer(conn frameConn, done chan<- string) {
	rc, err := conn.SyscallConn()
	if err != nil {
		log.Warnf("peer probe unavailable: %v", err)
		return
	}
	probe := true
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for range t.C {
		if probe {
			gone, err := peerGone(rc)
			if err == nil {
				if gone {
					done <- "the VM closed its end of the socket"
					return
				}
				continue
			}
			log.Warnf("cannot probe the VM end of the socket (%v); sending keepalive frames instead", err)
			probe = false
		}
		if _, err := conn.Write(keepaliveFrame); err != nil && !errors.Is(err, unix.ENOBUFS) && !errors.Is(err, unix.EAGAIN) {
			done <- fmt.Sprintf("cannot write to the VM: %v", err)
			return
		}
	}
}

// watchParent exits when the parent changes (it died and we were
// reparented). On Linux PR_SET_PDEATHSIG does this already.
func watchParent(ppid int, done chan<- string) {
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for range t.C {
		if os.Getppid() != ppid {
			done <- fmt.Sprintf("the parent (pid %d) exited", ppid)
			return
		}
	}
}
