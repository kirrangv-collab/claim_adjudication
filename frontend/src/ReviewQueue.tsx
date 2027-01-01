import { useEffect, useState } from "react";
import {
  ArrowLeft, CircleAlert, ClipboardCheck, FilePlus2, LoaderCircle,
  Lock, RefreshCw, ShieldAlert, ShieldCheck, UserCheck, Zap,
} from "lucide-react";
import { CaseForm, CaseFormHeading } from "./CaseForm";
import { emptyCase, useDraft, type CaseInput, type Libraries, type LibraryCase } from "./caseData";
import { PipelineTraceView, RouteBanner } from "./PipelineView";
import type { Decision, PipelineTrace, Route } from "./pipeline";

type ReviewStatus = "pending_review" | "reviewed" | "auto_decided";
type HumanDecision = "APPROVED" | "DENIED" | "ESCALATED";

type Finding = { agent: string; status: string; summary: string; evidence: string[] };

type VerifiedQuote = { quote: string; verified_in_policy_text: boolean };
type LLMResult = {
  engine: "llm_rag";
  model: string;
  decision: Decision | null;
  rationale: string;
  confidence: number | null;
  supporting_quotes: VerifiedQuote[];
  attempts: number;
  latency_ms: number;
  error: string | null;
};

type ReviewSummary = {
  id: number;
  case_id: string | null;
  suggested_decision: Decision;
  suggested_confidence: number;
  llm_decision: Decision | null;
  route: Route | null;
  status: ReviewStatus;
  final_decision: Decision | null;
  decision_source: "stp" | "human" | null;
  created_by: string;
  created_at: string;
  human_decision: HumanDecision | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
};

type ReviewDetail = ReviewSummary & {
  inference_case: CaseInput;
  suggested_rationale: string;
  findings: Finding[];
  limitations: string[];
  human_notes: string | null;
  audit_brief: string | null;
  pipeline: PipelineTrace | null;
  llm_result: LLMResult | null;
};

const STATUS_LABEL: Record<ReviewStatus, string> = {
  pending_review: "Pending review",
  reviewed: "Reviewed",
  auto_decided: "Auto-decided (STP)",
};

type ListResponse = { items: ReviewSummary[]; total: number; page: number; page_size: number };

const DECISION_OPTIONS: { value: HumanDecision; label: string; draft: Decision }[] = [
  { value: "APPROVED", label: "Approve", draft: "APPROVE" },
  { value: "DENIED", label: "Deny", draft: "DENY" },
  { value: "ESCALATED", label: "Escalate", draft: "HUMAN_REVIEW" },
];

const NOTE_TEMPLATES = [
  "Agree with the pipeline draft.",
  "Clinical evidence supports the policy criteria.",
  "Claimed diagnosis is not supported by the clinical notes.",
  "Policy condition is not met.",
  "Evidence is incomplete; further documentation requested.",
  "Conflicting documentation; escalated for medical review.",
];

async function readError(response: Response) {
  const body = await response.json().catch(() => null);
  return typeof body?.detail === "string" ? body.detail : `Request failed (${response.status})`;
}

