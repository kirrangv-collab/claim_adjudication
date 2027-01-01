import { useId, useMemo, useRef, useState } from "react";
import { BookOpen, ChevronLeft, ChevronRight, CircleAlert, Eraser, FileText, Keyboard, LoaderCircle, Search, Upload, X } from "lucide-react";
import {
  emptyCase, type AuthFetch, type CaseInput, type DocumentExtraction, type DocumentSuggestion,
  type DocumentTarget, type Libraries, type LibraryCase,
} from "./caseData";

const UPLOAD_ACCEPT = ".txt,.md,.pdf,.docx,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const FORMAT_LABEL: Record<string, string> = {
  "application/pdf": "PDF",
  "text/plain": "Text",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
};

type UploadNotice = { target: DocumentTarget; doc: DocumentExtraction; filled: string[] };

async function readUploadError(response: Response) {
  const body = await response.json().catch(() => null);
  if (typeof body?.detail === "string") return body.detail;
  if (response.status === 413) return "The file is larger than 4 MB.";
  return `Upload failed (${response.status}).`;
}

export function Field({ label, required, hint, children }: { label: string; required?: boolean; hint?: string; children: React.ReactNode }) {
  return <label className="field"><span className="field-label">{label}{required && <i aria-label="required">Required</i>}</span>{children}{hint && <small>{hint}</small>}</label>;
}

const EVIDENCE_PHRASES: { label: string; make: (diagnosis: string) => string }[] = [
  { label: "documented", make: (d) => `${capitalise(d)} documented on examination.` },
  { label: "negated", make: (d) => `No evidence of ${d}.` },
  { label: "not documented", make: (d) => `${capitalise(d)} is not documented in the record.` },
  { label: "family history", make: (d) => `Family history: father has ${d}.` },
  { label: "historical", make: (d) => `History of ${d}, previously treated.` },
  { label: "possible", make: (d) => `Possible ${d}; workup pending.` },
];

function capitalise(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function appendSentence(current: string, sentence: string) {
  const trimmed = current.trimEnd();
  return trimmed ? `${trimmed} ${sentence}` : sentence;
}

function groupCases(cases: LibraryCase[]) {
  const groups = new Map<string, LibraryCase[]>();
  for (const item of cases) groups.set(item.group, [...(groups.get(item.group) ?? []), item]);
  return [...groups.entries()];
}

export function CasePicker({ cases, selectedId, onSelect, stepRuns }: {
  cases: LibraryCase[];
  selectedId: string | null;
  onSelect: (item: LibraryCase, run: boolean) => void;
  stepRuns: boolean;
}) {
  const [filter, setFilter] = useState("");
  const selectId = useId();
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return cases;
    return cases.filter((c) => `${c.id} ${c.title} ${c.group} ${c.expected_decision}`.toLowerCase().includes(needle));
  }, [cases, filter]);
  const index = visible.findIndex((c) => c.id === selectedId);

  function step(offset: number) {
    if (visible.length === 0) return;
    const next = index < 0 ? (offset > 0 ? 0 : visible.length - 1) : (index + offset + visible.length) % visible.length;
    onSelect(visible[next], stepRuns);
  }

  if (cases.length === 0) return null;
  const stepHint = stepRuns ? "Load and run the" : "Load the";
  return (
    <div className="case-picker" role="group" aria-label="Ready-made cases">
      <label className="case-picker-label" htmlFor={selectId}><BookOpen size={14} /> Load a case</label>
      <div className="case-picker-controls">
        <span className="case-picker-search">
          <Search size={13} />
          <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter (e.g. D, glaucoma, DENY)" aria-label="Filter ready-made cases" />
        </span>
        <select
          id={selectId}
          value={index >= 0 ? selectedId ?? "" : ""}
          onChange={(e) => { const item = visible.find((c) => c.id === e.target.value); if (item) onSelect(item, false); }}
        >
          <option value="">{visible.length ? `Choose one of ${visible.length} cases…` : "No case matches the filter"}</option>
          {groupCases(visible).map(([group, items]) => (
            <optgroup key={group} label={group}>
              {items.map((c) => <option key={c.id} value={c.id}>{c.source === "guide" ? `${c.id} · ` : ""}{c.title} → {c.expected_decision.replace("_", " ")}</option>)}
            </optgroup>
          ))}
        </select>
        <button type="button" className="button secondary icon-text" onClick={() => step(-1)} disabled={visible.length === 0} title={`${stepHint} previous case`}>
          <ChevronLeft size={14} /> Prev
        </button>
        <button type="button" className="button secondary icon-text" onClick={() => step(1)} disabled={visible.length === 0} title={`${stepHint} next case`}>
          Next <ChevronRight size={14} />
        </button>
      </div>
      {stepRuns && <small className="case-picker-hint">Prev / Next load the case and run it immediately.{index >= 0 ? ` Case ${index + 1} of ${visible.length}.` : ""}</small>}
    </div>
  );
}

