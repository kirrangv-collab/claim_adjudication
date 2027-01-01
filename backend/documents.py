"""Document upload: extract text from a policy or clinical document.

``POST /api/v1/documents/extract`` accepts one .txt / .md / .pdf / .docx file,
extracts its text in memory and returns it with suggestions for the case form
(diagnosis, requested service, CMS NCD sections, document kind). Nothing is
stored: the upload is discarded after the response, like a stateless
adjudication. Scanned (image-only) PDFs are rejected because OCR is not
supported.

Hardening: authenticated users only; the 4 MB request limit in
``RequestSafetyMiddleware`` applies; the file type is detected from content,
not the name; PDFs are capped at ``MAX_PDF_PAGES``; DOCX archives are checked
for decompression bombs and XML entity declarations before parsing.
"""
from __future__ import annotations

import io
import re
import unicodedata
import zipfile
from collections import Counter
from typing import Literal
from xml.etree import ElementTree

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from starlette.concurrency import run_in_threadpool

from backend.auth import get_current_user
from backend.knowledge import get_knowledge_base
from backend.models import User
from backend.pipeline.clinical_evidence import ClinicalEvidenceAgent
from backend.schemas import DocumentExtraction, DocumentSuggestion

router = APIRouter(prefix="/api/v1/documents", tags=["documents"])

MAX_UPLOAD_BYTES = 4 * 1024 * 1024
MAX_PDF_PAGES = 50
MAX_DOCX_UNCOMPRESSED = 20 * 1024 * 1024
TARGET_LIMITS = {"policy": 20_000, "clinical": 10_000}
CONDITION_SYSTEMS = {"ICD10CM", "FINDING", "GROUP"}
SERVICE_SYSTEMS = {"PROC", "DEVICE", "DRUG"}
MAX_SUGGESTIONS = 5

_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_NCD_RE = re.compile(r"\b80(?:\.\d{1,2}){1,2}\b")
_HEADER_LINE = re.compile(r"^\s*[A-Z][A-Za-z0-9 /'()&-]{1,40}:")
_POLICY_WORDS = re.compile(
    r"(?i)\b(?:covered|coverage|noncovered|not covered|medicare|ncd|national coverage|nationally|"
    r"payment|reimburs\w*|contractors?|cim|rev\.|indications?|limitations?|benefit)\b"
)
_CLINICAL_WORDS = re.compile(
    r"(?i)\b(?:patient|pt|exam(?:ination)?|history|assessment|plan|impression|complains?|symptoms?|"
    r"visual acuity|iop|intraocular pressure|diagnos(?:is|ed)|ordered|follow[- ]up|hpi|findings?)\b"
)


class DocumentError(ValueError):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


def detect_format(data: bytes) -> Literal["pdf", "docx", "text"]:
    if data.startswith(b"%PDF-"):
        return "pdf"
    if data.startswith(b"PK\x03\x04"):
        return "docx"
    if b"\x00" in data[:4096]:
        raise DocumentError(415, "Unsupported file type. Upload a .txt, .md, .pdf or .docx document.")
    return "text"


def _decode_text(data: bytes) -> str:
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise DocumentError(415, "The text file is not UTF-8 or Windows-1252 encoded.")


def _reflow_pdf_lines(text: str) -> str:
    """Join lines that a PDF wrapped mid-sentence; keep paragraph and header breaks."""
    out: list[str] = []
    for line in text.split("\n"):
        stripped = line.strip()
        if not out or not stripped or not out[-1].strip() or _HEADER_LINE.match(stripped) \
                or out[-1].rstrip().endswith((".", ":", ";", "!", "?")):
            out.append(stripped)
        else:
            previous = out[-1].rstrip()
            # Re-join words hyphenated across a line break ("photo-\ngraphy").
            out[-1] = previous[:-1] + stripped if previous.endswith("-") and stripped[:1].islower() \
                else f"{previous} {stripped}"
    return "\n".join(out)


