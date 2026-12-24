#!/usr/bin/env python3
"""The stacks that end in a given leaf (e.g. realpath, getattrlist).

    python3 -I leafstk.py SAMPLE realpath --cache CACHE [--frames 8] [...]

Prints the three commonest stack tails ending in LEAF, each frame with its
first string and Location. For syscall- or allocator-heavy leaves, to find
which app code calls them.
"""
import argparse
import os
import sys

sys.dont_write_bytecode = True  # no __pycache__ beside the scripts
sys.path.append(os.path.dirname(os.path.abspath(__file__)))
import pnprof  # noqa: E402


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    pnprof.add_sample_args(p)
    p.add_argument("leaf", help="text in the leaf frame's symbol")
    pnprof.add_cache_args(p)
    p.add_argument("--frames", type=int, default=8, help="frames of each stack tail")
    a = p.parse_args()
    sample = pnprof.Sample(a.sample, a.image)
    stacks = sample.busy()
    cache = pnprof.open_cache(a, sample, stacks)
    agg = {}
    for c, st, leaf, _ in stacks:
        if a.leaf not in leaf:
            continue
        k = tuple(sample.label(f) for f in st[-a.frames :])
        agg[k] = agg.get(k, 0) + c
    for k, c in sorted(agg.items(), key=lambda x: -x[1])[:3]:
        print(c)
        for x in k:
            e = cache.get(x)
            s = (e.get("strs") or [""])[0][:50]
            locs = e.get("locs") or [""]
            app = [l for l in locs if pnprof.is_app(l)]
            loc = cache.norm((app or locs)[0])[-60:]
            print("   ", x, s, loc)


if __name__ == "__main__":
    main()
