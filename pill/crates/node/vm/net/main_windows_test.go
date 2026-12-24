//go:build windows

package main

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// The parent's exit on Windows, where watchParent waits on the parent's
// process handle. Runs standalone from a prebuilt net.test.exe with
// PILL_VM_NET_BIN set to a prebuilt pill-vm-net.exe.

// TestUnixStreamExitsWhenParentDiesWhileWaiting: an intermediate parent (this
// test binary as parentHelper) starts pill-vm-net --unix-stream; once its
// socket is there, the parent is killed while pill-vm-net still waits for the
// VMM. pill-vm-net must exit 0, say why in its log and remove the socket.
func TestUnixStreamExitsWhenParentDiesWhileWaiting(t *testing.T) {
	sock := socketPath(t)
	logPath := filepath.Join(t.TempDir(), "net.log")
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	helper := exec.Command(self, testBinary, "--unix-stream", sock, "--log", logPath)
	helper.Env = append(os.Environ(), parentHelperEnv+"=1")
	out, err := helper.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	// Written by exec's copier while the helper runs: read only after
	// <-helperDone (Wait has then finished the copy).
	var helperErr strings.Builder
	helper.Stderr = &helperErr
	if err := helper.Start(); err != nil {
		t.Fatal(err)
	}
	helperDone := make(chan error, 1)
	go func() { helperDone <- helper.Wait() }()
	t.Cleanup(func() {
		_ = helper.Process.Kill()
		<-helperDone
		if t.Failed() {
			t.Logf("helper stderr:\n%s", helperErr.String())
		}
	})

	pid, err := readPid(out, 10*time.Second)
	if err != nil {
		// The cleanup kills and waits for the helper, then logs its stderr.
		t.Fatalf("the helper's child pid: %v", err)
	}
	// Opened now, while pill-vm-net surely runs, so that its pid cannot be
	// reused before the wait.
	child, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.PROCESS_TERMINATE, false, uint32(pid))
	if err != nil {
		t.Fatalf("open pill-vm-net (pid %d): %v", pid, err)
	}
	t.Cleanup(func() {
		if exitCode(child) == stillActive {
			_ = windows.TerminateProcess(child, 1)
			_, _ = windows.WaitForSingleObject(child, 5000)
		}
		windows.CloseHandle(child)
		if t.Failed() {
			b, _ := os.ReadFile(logPath)
			t.Logf("log:\n%s", b)
		}
	})

	waitFor(t, 10*time.Second, func() bool {
		info, err := os.Lstat(sock)
		return err == nil && info.Mode().Type() == os.ModeSocket
	}, "the socket at "+sock)
	if code := exitCode(child); code != stillActive {
		t.Fatalf("pill-vm-net exited (%d) before its parent", code)
	}

	parentPid := helper.Process.Pid
	killed := time.Now()
	if err := helper.Process.Kill(); err != nil {
		t.Fatalf("kill the parent: %v", err)
	}
	<-helperDone
	helperDone <- nil // for the cleanup

	ev, err := windows.WaitForSingleObject(child, 10000)
	if err != nil {
		t.Fatalf("wait for pill-vm-net: %v", err)
	}
	if ev != windows.WAIT_OBJECT_0 {
		t.Fatalf("pill-vm-net still running 10s after its parent was killed (wait %#x)", ev)
	}
	t.Logf("exited %v after the parent was killed", time.Since(killed).Round(time.Millisecond))
	if code := exitCode(child); code != 0 {
		t.Fatalf("exit code %d, want 0", code)
	}
	b, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	if want := fmt.Sprintf("the parent (pid %d) exited", parentPid); !strings.Contains(string(b), want) {
		t.Fatalf("no %q in the log", want)
	}
	if _, err := os.Lstat(sock); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the socket %s is still there: %v", sock, err)
	}
}

// stillActive is GetExitCodeProcess's code for a running process.
const stillActive = 259 // STILL_ACTIVE

// exitCode is h's exit code, stillActive while it runs, -1 if unknown.
func exitCode(h windows.Handle) int {
	var code uint32
	if err := windows.GetExitCodeProcess(h, &code); err != nil {
		return -1
	}
	return int(code)
}

// readPid reads the pid line parentHelper prints.
func readPid(r io.Reader, timeout time.Duration) (int, error) {
	type line struct {
		s   string
		err error
	}
	got := make(chan line, 1)
	go func() {
		s, err := bufio.NewReader(r).ReadString('\n')
		got <- line{s, err}
	}()
	select {
	case l := <-got:
		if l.err != nil {
			return 0, l.err
		}
		return strconv.Atoi(strings.TrimSpace(l.s))
	case <-time.After(timeout):
		return 0, fmt.Errorf("none after %v", timeout)
	}
}