def _extract_pdf(data: bytes, warnings: list[str]) -> tuple[str, int]:
    from pypdf import PdfReader
    from pypdf.errors import PdfReadError

    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted and not reader.decrypt(""):
            raise DocumentError(422, "The PDF is password-protected. Remove the password and upload it again.")
        pages = len(reader.pages)
        if pages > MAX_PDF_PAGES:
            warnings.append(f"Only the first {MAX_PDF_PAGES} of {pages} pages were read.")
        texts = [(page.extract_text() or "") for page in reader.pages[:MAX_PDF_PAGES]]
    except DocumentError:
        raise
    except (PdfReadError, ValueError, KeyError, TypeError, OSError) as exc:
        raise DocumentError(422, "The PDF could not be read; it may be damaged.") from exc
    text = "\n\n".join(_reflow_pdf_lines(t) for t in texts if t.strip())
    if not text.strip():
        raise DocumentError(422, "No text found in the PDF. It is probably a scanned image; OCR is not supported, "
                                 "so paste the text or upload a text-based PDF.")
    return text, pages


def _extract_docx(data: bytes) -> str:
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        if sum(info.file_size for info in archive.infolist()) > MAX_DOCX_UNCOMPRESSED:
            raise DocumentError(413, "The document expands to more than 20 MB and was rejected.")
        xml = archive.read("word/document.xml")
    except DocumentError:
        raise
    except KeyError as exc:
        raise DocumentError(415, "This ZIP file is not a Word (.docx) document.") from exc
    except (zipfile.BadZipFile, OSError) as exc:
        raise DocumentError(422, "The .docx file could not be read; it may be damaged.") from exc
    if b"<!DOCTYPE" in xml or b"<!ENTITY" in xml:
        raise DocumentError(422, "The .docx file contains XML entity declarations and was rejected.")
    try:
        root = ElementTree.fromstring(xml)
    except ElementTree.ParseError as exc:
        raise DocumentError(422, "The .docx file could not be read; it may be damaged.") from exc
    paragraphs = []
    for paragraph in root.iter(f"{_W}p"):
        parts = []
        for node in paragraph.iter():
            if node.tag == f"{_W}t" and node.text:
                parts.append(node.text)
            elif node.tag == f"{_W}tab":
                parts.append("\t")
            elif node.tag in (f"{_W}br", f"{_W}cr"):
                parts.append("\n")
        paragraphs.append("".join(parts))
    return "\n".join(paragraphs)


def _clean(text: str) -> str:
    text = unicodedata.normalize("NFC", text.replace("\r\n", "\n").replace("\r", "\n"))
    # Drop control characters other than newline and tab (PDF artefacts, form feeds).
    text = "".join(ch for ch in text if ch in "\n\t" or unicodedata.category(ch)[0] != "C")
    lines = [re.sub(r"[ \t\u00a0]+", " ", line).strip() for line in text.split("\n")]
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()


def _detect_kind(text: str, ncd_sections: list[str]) -> Literal["policy", "clinical", "unknown"]:
    policy = len(_POLICY_WORDS.findall(text)) + 3 * len(ncd_sections)
    clinical = len(_CLINICAL_WORDS.findall(text))
    if policy == clinical == 0:
        return "unknown"
    if policy >= 2 * max(clinical, 1) or (policy > clinical and ncd_sections):
        return "policy"
    if clinical >= 2 * max(policy, 1) or clinical > policy:
        return "clinical"
    return "unknown"


def _rank(mentions, systems: set[str]) -> list[DocumentSuggestion]:
    counts: Counter[str] = Counter()
    first: dict[str, object] = {}
    for mention in mentions:
        if mention.system not in systems:
            continue
        counts[mention.concept_id] += 1
        first.setdefault(mention.concept_id, mention)
    # Most frequent first, then most specific (coded), then earliest.
    order = sorted(counts, key=lambda cid: (-counts[cid], first[cid].code is None, list(first).index(cid)))
    return [
        DocumentSuggestion(term=first[cid].text.lower(), concept=first[cid].label, code=first[cid].code)
        for cid in order[:MAX_SUGGESTIONS]
    ]


