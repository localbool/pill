#!/usr/bin/env python3
"""Fails when pill-pdf-wasm links a crate Darkline patches from anywhere but
Darkline's pinned revision, or takes Darkline's crates from two revisions.

  cargo metadata --format-version 1 --locked [--filter-platform T] | patched_crates.py

Darkline patches a crate in its own workspace ([patch.crates-io]), which says
nothing to a workspace that depends on it: ours has to name each one again. The
list is read off the checkout (vendor/NAME.patch), so a new one is noticed.
"""
import json
import pathlib
import sys

meta = json.load(sys.stdin)
linked = {n["id"] for n in meta["resolve"]["nodes"]}
packages = [p for p in meta["packages"] if p["id"] in linked]
core = next((p for p in packages if p["name"] == "reader-core"), None)
if core is None:
    sys.exit("FAIL: reader-core is not linked")
vendor = pathlib.Path(core["manifest_path"]).parents[2] / "vendor"
patched = {f.stem for f in vendor.glob("*.patch")}
if not patched:
    sys.exit(f"FAIL: no patches in {vendor}: has Darkline moved them?")
here = [p for p in packages if p["name"] in patched]
if wrong := sorted(f"{p['name']} {p['version']} from {p['source']}" for p in here if p["source"] != core["source"]):
    sys.exit("FAIL: Darkline patches these, linked without its patch (name them in [patch.crates-io]): " + "; ".join(wrong))
sources = {p["source"] for p in packages if "/darkline" in (p["source"] or "")}
if len(sources) != 1:
    sys.exit(f"FAIL: Darkline's crates come from more than one revision: {', '.join(sorted(sources))}")
print(f"patches: {', '.join(sorted(p['name'] for p in here))} are Darkline's, at {core['source'].rsplit('#', 1)[-1][:12]}")
