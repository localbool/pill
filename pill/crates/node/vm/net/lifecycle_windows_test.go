//go:build windows

package main

import (
	"errors"
	"net"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

// hardenChildEnv makes this test binary TestHardenChild, run by
// TestRestrictFileSystemBlocksChildProcesses: the hardening cannot be undone,
// so it runs in a child copy, never in the process running the other tests.
const hardenChildEnv = "PILL_VM_NET_HARDEN_CHILD"

// errChildProcessBlocked is ERROR_CHILD_PROCESS_BLOCKED, "The process
// creation has been blocked": what CreateProcess answers a process whose
// ProcessChildProcessPolicy forbids children (seen live on Windows 11 26H2).
const errChildProcessBlocked = syscall.Errno(367)

// TestRestrictFileSystemBlocksChildProcesses hardens a child copy of the test
// binary and checks, there, that it may start no process at all: every
// attempt is refused with ERROR_CHILD_PROCESS_BLOCKED.
func TestRestrictFileSystemBlocksChildProcesses(t *testing.T) {
	// Before: this process may start cmd.exe.
	if err := exec.Command("cmd.exe", "/c", "exit 0").Run(); err != nil {
		t.Fatalf("cmd.exe before any hardening: %v", err)
	}
	cmd := exec.Command(os.Args[0], "-test.run=^TestHardenChild$", "-test.v")
	cmd.Env = append(os.Environ(), hardenChildEnv+"=1")
	out, err := cmd.CombinedOutput()
	t.Logf("child:\n%s", out)
	if err != nil {
		t.Fatalf("child failed: %v", err)
	}
	if !strings.Contains(string(out), "--- PASS: TestHardenChild") {
		t.Fatal("the child did not run its checks")
	}
	// And this process is untouched.
	if err := exec.Command("cmd.exe", "/c", "exit 0").Run(); err != nil {
		t.Fatalf("cmd.exe in the parent after the child's hardening: %v", err)
	}
}

func TestHardenChild(t *testing.T) {
	if os.Getenv(hardenChildEnv) == "" {
		t.Skip("run by TestRestrictFileSystemBlocksChildProcesses")
	}
	msg, err := restrictFileSystem()
	if err != nil {
		t.Fatal(err)
	}
	t.Log(msg)
	if !strings.HasPrefix(msg, "Windows process hardened (NoChildProcessCreation, DisableExtensionPoints; AppContainer=") {
		t.Fatalf("message: %q", msg)
	}
	if want := "AppContainer=false)"; !strings.HasSuffix(msg, want) {
		t.Errorf("a test run outside an AppContainer says %q, want %s", msg, want)
	}
	// No process may be started, cmd.exe or this very binary.
	for _, argv := range [][]string{{"cmd.exe", "/c", "exit 0"}, {os.Args[0], "-test.run=^$"}} {
		err := exec.Command(argv[0], argv[1:]...).Run()
		if err == nil {
			t.Fatalf("%s started after the hardening", argv[0])
		}
		if !errors.Is(err, errChildProcessBlocked) {
			t.Errorf("%s: %v, want ERROR_CHILD_PROCESS_BLOCKED", argv[0], err)
		}
		t.Logf("%s refused: %v", argv[0], err)
	}
	// The standard handles may not be inherited.
	for name, std := range map[string]uint32{"stdin": windows.STD_INPUT_HANDLE, "stdout": windows.STD_OUTPUT_HANDLE, "stderr": windows.STD_ERROR_HANDLE} {
		h, err := windows.GetStdHandle(std)
		if err != nil || h == 0 || h == windows.InvalidHandle {
			continue
		}
		if yes, err := inheritable(h); err == nil && yes {
			t.Errorf("%s is still inheritable", name)
		}
	}
	// The Go runtime, files and the network still work as pill-vm-net needs:
	// goroutines, a loopback listener and a round trip through it.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	got := make(chan string, 1)
	go func() {
		c, err := ln.Accept()
		if err != nil {
			got <- err.Error()
			return
		}
		defer c.Close()
		buf := make([]byte, 4)
		n, _ := c.Read(buf)
		got <- string(buf[:n])
	}()
	c, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.Write([]byte("pill")); err != nil {
		t.Fatal(err)
	}
	c.Close()
	if s := <-got; s != "pill" {
		t.Fatalf("loopback round trip: %q", s)
	}
	f, err := os.CreateTemp("", "pill-vm-net-harden-*")
	if err != nil {
		t.Fatal(err)
	}
	f.Close()
	os.Remove(f.Name())
}

var procGetHandleInformation = windows.NewLazySystemDLL("kernel32.dll").NewProc("GetHandleInformation")

// inheritable reports whether h may be inherited by a child process.
func inheritable(h windows.Handle) (bool, error) {
	var flags uint32
	if r, _, err := procGetHandleInformation.Call(uintptr(h), uintptr(unsafe.Pointer(&flags))); r == 0 {
		return false, err
	}
	return flags&windows.HANDLE_FLAG_INHERIT != 0, nil
}

// TestInAppContainer: a test run is never in an AppContainer.
func TestInAppContainer(t *testing.T) {
	in, err := inAppContainer()
	if err != nil {
		t.Fatal(err)
	}
	if in {
		t.Fatal("the test runs in an AppContainer")
	}
}