def suggest(text: str, kind: str):
    """Diagnosis / service suggestions. Clinical notes go through Agent 2 so that only
    conditions *present in the active encounter* are suggested (never negated, family
    or historical mentions); policies list the concepts they mention."""
    kb = get_knowledge_base()
    if kind == "clinical":
        extraction = ClinicalEvidenceAgent(kb).run("", "", text[: TARGET_LIMITS["clinical"]])
        present = [m for m in extraction.mentions if m.source == "evidence" and m.assertion == "present"]
        return _rank(present, CONDITION_SYSTEMS), _rank(present, SERVICE_SYSTEMS)

    class _Mention:
        def __init__(self, raw):
            concept = kb.ontology.get(raw.concept_id)
            self.text, self.concept_id, self.label = raw.text, concept.id, concept.label
            self.system, self.code = concept.system, concept.code if concept.system == "ICD10CM" else None

    found, _ = kb.normalizer.find(text[: TARGET_LIMITS["policy"]])
    mentions = [_Mention(raw) for raw in found]
    return _rank(mentions, CONDITION_SYSTEMS), _rank(mentions, SERVICE_SYSTEMS)


def extract_document(data: bytes, filename: str, target: str) -> DocumentExtraction:
    if not data:
        raise DocumentError(422, "The uploaded file is empty.")
    if len(data) > MAX_UPLOAD_BYTES:
        raise DocumentError(413, "The file is larger than 4 MB.")
    warnings: list[str] = []
    kind_of_file = detect_format(data)
    pages = None
    if kind_of_file == "pdf":
        raw, pages = _extract_pdf(data, warnings)
        media_type = "application/pdf"
    elif kind_of_file == "docx":
        raw = _extract_docx(data)
        media_type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    else:
        raw = _decode_text(data)
        media_type = "text/plain"
    text = _clean(raw)
    if not text:
        raise DocumentError(422, "No text found in the document.")
    limit = TARGET_LIMITS.get(target, TARGET_LIMITS["policy"])
    truncated = len(text) > limit
    if truncated:
        warnings.append(f"The text has {len(text):,} characters; only the first {limit:,} fit the "
                        f"{'policy' if target == 'policy' else 'clinical evidence'} field and were kept.")
        text = text[:limit].rsplit(" ", 1)[0]
    ncd_sections = sorted(set(_NCD_RE.findall(text)), key=lambda s: [int(p) for p in s.split(".")])
    kind = _detect_kind(text, ncd_sections)
    if target == "policy" and kind == "clinical":
        warnings.append("This looks like a clinical note rather than a policy. Check that it is in the right field.")
    if target == "clinical" and kind == "policy":
        warnings.append("This looks like a policy document rather than a clinical note. Check that it is in the right field.")
    diagnoses, services = suggest(text, "clinical" if target == "clinical" else "policy")
    return DocumentExtraction(
        filename=filename, media_type=media_type, pages=pages, characters=len(text), truncated=truncated,
        text=text, warnings=warnings, detected_kind=kind, ncd_sections=ncd_sections,
        suggested_diagnoses=diagnoses, suggested_services=services,
    )


@router.post("/extract", response_model=DocumentExtraction)
async def extract(
    file: UploadFile = File(...),
    target: Literal["policy", "clinical"] = Form("policy"),
    _: User = Depends(get_current_user),
) -> DocumentExtraction:
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    filename = (file.filename or "document").rsplit("/", 1)[-1].rsplit("\\", 1)[-1][:200]
    try:
        return await run_in_threadpool(extract_document, data, filename, target)
    except DocumentError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
