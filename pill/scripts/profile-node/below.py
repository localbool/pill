#!/usr/bin/env python3
"""What runs below a source location: the callee chains under it.

    python3 -I below.py SAMPLE crates/engine/src/doc_host.rs --cache CACHE [...]

TARGET is a prefix of the file:lines symall.py prints. For each busy stack
with such a frame, the (up to 6) frames under its innermost one are the key.
Tells a function's own loop from the calls it makes.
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
    p.add_argument("target", help="file[:lines] prefix, as symall.py prints it")
    pnprof.add_cache_args(p)
    p.add_argument("--top", type=int, default=15)
    a = p.parse_args()
    sample = pnprof.Sample(a.sample, a.image)
    stacks = sample.busy()
    cache = pnprof.open_cache(a, sample, stacks)
    agg = {}
    for c, st, _, _ in stacks:
        idx = None
        for i, f in enumerate(st):
            o = sample.offset(f)
            if o and (cache.app(o) or "").startswith(a.target):
                idx = i
        if idx is None:
            continue
        tail = []
        for f in st[idx + 1 :]:
            o = sample.offset(f)
            tail.append(cache.describe(o) if o else sample.label(f))
        k = " > ".join(tail[:6])
        agg[k] = agg.get(k, 0) + c
    if not agg:
        print(f"# no frame matched {a.target} (check --src-root)")
    for k, c in sorted(agg.items(), key=lambda x: -x[1])[: a.top]:
        print(c, k)


if __name__ == "__main__":
    main()
