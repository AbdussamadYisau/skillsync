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
  sync: () => post<SyncResult>("/api/sync"),

  scan: (repo: string) => post<RepoScan>("/api/remote/scan", { repo }),
  importSkills: (body: { repo: string; commit: string; paths: string[]; replace: string[] }) =>
    post<RemoteImportResult>("/api/remote/import", body),

  repos: () => request<RepoInfo[]>("/api/repos"),
  addRepo: (path: string) => post<RepoInfo>("/api/repos/add", { path }),
  removeRepo: (path: string) => post<{ ok: true }>("/api/repos/remove", { path }),
  install: (body: { path: string; skills: string[]; agents?: string[]; replace?: string[] }) =>
    post<RepoActionResult>("/api/repos/install", body),
  pull: (body: { path: string; name: string; agent: string }) => post<RepoActionResult>("/api/repos/pull", body),
  prPreview: (path: string) => post<PrPreview>("/api/repos/pr/preview", { path }),
  openPr: (body: { path: string; title: string; body: string }) => post<{ result: PrResult; repo: RepoInfo }>("/api/repos/pr", body),
};
