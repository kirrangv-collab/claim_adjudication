"""Build the sample documents used to try and test document upload.

Writes small, synthetic files to data/sample_documents/:

* policy_ncd_80_9_perimetry.txt   - real CMS NCD 80.9 text (public domain)
* policy_ncd_80_6_photography.pdf - real CMS NCD 80.6 text as a text-based PDF
* clinical_note_glaucoma.pdf      - synthetic multi-section clinical note
* clinical_note_family_history.docx - synthetic note where glaucoma appears only
                                      in the family history

The PDF and DOCX writers are deliberately minimal (no extra dependencies) and
are reused by tests/test_documents.py.

Usage (from the project root):
    python scripts/build_sample_documents.py
"""
from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "data" / "sample_documents"
SECTIONS = ROOT / "data" / "processed" / "ncd_eye_policy_sections.json"


def _pdf_escape(text: str) -> str:
    ascii_text = text.encode("latin-1", "replace").decode("latin-1")
    return ascii_text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def make_pdf(pages: list[list[str]]) -> bytes:
    """A minimal text-based PDF: one Helvetica text block per page, one line per entry."""
    objects: list[bytes] = []
    page_ids = [3 + 2 * i for i in range(len(pages))]
    font_id = 3 + 2 * len(pages)
    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    kids = " ".join(f"{pid} 0 R" for pid in page_ids)
    objects.append(f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>".encode())
    for lines in pages:
        content_id = len(objects) + 2
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {content_id} 0 R "
            f"/Resources << /Font << /F1 {font_id} 0 R >> >> >>".encode()
        )
        body = ["BT", "/F1 11 Tf", "14 TL", "56 740 Td"]
        for line in lines:
            body.append(f"({_pdf_escape(line)}) Tj T*")
        body.append("ET")
        stream = "\n".join(body).encode("latin-1")
        objects.append(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
    objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")

    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(out.tell())
        out.write(f"{number} 0 obj\n".encode() + body + b"\nendobj\n")
    xref = out.tell()
    out.write(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode())
    for offset in offsets:
        out.write(f"{offset:010d} 00000 n \n".encode())
    out.write(f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    return out.getvalue()


def make_docx(paragraphs: list[str]) -> bytes:
    """A minimal Word document that Word, LibreOffice and the upload endpoint can open."""
    body = "".join(
        f'<w:p><w:r><w:t xml:space="preserve">{escape(p)}</w:t></w:r></w:p>' for p in paragraphs
    )
    document = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"<w:body>{body}</w:body></w:document>"
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/word/document.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        "</Types>"
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" '
        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
        'Target="word/document.xml"/></Relationships>'
    )
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("[Content_Types].xml", content_types)
        archive.writestr("_rels/.rels", rels)
        archive.writestr("word/document.xml", document)
    return out.getvalue()


def wrap(text: str, width: int = 88) -> list[str]:
    lines, current = [], ""
    for word in text.split():
        if current and len(current) + 1 + len(word) > width:
            lines.append(current)
            current = word
        else:
            current = f"{current} {word}".strip()
    return lines + ([current] if current else [])


GLAUCOMA_NOTE = [
    "SYNTHETIC CLINICAL NOTE - research example, not a real patient",
    "",
    "Chief complaint: gradual loss of peripheral vision in both eyes over the last year, noticed while driving",
    "at night.",
    "Exam: intraocular pressure 27 mmHg right eye and 25 mmHg left eye; cup-to-disc ratio 0.8 with inferior",
    "rim thinning.",
    "Assessment: primary open-angle glaucoma, both eyes.",
    "Plan: computer enhanced perimetry ordered to assess the visual fields; start topical therapy and follow",
    "up in four weeks.",
    "Family history: mother has cataract.",
    "Past medical history: no diabetic retinopathy.",
]

FAMILY_HISTORY_NOTE = [
    "SYNTHETIC CLINICAL NOTE - research example, not a real patient",
    "Chief complaint: routine eye examination, no visual complaints.",
    "Exam: optic nerves healthy; intraocular pressure 15 mmHg in both eyes.",
    "Plan: computer enhanced perimetry requested by the patient.",
    "Family history: father has glaucoma.",
]


def build() -> list[Path]:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    sections = {s["ncd_section"]: s["policy_text"] for s in json.loads(SECTIONS.read_text(encoding="utf-8"))["sections"]}
    files = {
        "policy_ncd_80_9_perimetry.txt": (sections["80.9"] + "\n").encode("utf-8"),
        "policy_ncd_80_6_photography.pdf": make_pdf([wrap(sections["80.6"])]),
        "clinical_note_glaucoma.pdf": make_pdf([GLAUCOMA_NOTE]),
        "clinical_note_family_history.docx": make_docx(FAMILY_HISTORY_NOTE),
    }
    written = []
    for name, data in files.items():
        path = OUT_DIR / name
        path.write_bytes(data)
        written.append(path)
    return written


if __name__ == "__main__":
    for path in build():
        print(f"Wrote {path.relative_to(ROOT)} ({path.stat().st_size} bytes)")
