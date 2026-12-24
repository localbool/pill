//go:build !windows

package vnet

// Adapted from gvisor-tap-vsock pkg/services/dns resolv_conf_test.go
// (v0.9.1, Apache-2.0).

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func writeResolvConf(t *testing.T, path, contents string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
		t.Fatal(err)
	}
}

func chtimes(t *testing.T, path string, mtime time.Time) {
	t.Helper()
	if err := os.Chtimes(path, time.Time{}, mtime); err != nil {
		t.Fatal(err)
	}
}

func wantServers(t *testing.T, r *resolvConf, want ...string) {
	t.Helper()
	if got := r.nameservers(); !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestResolvConfFollowsChanges(t *testing.T) {
	path := filepath.Join(t.TempDir(), "resolv.conf")
	writeResolvConf(t, path, "nameserver 192.0.2.1\n")
	r := newResolvConf(path)
	wantServers(t, r, "192.0.2.1:53")

	writeResolvConf(t, path, "search example.org\nnameserver 192.0.2.2\nnameserver 2001:db8::2\nnameserver fe80::1%en0\n")
	wantServers(t, r, "192.0.2.2:53", "[2001:db8::2]:53", "[fe80::1%en0]:53")
}

func TestResolvConfRereadsOnlyChangedFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "resolv.conf")
	writeResolvConf(t, path, "nameserver 192.0.2.1\n")
	changed := time.Now().Add(-time.Hour)
	chtimes(t, path, changed)
	r := newResolvConf(path)

	// Same file, size and modification time: not read again.
	writeResolvConf(t, path, "nameserver 192.0.2.2\n")
	chtimes(t, path, changed)
	wantServers(t, r, "192.0.2.1:53")

	// A new size, or a new modification time: read again.
	writeResolvConf(t, path, "nameserver 192.0.2.30\n")
	chtimes(t, path, changed)
	wantServers(t, r, "192.0.2.30:53")
	writeResolvConf(t, path, "nameserver 192.0.2.40\n")
	chtimes(t, path, changed.Add(time.Second))
	wantServers(t, r, "192.0.2.40:53")
}

func TestResolvConfFollowsReplacedFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "resolv.conf")
	writeResolvConf(t, path, "nameserver 192.0.2.1\n")
	changed := time.Now().Add(-time.Hour)
	chtimes(t, path, changed)
	r := newResolvConf(path)

	newPath := filepath.Join(dir, "resolv.conf.new")
	writeResolvConf(t, newPath, "nameserver 192.0.2.2\n")
	chtimes(t, newPath, changed)
	if err := os.Rename(newPath, path); err != nil {
		t.Fatal(err)
	}
	wantServers(t, r, "192.0.2.2:53")
}

func TestResolvConfKeepsLastNameserversWhenUnusable(t *testing.T) {
	path := filepath.Join(t.TempDir(), "resolv.conf")
	writeResolvConf(t, path, "nameserver 192.0.2.1\n")
	r := newResolvConf(path)

	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	wantServers(t, r, "192.0.2.1:53")
	writeResolvConf(t, path, "")
	wantServers(t, r, "192.0.2.1:53")
	writeResolvConf(t, path, "nameserver 192.0")
	wantServers(t, r, "192.0.2.1:53")
	writeResolvConf(t, path, "nameserver 192.0.2.2\n")
	wantServers(t, r, "192.0.2.2:53")
}

func TestResolvConfWithoutNameservers(t *testing.T) {
	path := filepath.Join(t.TempDir(), "resolv.conf")
	wantServers(t, newResolvConf(path))
	writeResolvConf(t, path, "search example.org\n")
	wantServers(t, newResolvConf(path))
}
