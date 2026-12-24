"""Fail unless a .wasm module is single-threaded: its memory is not shared,
it imports no shared memory, and its target features name neither atomics
nor shared memory."""
import sys

data = open(sys.argv[1], "rb").read()
assert data[:4] == b"\0asm", "not a wasm module"


def leb(buf, i):
    result = shift = 0
    while True:
        b = buf[i]
        i += 1
        result |= (b & 0x7F) << shift
        shift += 7
        if not b & 0x80:
            return result, i


def name(buf, i):
    n, i = leb(buf, i)
    return buf[i : i + n].decode(), i + n


memories = []
features = []
i = 8
while i < len(data):
    sid = data[i]
    size, i = leb(data, i + 1)
    body = data[i : i + size]
    if sid == 5:  # memory section
        count, j = leb(body, 0)
        for _ in range(count):
            memories.append(("defined", body[j]))
            flags = body[j]
            j += 1
            _, j = leb(body, j)
            if flags & 1:
                _, j = leb(body, j)
    elif sid == 2:  # imports
        count, j = leb(body, 0)
        for _ in range(count):
            _, j = name(body, j)
            _, j = name(body, j)
            kind = body[j]
            j += 1
            if kind == 0:
                _, j = leb(body, j)
            elif kind == 1:
                j += 1
                flags = body[j]
                j += 1
                _, j = leb(body, j)
                if flags & 1:
                    _, j = leb(body, j)
            elif kind == 2:
                flags = body[j]
                memories.append(("imported", flags))
                j += 1
                _, j = leb(body, j)
                if flags & 1:
                    _, j = leb(body, j)
            elif kind == 3:
                j += 2
            else:
                j += 2
    elif sid == 0:
        cname, j = name(body, 0)
        if cname == "target_features":
            count, j = leb(body, j)
            for _ in range(count):
                prefix = chr(body[j])
                feat, j = name(body, j + 1)
                features.append(prefix + feat)
    i += size

shared = [m for m in memories if m[1] & 2]
bad = [f for f in features if f[1:] in ("atomics", "shared-memory") and f[0] in "+="]
print(f"memories={memories} target_features={features}")
if shared or bad or not memories:
    sys.exit(f"FAIL: shared={shared} threaded features={bad}")
print("wasm: single-threaded (unshared memory, no atomics)")
