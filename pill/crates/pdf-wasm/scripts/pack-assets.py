#!/usr/bin/env python3
"""Pack the engine's standard fonts and CMaps from a Darkline checkout at the
pinned revision into assets/, as reader-core's browser install reads them:

  standard-fonts.bin  b"DLF1", fourteen little-endian u32 lengths, then the
                      fourteen Foxit Type 1 fonts in hayro-font's
                      StandardFont order (vendor/hayro-font/assets)
  cmaps.brotli        hayro-cmap's bundle as is (vendor/hayro-cmap/assets)

and the text faces, each its publisher's own TTF, byte for byte, only
zlib-compressed:

  LiberationSans-Regular.ttf.z  form fields' words, compiled in (src/fields.rs)
  Vazirmatn-Regular.ttf.z       the same
  stamp-fonts/*.ttf.z           the twenty faces stamps are drawn in, under the
                                names reader-ops asks for (BUNDLED_FILES).
                                verify.sh copies them beside the module; they
                                are not compiled in.

Never take a face from Darkline's crates/ops/fonts: those are cut down
(pyftsubset, no hinting), and the SIL OFL 1.1 (section 3) lets no modified
version keep a Reserved Font Name ("Liberation", "Carlito"). Every TTF and
licence is held to its publisher's sha256 below.

  python3 -I scripts/pack-assets.py DARKLINE VAZIRMATN_ZIP LIBERATION_TGZ GOOGLE_FONTS
      DARKLINE        a checkout at 4f4f23da47df2237f3922386529af3288b98d0f4
      VAZIRMATN_ZIP   github.com/rastikerdar/vazirmatn v33.003,
                      vazirmatn-v33.003.zip
      LIBERATION_TGZ  github.com/liberationfonts/liberation-fonts 2.1.5,
                      liberation-fonts-ttf-2.1.5.tar.gz
      GOOGLE_FONTS    a checkout of github.com/google/fonts at
                      13c010f766052c13fa9cc8c656008cee55fb4775
                      (ofl/carlito and ofl/caladea are all it needs)

  python3 -I scripts/pack-assets.py --check
      Packs nothing: fails unless the faces and licences in assets/ are exactly
      those, unmodified (verify.sh runs it). Offline.
"""
import hashlib
import pathlib
import shutil
import struct
import sys
import tarfile
import zipfile
import zlib

ORDER = [
    "FoxitSans", "FoxitSansBold", "FoxitSansItalic", "FoxitSansBoldItalic",
    "FoxitFixed", "FoxitFixedBold", "FoxitFixedItalic", "FoxitFixedBoldItalic",
    "FoxitSerif", "FoxitSerifBold", "FoxitSerifItalic", "FoxitSerifBoldItalic",
    "FoxitDingbats", "FoxitSymbol",
]

VAZIRMATN_ZIP = "0a9afd41967e6f57096a56a181a23f81a2b999b62f1f2a4e4b26736580854fdb"
LIBERATION_TGZ = "7191c669bf38899f73a2094ed00f7b800553364f90e2637010a69c0e268f25d0"

