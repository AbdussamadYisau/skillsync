import { useEffect, useMemo, useState } from "react";
import type { PrResult, RepoCell, RepoEvent, RepoInfo, RepoSkillRow } from "../../src/core/types";
import { api, type RepoActionResult } from "./api";
import { plural, REPO_HELP, REPO_LABEL } from "./labels";
import { PrPanel } from "./PrPanel";
import { Empty, Spinner } from "./ui";

const OWN_CHANGES: RepoCell[] = ["edited", "diverged", "differs"];

export function ReposPage({ onHubChanged }: { onHubChanged: () => void }) {
  const [repos, setRepos] = useState<RepoInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [path, setPath] = useState("");
  const [adding, setAdding] = useState(false);

  const load = async () => {
    try {
      setRepos(await api.repos());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdding(true);
    setError(null);
    try {
      const repo = await api.addRepo(path);
      setRepos((rs) => [...(rs ?? []).filter((r) => r.path !== repo.path), repo]);
      setPath("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAdding(false);
    }
  };

  const replace = (updated: RepoInfo) => setRepos((rs) => rs?.map((r) => (r.path === updated.path ? updated : r)) ?? null);

  return (
    <>
      <section className="panel">
        <h2 className="panel-title">Repos</h2>
        <p className="small muted">
          Projects that carry their own copies of skills in <code>.claude/skills</code> and <code>.agents/skills</code>, so
          teammates and CI get them too. Copies are real files: commit them with the project.
        </p>
        <form className="scan-form" onSubmit={add}>
          <input
            className="search"
            placeholder="~/work/my-app"
            aria-label="Project folder"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            disabled={adding}
            spellCheck={false}
          />
          <button className="btn primary" disabled={adding || !path.trim()}>
            {adding ? "Adding…" : "Add repo"}
          </button>
        </form>
      </section>

      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}

      {!repos ? (
        <p className="muted center">
          <Spinner /> Loading repos…
        </p>
      ) : repos.length === 0 ? (
        <Empty title="No repos yet">Add a project folder above to see which hub skills it has and keep them up to date.</Empty>
      ) : (
        repos.map((r) => (
          <RepoCard
            key={r.path}
            repo={r}
            onChange={replace}
            onRemove={() => setRepos((rs) => rs?.filter((x) => x.path !== r.path) ?? null)}
            onHubChanged={onHubChanged}
          />
        ))
      )}

      {repos && repos.length > 0 && <Legend />}
    </>
  );
}

function RepoCard({
  repo,
  onChange,
  onRemove,
  onHubChanged,
}: {
  repo: RepoInfo;
  onChange: (r: RepoInfo) => void;
  onRemove: () => void;
  onHubChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [events, setEvents] = useState<RepoEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [prOpen, setPrOpen] = useState(false);
  const [pr, setPr] = useState<PrResult | null>(null);
  const agents = repo.targets.map((t) => t.agent);

  const run = async (label: string, action: () => Promise<RepoActionResult | RepoActionResult[]>, hubChanged = false) => {
    setBusy(label);
    setError(null);
    try {
      const results = [await action()].flat();
      setEvents(results.flatMap((r) => r.events));
      onChange(results[results.length - 1].repo);
      if (hubChanged) onHubChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const agentsWith = (row: RepoSkillRow, states: RepoCell[]) => agents.filter((a) => states.includes(row.cells[a]));

  // Per agent, the skills where the hub is newer: safe to update.
  const behind = useMemo(() => {
    const byAgent = new Map<string, string[]>();
    for (const s of repo.skills) for (const a of agentsWith(s, ["behind"])) byAgent.set(a, [...(byAgent.get(a) ?? []), s.name]);
    return byAgent;
  }, [repo]);
  const behindCount = [...behind.values()].reduce((n, l) => n + l.length, 0);

  const updateAll = () =>
    run("update-all", () =>
      Promise.all([...behind].map(([agent, skills]) => api.install({ path: repo.path, skills, agents: [agent] })))
    );

  const remove = async () => {
    if (!confirm(`Stop tracking ${repo.display}? Nothing in the repo is changed.`)) return;
    try {
      await api.removeRepo(repo.path);
      onRemove();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const refresh = () =>
    run("refresh", async () => {
      const all = await api.repos();
      const mine = all.find((r) => r.path === repo.path);
      if (!mine) throw new Error("This repo is no longer in the list.");
      return { events: [], repo: mine };
    });

  return (
    <section className="panel repo">
      <header className="repo-head">
        <div className="repo-title">
          <h2 className="panel-title mono">{repo.display}</h2>
          <div className="repo-meta">
            {repo.git ? (
              <>
                <span className="badge subtle mono">⎇ {repo.git.branch ?? "detached"}</span>
                {repo.git.changes > 0 && (
                  <span className="badge warn" title="Uncommitted changes in .claude/skills and .agents/skills">
                    {plural(repo.git.changes, "uncommitted change")}
                  </span>
                )}
              </>
            ) : (
              repo.exists && <span className="badge subtle">not a git repo</span>
            )}
          </div>
        </div>
        <div className="actions">
          {repo.git && (repo.git.changes > 0 || repo.git.branch?.startsWith("skillsync/")) && !prOpen && (
            <button className="btn" onClick={() => setPrOpen(true)} disabled={!!busy}>
              Open pull request
            </button>
          )}
          {behindCount > 0 && (
            <button className="btn primary" onClick={updateAll} disabled={!!busy}>
              {busy === "update-all" ? "Updating…" : `Update ${plural(behindCount, "copy", "copies")}`}
            </button>
          )}
          <button className="btn ghost" onClick={refresh} disabled={!!busy}>
            {busy === "refresh" ? "Refreshing…" : "Refresh"}
          </button>
          <button className="btn ghost" onClick={remove} disabled={!!busy}>
            Remove
          </button>
        </div>
      </header>

      {!repo.exists ? (
        <div className="notice error">This folder doesn't exist any more. Remove it from the list, or restore the folder.</div>
      ) : (
        <>
          {error && <div className="notice error">{error}</div>}
          {pr && (
            <div className="notice success" role="status">
              <div className="notice-row">
                <strong>
                  {pr.updated ? "Pull request updated: " : "Pull request opened: "}
                  <a href={pr.url} target="_blank" rel="noreferrer">
                    {pr.url.replace(/^https:\/\/github\.com\//, "")}
                  </a>
                </strong>
                <button className="link" onClick={() => setPr(null)}>
                  Dismiss
                </button>
              </div>
              {!pr.updated && (
                <p className="small muted">
                  This repo is now on <code>{pr.branch}</code>. Run <code>git switch {pr.base}</code> to go back; the skills reach{" "}
                  {pr.base} when the PR is merged.
                </p>
              )}
            </div>
          )}
          {prOpen && (
            <PrPanel
              repo={repo}
              onCancel={() => setPrOpen(false)}
              onDone={(result, updated) => {
                setPr(result);
                setPrOpen(false);
                setEvents(null);
                onChange(updated);
              }}
            />
          )}
          {events && events.length > 0 && <RepoEvents events={events} git={!!repo.git} onClose={() => setEvents(null)} />}

          {repo.skills.length === 0 ? (
            <p className="muted small">No skills in this repo yet.</p>
          ) : (
            <table className="repo-table">
              <thead>
                <tr>
                  <th>Skill</th>
                  {agents.map((a) => (
                    <th key={a}>
                      {a}
                      <div className="mono small muted th-dir">{repo.targets.find((t) => t.agent === a)!.exists ? "" : "no folder yet"}</div>
                    </th>
                  ))}
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {repo.skills.map((s) => {
                  const own = agentsWith(s, OWN_CHANGES);
                  const behindHere = agentsWith(s, ["behind"]);
                  const local = agentsWith(s, ["local"]);
                  return (
                    <tr key={s.name}>
                      <td>
                        <div className="card-name">{s.name}</div>
                        {s.description && <div className="small muted clamp-1">{s.description}</div>}
                      </td>
                      {agents.map((a) => (
                        <td key={a}>
                          <span className={`pill repo-${s.cells[a]}`} title={REPO_HELP[s.cells[a]]}>
                            <span className="dot" aria-hidden />
                            {REPO_LABEL[s.cells[a]]}
                          </span>
                        </td>
                      ))}
                      <td className="row-actions">
                        {behindHere.length > 0 && own.length === 0 && (
                          <button
                            className="btn small"
                            disabled={!!busy}
                            onClick={() => run(`u:${s.name}`, () => api.install({ path: repo.path, skills: [s.name], agents: behindHere }))}
                          >
                            Update
                          </button>
                        )}
                        {own.length > 0 && (
                          <>
                            <button
                              className="btn small"
                              disabled={!!busy}
                              title="Overwrite the repo's copy with the hub's version (the repo's copy is backed up)"
                              onClick={() =>
                                confirm(
                                  `Replace ${s.name} in ${repo.display} (${own.join(", ")}) with the hub's version? The repo's copy is backed up to ~/.skillsync/backups.`
                                ) &&
                                run(`h:${s.name}`, () =>
                                  api.install({ path: repo.path, skills: [s.name], agents: [...own, ...behindHere], replace: [s.name] })
                                )
                              }
                            >
                              Use hub version
                            </button>
                            <button
                              className="btn small"
                              disabled={!!busy}
                              title="Copy this repo's version into the hub (the hub's version is backed up)"
                              onClick={() =>
                                confirm(
                                  `Copy ${s.name} from ${repo.display} (${own[0]}) into the hub, replacing the hub's version? The hub's version is backed up to ~/.skillsync/backups.`
                                ) && run(`p:${s.name}`, () => api.pull({ path: repo.path, name: s.name, agent: own[0] }), true)
                              }
                            >
                              Copy to hub
                            </button>
                          </>
                        )}
                        {local.length > 0 && (
                          <button
                            className="btn small"
                            disabled={!!busy}
                            title="Copy this skill into the hub so your other repos and agents can use it"
                            onClick={() => run(`p:${s.name}`, () => api.pull({ path: repo.path, name: s.name, agent: local[0] }), true)}
                          >
                            Add to hub
                          </button>
                        )}
                        {busy?.endsWith(`:${s.name}`) && <Spinner />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {repo.available.length > 0 &&
            (adding ? (
              <AddSkills
                repo={repo}
                busy={busy === "install"}
                onCancel={() => setAdding(false)}
                onInstall={(skills, agentList) =>
                  run("install", () => api.install({ path: repo.path, skills, agents: agentList })).then(() => setAdding(false))
                }
              />
            ) : (
              <button className="btn" onClick={() => setAdding(true)} disabled={!!busy}>
                Add skills from the hub <span className="count">{repo.available.length}</span>
              </button>
            ))}
        </>
      )}
    </section>
  );
}

function AddSkills({
  repo,
  busy,
  onCancel,
  onInstall,
}: {
  repo: RepoInfo;
  busy: boolean;
  onCancel: () => void;
  onInstall: (skills: string[], agents: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Default to the agents this repo already uses; if none, all of them.
  const existing = repo.targets.filter((t) => t.exists).map((t) => t.agent);
  const [agents, setAgents] = useState<Set<string>>(new Set(existing.length ? existing : repo.targets.map((t) => t.agent)));
  const shown = repo.available.filter((n) => n.includes(query.trim().toLowerCase()));
  const flip = <T,>(set: Set<T>, v: T) => {
    const next = new Set(set);
    next.has(v) ? next.delete(v) : next.add(v);
    return next;
  };

  return (
    <div className="add-skills">
      <div className="add-skills-head">
        <strong>Add skills from the hub</strong>
        {repo.available.length > 8 && (
          <input
            className="search small-input"
            type="search"
            placeholder="Filter"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Filter skills"
          />
        )}
      </div>
      <ul className="check-grid">
        {shown.map((n) => (
          <li key={n}>
            <label>
              <input type="checkbox" checked={picked.has(n)} onChange={() => setPicked((p) => flip(p, n))} />
              <span className="mono">{n}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="add-skills-foot">
        <div className="agent-checks">
          <span className="small muted">Into:</span>
          {repo.targets.map((t) => (
            <label key={t.agent} className="small">
              <input type="checkbox" checked={agents.has(t.agent)} onChange={() => setAgents((a) => flip(a, t.agent))} />{" "}
              {t.agent} <span className="mono muted">{t.dir.slice(repo.path.length + 1)}</span>
            </label>
          ))}
        </div>
        <div className="actions">
          <button className="btn ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !picked.size || !agents.size} onClick={() => onInstall([...picked], [...agents])}>
            {busy ? "Installing…" : `Install ${picked.size ? plural(picked.size, "skill") : ""}`}
          </button>
        </div>
      </div>
    </div>
  );
}

function RepoEvents({ events, git, onClose }: { events: RepoEvent[]; git: boolean; onClose: () => void }) {
  const changedRepo = events.some((e) => e.result === "installed" || e.result === "updated" || e.result === "replaced");
  const skipped = events.filter((e) => e.result === "skipped");
  return (
    <div className={`notice ${skipped.length ? "" : "success"}`} role="status">
      <div className="notice-row">
        <strong>Done.</strong>
        <button className="link" onClick={onClose}>
          Dismiss
        </button>
      </div>
      <ul className="sync-lines">
        {events.map((e, i) => (
          <li key={i}>
            <span className="mono">{e.name}</span> {e.result === "pulled" ? "copied to the hub" : e.result}
            {e.result !== "pulled" && <span className="muted"> ({e.agent})</span>}
            {e.message && <span className="muted">: {e.message}</span>}
            {e.backedUpTo && <span className="muted small"> (old version backed up to {e.backedUpTo})</span>}
          </li>
        ))}
      </ul>
      {changedRepo && git && (
        <p className="small muted">Use Open pull request to share these changes with your team, or commit them yourself.</p>
      )}
      {events.some((e) => e.result === "pulled") && (
        <p className="small muted">The hub changed: use Sync to agents to update your own agents, and Update in your other repos.</p>
      )}
    </div>
  );
}

function Legend() {
  const shown: RepoCell[] = ["current", "behind", "edited", "diverged", "differs", "local"];
  return (
    <section className="legend small" aria-label="What the states mean">
      {shown.map((c) => (
        <div key={c}>
          <span className={`pill repo-${c}`}>
            <span className="dot" aria-hidden />
            {REPO_LABEL[c]}
          </span>
          <span className="muted">{REPO_HELP[c]}</span>
        </div>
      ))}
    </section>
  );
}
