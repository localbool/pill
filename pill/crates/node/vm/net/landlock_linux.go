package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/unix"
)

// resolverFiles are what Go's resolver and the DNS forwarder read after
// start-up. The log file is opened before the restriction and needs no rule.
var resolverFiles = []string{"/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf", "/etc/gai.conf"}

// restrictFileSystem drops file system access with Landlock, for this
// process and every thread it has or will have: all file system rights the
// kernel's Landlock ABI knows are handled, and only reading the resolver
// files is allowed. On ABI 6 and later, abstract unix sockets and signals are
// scoped too. The network is not restricted: the forwarders need it.
//
// Landlock rules are bound to inodes, and resolv.conf is replaced, not
// rewritten, when the host's network changes (systemd-resolved, NetworkManager
// and dhclient all rename a new file over it). A rule on the file alone would
// lose it at the first change, and Go's resolver would then fall back to
// 127.0.0.1:53. So reading files is also allowed beneath the directory that
// holds resolv.conf's final target (/run/systemd/resolve with
// systemd-resolved, /etc when resolv.conf is a plain file). Only READ_FILE:
// directories cannot be listed and nothing can be written, created or run.
//
// A kernel without Landlock (or with it disabled) is not an error: the
// message says so and the process runs unrestricted.
//
// unixDirs are folders beneath which connecting to a unix socket stays
// allowed where the kernel judges that (LANDLOCK_ACCESS_FS_RESOLVE_UNIX):
// the folder of the egress proxy's socket.
func restrictFileSystem(unixDirs ...string) (string, error) {
	abi, _, errno := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, 0, 0, unix.LANDLOCK_CREATE_RULESET_VERSION)
	if errno != 0 {
		return fmt.Sprintf("file system not restricted: Landlock unavailable (%v)", errno), nil
	}

	handled := uint64(unix.LANDLOCK_ACCESS_FS_EXECUTE |
		unix.LANDLOCK_ACCESS_FS_WRITE_FILE |
		unix.LANDLOCK_ACCESS_FS_READ_FILE |
		unix.LANDLOCK_ACCESS_FS_READ_DIR |
		unix.LANDLOCK_ACCESS_FS_REMOVE_DIR |
		unix.LANDLOCK_ACCESS_FS_REMOVE_FILE |
		unix.LANDLOCK_ACCESS_FS_MAKE_CHAR |
		unix.LANDLOCK_ACCESS_FS_MAKE_DIR |
		unix.LANDLOCK_ACCESS_FS_MAKE_REG |
		unix.LANDLOCK_ACCESS_FS_MAKE_SOCK |
		unix.LANDLOCK_ACCESS_FS_MAKE_FIFO |
		unix.LANDLOCK_ACCESS_FS_MAKE_BLOCK |
		unix.LANDLOCK_ACCESS_FS_MAKE_SYM)
	if abi >= 2 {
		handled |= unix.LANDLOCK_ACCESS_FS_REFER
	}
	if abi >= 3 {
		handled |= unix.LANDLOCK_ACCESS_FS_TRUNCATE
	}
	if abi >= 5 {
		handled |= unix.LANDLOCK_ACCESS_FS_IOCTL_DEV
	}
	attr := unix.LandlockRulesetAttr{Handled_access_fs: handled}
	attrSize := uintptr(8) // handled_access_fs only (ABI 1-3)
	if abi >= 4 {
		attrSize = 16 // + handled_access_net, left 0: the network is not restricted
	}
	if abi >= 6 {
		attr.Scoped = unix.LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET | unix.LANDLOCK_SCOPE_SIGNAL
		attrSize = 24
	}
	// Rights newer than the ABIs above (LANDLOCK_ACCESS_FS_RESOLVE_UNIX) are
	// tried first and dropped if this kernel does not know them.
	var rulesetFD uintptr
	var resolveUnix bool
	for _, extra := range []uint64{unix.LANDLOCK_ACCESS_FS_RESOLVE_UNIX, 0} {
		if abi < 6 && extra != 0 {
			continue
		}
		a := attr
		a.Handled_access_fs |= extra
		fd, _, errno := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, uintptr(unsafe.Pointer(&a)), attrSize, 0)
		if errno == unix.EINVAL && extra != 0 {
			continue
		}
		if errno != 0 {
			return "", fmt.Errorf("landlock_create_ruleset: %w", errno)
		}
		rulesetFD = fd
		resolveUnix = extra != 0
		break
	}
	defer unix.Close(int(rulesetFD))

	paths := readablePaths()
	for _, p := range paths {
		if err := addReadRule(int(rulesetFD), p); err != nil {
			return "", err
		}
	}

	if resolveUnix {
		for _, dir := range unixDirs {
			if err := addRule(int(rulesetFD), dir, unix.LANDLOCK_ACCESS_FS_RESOLVE_UNIX); err != nil {
				return "", err
			}
		}
	}

	if _, _, errno := syscall.AllThreadsSyscall(unix.SYS_PRCTL, unix.PR_SET_NO_NEW_PRIVS, 1, 0); errno != 0 {
		return "", fmt.Errorf("PR_SET_NO_NEW_PRIVS: %w", errno)
	}
	if _, _, errno := syscall.AllThreadsSyscall(unix.SYS_LANDLOCK_RESTRICT_SELF, rulesetFD, 0, 0); errno != 0 {
		return "", fmt.Errorf("landlock_restrict_self: %w", errno)
	}
	return fmt.Sprintf("file system restricted with Landlock ABI %d: read-only %s", abi, strings.Join(paths, ", ")), nil
}

