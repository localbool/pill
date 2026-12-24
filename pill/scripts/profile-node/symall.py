#!/usr/bin/env python3
"""Bucket a sample's busy leaves by the nearest frame with app source.

    python3 -I symall.py SAMPLE --cache CACHE [--binary BIN --fstarts FSTARTS]
                         [--src-root /build] [--top 30]

Each non-wait leaf is charged to the innermost pill-node frame whose
function holds Locations from the app's own source (not /cargo/registry or
/rustc/), shown as file:lines. 'None' is time with no such frame on the
stack (runtime, allocator, syscalls under std). Symbolizes offsets missing
from CACHE when --binary is given and saves them.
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
    pnprof.add_cache_args(p)
    p.add_argument("--top", type=int, default=30)
    a = p.parse_args()
    sample = pnprof.Sample(a.sample, a.image)
    stacks = sample.busy()
    cache = pnprof.open_cache(a, sample, stacks)
    agg, tot = {}, 0
    for c, st, _, _ in stacks:
        tot += c
        key = None
        for f in reversed(st):
            o = sample.offset(f)
            if o and cache.app(o):
                key = cache.app(o)
                break
        agg[key] = agg.get(key, 0) + c
    print("total busy", tot)
    for k, c in sorted(agg.items(), key=lambda x: -x[1])[: a.top]:
        print(f"{c:6d} {100 * c / tot:5.1f}%  {k}")


if __name__ == "__main__":
    main()