export function ReviewQueue({
  authFetch,
  currentUsername,
  currentRole,
  libraries,
  openReviewId,
  onReviewOpened,
}: {
  authFetch: (path: string, init?: RequestInit) => Promise<Response>;
  currentUsername: string;
  currentRole: string;
  libraries: Libraries;
  openReviewId: number | null;
  onReviewOpened: () => void;
}) {
  const [mode, setMode] = useState<"list" | "new" | "detail">("list");
  const [statusFilter, setStatusFilter] = useState<"" | ReviewStatus>("");
  const [list, setList] = useState<ListResponse | null>(null);
  const [detail, setDetail] = useState<ReviewDetail | null>(null);
  const [form, setForm] = useDraft<CaseInput>("reviewQueue.form", emptyCase);
  const [selectedCaseId, setSelectedCaseId] = useDraft<string | null>("reviewQueue.libraryId", null);
  const [decision, setDecision] = useState<HumanDecision | null>(null);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState<"list" | "create" | "decide" | "reopen" | null>(null);
  const [error, setError] = useState("");

  async function loadList() {
    setBusy("list");
    setError("");
    try {
      const params = new URLSearchParams({ page: "1", page_size: "20" });
      if (statusFilter) params.set("status", statusFilter);
      const response = await authFetch(`/api/v1/reviews?${params}`);
      if (!response.ok) throw new Error(await readError(response));
      setList(await response.json());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load the review queue.");
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    if (mode === "list") void loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, statusFilter]);

  // A case handed over from Case review ("Submit to review queue") opens directly.
  useEffect(() => {
    if (openReviewId === null) return;
    onReviewOpened();
    void openDetail(openReviewId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openReviewId]);

  function selectLibraryCase(item: LibraryCase | null) {
    setSelectedCaseId(item?.id ?? null);
    if (item) setForm({ ...item.inference_case });
  }

  function addNote(template: string) {
    setNotes((current) => (current.trim() ? `${current.trimEnd()} ${template}` : template));
  }

  async function openDetail(id: number) {
    setError("");
    try {
      const response = await authFetch(`/api/v1/reviews/${id}`);
      if (!response.ok) throw new Error(await readError(response));
      const body: ReviewDetail = await response.json();
      setDetail(body);
      setDecision(null);
      setNotes("");
      setMode("detail");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load this case.");
    }
  }

  async function submitNewCase() {
    setBusy("create");
    setError("");
    try {
      const response = await authFetch("/api/v1/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      if (!response.ok) throw new Error(await readError(response));
      const body: ReviewDetail = await response.json();
      setForm(emptyCase);
      setSelectedCaseId(null);
      setDetail(body);
      setDecision(null);
      setNotes("");
      setMode("detail");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to submit this case.");
    } finally {
      setBusy(null);
    }
  }

  async function recordDecision() {
    if (!detail || !decision) return;
    setBusy("decide");
    setError("");
    try {
      const response = await authFetch(`/api/v1/reviews/${detail.id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ human_decision: decision, human_notes: notes }),
      });
      if (!response.ok) throw new Error(await readError(response));
      setDetail(await response.json());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to record this decision.");
    } finally {
      setBusy(null);
    }
  }

  async function reopenCase() {
    if (!detail) return;
    setBusy("reopen");
    setError("");
    try {
      const response = await authFetch(`/api/v1/reviews/${detail.id}/reopen`, { method: "POST" });
      if (!response.ok) throw new Error(await readError(response));
      setDetail(await response.json());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to reopen this case.");
    } finally {
      setBusy(null);
    }
  }

  // Mirrors the backend's segregation-of-duties check (backend/reviews.py):
  // the creator is blocked from deciding their own case unless they are an
  // admin, who is explicitly exempt.
  const isOwnCase = detail?.created_by === currentUsername && currentRole !== "admin";
  const isAdmin = currentRole === "admin";

  return (
    <section className="review-queue">
      {error && <div className="error-banner" role="alert"><CircleAlert size={17} /><span>{error}</span></div>}

      {mode !== "list" && (
        <button className="button secondary back-button" onClick={() => setMode("list")}>
          <ArrowLeft size={15} /> Back to queue
        </button>
      )}

      {mode === "list" && (
        <>
          <div className="queue-toolbar">
            <div className="queue-filters">
              {(["", "pending_review", "auto_decided", "reviewed"] as const).map((value) => (
                <button
                  key={value || "all"}
                  className={`filter-chip ${statusFilter === value ? "active" : ""}`}
                  onClick={() => setStatusFilter(value)}
                >
                  {value === "" ? "All" : value === "pending_review" ? "Human queue" : value === "auto_decided" ? "Straight-through" : "Reviewed"}
                </button>
              ))}
            </div>
            <div className="queue-actions">
              <button className="button secondary" onClick={() => void loadList()} disabled={busy !== null}>
                <RefreshCw size={14} className={busy === "list" ? "spin" : ""} /> Refresh
              </button>
              <button className="button primary" onClick={() => setMode("new")}>
                <FilePlus2 size={15} /> Submit case for review
              </button>
            </div>
          </div>

          {busy === "list" && !list ? (
            <div className="empty-state"><LoaderCircle className="spin" size={24} /><strong>Loading review queue…</strong></div>
          ) : !list || list.items.length === 0 ? (
            <div className="empty-state">
              <div className="empty-illustration"><ClipboardCheck size={24} /></div>
              <strong>No cases in this view</strong>
              <p>Submit a case for review, or change the filter above.</p>
            </div>
          ) : (
            <div className="queue-table">
              <div className="queue-row queue-head">
                <span>Case</span><span>Draft · confidence</span><span>LLM signal</span><span>Status</span><span>Created by</span><span>Final decision</span>
              </div>
              {list.items.map((item) => (
                <button className="queue-row queue-item" key={item.id} onClick={() => void openDetail(item.id)}>
                  <span>#{item.id}{item.case_id ? ` · ${item.case_id}` : ""}</span>
                  <span className={`pill signal-${item.suggested_decision.toLowerCase()}`}>{item.suggested_decision.replace("_", " ")} · {item.suggested_confidence.toFixed(2)}</span>
                  <span className={item.llm_decision ? `pill signal-${item.llm_decision.toLowerCase()} ${item.llm_decision !== item.suggested_decision ? "signal-disagree" : ""}` : "pill signal-none"}>
                    {item.llm_decision ? item.llm_decision.replace("_", " ") : "—"}
                  </span>
                  <span className={`pill status-${item.status}`}>{item.status === "auto_decided" && <Zap size={10} />}{STATUS_LABEL[item.status]}</span>
                  <span>{item.created_by}</span>
                  <span>{item.final_decision ? `${item.final_decision.replace("_", " ")} (${item.decision_source === "stp" ? "STP" : "human"})` : item.human_decision ?? "—"}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {mode === "new" && (
        <CaseForm
          value={form}
          onChange={setForm}
          onSubmit={() => void submitNewCase()}
          libraries={libraries}
          authFetch={authFetch}
          selectedCaseId={selectedCaseId}
          onSelectCase={(item) => selectLibraryCase(item)}
          compact
          heading={<CaseFormHeading title="Submit a case" subtitle="Runs the five-agent pipeline and creates a permanent, audited record. High-confidence drafts are finalised by straight-through processing; all others enter the human queue for a different reviewer." />}
          submitButton={
            <button className="button primary" type="submit" disabled={busy !== null}>
              {busy === "create" ? <LoaderCircle className="spin" size={16} /> : <FilePlus2 size={16} />}
              {busy === "create" ? "Running pipeline…" : "Submit case"}
            </button>
          }
        />
      )}

      {mode === "detail" && detail && (
        <div className="panel case-card review-detail">
          <div className="panel-heading">
            <span className="section-icon violet"><ClipboardCheck size={17} /></span>
            <div className="panel-heading-copy"><h2>Case #{detail.id}{detail.case_id ? ` · ${detail.case_id}` : ""}</h2><p>Created by {detail.created_by}</p></div>
            <span className={`pill status-${detail.status}`}>{STATUS_LABEL[detail.status]}</span>
          </div>

          {detail.pipeline && detail.route && (
            <RouteBanner
              decision={detail.route === "STRAIGHT_THROUGH" ? detail.suggested_decision : "HUMAN_REVIEW"}
              draft={detail.suggested_decision}
              route={detail.route}
              confidence={detail.suggested_confidence}
              thresholds={detail.pipeline.confidence.thresholds}
              reasons={detail.pipeline.confidence.abstention_reasons}
              reopened={detail.route === "STRAIGHT_THROUGH" && detail.status !== "auto_decided"}
            />
          )}

          <div className={`decision ${detail.suggested_decision.toLowerCase()}`}>
            <span className="decision-kicker">{detail.status === "auto_decided" ? "PIPELINE DECISION — FINALISED BY STRAIGHT-THROUGH PROCESSING" : "PIPELINE DRAFT — A REVIEWER RECORDS THE DECISION"}</span>
            <strong>{detail.suggested_decision.replace("_", " ")}</strong>
            <p>{detail.suggested_rationale}</p>
          </div>

          {detail.llm_result && (
            <div className={`decision llm-decision ${(detail.llm_result.decision ?? "unavailable").toLowerCase()}`}>
              <span className="decision-kicker">LLM + RAG COMPARISON SIGNAL — SECONDARY ONLY</span>
              <strong>{detail.llm_result.decision ? detail.llm_result.decision.replace("_", " ") : "Unavailable"}</strong>
              <p>{detail.llm_result.decision ? detail.llm_result.rationale : (detail.llm_result.error ?? "The model did not return a usable result.")}</p>
              {detail.llm_result.decision && detail.llm_result.decision !== detail.suggested_decision && (
                <p className="signal-disagree-note"><CircleAlert size={12} /> Disagrees with the pipeline draft above.</p>
              )}
            </div>
          )}

          <div className="detail-grid">
            <div><strong>Diagnosis</strong><span>{detail.inference_case.diagnosis}</span></div>
            <div><strong>Requested service</strong><span>{detail.inference_case.requested_service}</span></div>
          </div>
          <div className="detail-block"><strong>Policy text</strong><p>{detail.inference_case.policy_text}</p></div>
          <div className="detail-block"><strong>Clinical evidence</strong><p>{detail.inference_case.clinical_evidence}</p></div>

          {detail.pipeline && (
            <details className="detail-block trace-details">
              <summary><strong>Agent trace &amp; audit brief</strong></summary>
              <PipelineTraceView trace={detail.pipeline} />
            </details>
          )}

          {detail.status === "auto_decided" ? (
            <div className="human-decision-card stp-card">
              <div className="human-decision-heading"><Zap size={17} /><strong>Finalised by straight-through processing</strong></div>
              <p><b>{detail.final_decision}</b> — calibrated confidence {detail.suggested_confidence.toFixed(3)} met the threshold. No human decision is needed; an admin can reopen the case to send it to the human queue.</p>
              {isAdmin && (
                <button className="button secondary" onClick={() => void reopenCase()} disabled={busy !== null}>
                  {busy === "reopen" ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />} Reopen for human review
                </button>
              )}
            </div>
          ) : detail.status === "reviewed" ? (
            <div className="human-decision-card">
              <div className="human-decision-heading"><UserCheck size={17} /><strong>Human decision recorded</strong></div>
              <p><b>{detail.human_decision}</b> by {detail.reviewed_by} on {detail.reviewed_at ? new Date(detail.reviewed_at).toLocaleString() : ""}</p>
              {detail.human_notes && <p className="human-decision-notes">"{detail.human_notes}"</p>}
              {isAdmin ? (
                <button className="button secondary" onClick={() => void reopenCase()} disabled={busy !== null}>
                  {busy === "reopen" ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />} Reopen for review
                </button>
              ) : <p className="muted-note">Recorded decisions are immutable; an admin can reopen the case.</p>}
            </div>
          ) : isOwnCase ? (
            <div className="maker-checker-notice">
              <Lock size={16} />
              <div><strong>Segregation of duties</strong><p>You submitted this case, so you cannot also record its human decision. Another reviewer must complete this step.</p></div>
            </div>
          ) : (
            <div className="decision-form">
              <div className="decision-form-heading"><ShieldAlert size={16} /> Record the human review decision</div>
              <div className="field">
                <span className="field-label" id="decision-choice-label">Decision</span>
                <div className="decision-choice" role="radiogroup" aria-labelledby="decision-choice-label">
                  {DECISION_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={decision === option.value}
                      className={`decision-option ${option.value.toLowerCase()} ${decision === option.value ? "selected" : ""}`}
                      onClick={() => setDecision(option.value)}
                    >
                      {option.label}
                      {option.draft === detail.suggested_decision && <small>pipeline draft</small>}
                    </button>
                  ))}
                </div>
              </div>
              <label className="field"><span className="field-label">Notes</span>
                <textarea rows={3} maxLength={4000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Document the basis for this decision, or add a template below…" />
              </label>
              <div className="phrase-chips note-templates" role="group" aria-label="Add a note template">
                {NOTE_TEMPLATES.map((template) => (
                  <button key={template} type="button" className="phrase-chip" onClick={() => addNote(template)}>+ {template}</button>
                ))}
              </div>
              <button className="button primary" onClick={() => void recordDecision()} disabled={busy !== null || !decision}>
                {busy === "decide" ? <LoaderCircle className="spin" size={16} /> : <ShieldCheck size={16} />}
                {busy === "decide" ? "Recording…" : decision ? "Record final decision" : "Choose a decision"}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
