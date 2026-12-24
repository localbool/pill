"""Open every document the Node smoke test wrote with independent readers:
what Pill Office writes must read elsewhere, edits included."""
import pathlib
import sys

import docx
import openpyxl
import pptx

root = pathlib.Path(sys.argv[1])
seen = 0
for path in sorted(root.iterdir()):
    if path.suffix == ".xlsx":
        wb = openpyxl.load_workbook(path)
        detail = {ws.title: [[c.value for c in row] for row in ws.iter_rows(max_row=3, max_col=3)] for ws in wb.worksheets}
    elif path.suffix == ".docx":
        detail = [p.text for p in docx.Document(path).paragraphs]
    elif path.suffix == ".pptx":
        deck = pptx.Presentation(path)
        detail = [[s.text_frame.text for s in slide.shapes if s.has_text_frame] for slide in deck.slides]
    else:
        continue
    seen += 1
    print(f"opened {path.name}: {detail}")
if seen < 6:
    sys.exit(f"FAIL: expected 6 documents, opened {seen}")
