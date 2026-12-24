#!/usr/bin/env python3
"""Busy samples by their app call path (the last 5 app frames + leaf).

    python3 -I paths.py SAMPLE --cache CACHE [--filter doc_host.rs] [--top 25]

Each stack becomes the chain of distinct app source locations on it, root
to leaf, shown by file name. --filter keeps the chains naming that text.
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
    p.add_argument("--filter", default="")
    p.add_argument("--top", type=int, default=25)
    a = p.parse_args()
    sample = pnprof.Sample(a.sample, a.image)
    stacks = sample.busy()
    cache = pnprof.open_cache(a, sample, stacks)
    agg = {}
    for c, st, leaf, _ in stacks:
        chain = []
        for f in st:
            o = sample.offset(f)
            app = cache.app(o) if o else None
            if app and (not chain or chain[-1] != app):
                chain.append(app)
        if a.filter and not any(a.filter in x for x in chain):
            continue
        k = " > ".join(x.split("/")[-1] for x in chain[-5:]) + "  ||leaf " + leaf
        agg[k] = agg.get(k, 0) + c
    for k, c in sorted(agg.items(), key=lambda x: -x[1])[: a.top]:
        print(c, k)


if __name__ == "__main__":
    main()
