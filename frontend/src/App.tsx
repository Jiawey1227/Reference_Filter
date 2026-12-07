import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  continueJob, scorePreview, ScoreSummary,
  cancelJob,
  credentialAction,
  createJob,
  deleteJob,
  editJob,
  downloadUrl,
  getJob,
  JobStatus,
  listJobs,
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
export function App() {
  const [reviewSource, setReviewSource] = useState<string | null>(null);
  const [summary, setSummary] = useState<ScoreSummary | null>(null);
  const [summaryError, setSummaryError] = useState("");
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
  const [calibration] = useState<Calibration | null>(readCalibration);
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


  function applyJobSettings(next: JobStatus) {
    setReviewSource(null);
    setJob(next);
    setRunMode(next.run_mode);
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

  useEffect(() => {
    let stale = false;
    setSummary(null); setSummaryError("");
    const id = reviewSource || (runMode !== "llm_only" && job?.download_ready && job.run_mode === runMode ? job.id : undefined);
    const upload = !reviewSource && runMode === "llm_only" ? file : null;
    const completedId = !reviewSource && job?.download_ready && job.run_mode === runMode ? job.id : undefined;
    if (!id && !upload && !completedId) return;
    const timer = window.setTimeout(() => {
      scorePreview(llmMinScore, llmMaxScore, upload ? undefined : id || completedId, upload || undefined)
        .then(value => { if (!stale) setSummary(value); })
        .catch(err => { if (!stale) setSummaryError(err.message); });
    }, 250);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [reviewSource, file, runMode, job?.id, job?.download_ready, llmMinScore, llmMaxScore]);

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
    if (reviewSource) {
      if (!summary || summaryError) return;
      setSubmitting(true);
      try {
        const next = await continueJob(reviewSource, llmMinScore, llmMaxScore, apiKey);
        applyJobSettings(next); rememberJob(next); updateJobList(next);
        setFile(null);
        setNotice("Review started using the original scored workbook and saved research scope.");
      } catch (err) { setError(err instanceof Error ? err.message : "Could not continue task"); }
      finally { setSubmitting(false); }
      return;
    }
    if (runMode === "llm_only" && (!summary || summaryError)) {
      setError("Please wait for the scored workbook validation to finish."); return;
    }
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
    form.append("topic", runMode === "llm_only" ? "" : topic);
    form.append("affiliation_enabled", String(affiliationEnabled));
    form.append("affiliation_keywords", affiliationKeywords);
    form.append("run_mode", runMode);
    form.append("llm_min_score", String(llmMinScore));
    form.append("llm_max_score", String(llmMaxScore));

    setSubmitting(true);
    try {
      const created = await createJob(form);
      applyJobSettings(created);
      setFile(null);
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

  async function manageTask(item: JobStatus, action: "rename" | "star" | "delete") {
    const title = item.name || item.topic || "Untitled task";
    try {
      if (action === "delete") {
        if (!window.confirm(`Delete “${title}” and its saved files?`)) return;
        await deleteJob(item.id);
        setJobs(current => current.filter(task => task.id !== item.id));
        if (job?.id === item.id) {
          setJob(null);
          clearJobSession();
        }
      } else {
        const name = action === "rename" ? window.prompt("Task name", title)?.trim() : undefined;
        if (action === "rename" && !name) return;
        const next = await editJob(item.id, name ? {name} : {starred: !item.starred});
        updateJobList(next);
        setJob(current => current?.id === next.id ? next : current);
      }
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update task");
    }
  }

  const visibleJobs = [...jobs].sort((a, b) => Number(b.starred) - Number(a.starred));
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
            <p>Upload an author list to screen research records against your scope. Local preview v0.1.1.</p>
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
                  required={!savedKey && !reviewSource}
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
                    setReviewSource(null);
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

              {reviewSource && <p className="notice">Continuing a completed scoring task. No upload is needed. Its saved research scope and affiliation highlighting settings will be used.</p>}
              <p>Email and Article are required. Email identifies the scholar; Name is optional. Keywords and Abstract provide research context; Affiliation supports optional keyword highlighting. Use .xlsx files up to 50 MB and 50,000 records. Country, H Index, and citations do not affect screening.</p>
              <div className="mode-row" role="radiogroup" aria-label="Workflow">
                <label className="mode-option"><input type="radio" name="scenario" checked={runMode !== "full"} disabled={isActive} onChange={() => { setReviewSource(null); setRunMode("embedding_only"); setFile(null); }} />Step 1: Generate Scores for Calibration</label>
                <label className="mode-option"><input type="radio" name="scenario" checked={runMode === "full"} disabled={isActive || (!calibration && !jobs.some(item => item.status === "completed" && item.run_mode !== "embedding_only"))} onChange={() => {
                  const previous = jobs.find(item => item.status === "completed" && item.run_mode !== "embedding_only");
                  if (previous) applyJobSettings(previous);
                  setReviewSource(null); setRunMode("full"); setFile(null); setJob(null);
                }} />Step 3: Screen a new list using existing settings</label>
              </div>
              {runMode !== "full" ? <>
                <p>Upload a list → Generate scores → Inspect records → Set thresholds and continue review.</p>
                <button type="button" className="secondary" disabled={isActive} onClick={() => { setReviewSource(null); setRunMode(runMode === "llm_only" ? "embedding_only" : "llm_only"); setFile(null); setSummary(null); }}>
                  {runMode === "llm_only" ? "Return to Step 1" : "Continue to Step 2"}
                </button>
              </> : <>
                <p>Use a previous review task’s scope and thresholds to screen a new list. You do not need to process the same file again.</p>
                <label><span>Review task to reuse settings from</span><select disabled={isActive} defaultValue="" onChange={event => {
                  const previous = jobs.find(item => item.id === event.target.value);
                  if (previous) { applyJobSettings(previous); setRunMode("full"); setJob(null); }
                }}><option value="" disabled>Current settings loaded; select another completed task if needed</option>
                  {jobs.filter(item => item.status === "completed" && item.run_mode !== "embedding_only").map(item => <option key={item.id} value={item.id}>{item.name || item.topic}</option>)}
                </select></label>
              </>}
              {!calibration && !jobs.some(item => item.status === "completed" && item.run_mode !== "embedding_only") && <p>Complete calibration and review first, then reuse those settings to screen a new list.</p>}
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
                    ? "Uses the loaded thresholds. Return to calibration to change them."
                    : "Not used in this step. Generate scores first, then set the range when continuing review by comparing records you already know."}
              </p>
            </section>

            <section className="field-group">
              <label>
                <span>Target Research Scope</span>
                <textarea
                  value={runMode === "llm_only" ? summary?.topic || "" : topic}
                  onChange={(event) => setTopic(event.target.value)}
                  disabled={isActive || runMode === "llm_only"}
                  required
                  rows={7}
                  placeholder={runMode === "llm_only" ? "Scope from the scored workbook" : "This Special Issue focuses on …, including …. Studies on … are outside the intended scope."}
                />
                <small>
                  {runMode === "llm_only"
                    ? "Choose the workbook downloaded after generating scores, then start processing. Its saved scope is used for review."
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
                <p className="notice">Stopping task…</p>
              )}
              {notice && <p className="notice">{notice}</p>}
              {(error || job?.error) && <p className="error">{error || job?.error}</p>}
            </section>

            {summaryError && <p className="error">{summaryError}</p>}
            {summary && <section className="progress-block">
              <h2>{runMode === "llm_only" && (reviewSource || file) ? "Scored workbook ready" : job?.run_mode === "embedding_only" ? "Scores generated (not yet screened)" : "Screening results"}</h2>
              {(reviewSource || (runMode === "llm_only" && file)) ? <>
                <p>{summary.total} records. The research scope has been loaded from the scored workbook. Set thresholds to begin review.</p>
              </> : job?.run_mode === "embedding_only" ? <p>Scores generated for {summary.total} records. Download and inspect them, then set thresholds to continue review. This is not the final screening list.</p> : <>
                <p>In scope: {summary.decisions["in scope"] || 0}; Out of scope: {summary.decisions["out of scope"] || 0}; Need manual check: {summary.decisions["need manual check"] || 0}.</p>
                <p>Judged by thresholds: {summary.sources["user threshold"] || 0}; AI review: {summary.sources["LLM review"] || 0}.</p>
                <p>Prioritize records marked need manual check, and spot-check automatically included and excluded records. Editors make the final invitation decisions.</p>
              </>}
              <p>Results: decisions and reasons. Details: decision sources. Settings: the scope and parameters used. Green affiliation highlights indicate keyword matches only and do not affect research decisions.</p>
            </section>}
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
              </div>
              <div className="task-list">
                {visibleJobs.length === 0 && <p className="empty-state">No saved tasks.</p>}
                {visibleJobs.map(item => {
                  return (
                    <div className={`task-row${job?.id === item.id ? " selected" : ""}`} key={item.id}>
                      <button type="button" className="task-select" onClick={() => handleSelectJob(item)}>
                        <span className="task-topic">{item.name || item.topic || "Untitled task"}</span>
                        <span className="task-meta">
                          <span className={`task-status ${item.status}`}>{item.status}</span>
                          {formatTimestamp(item.updated_at)}
                        </span>
                      </button>
                      <div className="task-actions">
                        <button type="button" className="secondary" aria-pressed={item.starred} onClick={() => manageTask(item, "star")}>{item.starred ? "★ Unstar" : "☆ Star"}</button>
                        <button type="button" className="secondary" onClick={() => manageTask(item, "rename")}>Rename</button>
                        <button type="button" className="secondary" disabled={["running", "queued"].includes(item.status)} onClick={() => manageTask(item, "delete")}>Delete</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <div className="actions">
              <button type="submit" form="screening-form" className="primary" disabled={submitting || isActive || (!file && !reviewSource) || (runMode === "llm_only" && (!summary || !!summaryError))}>
                {submitting ? "Creating..." : reviewSource ? "Start Review with These Thresholds" : "Start Processing"}
              </button>
              <button type="button" className="secondary" onClick={handleCancel} disabled={!isActive || job?.cancel_requested}>
                Cancel Task
              </button>
              {job?.download_ready && job.run_mode === "embedding_only" && !reviewSource && (
                <button type="button" className="primary" onClick={() => { setReviewSource(job.id); setRunMode("llm_only"); setFile(null); setSummary(null); setError(""); }}>Set Thresholds and Continue Review</button>
              )}
              {job?.download_ready && (
                <a className="download" href={downloadUrl(job.id)}>
                  {job.run_mode === "embedding_only" ? "Download Scores" : "Download Results"}
                </a>
              )}
            </div>
          </aside>
        </div>
      </section>
    </main>
  );
}
