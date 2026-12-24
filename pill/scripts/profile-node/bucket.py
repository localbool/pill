#!/usr/bin/env python3
"""Bucket busy leaves by a slice of their stack, plus the hottest leaves.

    python3 -I bucket.py SAMPLE [--skip 10] [--frames 3]

Each stack is the binary's offsets (other images by symbol), thread line
left out. --skip drops the generic prefix (start, tokio's worker loop),
--frames is how many frames after it make the key. Needs no symbols; feed
the offsets it prints to sym.py.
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
    p.add_argument("--skip", type=int, default=10, help="frames to drop from the root")
    p.add_argument("--frames", type=int, default=3, help="frames after them that make the key")
    p.add_argument("--top", type=int, default=25)
    a = p.parse_args()
    sample = pnprof.Sample(a.sample, a.image)
    agg, leaves, tot = {}, {}, 0
    for c, st, _, _ in sample.busy():
        tot += c
        labels = [sample.label(f) for f in st]
        k = " > ".join(labels[a.skip : a.skip + a.frames])
        agg[k] = agg.get(k, 0) + c
        leaves[labels[-1]] = leaves.get(labels[-1], 0) + c
    print("total busy samples", tot)
    for k, c in sorted(agg.items(), key=lambda x: -x[1])[: a.top]:
        print(c, k)
    print("--- leaves")
    for k, c in sorted(leaves.items(), key=lambda x: -x[1])[:15]:
        print(c, k)


if __name__ == "__main__":
    main()
