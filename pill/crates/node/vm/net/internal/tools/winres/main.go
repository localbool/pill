// Command winres writes the version resource (RT_VERSION) of a Windows
// pill-vm-net as a COFF object, which go build links in from a .syso file
// beside the program's own: who made it, what it is and its version, the same
// as every Rust program of Pill's carries (pill/crates/win_versioninfo.rs).
// Its bytes are its arguments' alone: no time, no path.
//
//	go run ./internal/tools/winres -version <MAJOR.MINOR.PATCH[-pre]> -goarch amd64|arm64 -o <file.syso>
package main

import (
	"bytes"
	"encoding/binary"
	"flag"
	"fmt"
	"os"
	"strconv"
	"strings"
	"unicode/utf16"
)

const (
	program     = "pill-vm-net"
	description = "Pill MicroVM Network"
)

func main() {
	version := flag.String("version", "", "the version it is of")
	goarch := flag.String("goarch", "", "amd64 or arm64")
	out := flag.String("o", "", "output file")
	flag.Parse()
	if *version == "" || *goarch == "" || *out == "" {
		flag.Usage()
		os.Exit(2)
	}
	object, err := syso(*version, *goarch)
	if err == nil {
		err = os.WriteFile(*out, object, 0o644)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "winres:", err)
		os.Exit(1)
	}
}

// syso is a COFF object of one section, .rsrc: the three levels of a resource
// folder (type, name, language), the entry they lead to and the version. The
// entry's address is the linker's to fill in, by the one relocation.
func syso(version, goarch string) ([]byte, error) {
	// The machine, and its relocation to an address from the image's base.
	var machine, relocation uint16
	switch goarch {
	case "amd64":
		machine, relocation = 0x8664, 3
	case "arm64":
		machine, relocation = 0xAA64, 2
	default:
		return nil, fmt.Errorf("no Windows on %s", goarch)
	}
	info, err := versionInfo(version)
	if err != nil {
		return nil, err
	}

	var rsrc bytes.Buffer
	const subfolder = 0x80000000
	for _, level := range []struct{ id, to uint32 }{{16, subfolder | 24}, {1, subfolder | 48}, {0x0409, 72}} {
		// Characteristics, time, version, entries by name and by number.
		put(&rsrc, uint32(0), uint32(0), uint32(0), uint16(0), uint16(1), level.id, level.to)
	}
	const entry, data = 72, 88
	put(&rsrc, uint32(data), uint32(len(info)), uint32(0), uint32(0))
	rsrc.Write(info)
	pad4(&rsrc)

	const headers = 20 + 40
	size := uint32(rsrc.Len())
	var object bytes.Buffer
	// Machine, sections, time, symbols' place and count, no optional header.
	put(&object, machine, uint16(1), uint32(0), headers+size+10, uint32(1), uint16(0), uint16(0))
	// Name, addresses, size and place, its relocations', its flags
	// (initialized data, read).
	put(&object, [8]byte{'.', 'r', 's', 'r', 'c'}, uint32(0), uint32(0), size, uint32(headers), headers+size, uint32(0), uint16(1), uint16(0), uint32(0x40000040))
	object.Write(rsrc.Bytes())
	put(&object, uint32(entry), uint32(0), relocation)
	// The section's own symbol (static), and an empty table of long names.
	put(&object, [8]byte{'.', 'r', 's', 'r', 'c'}, uint32(0), int16(1), uint16(0), uint8(3), uint8(0), uint32(4))
	return object.Bytes(), nil
}

// versionInfo is the VS_VERSIONINFO of the program at a version.
func versionInfo(version string) ([]byte, error) {
	core, _, _ := strings.Cut(version, "-")
	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return nil, fmt.Errorf("version %q is not MAJOR.MINOR.PATCH[-pre]", version)
	}
	var numbers [3]uint32
	for i, part := range parts {
		n, err := strconv.ParseUint(part, 10, 16)
		if err != nil {
			return nil, fmt.Errorf("version %q: a Windows program's has parts of 0 to 65535", version)
		}
		numbers[i] = uint32(n)
	}
	high, low := numbers[0]<<16|numbers[1], numbers[2]<<16

	var fixed bytes.Buffer
	put(&fixed, []uint32{0xFEEF04BD, 0x00010000, high, low, high, low, 0x3F, 0, 0x00040004, 1, 0, 0, 0})
	var table [][]byte
	for _, s := range [][2]string{
		{"CompanyName", "Pill Technologies OÜ"},
		{"FileDescription", description},
		{"FileVersion", fmt.Sprintf("%d.%d.%d.0", numbers[0], numbers[1], numbers[2])},
		{"InternalName", program},
		{"LegalCopyright", "Copyright © 2026 Pill Technologies OÜ"},
		{"OriginalFilename", program + ".exe"},
		{"ProductName", "Pill"},
		{"ProductVersion", version},
	} {
		table = append(table, block(s[0], true, utf16z(s[1])))
	}
	return block("VS_VERSION_INFO", false, fixed.Bytes(),
		block("StringFileInfo", true, nil, block("040904B0", true, nil, table...)),
		block("VarFileInfo", true, nil, block("Translation", false, []byte{0x09, 0x04, 0xB0, 0x04})),
	), nil
}

// block is one part of it: its length, its value's (in characters when text),
// its key, its value and the blocks in it, each of those starting on 4 bytes.
func block(key string, text bool, value []byte, inner ...[]byte) []byte {
	size, kind := len(value), uint16(0)
	if text {
		size, kind = size/2, 1
	}
	var out bytes.Buffer
	put(&out, uint16(0), uint16(size), kind)
	out.Write(utf16z(key))
	pad4(&out)
	out.Write(value)
	for _, b := range inner {
		pad4(&out)
		out.Write(b)
	}
	binary.LittleEndian.PutUint16(out.Bytes(), uint16(out.Len()))
	return out.Bytes()
}

func utf16z(text string) []byte {
	var out bytes.Buffer
	put(&out, append(utf16.Encode([]rune(text)), 0))
	return out.Bytes()
}

func pad4(out *bytes.Buffer) {
	for out.Len()%4 != 0 {
		out.WriteByte(0)
	}
}

// put writes values of a fixed size, which a buffer never refuses.
func put(out *bytes.Buffer, values ...any) {
	for _, value := range values {
		if err := binary.Write(out, binary.LittleEndian, value); err != nil {
			panic(err)
		}
	}
}
