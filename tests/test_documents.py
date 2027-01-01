import io
import zipfile

from pypdf import PdfReader, PdfWriter

from scripts.build_sample_documents import (
    FAMILY_HISTORY_NOTE,
    GLAUCOMA_NOTE,
    make_docx,
    make_pdf,
)

POLICY_TEXT = (
    "80.9 - Computer Enhanced Perimetry (Rev. 1, 10-03-03) It is a covered service when used in "
    "assessing visual fields in patients with glaucoma or other neuropathologic defects."
)


def upload(client, headers, name, data, target="policy"):
    return client.post("/api/v1/documents/extract", headers=headers,
                       files={"file": (name, data)}, data={"target": target})


def test_upload_requires_login(client):
    assert upload(client, {}, "policy.txt", POLICY_TEXT.encode()).status_code == 401


def test_text_policy_is_extracted_with_ncd_section_and_service(client, auth_header):
    body = upload(client, auth_header(), "policy.txt", ("\ufeff" + POLICY_TEXT).encode("utf-8")).json()
    assert body["text"] == POLICY_TEXT and body["media_type"] == "text/plain"
    assert body["detected_kind"] == "policy" and body["ncd_sections"] == ["80.9"]
    assert body["suggested_services"][0]["term"] == "computer enhanced perimetry"
    assert body["warnings"] == []


def test_pdf_note_is_reflowed_and_suggests_only_active_findings(client, auth_header):
    body = upload(client, auth_header(), "note.pdf", make_pdf([GLAUCOMA_NOTE]), target="clinical").json()
    assert body["media_type"] == "application/pdf" and body["pages"] == 1
    # A sentence the PDF wrapped across two lines is joined again; section headers keep their line.
    assert "noticed while driving at night." in body["text"]
    assert "\nFamily history: mother has cataract." in body["text"]
    assert [(s["term"], s["code"]) for s in body["suggested_diagnoses"]] == [("primary open-angle glaucoma", "H40.11")]
    assert body["suggested_services"][0]["term"] == "computer enhanced perimetry"


def test_docx_family_history_is_never_suggested_as_the_diagnosis(client, auth_header):
    body = upload(client, auth_header(), "note.docx", make_docx(FAMILY_HISTORY_NOTE), target="clinical").json()
    assert "Family history: father has glaucoma." in body["text"]
    assert body["suggested_diagnoses"] == []
    assert body["detected_kind"] == "clinical"


def test_wrong_field_and_oversized_text_produce_warnings(client, auth_header):
    headers = auth_header()
    note = upload(client, headers, "note.pdf", make_pdf([GLAUCOMA_NOTE]), target="policy").json()
    assert any("clinical note rather than a policy" in w for w in note["warnings"])
    long_note = ("Exam: glaucoma documented. " * 600).encode()
    body = upload(client, headers, "long.txt", long_note, target="clinical").json()
    assert body["truncated"] and body["characters"] <= 10_000
    assert any("only the first 10,000" in w for w in body["warnings"])


def test_unreadable_or_unsafe_documents_are_rejected(client, auth_header):
    headers = auth_header()
    binary = upload(client, headers, "image.png", b"\x89PNG\r\n\x1a\n\x00\x00\x00")
    assert binary.status_code == 415
    scanned = upload(client, headers, "scan.pdf", make_pdf([[]]))
    assert scanned.status_code == 422 and "OCR" in scanned.json()["detail"]
    assert upload(client, headers, "empty.txt", b"").status_code == 422

    writer = PdfWriter()
    for page in PdfReader(io.BytesIO(make_pdf([GLAUCOMA_NOTE]))).pages:
        writer.add_page(page)
    writer.encrypt("secret-pw", algorithm="RC4-128")
    locked = io.BytesIO()
    writer.write(locked)
    protected = upload(client, headers, "locked.pdf", locked.getvalue())
    assert protected.status_code == 422 and "password-protected" in protected.json()["detail"]

    entity = io.BytesIO()
    with zipfile.ZipFile(entity, "w") as archive:
        archive.writestr("word/document.xml", '<!DOCTYPE x [<!ENTITY a "aaaa">]><w:document/>')
    assert upload(client, headers, "bomb.docx", entity.getvalue()).status_code == 422

    not_word = io.BytesIO()
    with zipfile.ZipFile(not_word, "w") as archive:
        archive.writestr("readme.txt", "hello")
    assert upload(client, headers, "archive.docx", not_word.getvalue()).status_code == 415
