#!/usr/bin/env python3
"""Share of busy samples with a given function anywhere on the stack.

    python3 -I infn.py SAMPLE --fstarts FSTARTS evict=0x1f79b34 [name=0xFN ...]

0xFN is the function's start offset (the 'fn' sym.py prints) in the
sampled binary; any other offset is refused with the start of the function
it falls in. Inclusive: a sample counts once however often the function is
on its stack. Needs only the sample and the function starts of the sampled
binary.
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
    p.add_argument("--fstarts", required=True, help="function starts of the sampled binary")
    p.add_argument("--binary", help="made into --fstarts when that is missing")
    p.add_argument("functions", nargs="+", metavar="name=0xFN")
    a = p.parse_args()
    sample = pnprof.Sample(a.sample, a.image)
    starts = pnprof.load_starts(a.fstarts, a.binary)
    wanted = []
    for arg in a.functions:
        name, _, fn = arg.partition("=")
        try:
            off = int(fn, 16)
        except ValueError:
            p.error(f"{arg}: want name=0xFN")
        b = pnprof.function_of(starts, hex(off))
        if b is None:
            raise SystemExit(f"{name}: {hex(off)} is before the first function start in {a.fstarts}")
        if b[0] != off:
            raise SystemExit(
                f"{name}: {hex(off)} is not a function start (inside fn {hex(b[0])}..{hex(b[1])}). "
                f"Pass {name}={hex(b[0])} if that is the function you mean, after checking it "
                "with sym.py: offsets from another build name other functions."
            )
        wanted.append((name, hex(off)))
    stacks = sample.busy()
    fns = {}
    for c, st, _, _ in stacks:
        for f in st:
            o = sample.offset(f)
            if o and o not in fns:
                b = pnprof.function_of(starts, o)
                fns[o] = hex(b[0]) if b else None
    tot = sum(c for c, _, _, _ in stacks)
    if not tot:
        print("# no busy samples: every leaf is a wait")
    for name, fn in wanted:
        n = sum(c for c, st, _, _ in stacks if any(fns.get(sample.offset(f)) == fn for f in st))
        share = f"{100 * n / tot:.1f}%" if tot else "n/a"
        print(f"{name}: {n} / {tot} busy = {share}")


if __name__ == "__main__":
    main()
