#!/usr/bin/env python3
"""Writes the Finder layout of Pill's disk image as a .DS_Store, with no Finder.

    dmg-ds-store.py <mounted volume> --volname <name> --app <Pill.app>
        [--background <.background/file>] [--window <w>x<h>] [--origin <x>,<y>]
        [--icon-size <n>] [--text-size <pt>] [--app-at <x>,<y>] [--apps-at <x>,<y>]

Run by make-macos-dmg.sh on the attached read-write image, before it is
converted. It lays out the volume's window the way Finder itself would
record it: icon view, no toolbar, status bar, sidebar or path bar, a <w>x<h>
window, <n>-point icons, the app and the Applications link at the
given centres, and the background picture (a file on the volume, kept by an
alias record so Finder finds it again wherever the image is opened).

--window is the window's whole frame, title bar included (660x452: a
660x420 content area under current macOS's 32-point title bar); --origin
is where Finder first puts it, from the screen's bottom-left (200,300);
--text-size is the icons' names, in points (13). Every place is in points
and none may be negative. The volume's hidden items (.background,
.VolumeIcon.icns, .DS_Store) are placed off the window, so a Finder that
shows hidden files does not drop them among the icons.

Asking Finder over AppleScript to do the same needs a signed-in session and
an Automation grant, which a CI runner has neither of; this writes the same
records directly, so every machine makes the same image. Standard library
only. Exits 2 on a bad argument, 1 when the file cannot be written.
"""

import argparse
import os
import plistlib
import struct
import sys

MAC_EPOCH = -2082844800  # 1904-01-01 in Unix time


def mac_time(unix):
    return max(0, int(unix) - MAC_EPOCH) & 0xFFFFFFFF


# --------------------------------------------------------------- alias v2
def pascal(s, size):
    raw = s.encode("mac_roman", "replace")[: size - 1]
    return bytes([len(raw)]) + raw + b"\0" * (size - 1 - len(raw))


