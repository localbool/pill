package guesttest

import (
	"bytes"
	"encoding/binary"
	"errors"
	"net"
	"os"
	"testing"
	"time"
)

func TestStreamPairCarriesQemuFrames(t *testing.T) {
	netEnd, vmEnd, cleanup, err := StreamPair()
	if err != nil {
		t.Fatal(err)
	}
	defer cleanup()

	// The VM's Write: 4 big-endian length bytes, then the frame.
	frame := bytes.Repeat([]byte{0xab}, 60)
	if _, err := vmEnd.Write(frame); err != nil {
		t.Fatal(err)
	}
	head := make([]byte, 4+len(frame))
	_ = netEnd.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := readFull(netEnd, head); err != nil {
		t.Fatal(err)
	}
	if size := binary.BigEndian.Uint32(head); size != uint32(len(frame)) || !bytes.Equal(head[4:], frame) {
		t.Fatalf("on the wire: size %d, frame %x", size, head[4:])
	}

	// The VM's Read: one frame per call, however the bytes arrive.
	var wire []byte
	for _, f := range [][]byte{[]byte("first frame"), []byte("second")} {
		wire = binary.BigEndian.AppendUint32(wire, uint32(len(f)))
		wire = append(wire, f...)
	}
	for _, b := range wire {
		if _, err := netEnd.Write([]byte{b}); err != nil {
			t.Fatal(err)
		}
	}
	buf := make([]byte, 64)
	_ = vmEnd.SetReadDeadline(time.Now().Add(5 * time.Second))
	for _, want := range []string{"first frame", "second"} {
		n, err := vmEnd.Read(buf)
		if err != nil || string(buf[:n]) != want {
			t.Fatalf("read %q, %v; want %q", buf[:n], err, want)
		}
	}

	// A frame longer than the buffer is cut to it, the rest dropped, and the
	// next frame read whole.
	long := bytes.Repeat([]byte{'x'}, 100)
	wire = binary.BigEndian.AppendUint32(nil, uint32(len(long)))
	wire = append(wire, long...)
	wire = binary.BigEndian.AppendUint32(wire, 2)
	wire = append(wire, "ok"...)
	if _, err := netEnd.Write(wire); err != nil {
		t.Fatal(err)
	}
	small := make([]byte, 10)
	if n, err := vmEnd.Read(small); err != nil || n != 10 {
		t.Fatalf("long frame: %d, %v", n, err)
	}
	if n, err := vmEnd.Read(buf); err != nil || string(buf[:n]) != "ok" {
		t.Fatalf("after the long frame: %q, %v", buf[:n], err)
	}
}

func TestQemuFramedConnResumesAfterADeadline(t *testing.T) {
	netEnd, vmEnd, cleanup, err := StreamPair()
	if err != nil {
		t.Fatal(err)
	}
	defer cleanup()
	frame := []byte("a frame cut in two")
	wire := binary.BigEndian.AppendUint32(nil, uint32(len(frame)))
	wire = append(wire, frame...)
	// Half of it, then a read that times out part way.
	if _, err := netEnd.Write(wire[:9]); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 64)
	_ = vmEnd.SetReadDeadline(time.Now().Add(100 * time.Millisecond))
	if _, err := vmEnd.Read(buf); !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("read part of a frame: %v, want a timeout", err)
	}
	// The rest: the next read gives the whole frame, in step.
	if _, err := netEnd.Write(wire[9:]); err != nil {
		t.Fatal(err)
	}
	_ = vmEnd.SetReadDeadline(time.Now().Add(5 * time.Second))
	if n, err := vmEnd.Read(buf); err != nil || string(buf[:n]) != string(frame) {
		t.Fatalf("after the timeout: %q, %v", buf[:n], err)
	}
}

func TestQemuFramedConnRefusesEmptyAndOversizedFrames(t *testing.T) {
	netEnd, vmEnd, cleanup, err := StreamPair()
	if err != nil {
		t.Fatal(err)
	}
	defer cleanup()
	if _, err := vmEnd.Write(nil); err == nil {
		t.Fatal("wrote an empty frame")
	}
	if _, err := vmEnd.Write(make([]byte, MaxFrame+1)); err == nil {
		t.Fatal("wrote an oversized frame")
	}
	if _, err := netEnd.Write(binary.BigEndian.AppendUint32(nil, MaxFrame+1)); err != nil {
		t.Fatal(err)
	}
	_ = vmEnd.SetReadDeadline(time.Now().Add(5 * time.Second))
	if _, err := vmEnd.Read(make([]byte, 64)); err == nil {
		t.Fatal("read a frame longer than any")
	}
}

func readFull(c net.Conn, b []byte) (int, error) {
	n := 0
	for n < len(b) {
		m, err := c.Read(b[n:])
		n += m
		if err != nil {
			return n, err
		}
	}
	return n, nil
}
