#!/usr/bin/env python3
"""Map stripped pill-node offsets to source file:line and strings.

    python3 -I sym.py --binary BIN --fstarts FSTARTS 0x1f79b34 [0x... ...]

For each offset: the function it falls in, the Rust panic Locations
(file:line) and the C strings its code addresses. FSTARTS is made from BIN
when missing. The app's own Locations print first, then dependency and std
ones, up to --max (0: all).
"""
import argparse
import os
import sys

sys.dont_write_bytecode = True  # no __pycache__ beside the scripts
sys.path.append(os.path.dirname(os.path.abspath(__file__)))
import pnprof  # noqa: E402


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--binary", required=True, help="the exact pill-node binary that was sampled")
    p.add_argument("--fstarts", required=True, help="its function starts (made when missing)")
    p.add_argument("--max", type=int, default=12, help="Locations to print per function (0: all)")
    p.add_argument("offsets", nargs="+", help="image offsets, as sample prints them (0x...)")
    a = p.parse_args()
    starts = pnprof.load_starts(a.fstarts, a.binary)
    binary = pnprof.Binary(a.binary)
    done = {}
    for o in a.offsets:
        bounds = pnprof.function_of(starts, o)
        if not bounds:
            print(f"== {o} before the first function")
            continue
        e = done.get(bounds) or done.setdefault(bounds, binary.function(*bounds))
        print(f"== {o} fn {e['fn']} size {bounds[1] - bounds[0]}")
        locs = [l for l in e["locs"] if pnprof.is_app(l)] + [
            l for l in e["locs"] if not pnprof.is_app(l)
        ]
        shown = locs if a.max <= 0 else locs[: a.max]
        for loc in shown:
            print("   loc", loc)
        if len(shown) < len(locs):
            print(f"   ... {len(locs) - len(shown)} more Locations (--max 0 for all)")
        for s in e["strs"]:
            print("   str", s)


if __name__ == "__main__":
    main()
