// Command licenses writes the license notice for a built pill-vm-net: every
// Go module linked into the binary (read from the binary's build info, so
// test-only and unused modules are left out), plus the Go standard library,
// each with its version, the license it is under and the full license text
// from the module cache.
//
//	go run ./internal/tools/licenses -binary <pill-vm-net> -modcache <dir> -goroot <dir> -o <file>
package main

import (
	"bytes"
	"debug/buildinfo"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode"
)

func main() {
	bin := flag.String("binary", "", "built binary")
	modcache := flag.String("modcache", "", "GOMODCACHE")
	goroot := flag.String("goroot", "", "GOROOT of the toolchain that built it")
	out := flag.String("o", "", "output file")
	flag.Parse()
	if *bin == "" || *modcache == "" || *goroot == "" || *out == "" {
		flag.Usage()
		os.Exit(2)
	}
	if err := run(*bin, *modcache, *goroot, *out); err != nil {
		fmt.Fprintln(os.Stderr, "licenses:", err)
		os.Exit(1)
	}
}

type module struct {
	path, version, dir string
}

func run(bin, modcache, goroot, out string) error {
	info, err := buildinfo.ReadFile(bin)
	if err != nil {
		return err
	}
	mods := []module{{path: "Go standard library", version: info.GoVersion, dir: goroot}}
	var deps []module
	for _, d := range info.Deps {
		m := d
		if d.Replace != nil {
			m = d.Replace
		}
		if strings.HasPrefix(m.Path, ".") || strings.HasPrefix(m.Path, "/") {
			return fmt.Errorf("%s is replaced by a local directory; not supported", d.Path)
		}
		deps = append(deps, module{path: d.Path, version: m.Version, dir: filepath.Join(modcache, escape(m.Path)+"@"+m.Version)})
	}
	sort.Slice(deps, func(i, j int) bool { return deps[i].path < deps[j].path })
	mods = append(mods, deps...)

	var b bytes.Buffer
	fmt.Fprintf(&b, "pill-vm-net third-party licenses\n\n")
	fmt.Fprintf(&b, "pill-vm-net (%s) is part of pill, under the MIT License (see the pill repository).\n", info.Main.Path)
	fmt.Fprintf(&b, "Built with %s. It links the following Go modules:\n\n", info.GoVersion)
	type entry struct {
		m     module
		kind  string
		texts []string
	}
	var entries []entry
	for _, m := range mods {
		files, err := licenseFiles(m.dir)
		if err != nil {
			return fmt.Errorf("%s %s: %w", m.path, m.version, err)
		}
		if m.dir == goroot && !hasLicense(files) {
			// Some packagers (Homebrew) keep Go's LICENSE beside GOROOT.
			if more, err := licenseFiles(filepath.Dir(goroot)); err == nil && hasLicense(more) {
				files = append(more, files...)
			} else {
				return fmt.Errorf("no LICENSE for the Go standard library in or beside %s", goroot)
			}
		}
		var kinds, texts []string
		for _, f := range files {
			data, err := os.ReadFile(f)
			if err != nil {
				return err
			}
			if k := identify(string(data)); k != "" {
				kinds = append(kinds, k)
			}
			texts = append(texts, fmt.Sprintf("--- %s ---\n%s", filepath.Base(f), strings.TrimRight(string(data), "\n")))
		}
		kind := strings.Join(dedupe(kinds), " AND ")
		entries = append(entries, entry{m, kind, texts})
		fmt.Fprintf(&b, "  %-55s %-40s %s\n", m.path, m.version, kind)
	}
	for _, e := range entries {
		fmt.Fprintf(&b, "\n%s\n%s %s (%s)\n%s\n\n", strings.Repeat("=", 78), e.m.path, e.m.version, e.kind, strings.Repeat("=", 78))
		b.WriteString(strings.Join(e.texts, "\n\n"))
		b.WriteString("\n")
	}
	return os.WriteFile(out, b.Bytes(), 0o644)
}

// escape is the module cache's case encoding: an upper-case letter becomes
// "!" and the letter in lower case.
func escape(path string) string {
	var b strings.Builder
	for _, r := range path {
		if unicode.IsUpper(r) {
			b.WriteByte('!')
			b.WriteRune(unicode.ToLower(r))
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}

var licenseName = regexp.MustCompile(`(?i)^(licen[cs]e|copying|notice|patents)([.-].*)?$`)

func licenseFiles(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var files []string
	for _, e := range entries {
		if !e.IsDir() && licenseName.MatchString(e.Name()) {
			files = append(files, filepath.Join(dir, e.Name()))
		}
	}
	if len(files) == 0 {
		return nil, fmt.Errorf("no license file in %s", dir)
	}
	sort.Strings(files)
	return files, nil
}

func identify(text string) string {
	t := strings.Join(strings.Fields(text), " ")
	switch {
	case strings.Contains(t, "Apache License") && strings.Contains(t, "Version 2.0"):
		return "Apache-2.0"
	case strings.Contains(t, "Mozilla Public License Version 2.0"):
		return "MPL-2.0"
	case strings.Contains(t, "Permission is hereby granted, free of charge"):
		return "MIT"
	case strings.Contains(t, "Permission to use, copy, modify, and/or distribute this software for any purpose"),
		strings.Contains(t, "Permission to use, copy, modify, and distribute this software for any purpose"):
		return "ISC"
	case strings.Contains(t, "Redistribution and use in source and binary forms"):
		if strings.Contains(t, "Neither the name") || strings.Contains(t, "names of its contributors") {
			return "BSD-3-Clause"
		}
		return "BSD-2-Clause"
	case strings.Contains(t, "Additional IP Rights Grant (Patents)"):
		return "" // Google's patent grant, beside a BSD license: text only
	}
	return "see text"
}

func hasLicense(files []string) bool {
	for _, f := range files {
		if !strings.EqualFold(filepath.Base(f), "PATENTS") {
			return true
		}
	}
	return false
}

func dedupe(s []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, v := range s {
		if !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	return out
}
