package guesttest

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"sync"
)

// MaxFrame is the largest frame QemuFramedConn reads or writes: as much as
// gvisor-tap-vsock's switch accepts on a stream.
const MaxFrame = 65535

// QemuFramedConn is the VM's end of an AF_UNIX stream that carries one raw
// Ethernet frame per 4-byte big-endian length prefix (gvisor-tap-vsock's
// types.QemuProtocol, which libkrun's unixstream network device speaks). It
// gives the tests the same one-frame-per-Read/Write view as the VM's end of
// a SOCK_DGRAM socketpair.
//
// A Read gives one whole frame; a frame longer than the buffer is cut to it
// and the rest dropped, as a datagram would be. A Read that times out part
// way through a frame keeps what it read, and the next Read goes on from
// there, so a read deadline never puts the stream out of step. Writes are
// atomic: the prefix and the frame go out in one Write, under a lock.
type QemuFramedConn struct {
	net.Conn

	rmu   sync.Mutex
	hdr   [4]byte
	hdrN  int
	body  []byte // the frame being read, once its length is known
	bodyN int

	wmu sync.Mutex
}

// NewQemuFramedConn frames conn, a connected stream.
func NewQemuFramedConn(conn net.Conn) *QemuFramedConn {
	return &QemuFramedConn{Conn: conn}
}

// Read reads one frame into b.
func (c *QemuFramedConn) Read(b []byte) (int, error) {
	c.rmu.Lock()
	defer c.rmu.Unlock()
	for c.hdrN < len(c.hdr) {
		n, err := c.Conn.Read(c.hdr[c.hdrN:])
		c.hdrN += n
		if err != nil && c.hdrN < len(c.hdr) {
			return 0, err
		}
	}
	if c.body == nil {
		size := int(binary.BigEndian.Uint32(c.hdr[:]))
		if size == 0 || size > MaxFrame {
			return 0, fmt.Errorf("guesttest: a frame of %d bytes on the stream", size)
		}
		c.body = make([]byte, size)
	}
	for c.bodyN < len(c.body) {
		n, err := c.Conn.Read(c.body[c.bodyN:])
		c.bodyN += n
		if err != nil && c.bodyN < len(c.body) {
			if errors.Is(err, io.EOF) {
				err = io.ErrUnexpectedEOF
			}
			return 0, err
		}
	}
	n := copy(b, c.body)
	c.hdrN, c.body, c.bodyN = 0, nil, 0
	return n, nil
}

// Write writes b as one frame.
func (c *QemuFramedConn) Write(b []byte) (int, error) {
	if len(b) == 0 || len(b) > MaxFrame {
		return 0, fmt.Errorf("guesttest: cannot frame %d bytes", len(b))
	}
	msg := make([]byte, 4+len(b))
	binary.BigEndian.PutUint32(msg, uint32(len(b)))
	copy(msg[4:], b)
	c.wmu.Lock()
	defer c.wmu.Unlock()
	if _, err := c.Conn.Write(msg); err != nil {
		return 0, err
	}
	return len(b), nil
}

// CloseWrite half-closes the stream, when it can be.
func (c *QemuFramedConn) CloseWrite() error {
	if cw, ok := c.Conn.(interface{ CloseWrite() error }); ok {
		return cw.CloseWrite()
	}
	return c.Conn.Close()
}

// StreamPair connects an AF_UNIX stream through a listener in a fresh,
// short temporary folder (a unix socket path has room for about 100 bytes):
// the network's end raw (for Network.ServeStream) and the VM's end framed.
// cleanup closes both ends and removes the folder.
func StreamPair() (netEnd net.Conn, vmEnd *QemuFramedConn, cleanup func(), err error) {
	dir, err := os.MkdirTemp("", "pvn")
	if err != nil {
		return nil, nil, nil, err
	}
	ln, err := net.Listen("unix", filepath.Join(dir, "s"))
	if err != nil {
		os.RemoveAll(dir)
		return nil, nil, nil, err
	}
	defer ln.Close()
	accepted := make(chan net.Conn, 1)
	go func() {
		c, err := ln.Accept()
		if err != nil {
			c = nil
		}
		accepted <- c
	}()
	vm, err := net.Dial("unix", ln.Addr().String())
	if err != nil {
		ln.Close()
		<-accepted
		os.RemoveAll(dir)
		return nil, nil, nil, err
	}
	netEnd = <-accepted
	if netEnd == nil {
		vm.Close()
		os.RemoveAll(dir)
		return nil, nil, nil, errors.New("guesttest: the stream's listener accepted nothing")
	}
	vmEnd = NewQemuFramedConn(vm)
	return netEnd, vmEnd, func() {
		vmEnd.Close()
		netEnd.Close()
		os.RemoveAll(dir)
	}, nil
}
