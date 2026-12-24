//go:build windows

package main

import (
	"errors"
	"fmt"
	"net"
	"os"
	"os/signal"
	"syscall"
	"unsafe"

	log "github.com/sirupsen/logrus"
	"golang.org/x/sys/windows"
)

// The process's lifecycle on Windows, where the VM's link is always
// --unix-stream (an AF_UNIX stream: Windows has no SOCK_DGRAM socketpair).

// parent is a handle on the parent process, open from setParentDeathSignal
// until watchParent sees it exit; 0 where it could not be opened.
var parent windows.Handle

// setParentDeathSignal has no PR_SET_PDEATHSIG to set on Windows: it opens
// the parent so that watchParent can wait for it, and exits now if the
// parent is already gone. A pid is reused on Windows as soon as its process
// object is released, so a parent created after this process is not the one
// that started it: that one exited before we got here.
//
// Where the parent cannot be opened (no parent pid, or access denied), it
// says so and leaves it to the caller's job object
// (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) to end this process with it. It
// returns the parent's pid.
func setParentDeathSignal() int {
	ppid := os.Getppid()
	if ppid <= 0 {
		// No parent pid to open (pid 0 is the System Idle Process, never a
		// parent): nothing to watch, so parent stays 0.
		fmt.Fprintf(os.Stderr, "pill-vm-net: cannot watch the parent (pid %d): no parent pid; its job object ends this process with it\n", ppid)
		return ppid
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(ppid))
	if err != nil {
		if errors.Is(err, windows.ERROR_INVALID_PARAMETER) {
			// No process with that pid: the parent already exited.
			os.Exit(exitOK)
		}
		fmt.Fprintf(os.Stderr, "pill-vm-net: cannot watch the parent (pid %d): %v; its job object ends this process with it\n", ppid, err)
		return ppid
	}
	if newer, err := createdAfterSelf(h); err != nil {
		fmt.Fprintf(os.Stderr, "pill-vm-net: cannot tell when the parent (pid %d) started: %v\n", ppid, err)
	} else if newer {
		windows.CloseHandle(h)
		os.Exit(exitOK)
	}
	parent = h
	return ppid
}

// createdAfterSelf reports whether process h was created after this one.
func createdAfterSelf(h windows.Handle) (bool, error) {
	var created, self, exit, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(h, &created, &exit, &kernel, &user); err != nil {
		return false, err
	}
	if err := windows.GetProcessTimes(windows.CurrentProcess(), &self, &exit, &kernel, &user); err != nil {
		return false, err
	}
	return created.Nanoseconds() > self.Nanoseconds(), nil
}

// watchParent waits on the parent's handle (no polling) and ends the
// process when the parent exits.
func watchParent(ppid int, done chan<- string) {
	if parent == 0 {
		return
	}
	h := parent
	defer windows.CloseHandle(h)
	if _, err := windows.WaitForSingleObject(h, windows.INFINITE); err != nil {
		log.Warnf("cannot wait for the parent (pid %d): %v", ppid, err)
		return
	}
	done <- fmt.Sprintf("the parent (pid %d) exited", ppid)
}

// ignoreSigpipe: Windows has no SIGPIPE to ignore.
func ignoreSigpipe() {}

// watchSignals ends the process on Ctrl+C, Ctrl+Break or a close (which Go
// delivers as os.Interrupt and SIGTERM).
func watchSignals(done chan<- string) {
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, os.Interrupt, syscall.SIGTERM)
	go func() { done <- fmt.Sprintf("got %v", <-sigs) }()
}

// openFD: no inherited socketpair on Windows (checkTransport refuses --fd
// before this could be reached).
func openFD(int, chan<- string) (net.Conn, error) {
	return nil, errors.New("--fd is not supported on Windows; use --unix-stream")
}

// Process mitigation policies (PROCESS_MITIGATION_POLICY) and the flag set in
// each one's policy structure, a single DWORD of bit fields.
const (
	processExtensionPointDisablePolicy = 6
	processChildProcessPolicy          = 13
	// disableExtensionPoints: PROCESS_MITIGATION_EXTENSION_POINT_DISABLE_POLICY.DisableExtensionPoints.
	disableExtensionPoints = 1
	// noChildProcessCreation: PROCESS_MITIGATION_CHILD_PROCESS_POLICY.NoChildProcessCreation.
	noChildProcessCreation = 1
	// tokenIsAppContainer: TOKEN_INFORMATION_CLASS TokenIsAppContainer.
	tokenIsAppContainer = 29
)

var procSetProcessMitigationPolicy = windows.NewLazySystemDLL("kernel32.dll").NewProc("SetProcessMitigationPolicy")

// restrictFileSystem has no Landlock to use on Windows: it hardens the
// process instead, for the rest of its life (neither policy can be turned
// off again):
//   - no child processes (ProcessChildProcessPolicy): a compromised gateway
//     can never start cmd.exe, PowerShell or anything else;
//   - no legacy extension points (ProcessExtensionPointDisablePolicy):
//     AppInit DLLs, winevent and Windows hooks, and IMEs never load into it;
//   - none of its standard handles may be inherited (it makes no child
//     anyway; Go opens every file, pipe and socket of its own
//     non-inheritable).
//
// It reports whether the node started it inside an AppContainer, which
// decides what it may reach on the file system (the node's job, not this
// process's). An error from either policy is returned: the process then runs
// without it, as main logs.
func restrictFileSystem(...string) (string, error) {
	if err := setMitigationPolicy(processChildProcessPolicy, noChildProcessCreation); err != nil {
		return "", fmt.Errorf("no child process creation: %w", err)
	}
	if err := setMitigationPolicy(processExtensionPointDisablePolicy, disableExtensionPoints); err != nil {
		return "", fmt.Errorf("no extension points: %w", err)
	}
	noInheritedStdHandles()
	container := "unknown"
	if in, err := inAppContainer(); err != nil {
		log.Warnf("cannot tell whether this runs in an AppContainer: %v", err)
	} else {
		container = fmt.Sprint(in)
	}
	return "Windows process hardened (NoChildProcessCreation, DisableExtensionPoints; AppContainer=" + container + ")", nil
}

// setMitigationPolicy turns on flags in the policy structure (a DWORD) of
// policy for this process.
func setMitigationPolicy(policy uintptr, flags uint32) error {
	if err := procSetProcessMitigationPolicy.Find(); err != nil {
		return err
	}
	r, _, err := procSetProcessMitigationPolicy.Call(policy, uintptr(unsafe.Pointer(&flags)), unsafe.Sizeof(flags))
	if r == 0 {
		return err
	}
	return nil
}

// noInheritedStdHandles clears HANDLE_FLAG_INHERIT on the standard handles
// this process was given, which its parent made inheritable to pass them on.
func noInheritedStdHandles() {
	for _, std := range []uint32{windows.STD_INPUT_HANDLE, windows.STD_OUTPUT_HANDLE, windows.STD_ERROR_HANDLE} {
		h, err := windows.GetStdHandle(std)
		if err != nil || h == 0 || h == windows.InvalidHandle {
			continue
		}
		// A console handle may refuse; it is not passed on anyway.
		_ = windows.SetHandleInformation(h, windows.HANDLE_FLAG_INHERIT, 0)
	}
}

// inAppContainer reports whether this process's token is an AppContainer's.
func inAppContainer() (bool, error) {
	var is, n uint32
	if err := windows.GetTokenInformation(windows.GetCurrentProcessToken(), tokenIsAppContainer, (*byte)(unsafe.Pointer(&is)), uint32(unsafe.Sizeof(is)), &n); err != nil {
		return false, err
	}
	return is != 0, nil
}
