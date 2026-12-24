package main

import (
	"errors"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

// setParentDeathSignal has nothing to set on macOS; watchParent polls
// getppid instead. It returns the parent's pid. A parent of 1 (launchd) means
// the real parent exited before we got here: pill never starts pill-vm-net
// from launchd, so exit.
func setParentDeathSignal() int {
	ppid := os.Getppid()
	if ppid == 1 {
		os.Exit(exitOK)
	}
	return ppid
}

// peerGone reports whether the VM's end of the socketpair is closed. When it
// closes, macOS disconnects the survivor, so getpeername fails with ENOTCONN.
func peerGone(rc syscall.RawConn) (bool, error) {
	var perr error
	if err := rc.Control(func(fd uintptr) {
		_, perr = unix.Getpeername(int(fd))
	}); err != nil {
		return false, err
	}
	if errors.Is(perr, unix.ENOTCONN) {
		return true, nil
	}
	return false, perr
}

// restrictFileSystem: Landlock is Linux only.
func restrictFileSystem(...string) (string, error) {
	return "file system not restricted: no Landlock on macOS", nil
}
