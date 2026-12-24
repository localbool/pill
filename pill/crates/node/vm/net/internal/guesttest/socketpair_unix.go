//go:build linux || darwin

package guesttest

import (
	"net"
	"os"
	"syscall"
)

// Socketpair returns a SOCK_DGRAM unix socketpair: the network's end as a
// file (to hand to pill-vm-net or wrap with net.FileConn) and the VM's end as
// a connection.
func Socketpair() (netEnd *os.File, vmEnd *net.UnixConn, err error) {
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_DGRAM, 0)
	if err != nil {
		return nil, nil, err
	}
	syscall.CloseOnExec(fds[0])
	syscall.CloseOnExec(fds[1])
	netEnd = os.NewFile(uintptr(fds[0]), "net-end")
	vmFile := os.NewFile(uintptr(fds[1]), "vm-end")
	defer vmFile.Close()
	c, err := net.FileConn(vmFile)
	if err != nil {
		netEnd.Close()
		return nil, nil, err
	}
	uc := c.(*net.UnixConn)
	_ = uc.SetWriteBuffer(1 << 20)
	_ = uc.SetReadBuffer(4 << 20)
	return netEnd, uc, nil
}
