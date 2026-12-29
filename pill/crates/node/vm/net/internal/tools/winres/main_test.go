package main

import (
	"bytes"
	"debug/pe"
	"encoding/binary"
	"testing"
)

func TestSysoIsOneResourceSection(t *testing.T) {
	for goarch, want := range map[string]struct{ machine, relocation uint16 }{"amd64": {pe.IMAGE_FILE_MACHINE_AMD64, 3}, "arm64": {pe.IMAGE_FILE_MACHINE_ARM64, 2}} {
		object, err := syso("1.0.3-redpill.1", goarch)
		if err != nil {
			t.Fatal(err)
		}
		again, _ := syso("1.0.3-redpill.1", goarch)
		if !bytes.Equal(object, again) {
			t.Errorf("%s: not the same bytes twice", goarch)
		}
		f, err := pe.NewFile(bytes.NewReader(object))
		if err != nil {
			t.Fatal(err)
		}
		if f.Machine != want.machine || f.TimeDateStamp != 0 || len(f.Sections) != 1 || len(f.Symbols) != 1 {
			t.Fatalf("%s: %+v", goarch, f.FileHeader)
		}
		s := f.Sections[0]
		if s.Name != ".rsrc" || len(s.Relocs) != 1 || s.Relocs[0] != (pe.Reloc{VirtualAddress: 72, Type: want.relocation}) {
			t.Errorf("%s: %+v %+v", goarch, s.SectionHeader, s.Relocs)
		}
		data, err := s.Data()
		if err != nil {
			t.Fatal(err)
		}
		info, _ := versionInfo("1.0.3-redpill.1")
		at, size := binary.LittleEndian.Uint32(data[72:]), binary.LittleEndian.Uint32(data[76:])
		if !bytes.Equal(data[at:at+size], info) {
			t.Errorf("%s: the entry leads elsewhere than to the version", goarch)
		}
	}
	if _, err := syso("1.0.3", "386"); err == nil {
		t.Error("386 was taken")
	}
}

func TestVersionInfoSaysWhoMadeIt(t *testing.T) {
	info, err := versionInfo("1.0.3-redpill.1")
	if err != nil {
		t.Fatal(err)
	}
	if int(binary.LittleEndian.Uint16(info)) != len(info) {
		t.Errorf("its length is %d, not %d", binary.LittleEndian.Uint16(info), len(info))
	}
	for key, value := range map[string]string{
		"CompanyName": "Pill Technologies OÜ", "ProductName": "Pill", "FileVersion": "1.0.3.0", "ProductVersion": "1.0.3-redpill.1",
		"InternalName": "pill-vm-net", "OriginalFilename": "pill-vm-net.exe", "FileDescription": "Pill MicroVM Network",
		"LegalCopyright": "Copyright © 2026 Pill Technologies OÜ",
	} {
		if !bytes.Contains(info, block(key, true, utf16z(value))) {
			t.Errorf("no %s = %s", key, value)
		}
	}
}

func TestVersionInfoRefusesWhatWindowsCannotHold(t *testing.T) {
	for _, version := range []string{"", "1.0", "1.0.65536", "1.0.x", "1.0.0.0"} {
		if _, err := versionInfo(version); err == nil {
			t.Errorf("%q was taken", version)
		}
	}
}
