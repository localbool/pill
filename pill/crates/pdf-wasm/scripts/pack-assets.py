#!/usr/bin/env python3
"""Pack the engine's standard fonts and CMaps from a Darkline checkout at the
pinned revision into assets/, as reader-core's browser install reads them:

  standard-fonts.bin  b"DLF1", fourteen little-endian u32 lengths, then the
                      fourteen Foxit Type 1 fonts in hayro-font's
                      StandardFont order (vendor/hayro-font/assets)
  cmaps.brotli        hayro-cmap's bundle as is (vendor/hayro-cmap/assets)

and the faces form fields' words are drawn in where the form's own font lacks
them (src/fields.rs), zlib-compressed, their fonts unmodified:

  LiberationSans-Regular.ttf.z  as reader-ops bundles it (crates/ops/fonts)
  Vazirmatn-Regular.ttf.z       from Vazirmatn 33.003's release zip

  python3 -I scripts/pack-assets.py /path/to/darkline /path/to/vazirmatn-v33.003.zip
                                    # at 4f4f23da…
"""
import hashlib
import pathlib
import shutil
import struct
import sys
import zipfile
import zlib

ORDER = [
    "FoxitSans", "FoxitSansBold", "FoxitSansItalic", "FoxitSansBoldItalic",
    "FoxitFixed", "FoxitFixedBold", "FoxitFixedItalic", "FoxitFixedBoldItalic",
    "FoxitSerif", "FoxitSerifBold", "FoxitSerifItalic", "FoxitSerifBoldItalic",
    "FoxitDingbats", "FoxitSymbol",
]

VAZIRMATN_ZIP = "0a9afd41967e6f57096a56a181a23f81a2b999b62f1f2a4e4b26736580854fdb"

darkline = pathlib.Path(sys.argv[1])
vazirmatn = pathlib.Path(sys.argv[2])
if hashlib.sha256(vazirmatn.read_bytes()).hexdigest() != VAZIRMATN_ZIP:
    sys.exit(f"{vazirmatn} is not Vazirmatn 33.003's release")
out = pathlib.Path(__file__).resolve().parent.parent / "assets"
out.mkdir(exist_ok=True)
fonts = [(darkline / "vendor/hayro-font/assets" / f"{n}.pfb").read_bytes() for n in ORDER]
packed = b"DLF1" + b"".join(struct.pack("<I", len(f)) for f in fonts) + b"".join(fonts)
(out / "standard-fonts.bin").write_bytes(packed)
shutil.copyfile(darkline / "vendor/hayro-cmap/assets/cmaps.brotli", out / "cmaps.brotli")
shutil.copyfile(darkline / "vendor/hayro-font/assets/LICENSE_FOXIT", out / "LICENSE-standard-fonts.txt")
shutil.copyfile(darkline / "vendor/hayro-cmap/assets/LICENSE.txt", out / "LICENSE-cmaps.txt")
shutil.copyfile(darkline / "crates/ops/fonts/LiberationSans-Regular.ttf.z", out / "LiberationSans-Regular.ttf.z")
shutil.copyfile(darkline / "crates/ops/fonts/LICENSE-Liberation.txt", out / "LICENSE-Liberation.txt")
with zipfile.ZipFile(vazirmatn) as z:
    face = z.read("fonts/ttf/Vazirmatn-Regular.ttf")
    (out / "Vazirmatn-Regular.ttf.z").write_bytes(zlib.compress(face, 9))
    (out / "LICENSE-Vazirmatn.txt").write_bytes(z.read("OFL.txt"))
with open(out / "SHA256SUMS", "w") as s:
    for name in ["standard-fonts.bin", "cmaps.brotli", "LiberationSans-Regular.ttf.z", "Vazirmatn-Regular.ttf.z"]:
        s.write(f"{hashlib.sha256((out / name).read_bytes()).hexdigest()}  {name}\n")
print((out / "SHA256SUMS").read_text(), end="")
