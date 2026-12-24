package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

// setParentDeathSignal asks the kernel to SIGKILL us when the parent exits,
// and exits now if it already has (between our start and the prctl). It
// returns the parent's pid.
//
// Note the kernel sends the signal when the parent *thread* that forked us
// exits, not the parent process; the parent must spawn pill-vm-net from a
// thread that lives as long as the VM.
func setParentDeathSignal() int {
	ppid := os.Getppid()
	if err := unix.Prctl(unix.PR_SET_PDEATHSIG, uintptr(unix.SIGKILL), 0, 0, 0); err != nil {
		fmt.Fprintf(os.Stderr, "pill-vm-net: PR_SET_PDEATHSIG: %v\n", err)
	}
	if os.Getppid() != ppid {
		os.Exit(exitOK)
	}
	return ppid
}

// sock_diag (linux/sock_diag.h, linux/unix_diag.h).
const (
	udiagShowPeer = 0x4
	unixDiagPeer  = 2
	diagNoCookie  = ^uint32(0)
)

// peerGone reports whether the VM's end of the socketpair is closed.
//
// Linux does not tell the surviving end of a datagram socketpair that its
// peer closed (reads block, only a write fails with ECONNREFUSED). The
// socket diagnostics interface does: it reports the peer's inode, which
// becomes 0 once the peer is released. This needs no privilege, but needs
// unix_diag (CONFIG_UNIX_DIAG); an error here makes watchPeer fall back to
// keepalive frames.
func peerGone(rc syscall.RawConn) (bool, error) {
	var st unix.Stat_t
	var serr error
	if err := rc.Control(func(fd uintptr) { serr = unix.Fstat(int(fd), &st) }); err != nil {
		return false, err
	}
	if serr != nil {
		return false, serr
	}

	s, err := unix.Socket(unix.AF_NETLINK, unix.SOCK_DGRAM|unix.SOCK_CLOEXEC, unix.NETLINK_SOCK_DIAG)
	if err != nil {
		return false, fmt.Errorf("sock_diag socket: %w", err)
	}
	defer unix.Close(s)
	tv := unix.Timeval{Sec: 2}
	_ = unix.SetsockoptTimeval(s, unix.SOL_SOCKET, unix.SO_RCVTIMEO, &tv)

	ne := binary.NativeEndian
	req := make([]byte, unix.NLMSG_HDRLEN+24)
	ne.PutUint32(req[0:], uint32(len(req)))
	ne.PutUint16(req[4:], unix.SOCK_DIAG_BY_FAMILY)
	ne.PutUint16(req[6:], unix.NLM_F_REQUEST)
	ne.PutUint32(req[8:], 1) // seq
	r := req[unix.NLMSG_HDRLEN:]
	r[0] = unix.AF_UNIX                 // sdiag_family
	r[1] = 0                            // sdiag_protocol
	ne.PutUint32(r[4:], ^uint32(0))     // udiag_states: all
	ne.PutUint32(r[8:], uint32(st.Ino)) // udiag_ino
	ne.PutUint32(r[12:], udiagShowPeer) // udiag_show
	ne.PutUint32(r[16:], diagNoCookie)  // udiag_cookie
	ne.PutUint32(r[20:], diagNoCookie)
	if err := unix.Sendto(s, req, 0, &unix.SockaddrNetlink{Family: unix.AF_NETLINK}); err != nil {
		return false, fmt.Errorf("sock_diag send: %w", err)
	}
	buf := make([]byte, 4096)
	n, _, err := unix.Recvfrom(s, buf, 0)
	if err != nil {
		return false, fmt.Errorf("sock_diag receive: %w", err)
	}
	msgs, err := syscall.ParseNetlinkMessage(buf[:n])
	if err != nil {
		return false, fmt.Errorf("sock_diag parse: %w", err)
	}
	for _, m := range msgs {
		switch m.Header.Type {
		case unix.NLMSG_ERROR:
			if len(m.Data) >= 4 {
				if errno := int32(ne.Uint32(m.Data)); errno != 0 {
					return false, fmt.Errorf("sock_diag: %w", unix.Errno(-errno))
				}
			}
			return false, errors.New("sock_diag: empty answer")
		case unix.SOCK_DIAG_BY_FAMILY:
			// struct unix_diag_msg is 16 bytes, then attributes.
			if len(m.Data) < 16 || ne.Uint32(m.Data[4:]) != uint32(st.Ino) {
				return false, errors.New("sock_diag: unexpected answer")
			}
			attrs := m.Data[16:]
			for len(attrs) >= 4 {
				alen := int(ne.Uint16(attrs[0:]))
				atype := ne.Uint16(attrs[2:])
				if alen < 4 || alen > len(attrs) {
					break
				}
				if atype == unixDiagPeer && alen >= 8 {
					return ne.Uint32(attrs[4:]) == 0, nil
				}
				step := (alen + 3) &^ 3
				if step > len(attrs) {
					break
				}
				attrs = attrs[step:]
			}
			// No peer at all.
			return true, nil
		}
	}
	return false, errors.New("sock_diag: no answer for the socket")
}
