package main

import (
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

// TestLandlock restricts a child copy of the test binary and checks what it
// can still open. The restriction cannot be undone, so it runs in a child.
func TestLandlock(t *testing.T) {
	dir := t.TempDir()
	secret := filepath.Join(dir, "secret")
	if err := os.WriteFile(secret, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestLandlockChild$", "-test.v")
	cmd.Env = append(os.Environ(), "PILL_VM_NET_LANDLOCK_CHILD="+dir)
	out, err := cmd.CombinedOutput()
	t.Logf("child:\n%s", out)
	if strings.Contains(string(out), "--- SKIP") {
		t.Skip("Landlock not usable here (see the child's output)")
	}
	if err != nil {
		t.Fatalf("child failed: %v", err)
	}
}

func TestLandlockChild(t *testing.T) {
	dir := os.Getenv("PILL_VM_NET_LANDLOCK_CHILD")
	if dir == "" {
		t.Skip("run by TestLandlock")
	}
	// Opened before the restriction, like the log file: stays usable.
	logFile, err := os.OpenFile(filepath.Join(dir, "log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	// The egress folder does not exist yet: made as pill-vm-net makes it,
	// before the seal. Its socket is bound by the node, which is not
	// confined (here: before the seal, as this process may not make one
	// after). A socket beside it in the temp dir must not be reached.
	if _, err := os.Stat(filepath.Join(dir, "egress")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the egress folder exists before pill-vm-net made it: %v", err)
	}
	egressDir, err := ensureEgressDir(filepath.Join(dir, "egress", "p.sock"))
	if err != nil {
		t.Fatal(err)
	}
	allowed, err := net.Listen("unix", filepath.Join(egressDir, "p.sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer allowed.Close()
	other, err := net.Listen("unix", filepath.Join(dir, "other.sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()
	msg, err := restrictFileSystem(egressDir)
	if err != nil {
		if errors.Is(err, unix.ENOTSUP) || errors.Is(err, unix.EOPNOTSUPP) {
			t.Skipf("cannot restrict all threads here (cgo on?): %v", err)
		}
		t.Fatal(err)
	}
	t.Log(msg)
	if strings.Contains(msg, "not restricted") {
		t.Skip(msg)
	}
	if _, err := logFile.WriteString("still writable\n"); err != nil {
		t.Errorf("pre-opened log file: %v", err)
	}
	for _, p := range resolverFiles {
		if _, err := os.Stat(p); err != nil {
			continue
		}
		if _, err := os.ReadFile(p); err != nil {
			t.Errorf("read %s: %v", p, err)
		}
	}
	mustDeny := func(what string, err error) {
		t.Helper()
		if !errors.Is(err, unix.EACCES) {
			t.Errorf("%s: got %v, want EACCES", what, err)
		}
	}
	_, err = os.ReadFile(filepath.Join(dir, "secret"))
	mustDeny("read a file in the temp dir", err)
	err = os.WriteFile(filepath.Join(dir, "new"), []byte("x"), 0o600)
	mustDeny("create a file", err)
	_, err = os.OpenFile(filepath.Join(dir, "log"), os.O_WRONLY|os.O_APPEND, 0)
	mustDeny("reopen the log for writing", err)
	_, err = os.ReadDir("/etc")
	mustDeny("list /etc", err)
	if home, herr := os.UserHomeDir(); herr == nil {
		_, err = os.ReadDir(home)
		mustDeny("list the home directory", err)
	}
	if c, err := net.Dial("unix", filepath.Join(egressDir, "p.sock")); err != nil {
		t.Errorf("dial the egress socket: %v", err)
	} else {
		c.Close()
	}
	// Judged only by kernels with LANDLOCK_ACCESS_FS_RESOLVE_UNIX: there,
	// another socket must be refused.
	if resolveUnixEnforced() {
		if c, err := net.Dial("unix", filepath.Join(dir, "other.sock")); err == nil {
			c.Close()
			t.Errorf("reached a unix socket outside the egress folder")
		}
	} else {
		t.Log("this kernel does not judge unix sockets (no LANDLOCK_ACCESS_FS_RESOLVE_UNIX)")
	}
	err = exec.Command("/bin/true").Run()
	if err == nil {
		t.Error("ran /bin/true")
	}
}
