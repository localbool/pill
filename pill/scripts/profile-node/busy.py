#!/usr/bin/env python3
"""The busiest threads of a sample and their hottest stack tails.

    python3 -I busy.py SAMPLE [--threads 6] [--depth 14]

Needs no symbols: frames print as sample wrote them. A first look at which
threads burn CPU (a tokio worker, a blocking pool thread, the main thread).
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
    p.add_argument("--threads", type=int, default=6)
    p.add_argument("--depth", type=int, default=14, help="frames of each stack tail")
    a = p.parse_args()
    sample = pnprof.Sample(a.sample, a.image)
    # A thread blocked in read() is waiting too, at this level.
    threads = {}
    for c, st, _, t in sample.busy(extra_wait=("read  (",)):
        b = threads.setdefault(t, [0, []])
        b[0] += c
        b[1].append((c, [f[:90] for f in st]))
    for t, (b, ls) in sorted(threads.items(), key=lambda x: -x[1][0])[: a.threads]:
        print("==", t, "busy", b)
        agg = {}
        for c, st in ls:
            k = tuple(st[-a.depth :])
            agg[k] = agg.get(k, 0) + c
        for k, c in sorted(agg.items(), key=lambda x: -x[1])[:4]:
            print("  ", c)
            for x in k:
                print("     ", x)


if __name__ == "__main__":
    main()