def utf16_tag(s):
    return struct.pack(">H", len(s.encode("utf-16-be")) // 2) + s.encode("utf-16-be")


def alias_record(mount, volname, relpath):
    """A version 2 alias record (what Finder keeps in backgroundImageAlias)
    for <mount>/<relpath>, as it will be found on a volume named <volname>."""
    target = os.path.join(mount, relpath)
    folder = os.path.dirname(target)
    st_t, st_f, st_v = os.stat(target), os.stat(folder), os.stat(mount)
    # CNIDs are 32-bit; an inode from another file system may not be.
    folder_id, target_id = st_f.st_ino & 0xFFFFFFFF, st_t.st_ino & 0xFFFFFFFF
    vol_date = mac_time(getattr(st_v, "st_birthtime", st_v.st_mtime))
    crdate = mac_time(getattr(st_t, "st_birthtime", st_t.st_mtime))
    filename = os.path.basename(target)
    foldername = os.path.basename(folder)
    body = struct.pack(
        ">h28sI2shI64sII4s4shhI2s10s",
        0,  # kind: a file
        pascal(volname, 28),
        vol_date,
        b"H+",
        5,  # an ejectable disk
        folder_id,  # the parent folder's CNID (its inode on HFS+)
        pascal(filename, 64),
        target_id,
        crdate,
        b"\0\0\0\0",
        b"\0\0\0\0",
        -1,
        -1,
        0,
        b"\0\0",
        b"\0" * 10,
    )
    parts = relpath.split("/")
    tags = [
        (0, foldername.encode("mac_roman", "replace")),
        (1, struct.pack(">I", folder_id)),
        (2, (volname + ":" + ":".join(parts)).encode("mac_roman", "replace")),
        (14, utf16_tag(filename)),
        (15, utf16_tag(volname)),
        (18, ("/" + relpath).encode("utf-8")),
        (19, ("/Volumes/" + volname).encode("utf-8")),
    ]
    for tag, data in tags:
        body += struct.pack(">hh", tag, len(data)) + data
        if len(data) & 1:
            body += b"\0"
    body += struct.pack(">hh", -1, 0)
    return struct.pack(">4shh", b"\0\0\0\0", len(body) + 8, 2) + body


# ------------------------------------------------------------- .DS_Store
def record(name, code, kind, value):
    out = struct.pack(">I", len(name.encode("utf-16-be")) // 2) + name.encode("utf-16-be")
    out += code + kind
    if kind == b"blob":
        out += struct.pack(">I", len(value)) + value
    elif kind == b"long":
        out += struct.pack(">I", value)
    elif kind == b"type":
        out += value
    elif kind == b"bool":
        out += bytes([1 if value else 0])
    else:
        raise ValueError(kind)
    return out


def ds_store(records):
    """A buddy-allocated .DS_Store holding <records> ((name, code, kind,
    value)) in one leaf node, the way Finder lays out a small one."""
    records = sorted(records, key=lambda r: (r[0].lower(), r[1]))
    node = struct.pack(">II", 0, len(records)) + b"".join(record(*r) for r in records)
    if len(node) > 4096:
        raise ValueError("too many records for one node")

    # Blocks (offsets from byte 4 of the file): the 32-byte header at 0,
    # the DSDB block at 0x20, the allocator's root at 0x800 (2 KiB) and
    # the node at 0x1000 (4 KiB). Every other buddy is free.
    root_off, dsdb_off, node_off = 0x800, 0x20, 0x1000
    addresses = [root_off | 11, dsdb_off | 5, node_off | 12]
    dsdb = struct.pack(">IIIII", 2, 0, len(records), 1, 0x1000)
    free = {k: [] for k in range(32)}
    for k in list(range(6, 11)) + list(range(13, 31)):
        free[k] = [1 << k]

    root = struct.pack(">II", len(addresses), 0)
    root += b"".join(struct.pack(">I", a) for a in addresses)
    root += b"\0" * (4 * (256 - len(addresses)))
    root += struct.pack(">I", 1) + bytes([4]) + b"DSDB" + struct.pack(">I", 1)
    for k in range(32):
        root += struct.pack(">I", len(free[k])) + b"".join(struct.pack(">I", o) for o in free[k])
    assert len(root) <= 2048

    body = bytearray(0x2000)
    header = struct.pack(">4sIII16s", b"Bud1", root_off, 2048, root_off,
                         b"\x00\x00\x10\x0c\x00\x00\x00\x87\x00\x00\x20\x0b\x00\x00\x00\x00")
    body[0:len(header)] = header
    body[dsdb_off:dsdb_off + len(dsdb)] = dsdb
    body[root_off:root_off + len(root)] = root
    body[node_off:node_off + len(node)] = node
    return struct.pack(">I", 1) + bytes(body)


def point(text):
    x, _, y = text.partition(",")
    x, y = int(x), int(y)
    if not (0 <= x < 1 << 31 and 0 <= y < 1 << 31):
        raise ValueError(f"{text} is not a place in the window")
    return x, y

# Where the volume's hidden items go: right of the 660-point window, out of
# its sight even when Finder shows hidden files.
HIDDEN = {".background": (900, 100), ".DS_Store": (1000, 100), ".VolumeIcon.icns": (1100, 100)}


def main(argv):
    p = argparse.ArgumentParser(prog="dmg-ds-store.py")
    p.add_argument("mount")
    p.add_argument("--volname", required=True)
    p.add_argument("--app", required=True)
    p.add_argument("--background")
    p.add_argument("--window", default="660x452")
    p.add_argument("--origin", default="200,300")
    p.add_argument("--icon-size", type=int, default=128)
    p.add_argument("--text-size", type=float, default=13.0)
    p.add_argument("--app-at", default="180,208")
    p.add_argument("--apps-at", default="480,208")
    try:
        a = p.parse_args(argv)
        w, _, h = a.window.partition("x")
        w, h = int(w), int(h)
        ox, oy = point(a.origin)
        app_at, apps_at = point(a.app_at), point(a.apps_at)
        if not (0 < w < 1 << 15 and 0 < h < 1 << 15 and 0 < a.icon_size <= 512):
            raise ValueError("a size must be positive")
    except (SystemExit, ValueError) as e:
        if isinstance(e, ValueError):
            print(f"dmg-ds-store: {e}", file=sys.stderr)
        return 2
    if not os.path.isdir(a.mount):
        print(f"dmg-ds-store: {a.mount} is not a folder", file=sys.stderr)
        return 2
    for name in (a.app, "Applications"):
        if not os.path.lexists(os.path.join(a.mount, name)):
            print(f"dmg-ds-store: {name} is not on the volume", file=sys.stderr)
            return 2
    if a.background and not os.path.isfile(os.path.join(a.mount, a.background)):
        print(f"dmg-ds-store: {a.background} is not on the volume", file=sys.stderr)
        return 2

    # The window's frame: Finder keeps the content size, which is what the
    # background picture is drawn into.
    bwsp = {
        "ContainerShowSidebar": False,
        "PreviewPaneVisibility": False,
        "ShowPathbar": False,
        "ShowSidebar": False,
        "ShowStatusBar": False,
        "ShowTabView": False,
        "ShowToolbar": False,
        "SidebarWidth": 0,
        "ViewStyle": "icnv",
        "WindowBounds": "{{%d, %d}, {%d, %d}}" % (ox, oy, w, h),
    }
    icvp = {
        "viewOptionsVersion": 1,
        "arrangeBy": "none",
        "backgroundColorBlue": 1.0,
        "backgroundColorGreen": 1.0,
        "backgroundColorRed": 1.0,
        "backgroundType": 0,
        "gridOffsetX": 0.0,
        "gridOffsetY": 0.0,
        "gridSpacing": 100.0,
        "iconSize": float(a.icon_size),
        "labelOnBottom": True,
        "scrollPositionX": 0.0,
        "scrollPositionY": 0.0,
        "showIconPreview": False,
        "showItemInfo": False,
        "textSize": a.text_size,
    }
    if a.background:
        icvp["backgroundType"] = 2
        icvp["backgroundImageAlias"] = alias_record(a.mount, a.volname, a.background)

    def iloc(x, y):
        return struct.pack(">II", x, y) + b"\xff\xff\xff\xff\xff\xff\x00\x00"

    records = [
        (".", b"bwsp", b"blob", plistlib.dumps(bwsp, fmt=plistlib.FMT_BINARY)),
        (".", b"icvp", b"blob", plistlib.dumps(icvp, fmt=plistlib.FMT_BINARY)),
        (".", b"vSrn", b"long", 1),
        (".", b"vstl", b"type", b"icnv"),
        (a.app, b"Iloc", b"blob", iloc(*app_at)),
        ("Applications", b"Iloc", b"blob", iloc(*apps_at)),
    ]
    for name, (x, y) in HIDDEN.items():
        if name == ".DS_Store" or os.path.lexists(os.path.join(a.mount, name)):
            records.append((name, b"Iloc", b"blob", iloc(x, y)))
    try:
        data = ds_store(records)
        with open(os.path.join(a.mount, ".DS_Store"), "wb") as f:
            f.write(data)
    except (OSError, ValueError, struct.error) as e:
        print(f"dmg-ds-store: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