// readablePaths are the resolver files, their symlink targets, and the
// directory of resolv.conf's final target. Missing files are skipped.
func readablePaths() []string {
	set := map[string]bool{}
	for _, p := range resolverFiles {
		if _, err := os.Stat(p); err != nil {
			continue
		}
		set[p] = true
		target, err := filepath.EvalSymlinks(p)
		if err != nil {
			continue
		}
		set[target] = true
		if p == "/etc/resolv.conf" {
			set[filepath.Dir(target)] = true
		}
	}
	paths := make([]string, 0, len(set))
	for p := range set {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	return paths
}

func addReadRule(rulesetFD int, path string) error {
	return addRule(rulesetFD, path, unix.LANDLOCK_ACCESS_FS_READ_FILE)
}

func addRule(rulesetFD int, path string, access uint64) error {
	fd, err := unix.Open(path, unix.O_PATH|unix.O_CLOEXEC, 0)
	if err != nil {
		if errors.Is(err, unix.ENOENT) {
			return nil
		}
		return fmt.Errorf("landlock rule for %s: %w", path, err)
	}
	defer unix.Close(fd)
	rule := unix.LandlockPathBeneathAttr{Allowed_access: access, Parent_fd: int32(fd)}
	if _, _, errno := unix.Syscall6(unix.SYS_LANDLOCK_ADD_RULE, uintptr(rulesetFD), unix.LANDLOCK_RULE_PATH_BENEATH,
		uintptr(unsafe.Pointer(&rule)), 0, 0, 0); errno != 0 {
		return fmt.Errorf("landlock rule for %s: %w", path, errno)
	}
	return nil
}

// resolveUnixEnforced says whether this kernel's Landlock judges connecting
// to unix sockets (LANDLOCK_ACCESS_FS_RESOLVE_UNIX).
func resolveUnixEnforced() bool {
	abi, _, errno := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, 0, 0, unix.LANDLOCK_CREATE_RULESET_VERSION)
	if errno != 0 || abi < 6 {
		return false
	}
	attr := unix.LandlockRulesetAttr{Handled_access_fs: unix.LANDLOCK_ACCESS_FS_RESOLVE_UNIX}
	fd, _, errno := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, uintptr(unsafe.Pointer(&attr)), 8, 0)
	if errno != 0 {
		return false
	}
	unix.Close(int(fd))
	return true
}