export function CaseForm({
  value, onChange, onSubmit, libraries, selectedCaseId, onSelectCase, stepRuns = false,
  heading, submitButton, footerNote, compact = false, authFetch,
}: {
  value: CaseInput;
  onChange: (next: CaseInput) => void;
  onSubmit: () => void;
  libraries: Libraries;
  selectedCaseId: string | null;
  onSelectCase: (item: LibraryCase | null, run: boolean) => void;
  stepRuns?: boolean;
  heading: React.ReactNode;
  submitButton: React.ReactNode;
  footerNote?: React.ReactNode;
  compact?: boolean;
  authFetch: AuthFetch;
}) {
  const conditionsId = useId();
  const servicesId = useId();
  const conditions = libraries.terms.filter((t) => t.kind === "condition");
  const services = libraries.terms.filter((t) => t.kind === "service");
  const diagnosis = value.diagnosis.trim().toLowerCase();
  const latest = useRef(value);
  latest.current = value;
  const fileInputs = { policy: useRef<HTMLInputElement>(null), clinical: useRef<HTMLInputElement>(null) };
  const [uploading, setUploading] = useState<DocumentTarget | null>(null);
  const [uploadError, setUploadError] = useState<{ target: DocumentTarget; message: string } | null>(null);
  const [notices, setNotices] = useState<Partial<Record<DocumentTarget, UploadNotice>>>({});
  const [dropTarget, setDropTarget] = useState<DocumentTarget | null>(null);

  function update<K extends keyof CaseInput>(key: K, next: CaseInput[K]) {
    onChange({ ...value, [key]: next });
  }

  function resetUploads() {
    setNotices({});
    setUploadError(null);
  }

  function insertPolicy(id: string) {
    const policy = libraries.policies.find((p) => p.id === id);
    if (policy) update("policy_text", policy.policy_text);
  }

  async function uploadDocument(file: File | undefined, target: DocumentTarget) {
    if (!file) return;
    setUploadError(null);
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadError({ target, message: "The file is larger than 4 MB." });
      return;
    }
    setUploading(target);
    try {
      const body = new FormData();
      body.append("file", file);
      body.append("target", target);
      const response = await authFetch("/api/v1/documents/extract", { method: "POST", body });
      if (!response.ok) throw new Error(await readUploadError(response));
      const doc: DocumentExtraction = await response.json();
      // Apply to the latest form state: the user may have typed while the upload ran.
      const next: CaseInput = { ...latest.current };
      const filled: string[] = [];
      if (target === "policy") next.policy_text = doc.text;
      else next.clinical_evidence = doc.text;
      filled.push(target === "policy" ? "policy text" : "clinical evidence");
      if (target === "clinical" && !next.diagnosis.trim() && doc.suggested_diagnoses[0]) {
        next.diagnosis = doc.suggested_diagnoses[0].term;
        filled.push("diagnosis");
      }
      if (!next.requested_service.trim() && doc.suggested_services[0]) {
        next.requested_service = doc.suggested_services[0].term;
        filled.push("requested service");
      }
      onChange(next);
      setNotices((current) => ({ ...current, [target]: { target, doc, filled } }));
    } catch (cause) {
      const message = cause instanceof TypeError
        ? "Could not reach the API. Check that the backend is running, then try again."
        : cause instanceof Error ? cause.message : "Upload failed.";
      setUploadError({ target, message });
    } finally {
      setUploading(null);
      const input = fileInputs[target].current;
      if (input) input.value = "";
    }
  }

  function dropProps(target: DocumentTarget) {
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDropTarget(target);
      },
      onDragLeave: () => setDropTarget(null),
      onDrop: (e: React.DragEvent) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDropTarget(null);
        void uploadDocument(e.dataTransfer.files[0], target);
      },
    };
  }

  function uploadButton(target: DocumentTarget, label: string) {
    return (
      <>
        <input ref={fileInputs[target]} type="file" accept={UPLOAD_ACCEPT} hidden onChange={(e) => void uploadDocument(e.target.files?.[0], target)} />
        <button
          type="button" className="button secondary upload-button" disabled={uploading !== null}
          onClick={() => fileInputs[target].current?.click()}
          title="TXT, MD, text-based PDF or DOCX, up to 4 MB. The file is read and discarded; nothing is stored."
        >
          {uploading === target ? <LoaderCircle className="spin" size={13} /> : <Upload size={13} />} {uploading === target ? "Reading…" : label}
        </button>
      </>
    );
  }

  function uploadFeedback(target: DocumentTarget) {
    const notice = notices[target];
    return (
      <>
        {uploadError?.target === target && (
          <div className="upload-notice error" role="alert"><CircleAlert size={14} /><span>{uploadError.message}</span></div>
        )}
        {notice && (
          <DocumentNotice
            notice={notice}
            onDismiss={() => setNotices((current) => ({ ...current, [target]: undefined }))}
            onUseDiagnosis={(s) => onChange({ ...latest.current, diagnosis: s.term })}
            onUseService={(s) => onChange({ ...latest.current, requested_service: s.term })}
          />
        )}
      </>
    );
  }

  return (
    <form
      className="panel case-card"
      onSubmit={(e) => { e.preventDefault(); onSubmit(); }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.currentTarget.requestSubmit();
        }
      }}
    >
      {heading}
      <div className="case-form-tools">
        <CasePicker cases={libraries.cases} selectedId={selectedCaseId} onSelect={(item, run) => { resetUploads(); onSelectCase(item, run); }} stepRuns={stepRuns} />
        <button type="button" className="button secondary icon-text clear-button" onClick={() => { resetUploads(); onChange(emptyCase); onSelectCase(null, false); }}>
          <Eraser size={14} /> Clear
        </button>
      </div>

      <div className="field-row">
        <Field label="Case reference" hint={compact ? undefined : "Optional identifier shown in the audit brief"}>
          <input maxLength={100} value={value.case_id ?? ""} onChange={(e) => update("case_id", e.target.value || undefined)} placeholder="e.g. claim-2026-001" autoComplete="off" />
        </Field>
      </div>
      <div className="field-row">
        <Field label="Diagnosis" required hint="Clinical indication · suggestions from the ontology">
          <input required maxLength={500} value={value.diagnosis} onChange={(e) => update("diagnosis", e.target.value)} placeholder="e.g. glaucoma" autoComplete="off" list={conditionsId} />
        </Field>
        <Field label="Requested service" required hint="Procedure or service · suggestions from the ontology">
          <input required maxLength={500} value={value.requested_service} onChange={(e) => update("requested_service", e.target.value)} placeholder="e.g. diagnostic imaging" autoComplete="off" list={servicesId} />
        </Field>
      </div>
      <datalist id={conditionsId}>{conditions.map((t) => <option key={t.term} value={t.term} label={t.code ? `${t.concept} · ${t.code}` : t.concept} />)}</datalist>
      <datalist id={servicesId}>{services.map((t) => <option key={t.term} value={t.term} label={t.concept} />)}</datalist>

      <div className="field policy-field">
        <div className="field-label-row">
          <label className="field-label" htmlFor={`${servicesId}-policy`}>Applicable policy language<i aria-label="required">Required</i></label>
          <span className="field-actions">
            {libraries.policies.length > 0 && (
              <select className="inline-select" value="" onChange={(e) => insertPolicy(e.target.value)} aria-label="Insert a CMS NCD policy section">
                <option value="">Insert CMS policy…</option>
                {libraries.policies.map((p) => <option key={p.id} value={p.id}>NCD {p.id} · {p.title}</option>)}
              </select>
            )}
            {uploadButton("policy", "Upload policy")}
          </span>
        </div>
        <textarea id={`${servicesId}-policy`} className={dropTarget === "policy" ? "drop-active" : undefined} {...dropProps("policy")} required maxLength={20000} rows={compact ? 4 : 5} value={value.policy_text} onChange={(e) => update("policy_text", e.target.value)} placeholder="Enter policy text, insert a CMS NCD section, or drop a document here…" />
        {uploadFeedback("policy")}
        <small>Use a relevant excerpt; scope is limited to the text entered.</small>
      </div>

      <div className="field">
        <div className="field-label-row">
          <label className="field-label" htmlFor={`${conditionsId}-evidence`}>Clinical evidence summary<i aria-label="required">Required</i></label>
          <span className="field-actions">{uploadButton("clinical", "Upload clinical note")}</span>
        </div>
        <textarea id={`${conditionsId}-evidence`} className={dropTarget === "clinical" ? "drop-active" : undefined} {...dropProps("clinical")} required maxLength={10000} rows={compact ? 4 : 5} value={value.clinical_evidence} onChange={(e) => update("clinical_evidence", e.target.value)} placeholder="Summarize the available evidence, or drop a clinical note (TXT, PDF, DOCX) here…" />
        {uploadFeedback("clinical")}
        <div className="phrase-chips" role="group" aria-label="Insert an evidence sentence for the diagnosis">
          <span>{diagnosis ? `Add for “${value.diagnosis.trim()}”:` : "Enter a diagnosis to add evidence sentences:"}</span>
          {EVIDENCE_PHRASES.map((phrase) => (
            <button
              type="button" key={phrase.label} className="phrase-chip" disabled={!diagnosis}
              title={diagnosis ? phrase.make(diagnosis) : undefined}
              onClick={() => update("clinical_evidence", appendSentence(value.clinical_evidence, phrase.make(diagnosis)))}
            >
              + {phrase.label}
            </button>
          ))}
        </div>
        <small>Do not include names, identifiers, or sensitive personal information.</small>
      </div>

      <Field label="Evidence completeness" hint="Select conflicting if the provided documentation disagrees.">
        <select value={value.evidence_state} onChange={(e) => update("evidence_state", e.target.value as CaseInput["evidence_state"])}>
          <option value="documented">Documented</option>
          <option value="incomplete">Incomplete / missing information</option>
          <option value="conflicting">Conflicting evidence</option>
        </select>
      </Field>
      <div className="form-foot">
        <span className="privacy-inline">{footerNote ?? <><Keyboard size={14} /> Ctrl + Enter to submit</>}</span>
        {submitButton}
      </div>
    </form>
  );
}

