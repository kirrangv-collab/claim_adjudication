"""Read-only libraries that let the UI fill case forms without typing.

* Case library: the 51 testing-guide scenarios and the 22 real-CMS-policy
  sample cases, each with its expected (project-authored) outcome.
* Policy library: the 13 unmodified CMS NCD 80.x policy sections.
* Ontology terms: concept labels and synonyms for diagnosis / service
  suggestions.

All content is synthetic or public-domain; nothing here is user data.
"""
import json
from functools import lru_cache
from pathlib import Path

from backend.knowledge.ontology import load_ontology
from backend.sample_data import SECTIONS_PATH, load_sample_cases, load_source_provenance
from backend.schemas import InferenceCase, LibraryCase, OntologyTerm, PolicySection

GUIDE_CASES_PATH = Path(__file__).resolve().parent.parent / "data" / "test_cases" / "guide_test_cases.jsonl"
CMS_GROUP = "CMS NCD real-policy sample"
CONDITION_SYSTEMS = {"ICD10CM", "FINDING", "GROUP"}
SERVICE_SYSTEMS = {"PROC", "DEVICE", "DRUG"}


def _cms_title(case_id: str | None, index: int) -> str:
    # e.g. "ncd-80.7-cosmetic-keratotomy" -> "NCD 80.7 · cosmetic keratotomy"
    parts = (case_id or "").split("-")
    if len(parts) >= 3 and parts[0] == "ncd":
        return f"NCD {parts[1]} · {' '.join(parts[2:])}"
    return case_id or f"CMS sample case {index + 1}"


@lru_cache(maxsize=1)
def load_case_library() -> list[LibraryCase]:
    cases: list[LibraryCase] = []
    if GUIDE_CASES_PATH.exists():
        for line in GUIDE_CASES_PATH.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            raw = json.loads(line)
            cases.append(LibraryCase(
                id=raw["id"], group=raw["category"], title=raw["title"],
                expected_decision=raw["expected_decision"],
                inference_case=InferenceCase(**raw["inference_case"]), source="guide",
            ))
    for index, sample in enumerate(load_sample_cases()):
        case_id = sample.inference_case.case_id
        cases.append(LibraryCase(
            id=case_id or f"cms-{index + 1}", group=CMS_GROUP, title=_cms_title(case_id, index),
            expected_decision=sample.ground_truth, inference_case=sample.inference_case, source="cms_sample",
        ))
    return cases


@lru_cache(maxsize=1)
def load_policy_library() -> tuple[list[PolicySection], dict | None]:
    if not SECTIONS_PATH.exists():
        return [], None
    payload = json.loads(SECTIONS_PATH.read_text(encoding="utf-8"))
    policies = [
        PolicySection(
            id=section["ncd_section"], title=section["title"],
            coverage_status_hint=section.get("coverage_status_hint"), policy_text=section["policy_text"],
        )
        # The bare chapter heading ("80 - Eye") has no coverage language.
        for section in payload.get("sections", []) if section["ncd_section"] != "80"
    ]
    return policies, load_source_provenance()


@lru_cache(maxsize=1)
def load_ontology_terms() -> list[OntologyTerm]:
    terms: list[OntologyTerm] = []
    seen: set[str] = set()
    for concept in load_ontology().concepts.values():
        if not concept.va_eligible:
            continue
        if concept.system in CONDITION_SYSTEMS:
            kind = "condition"
        elif concept.system in SERVICE_SYSTEMS:
            kind = "service"
        else:
            continue
        for term in (concept.label, *concept.synonyms):
            key = term.strip().lower()
            if key and key not in seen:
                seen.add(key)
                terms.append(OntologyTerm(term=term.strip(), concept=concept.label, code=concept.code, kind=kind))
    return sorted(terms, key=lambda t: (t.kind, t.term.lower()))