# The publishers' TTFs, by sha256.
TTF = {
    "LiberationSans-Regular": "76d04c18ea243f426b7de1f3ad208e927008f961dc5945e5aad352d0dfde8ee8",
    "LiberationSans-Bold": "788abee4c806d660e8aee46689dd8540cd4bb98da03dcc9d171ce3efd99a9173",
    "LiberationSans-Italic": "e5bae5c4cde31f22142753855f4f8fb86da6ff39955ed3c0a11248b0d16948b0",
    "LiberationSans-BoldItalic": "698da70fc191cc5f33ad4d6d3fe830fe4624b898ea2e3169955928b7c491f1ee",
    "LiberationSerif-Regular": "058ea80864aef09a23f45cbec2bb5400bc3dfbdea01c3f10538a21fcb497fb74",
    "LiberationSerif-Bold": "d754ba427cfe0bca54ae052384baa8f842da5bd6550ad4da024ac441e7a7d5ce",
    "LiberationSerif-Italic": "0e3dea9f8d613e006ccfa62201f33e265d19167bd0907725c3e145368b04fc2e",
    "LiberationSerif-BoldItalic": "f17db8af71e24d2066b587546021d4f0b296be389512b658dec3c09affeb11a7",
    "LiberationMono-Regular": "f2b83c763e8afd21709333370bed4774337fae82267937e2b5aea7e2fbd922c1",
    "LiberationMono-Bold": "bd62a0672d0b9b6710b01df434c80ad54fa5f0835207eb7b17b7a761463067bb",
    "LiberationMono-Italic": "605c01c711b44480a7508d349dfbf3264e81fa43d69e61cfa7d10b86e764c4d1",
    "LiberationMono-BoldItalic": "79451f3c09fe25116098853b7a2ca6e2436220ccc11af022979adbcf195be130",
    "Carlito-Regular": "f6418f708baede9789daef5d458c0f53d2a888af9820e8062934e504fedc6595",
    "Carlito-Bold": "bb5d20f79b82599ec72983597437373a80f2d2085fa91fc144fd74e876a594db",
    "Carlito-Italic": "0b019225e58d702bfedcbd35c21696769f8ee115cb6343f84c2f240312450d1c",
    "Carlito-BoldItalic": "b32928186c119599e03ca6a1ffc680fdcb7fac95772f4b95d989cf6cd3861517",
    "Caladea-Regular": "f1e899278b7b4491aba5b6a8253c4b04c050cc59b21865be5c37559a775153cd",
    "Caladea-Bold": "ae3cb2dcbc925809dd29d2a44e9802211cab66be541bacbfc9c08c74b27c3742",
    "Caladea-Italic": "4359a8e24f748b6447b1ff6d7a174febe70961d29f8bb8634b56dacd740a3deb",
    "Caladea-BoldItalic": "ccabaa7b7e2fdf253d2b1a5fa699dd8a3df8d835a9eb285ad82631a677eb76c0",
    "Vazirmatn-Regular": "b69fd4c680b8f3f225feabcc655a2c585d97627b8f5f5c0f9985e894069f3a56",
}

# Their licences, verbatim, by sha256.
LICENSE = {
    "Liberation": "93fed46019c38bbe566b479d22148e2e8a1e85ada614accb0211c37b2c61c19b",
    "Carlito": "58402f82a7c332a700294988fe7554fbb0a63a8d27ccc1ee3bbc640311990a00",
    "Caladea": "ccdab61d371d8c8683a128a92cd7d498dbdb1d37689f7cb21f1bf6b16658d213",
    "Vazirmatn": "17e355067c8284f47743a1ee3b1ef7ff684ff0601eda357f9353b10b3016ab31",
}

# assets/ in full, but for the fonts and CMaps from Darkline.
FORM = ["LiberationSans-Regular", "Vazirmatn-Regular"]
STAMP = [face for face in TTF if face != "Vazirmatn-Regular"]
FACES = {f"{face}.ttf.z": TTF[face] for face in FORM} | {f"stamp-fonts/{face}.ttf.z": TTF[face] for face in STAMP}
LICENSES = {f"LICENSE-{family}.txt": LICENSE[family] for family in ["Liberation", "Vazirmatn"]} | {
    f"stamp-fonts/LICENSE-{family}.txt": LICENSE[family] for family in ["Caladea", "Carlito", "Liberation"]
}

out = pathlib.Path(__file__).resolve().parent.parent / "assets"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def pinned(data, want, what):
    if sha256(data) != want:
        sys.exit(f"FAIL: {what} is not the publisher's file: sha256 {sha256(data)}, not {want}")
    return data


