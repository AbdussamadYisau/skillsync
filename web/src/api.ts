import type { Handoff, HandoffDraft, HandoffSummary } from "../../src/core/handoff-format";
import type {
  ApiError,
  Overview,
  PrPreview,
  PrResult,
  RemoteImportResult,
  RepoEvent,
  RepoInfo,
  RepoScan,
  SkillDetail,
  SkillConflict,
  SkillComparison,
  SyncResult,
} from "../../src/core/types";

export class RequestError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new RequestError("Can't reach skillsync. Is `skillsync ui` still running?", "OFFLINE");
  }
  const body = (await res.json().catch(() => null)) as T | ApiError | null;
  if (!res.ok) {
    const err = body as ApiError | null;
    throw new RequestError(err?.error ?? `${res.status} ${res.statusText}`, err?.code);
  }
  return body as T;
}

const post = <T>(url: string, body: unknown = {}) =>
  request<T>(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export type RepoActionResult = { events: RepoEvent[]; repo: RepoInfo };

export const api = {
  overview: () => request<Overview>("/api/overview"),
  skill: (name: string) => request<SkillDetail>(`/api/skills/${encodeURIComponent(name)}`),
  compareConflict: (conflict: SkillConflict) => post<SkillComparison>("/api/conflicts/compare", conflict),
  resolveConflict: (conflict: SkillConflict, choice: "hub" | "other", comparison: SkillComparison) =>
    post<{ backedUpTo?: string }>("/api/conflicts/resolve", {
      ...conflict, choice, hubRevision: comparison.hub?.revision ?? null, otherRevision: comparison.other.revision,
    }),
  sync: () => post<SyncResult>("/api/sync"),

  scan: (repo: string) => post<RepoScan>("/api/remote/scan", { repo }),
  importSkills: (body: { repo: string; commit: string; paths: string[]; replace: string[] }) =>
    post<RemoteImportResult>("/api/remote/import", body),

  handoffs: () => request<HandoffSummary[]>("/api/handoffs"),
  handoff: (id: string) => request<Handoff>(`/api/handoffs/${encodeURIComponent(id)}`),
  saveHandoff: (draft: HandoffDraft) => post<Handoff>("/api/handoffs", draft),
  removeHandoff: (id: string) => request<{ ok: true }>(`/api/handoffs/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
  }),

  repos: () => request<RepoInfo[]>("/api/repos"),
  addRepo: (path: string) => post<RepoInfo>("/api/repos/add", { path }),
  removeRepo: (path: string) => post<{ ok: true }>("/api/repos/remove", { path }),
  install: (body: { path: string; skills: string[]; agents?: string[]; replace?: string[] }) =>
    post<RepoActionResult>("/api/repos/install", body),
  pull: (body: { path: string; name: string; agent: string }) => post<RepoActionResult>("/api/repos/pull", body),
  prPreview: (path: string) => post<PrPreview>("/api/repos/pr/preview", { path }),
  openPr: (body: { path: string; title: string; body: string }) => post<{ result: PrResult; repo: RepoInfo }>("/api/repos/pr", body),
};
