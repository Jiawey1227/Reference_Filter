import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  cancelJob,
  continueJob,
  credentialAction,
  createJob,
  deleteJob,
  downloadUrl,
  getJob,
  JobStatus,
  listJobs,
  retryJob,
  testApiKey
} from "./api";

const PROFILE_KEY = "author-screening-calibration-v1";
const JOB_SESSION_KEY = "author-screening-job-session-v1";
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
type Calibration = { topic: string; lower: number; upper: number };
type JobSession = {
  id: string;
  runMode: string;
  submittedMode: string;
  scoredTopic: string;
  topic: string;
  lower: number;
  upper: number;
  affiliationEnabled: boolean;
  affiliationKeywords: string;
};
function readCalibration(): Calibration | null {
  try {
    const value = JSON.parse(localStorage.getItem(PROFILE_KEY) || "null");
    return value && typeof value.topic === "string" && value.topic.trim() &&
      Number.isFinite(value.lower) && Number.isFinite(value.upper) &&
      value.lower >= -1 && value.upper <= 1 && value.lower < value.upper ? value : null;
  } catch { return null; }
}
function readJobSession(): JobSession | null {
  try {
    const value = JSON.parse(localStorage.getItem(JOB_SESSION_KEY) || "null");
    return value && typeof value.id === "string" && value.id.trim() &&
      typeof value.runMode === "string" && typeof value.submittedMode === "string" &&
      typeof value.scoredTopic === "string" && typeof value.topic === "string" &&
      Number.isFinite(value.lower) && Number.isFinite(value.upper) &&
      typeof value.affiliationEnabled === "boolean" &&
      typeof value.affiliationKeywords === "string" ? value : null;
  } catch { return null; }
}
function saveJobSession(value: JobSession) {
  try {
    localStorage.setItem(JOB_SESSION_KEY, JSON.stringify(value));
    return true;
  } catch { return false; }
}
function clearJobSession() {
  try { localStorage.removeItem(JOB_SESSION_KEY); } catch { /* Browser storage is optional. */ }
}
function formatTimestamp(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}
function formatDuration(start: string, end: number) {
  const started = new Date(start).getTime();
  if (!Number.isFinite(started) || !Number.isFinite(end)) return "Unknown";
  const seconds = Math.max(0, Math.floor((end - started) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${remainder}s`;
  return `${remainder}s`;
}
const RUN_MODES = [
  { value: "embedding_only", label: "1. Generate Scores for Calibration" },
  { value: "llm_only", label: "2. Review Borderline Records" },
  { value: "full", label: "3. Screen a New List" }
] as const;

export function App() {
  const [apiKey, setApiKey] = useState("");
  const [savedKey, setSavedKey] = useState(false);
  const [savingKey, setSavingKey] = useState(false);

  useEffect(() => {
    credentialAction("status").then(result => setSavedKey(result.saved)).catch(err => setError(err.message));
  }, []);

  async function handleCredential(action: "save" | "delete") {
    setSavingKey(true);
    setError("");
    try {
      const result = await credentialAction(action, apiKey);
      setSavedKey(result.saved);
      setApiKey("");
      setNotice(result.saved ? "API key saved in the system credential store." : "Saved API key removed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Credential operation failed");
    } finally { setSavingKey(false); }
  }
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [calibration, setCalibration] = useState<Calibration | null>(readCalibration);
  const [runMode, setRunMode] = useState(calibration ? "full" : "embedding_only");
  const [llmMinScore, setLlmMinScore] = useState(calibration?.lower ?? 0.25);
  const [llmMaxScore, setLlmMaxScore] = useState(calibration?.upper ?? 0.35);
  const [affiliationEnabled, setAffiliationEnabled] = useState(false);
  const [affiliationKeywords, setAffiliationKeywords] = useState("");
  const [topic, setTopic] = useState(calibration?.topic ?? "");
  const [job, setJob] = useState<JobStatus | null>(null);
  const [jobs, setJobs] = useState<JobStatus[]>([]);
  const [clock, setClock] = useState(Date.now());
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [testing, setTesting] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [submittedMode, setSubmittedMode] = useState("");
  const [scoredTopic, setScoredTopic] = useState("");

  function applyJobSettings(next: JobStatus) {
    setJob(next);
    setRunMode(next.run_mode);
    setSubmittedMode(next.run_mode);
    setScoredTopic(next.topic);
    setTopic(next.topic);
    setLlmMinScore(next.llm_min_score);
    setLlmMaxScore(next.llm_max_score);
    setAffiliationEnabled(next.affiliation_enabled);
    setAffiliationKeywords(next.affiliation_keywords);
  }

  function rememberJob(next: JobStatus) {
    return saveJobSession({
      id: next.id,
      runMode: next.run_mode,
      submittedMode: next.run_mode,
      scoredTopic: next.topic,
      topic: next.topic,
      lower: next.llm_min_score,
      upper: next.llm_max_score,
      affiliationEnabled: next.affiliation_enabled,
      affiliationKeywords: next.affiliation_keywords
    });
  }

  function updateJobList(next: JobStatus) {
    setJobs(current => [next, ...current.filter(item => item.id !== next.id)]
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at)));
  }

  async function refreshJobs() {
    const items = await listJobs();
    setJobs(items);
    return items;
  }

  useEffect(() => {
    let cancelled = false;
    refreshJobs().then(items => {
      if (cancelled) return;
      const stored = readJobSession();
      const selected = stored ? items.find(item => item.id === stored.id) : null;
      if (selected) {
        applyJobSettings(selected);
        rememberJob(selected);
        setNotice("Task restored after page reload.");
      } else if (stored) {
        clearJobSession();
      }
    }).catch((err) => {
      if (!cancelled) setError(err instanceof Error ? err.message : "Could not load tasks");
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  function saveCalibration() {
    if (!topic.trim() || !Number.isFinite(llmMinScore) || !Number.isFinite(llmMaxScore) || llmMinScore < -1 || llmMaxScore > 1 || llmMinScore >= llmMaxScore) {
      setError("Enter a scope and valid lower / upper thresholds before confirming.");
      return;
    }
    try {
      const value = {topic, lower: llmMinScore, upper: llmMaxScore};
      localStorage.setItem(PROFILE_KEY, JSON.stringify(value));
      setCalibration(value);
      setNotice("Calibration saved on this browser. Future sessions will reuse this scope and thresholds.");
      setError("");
    } catch { setError("Could not save calibration in this browser."); }
  }

  async function continueToReview() {
    if (!job || submitting) return;
    if (!Number.isFinite(llmMinScore) || !Number.isFinite(llmMaxScore) || llmMinScore < -1 || llmMaxScore > 1 || llmMinScore >= llmMaxScore) {
      setError("Enter valid thresholds between -1 and 1, with lower below upper.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const next = await continueJob(job.id, llmMinScore, llmMaxScore);
      applyJobSettings(next);
      const sessionSaved = rememberJob(next);
      updateJobList(next);
      const value = {topic: scoredTopic, lower: llmMinScore, upper: llmMaxScore};
      try {
        localStorage.setItem(PROFILE_KEY, JSON.stringify(value));
        setCalibration(value);
        setNotice(sessionSaved
          ? "AI review started using the previous scores. Thresholds saved for this scope."
          : "AI review started, but this task cannot be restored after a page reload.");
      } catch { setNotice("AI review started. Browser storage is unavailable; thresholds were not saved."); }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start AI review");
    } finally { setSubmitting(false); }
  }

  const isActive = job?.status === "queued" || job?.status === "running";

  useEffect(() => {
    if (!job || !isActive) return;
    const timer = window.setInterval(() => {
      getJob(job.id).then(next => {
        setJob(next);
        updateJobList(next);
        if (next.status !== "queued" && next.status !== "running") {
          refreshJobs().catch(() => undefined);
        }
      }).catch((err) => setError(err.message));
    }, 1200);
    return () => window.clearInterval(timer);
  }, [job, isActive]);

  const statusTone = useMemo(() => {
    if (!job) return "idle";
    if (job.status === "completed") return "success";
    if (job.status === "failed") return "danger";
    if (job.status === "cancelled" || job.status === "interrupted") return "warning";
    return "active";
  }, [job]);

  async function handleTestKey() {
    setError("");
    setNotice("");
    setTesting(true);
    try {
      await testApiKey(apiKey);
      setNotice("Connection successful");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Connection test failed");
    } finally {
      setTesting(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setNotice("");
    if (!file) {
      setError("Please select an Excel file");
      return;
    }
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      setError("Only .xlsx files are supported");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setError("Excel file exceeds the 50 MB limit");
      return;
    }
    if (!Number.isFinite(llmMinScore) || !Number.isFinite(llmMaxScore) || llmMinScore < -1 || llmMaxScore > 1 || llmMinScore >= llmMaxScore) {
      setError("Thresholds must be between -1 and 1, with the lower threshold below the upper threshold");
      return;
    }
    if (affiliationEnabled && !affiliationKeywords.trim()) {
      setError("Enter affiliation keywords, one per line");
      return;
    }
    const form = new FormData();
    form.append("file", file);
    form.append("api_key", apiKey);
    form.append("topic", topic);
    form.append("affiliation_enabled", String(affiliationEnabled));
    form.append("affiliation_keywords", affiliationKeywords);
    form.append("run_mode", runMode);
    form.append("llm_min_score", String(llmMinScore));
    form.append("llm_max_score", String(llmMaxScore));

    setSubmitting(true);
    try {
      const created = await createJob(form);
      applyJobSettings(created);
      const sessionSaved = saveJobSession({
        id: created.id,
        runMode: created.run_mode,
        submittedMode: created.run_mode,
        scoredTopic: created.topic,
        topic: created.topic,
        lower: created.llm_min_score,
        upper: created.llm_max_score,
        affiliationEnabled: created.affiliation_enabled,
        affiliationKeywords: created.affiliation_keywords
      });
      updateJobList(created);
      refreshJobs().catch(() => undefined);
      setNotice(sessionSaved ? "Task created" : "Task created, but it cannot be restored after a page reload.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create task");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel() {
    if (!job) return;
    setError("");
    try {
      const next = await cancelJob(job.id);
      setJob(next);
      updateJobList(next);
      setNotice("Cancellation requested");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel task");
    }
  }

  function handleSelectJob(next: JobStatus) {
    applyJobSettings(next);
    rememberJob(next);
    setNotice(`Selected task ${next.id.slice(0, 8)}`);
    setError("");
  }

  async function handleRetryJob(target: JobStatus) {
    setError("");
    setNotice("");
    setSubmitting(true);
    try {
      const useCurrentThresholds = job?.id === target.id && target.run_mode === "llm_only";
      const lower = useCurrentThresholds ? llmMinScore : target.llm_min_score;
      const upper = useCurrentThresholds ? llmMaxScore : target.llm_max_score;
      if (target.run_mode === "llm_only" &&
        (!Number.isFinite(lower) || !Number.isFinite(upper) || lower < -1 || upper > 1 || lower >= upper)) {
        setError("Enter valid thresholds between -1 and 1, with lower below upper.");
        return;
      }
      const next = await retryJob(
        target.id,
        apiKey,
        target.run_mode === "llm_only" ? {lower, upper} : undefined
      );
      applyJobSettings(next);
      rememberJob(next);
      updateJobList(next);
      refreshJobs().catch(() => undefined);
      setNotice("Task restarted from its original input and settings.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not retry task");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteJob(target: JobStatus) {
    setError("");
    try {
      await deleteJob(target.id);
      if (job?.id === target.id) {
        setJob(null);
        clearJobSession();
      }
      await refreshJobs();
      setNotice(`Deleted task ${target.id.slice(0, 8)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete task");
    }
  }

  async function handleDeleteFinishedJobs() {
    setError("");
    try {
      const finished = jobs.filter(item => item.status !== "queued" && item.status !== "running");
      for (const item of finished) await deleteJob(item.id);
      if (job && finished.some(item => item.id === job.id)) {
        setJob(null);
        clearJobSession();
      }
      await refreshJobs();
      setNotice(`Deleted ${finished.length} finished task${finished.length === 1 ? "" : "s"}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete finished tasks");
    }
  }

  const visibleJobs = jobs.slice(0, 20);
  const canRetryCurrent = job?.status === "interrupted" || job?.status === "failed" || job?.status === "cancelled";
  const jobEnd = job && (job.status === "queued" || job.status === "running")
    ? clock
    : job ? new Date(job.updated_at).getTime() : clock;
  const elapsed = job ? formatDuration(job.created_at, jobEnd) : "";

  return (
    <main className="app">
      <section className="workspace" aria-label="Author Screening Workspace">
        <header className="topbar">
          <div>
            <h1>Author Scope Screening</h1>
            <p>Upload an author list to screen research records against your scope. Local preview v0.1.0.</p>
          </div>
          <div className={`status-pill ${statusTone}`}>
            {job ? job.status : "ready"}
          </div>
        </header>

        <div className="layout">
          <form id="screening-form" className="panel form-panel" onSubmit={handleSubmit}>
            <section className="field-group">
              <div className="section-head">
                <h2>Setup</h2>
                <button type="button" className="secondary" onClick={handleTestKey} disabled={testing || isActive}>
                  {testing ? "Testing..." : "Test Connection"}
                </button>
              </div>

              <label>
                <span>Alibaba Cloud Model Studio API Key</span>
                <input
                  value={apiKey}
                  type="password"
                  autoComplete="off"
                  placeholder={savedKey ? "Using saved API key — enter a new key to replace it" : "Enter your API key"}
                  onChange={(event) => setApiKey(event.target.value)}
                  disabled={isActive || savingKey}
                  required={!savedKey}
                />
              </label>

              <div className="actions">
                <button type="button" className="secondary" disabled={isActive || savingKey || !apiKey.trim()} onClick={() => handleCredential("save")}>{savingKey ? "Please wait..." : "Save API Key"}</button>
                <button type="button" className="secondary" disabled={isActive || savingKey || !savedKey} onClick={() => handleCredential("delete")}>Forget Saved Key</button>
              </div>
              <p>{savedKey ? "A saved key is available. Leave the field empty to use it." : "Saving is optional. Saved keys stay in this computer’s system credential store (macOS Keychain), not browser storage."}</p>

              <details>
                <summary>How do I get an API key?</summary>
                <ol>
                  <li>Sign in to Alibaba Cloud, complete any required account verification, and activate Model Studio.</li>
                  <li>Open the Model Studio console and select China (Beijing).</li>
                  <li>Create a pay-as-you-go API key on the API Key management page and copy it securely.</li>
                  <li>Paste it into the field above and click Test Connection.</li>
                </ol>
                <p>Use a Model Studio API key, not an Alibaba Cloud AccessKey or Coding Plan key. API usage may incur charges on your account. Keep your key private.</p>
                <a href="https://www.alibabacloud.com/help/en/model-studio/get-api-key" target="_blank" rel="noreferrer">Read the official guide</a>
              </details>

              <div className="file-field">
                <span id="excel-file-label">Excel File</span>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx"
                  hidden
                  aria-label="Choose an Excel file"
                  onChange={(event) => {
                    const selected = event.target.files?.[0] ?? null;
                    if (selected && !selected.name.toLowerCase().endsWith(".xlsx")) {
                      setError("Only .xlsx files are supported");
                      setFile(null);
                      event.target.value = "";
                      return;
                    }
                    if (selected && selected.size > MAX_UPLOAD_BYTES) {
                      setError("Excel file exceeds the 50 MB limit");
                      setFile(null);
                      event.target.value = "";
                      return;
                    }
                    setError("");
                    setFile(selected);
                  }}
                  disabled={isActive}
                />
                <div className="file-picker">
                  <button type="button" className="secondary" disabled={isActive}
                    aria-describedby="excel-file-name" onClick={() => fileInputRef.current?.click()}>
                    Browse Files
                  </button>
                  <span id="excel-file-name" className="file-name" aria-live="polite">
                    {file?.name ?? "No file selected"}
                  </span>
                </div>
              </div>

              <p>Email and Article are required. Email identifies the scholar; Name is optional. Keywords and Abstract provide research context; Affiliation supports optional keyword highlighting. Use .xlsx files up to 50 MB and 50,000 records. Country, H Index, and citations do not affect screening.</p>
              <div className="mode-row" role="radiogroup" aria-label="Run Mode">
                {RUN_MODES.map((mode) => (
                  <label className="mode-option" key={mode.value}>
                    <input
                      type="radio"
                      name="run-mode"
                      value={mode.value}
                      checked={runMode === mode.value}
                      onChange={() => setRunMode(mode.value)}
                      disabled={isActive}
                    />
                    <span>{mode.label}</span>
                  </label>
                ))}
              </div>
            </section>

            <section className={`field-group two-col${runMode === "llm_only" ? "" : " is-locked"}`} aria-disabled={runMode !== "llm_only"}>
              <label>
                <span>Out-of-scope Threshold (Lower)</span>
                <input
                  type="number"
                  step={0.01}
                  value={llmMinScore}
                  onChange={(event) => setLlmMinScore(Number(event.target.value))}
                  disabled={isActive || runMode !== "llm_only"}
                />
              </label>
              <label>
                <span>In-scope Threshold (Upper)</span>
                <input
                  type="number"
                  step={0.01}
                  value={llmMaxScore}
                  onChange={(event) => setLlmMaxScore(Number(event.target.value))}
                  disabled={isActive || runMode !== "llm_only"}
                />
              </label>
              <p className="threshold-note">
                {runMode === "llm_only"
                  ? "Find one nearly unrelated record and use its score as the upper threshold. Find one clearly unrelated record and use its score as the lower threshold. Scores between those two are the middle range and go to AI review."
                  : runMode === "full"
                    ? "This step reuses the saved range. Choose step 2 to change it."
                    : "Not used in this step. Generate scores first, then set the range in step 2 by comparing records you already know."}
              </p>
            </section>

            <section className="field-group">
              <label>
                <span>Target Research Scope</span>
                <textarea
                  value={topic}
                  onChange={(event) => setTopic(event.target.value)}
                  disabled={isActive}
                  required
                  rows={7}
                  placeholder="This Special Issue focuses on …, including …. Studies on … are outside the intended scope."
                />
                <small>
                  {runMode === "llm_only"
                    ? "When the uploaded workbook contains a Settings sheet, its saved research scope is used for AI review."
                    : "No fixed format is required. Write ordinary text covering the Special Issue focus, the research areas it includes, and any clear boundaries. A short paragraph is more useful than a single broad label such as “medicine.” Do not enter one keyword per line; that format is only for affiliation keywords."}
                </small>
              </label>
            </section>

            <section className="field-group">
              <p>Scores at or below the lower threshold are out of scope; scores at or above the upper threshold are in scope. Records between the thresholds receive AI review. A score is a similarity, not a probability. Generate Scores Only does not produce a final scope decision.</p>
              <label className="mode-option">
                <input type="checkbox" checked={affiliationEnabled} onChange={(event) => setAffiliationEnabled(event.target.checked)} disabled={isActive} />
                <span>Highlight Matching Affiliations</span>
              </label>
              {affiliationEnabled && <label>
                <span>Affiliation Keywords — One per Line</span>
                <textarea rows={5} value={affiliationKeywords} onChange={(event) => setAffiliationKeywords(event.target.value)} disabled={isActive} required placeholder={"cardiology\ncardiovascular\nvascular"} />
                <small>Matching Affiliation cells are highlighted green in the Excel output. Any keyword can match, ignoring case; no automatic translation. Unmatched or missing affiliations remain uncolored and do not affect research decisions.</small>
              </label>}
            </section>

          </form>

          <aside className="panel insight-panel">
            <section className="progress-block">
              <h2>Task Status</h2>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${job?.progress ?? 0}%` }} />
              </div>
              <div className="progress-meta">
                <span>{job?.message ?? "Ready to start"}</span>
                <strong>{job ? `${job.progress}%` : "0%"}</strong>
              </div>
              {job && (
                <dl className="status-detail">
                  <div><dt>Last updated</dt><dd>{formatTimestamp(job.updated_at)}</dd></div>
                  <div><dt>Elapsed</dt><dd>{elapsed}</dd></div>
                  <div><dt>Source file</dt><dd>{job.input_name}</dd></div>
                </dl>
              )}
              {job?.cancel_requested && isActive && (
                <p className="notice">Cancellation requested. Waiting for the current API call to finish.</p>
              )}
              {notice && <p className="notice">{notice}</p>}
              {(error || job?.error) && <p className="error">{error || job?.error}</p>}
            </section>

            <section className="log-block">
              <h2>Activity Log</h2>
              <div className="logs" aria-live="polite">
                {(job?.logs.length ? job.logs : ["No activity yet"]).map((line, index) => (
                  <p key={`${line}-${index}`}>{line}</p>
                ))}
              </div>
            </section>

            <section className="task-list-block">
              <div className="section-head">
                <h2>Recent Tasks</h2>
                <button type="button" className="secondary" onClick={handleDeleteFinishedJobs} disabled={!jobs.some(item => item.status !== "queued" && item.status !== "running")}>
                  Delete Finished
                </button>
              </div>
              <div className="task-list">
                {visibleJobs.length === 0 && <p className="empty-state">No saved tasks.</p>}
                {visibleJobs.map(item => {
                  const active = item.status === "queued" || item.status === "running";
                  const canRetry = item.status === "interrupted" || item.status === "failed" || item.status === "cancelled";
                  return (
                    <div className={`task-row${job?.id === item.id ? " selected" : ""}`} key={item.id}>
                      <button type="button" className="task-select" onClick={() => handleSelectJob(item)}>
                        <span className="task-topic">{item.topic || "Untitled task"}</span>
                        <span className="task-meta">
                          <span className={`task-status ${item.status}`}>{item.status}</span>
                          {formatTimestamp(item.updated_at)}
                        </span>
                      </button>
                      <div className="task-actions">
                        {canRetry && <button type="button" className="secondary" onClick={() => handleRetryJob(item)}>Retry</button>}
                        <button type="button" className="secondary" onClick={() => handleDeleteJob(item)} disabled={active}>Delete</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <div className="actions">
              <button type="button" className="secondary" disabled={isActive || runMode !== "llm_only"} onClick={saveCalibration}>Confirm &amp; Save Thresholds</button>
              <button type="submit" form="screening-form" className="primary" disabled={submitting || isActive || !file}>
                {submitting ? "Creating..." : "Start Processing"}
              </button>
              <button type="button" className="secondary" onClick={handleCancel} disabled={!isActive}>
                Cancel Task
              </button>
              {job && canRetryCurrent && submittedMode === "llm_only" && (
                <button type="button" className="primary" disabled={submitting || isActive} onClick={() => handleRetryJob(job)}>
                  Retry Step 2
                </button>
              )}
              {job?.download_ready && (
                <a className="download" href={downloadUrl(job.id)}>
                  Download Results
                </a>
              )}
              {job?.download_ready && submittedMode === "embedding_only" && <button type="button" className="primary" disabled={submitting || isActive} onClick={continueToReview}>{submitting ? "Starting..." : "Continue to AI Review"}</button>}
            </div>
          </aside>
        </div>
      </section>
    </main>
  );
}