def check():
    """assets/ holds each face and licence as published, and no other face."""
    for name, want in FACES.items():
        try:
            face = zlib.decompress((out / name).read_bytes())
        except (OSError, zlib.error) as e:
            sys.exit(f"FAIL: assets/{name}: {e}")
        pinned(face, want, f"assets/{name}, inflated,")
    for name, want in LICENSES.items():
        try:
            text = (out / name).read_bytes()
        except OSError as e:
            sys.exit(f"FAIL: assets/{name}: {e}")
        pinned(text, want, f"assets/{name}")
    held = {p.relative_to(out).as_posix() for p in out.rglob("*.ttf*")}
    held |= {p.relative_to(out).as_posix() for p in (out / "stamp-fonts").rglob("*") if not p.name.startswith(".")}
    if extra := sorted(held - FACES.keys() - LICENSES.keys()):
        sys.exit(f"FAIL: assets/ has files with no pin: {', '.join(extra)}")
    print(f"fonts: {len(FACES)} faces and {len(LICENSES)} licences are their publishers' files, unmodified")


def pack(darkline, vazirmatn, liberation, google):
    ttf, licenses = {}, {}
    pinned(vazirmatn.read_bytes(), VAZIRMATN_ZIP, vazirmatn)
    with zipfile.ZipFile(vazirmatn) as z:
        ttf["Vazirmatn-Regular"] = z.read("fonts/ttf/Vazirmatn-Regular.ttf")
        licenses["Vazirmatn"] = z.read("OFL.txt")
    pinned(liberation.read_bytes(), LIBERATION_TGZ, liberation)
    with tarfile.open(liberation) as t:
        for face in TTF:
            if face.startswith("Liberation"):
                ttf[face] = t.extractfile(f"liberation-fonts-ttf-2.1.5/{face}.ttf").read()
        licenses["Liberation"] = t.extractfile("liberation-fonts-ttf-2.1.5/LICENSE").read()
    for family in ["Carlito", "Caladea"]:
        folder = google / "ofl" / family.lower()
        for face in TTF:
            if face.startswith(f"{family}-"):
                ttf[face] = (folder / f"{face}.ttf").read_bytes()
        licenses[family] = (folder / "OFL.txt").read_bytes()
    # All of them checked before any is written.
    for face, want in TTF.items():
        pinned(ttf[face], want, f"{face}.ttf")
    for family, want in LICENSE.items():
        pinned(licenses[family], want, f"{family}'s licence")

    shutil.rmtree(out / "stamp-fonts", ignore_errors=True)
    (out / "stamp-fonts").mkdir(parents=True)
    for name in FACES:
        (out / name).write_bytes(zlib.compress(ttf[pathlib.Path(name).name.removesuffix(".ttf.z")], 9))
    for name in LICENSES:
        family = pathlib.Path(name).stem.removeprefix("LICENSE-")
        (out / name).write_bytes(licenses[family])

    fonts = [(darkline / "vendor/hayro-font/assets" / f"{n}.pfb").read_bytes() for n in ORDER]
    packed = b"DLF1" + b"".join(struct.pack("<I", len(f)) for f in fonts) + b"".join(fonts)
    (out / "standard-fonts.bin").write_bytes(packed)
    shutil.copyfile(darkline / "vendor/hayro-cmap/assets/cmaps.brotli", out / "cmaps.brotli")
    shutil.copyfile(darkline / "vendor/hayro-font/assets/LICENSE_FOXIT", out / "LICENSE-standard-fonts.txt")
    shutil.copyfile(darkline / "vendor/hayro-cmap/assets/LICENSE.txt", out / "LICENSE-cmaps.txt")
    with open(out / "SHA256SUMS", "w") as s:
        for name in ["standard-fonts.bin", "cmaps.brotli", *FACES]:
            s.write(f"{sha256((out / name).read_bytes())}  {name}\n")
    print((out / "SHA256SUMS").read_text(), end="")


if sys.argv[1:] == ["--check"]:
    check()
elif len(sys.argv) == 5:
    pack(*map(pathlib.Path, sys.argv[1:]))
    check()
else:
    sys.exit("usage: pack-assets.py DARKLINE VAZIRMATN_ZIP LIBERATION_TGZ GOOGLE_FONTS | --check")
