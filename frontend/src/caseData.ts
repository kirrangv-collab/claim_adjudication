import { useEffect, useState } from "react";
import type { Decision } from "./pipeline";

const API = import.meta.env.VITE_API_URL ?? "";

export type EvidenceState = "documented" | "incomplete" | "conflicting";

export type CaseInput = {
  case_id?: string;
  diagnosis: string;
  requested_service: string;
  policy_text: string;
  clinical_evidence: string;
  evidence_state: EvidenceState;
};

export type LibraryCase = {
  id: string;
  group: string;
  title: string;
  expected_decision: Decision;
  inference_case: CaseInput;
  source: "guide" | "cms_sample";
};

export type PolicySection = { id: string; title: string; coverage_status_hint: string | null; policy_text: string };
export type OntologyTerm = { term: string; concept: string; code: string | null; kind: "condition" | "service" };

export type DocumentTarget = "policy" | "clinical";
export type DocumentSuggestion = { term: string; concept: string; code: string | null };
export type DocumentExtraction = {
  filename: string;
  media_type: string;
  pages: number | null;
  characters: number;
  truncated: boolean;
  text: string;
  warnings: string[];
  detected_kind: "policy" | "clinical" | "unknown";
  ncd_sections: string[];
  suggested_diagnoses: DocumentSuggestion[];
  suggested_services: DocumentSuggestion[];
};
export type AuthFetch = (path: string, init?: RequestInit) => Promise<Response>;

export type Libraries = {
  cases: LibraryCase[];
  policies: PolicySection[];
  terms: OntologyTerm[];
  loaded: boolean;
};

export const emptyCase: CaseInput = {
  diagnosis: "",
  requested_service: "",
  policy_text: "",
  clinical_evidence: "",
  evidence_state: "documented",
};

const emptyLibraries: Libraries = { cases: [], policies: [], terms: [], loaded: false };
let libraryRequest: Promise<Libraries> | null = null;

async function fetchJson<T>(path: string): Promise<T | null> {
  try {
    const response = await fetch(`${API}${path}`);
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

function fetchLibraries(): Promise<Libraries> {
  // One request per page load, shared by every form; a failed load is retried next time.
  libraryRequest ??= Promise.all([
    fetchJson<{ cases: LibraryCase[] }>("/api/v1/case-library"),
    fetchJson<{ policies: PolicySection[] }>("/api/v1/policies"),
    fetchJson<{ terms: OntologyTerm[] }>("/api/v1/ontology/terms"),
  ]).then(([cases, policies, terms]) => {
    if (!cases && !policies && !terms) libraryRequest = null;
    return { cases: cases?.cases ?? [], policies: policies?.policies ?? [], terms: terms?.terms ?? [], loaded: true };
  });
  return libraryRequest;
}

export function useLibraries(): Libraries {
  const [libraries, setLibraries] = useState<Libraries>(emptyLibraries);
  useEffect(() => {
    let active = true;
    void fetchLibraries().then((value) => { if (active) setLibraries(value); });
    return () => { active = false; };
  }, []);
  return libraries;
}

const DRAFT_PREFIX = "claimlab.draft.";

/** State mirrored to sessionStorage so typed drafts survive a refresh or a screen switch. */
export function useDraft<T>(key: string, initial: T): [T, React.Dispatch<React.SetStateAction<T>>] {
  const storageKey = DRAFT_PREFIX + key;
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = sessionStorage.getItem(storageKey);
      return stored ? (JSON.parse(stored) as T) : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(value));
    } catch {
      // Storage full or disabled: drafts simply are not kept.
    }
  }, [storageKey, value]);
  return [value, setValue];
}

export function clearDrafts() {
  try {
    Object.keys(sessionStorage).filter((k) => k.startsWith(DRAFT_PREFIX)).forEach((k) => sessionStorage.removeItem(k));
  } catch {
    // Nothing to clear.
  }
}

export function sameCase(a: CaseInput, b: CaseInput): boolean {
  return (a.case_id ?? "") === (b.case_id ?? "") && a.diagnosis === b.diagnosis
    && a.requested_service === b.requested_service && a.policy_text === b.policy_text
    && a.clinical_evidence === b.clinical_evidence && a.evidence_state === b.evidence_state;
}

export function isCaseComplete(value: CaseInput): boolean {
  return Boolean(value.diagnosis.trim() && value.requested_service.trim() && value.policy_text.trim() && value.clinical_evidence.trim());
}