function DocumentNotice({ notice, onDismiss, onUseDiagnosis, onUseService }: {
  notice: UploadNotice;
  onDismiss: () => void;
  onUseDiagnosis: (s: DocumentSuggestion) => void;
  onUseService: (s: DocumentSuggestion) => void;
}) {
  const { doc, filled, target } = notice;
  const format = FORMAT_LABEL[doc.media_type] ?? "Document";
  const pages = doc.pages ? ` · ${doc.pages} page${doc.pages === 1 ? "" : "s"}` : "";
  const chip = (s: DocumentSuggestion, use: (s: DocumentSuggestion) => void) => (
    <button type="button" key={`${s.term}-${s.code}`} className="phrase-chip" onClick={() => use(s)} title={`Use “${s.term}”`}>
      {s.term}{s.code ? ` · ${s.code}` : ""}
    </button>
  );
  return (
    <div className="upload-notice" role="status">
      <FileText size={14} />
      <div className="upload-notice-body">
        <div className="upload-notice-head">
          <strong>{doc.filename}</strong>
          <span>{format}{pages} · {doc.characters.toLocaleString()} characters · filled {filled.join(", ")}</span>
          <button type="button" className="icon-button upload-dismiss" onClick={onDismiss} aria-label="Dismiss upload summary"><X size={12} /></button>
        </div>
        {doc.warnings.map((w) => <p key={w} className="upload-warning"><CircleAlert size={12} /> {w}</p>)}
        {doc.ncd_sections.length > 0 && <p>CMS NCD section{doc.ncd_sections.length === 1 ? "" : "s"} mentioned: {doc.ncd_sections.join(", ")}</p>}
        {doc.suggested_diagnoses.length > 0 && (
          <div className="phrase-chips">
            <span>{target === "clinical" ? "Diagnoses documented in this note:" : "Conditions named in this policy:"}</span>
            {doc.suggested_diagnoses.map((s) => chip(s, onUseDiagnosis))}
          </div>
        )}
        {doc.suggested_services.length > 0 && (
          <div className="phrase-chips">
            <span>Services:</span>
            {doc.suggested_services.map((s) => chip(s, onUseService))}
          </div>
        )}
        {target === "clinical" && doc.suggested_diagnoses.length === 0 && (
          <p className="upload-warning"><CircleAlert size={12} /> No diagnosis is documented as present in the active encounter (negated, family or past mentions are not suggested).</p>
        )}
        <p className="upload-privacy">Read and discarded by the server — nothing from the file is stored. Check the text before running.</p>
      </div>
    </div>
  );
}

export function CaseFormHeading({ title, subtitle, step }: { title: string; subtitle: string; step?: string }) {
  return (
    <div className="panel-heading">
      <span className="section-icon blue"><FileText size={17} /></span>
      <div className="panel-heading-copy"><h2>{title}</h2><p>{subtitle}</p></div>
      {step && <span className="panel-step">{step}</span>}
    </div>
  );
}
