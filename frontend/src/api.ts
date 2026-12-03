export const API_BASE = "";

export type ProviderInfo = {
  provider: string;
  base_url: string;
  embedding_model: string;
  llm_model: string;
  embedding_max_batch_size: number;
};

export type JobStatus = {
  name: string;
  starred: boolean;
  id: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
  progress: number;
  message: string;
  logs: string[];
  error?: string | null;
  created_at: string;
  updated_at: string;
  download_ready: boolean;
  topic: string;
  run_mode: string;
  llm_min_score: number;
  llm_max_score: number;
  affiliation_enabled: boolean;
  affiliation_keywords: string;
  source_job_id?: string | null;
  cancel_requested: boolean;
  input_name: string;
};

export async function getProvider(): Promise<ProviderInfo> {
  const response = await fetch(`${API_BASE}/api/provider`);
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export async function testApiKey(apiKey: string) {
  const response = await fetch(`${API_BASE}/api/config/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: apiKey })
  });
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export async function createJob(form: FormData): Promise<JobStatus> {
  const response = await fetch(`${API_BASE}/api/jobs`, {
    method: "POST",
    body: form
  });
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export async function getJob(jobId: string): Promise<JobStatus> {
  const response = await fetch(`${API_BASE}/api/jobs/${jobId}`);
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export async function listJobs(): Promise<JobStatus[]> {
  const response = await fetch(`${API_BASE}/api/jobs`);
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export async function editJob(id: string, edit: { name?: string; starred?: boolean }): Promise<JobStatus> {
  const response = await fetch(`${API_BASE}/api/jobs/${id}`, {
    method: "PATCH", headers: {"Content-Type": "application/json"}, body: JSON.stringify(edit)
  });
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export async function deleteJob(jobId: string): Promise<{deleted: boolean}> {
  const response = await fetch(`${API_BASE}/api/jobs/${jobId}`, {method: "DELETE"});
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export async function retryJob(
  jobId: string,
  apiKey = "",
  thresholds?: {lower: number; upper: number}
): Promise<JobStatus> {
  const form = new FormData();
  if (apiKey.trim()) form.append("api_key", apiKey);
  if (thresholds) {
    form.append("lower", String(thresholds.lower));
    form.append("upper", String(thresholds.upper));
  }
  const response = await fetch(`${API_BASE}/api/jobs/${jobId}/retry`, {
    method: "POST",
    body: form
  });
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export async function cancelJob(jobId: string): Promise<JobStatus> {
  const response = await fetch(`${API_BASE}/api/jobs/${jobId}/cancel`, {
    method: "POST"
  });
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export function downloadUrl(jobId: string) {
  return `${API_BASE}/api/jobs/${jobId}/download`;
}

async function readError(response: Response) {
  try {
    const data = await response.json();
    return data.detail || response.statusText;
  } catch {
    return response.statusText;
  }
}

export async function credentialAction(action: "status" | "save" | "delete", apiKey = ""): Promise<{saved: boolean}> {
  const response = await fetch(`${API_BASE}/api/config/credential`, {
    method: action === "status" ? "GET" : action === "save" ? "POST" : "DELETE",
    headers: {"Content-Type": "application/json", "X-Credential-Action": action},
    ...(action === "save" ? {body: JSON.stringify({api_key: apiKey})} : {})
  });
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export async function continueJob(jobId: string, lower: number, upper: number, apiKey = ""): Promise<JobStatus> {
  const response = await fetch(`${API_BASE}/api/jobs/${jobId}/continue`, {
    method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({lower, upper, api_key: apiKey})
  });
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}

export type ScoreSummary = {topic: string; total: number; decisions: Record<string, number>; sources: Record<string, number>};
export async function scorePreview(lower: number, upper: number, jobId?: string, file?: File): Promise<ScoreSummary> {
  const form = new FormData();
  form.append("lower", String(lower)); form.append("upper", String(upper));
  if (file) form.append("file", file);
  const response = jobId
    ? await fetch(`/api/jobs/${jobId}/summary?lower=${lower}&upper=${upper}`)
    : await fetch("/api/score-preview", {method: "POST", body: form});
  if (!response.ok) throw new Error(await readError(response));
  return response.json();
}
