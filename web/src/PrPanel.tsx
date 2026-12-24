import { useEffect, useState } from "react";
import type { PrPreview, PrResult, RepoInfo } from "../../src/core/types";
import { api } from "./api";
import { Spinner } from "./ui";

type Props = {
  repo: RepoInfo;
  onCancel: () => void;
  onDone: (result: PrResult, repo: RepoInfo) => void;
};

/** Review the skill changes, edit the title and description, and open (or update) the PR. */
export function PrPanel({ repo, onCancel, onDone }: Props) {
  const [preview, setPreview] = useState<PrPreview | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    api
      .prPreview(repo.path)
      .then((p) => {
        setPreview(p);
        setTitle(p.title);
        setBody(p.body);
      })
      .catch((e: Error) => setError(e.message));
  }, [repo.path]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    setError(null);
    try {
      const r = await api.openPr({ path: repo.path, title, body });
      onDone(r.result, r.repo);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  if (!preview)
    return (
      <div className="pr-panel">
        {error ? <div className="notice error">{error}</div> : <p className="muted small"><Spinner /> Checking the repo…</p>}
        <div><button className="btn ghost" onClick={onCancel}>Close</button></div>
      </div>
    );

  const blocked = preview.problems.length > 0;
  return (
    <form className="pr-panel" onSubmit={submit}>
      <div className="add-skills-head">
        <strong>{preview.continuing ? "Update the pull request" : "Open a pull request"}</strong>
        {preview.github && <span className="mono small muted">{preview.github}</span>}
      </div>

      {blocked ? (
        <div className="notice">{preview.problems.join(" ")}</div>
      ) : (
        <>
          <ul className="pr-changes">
            {preview.skills.map((s) => (
              <li key={`${s.agent}/${s.name}`}>
                <span className={`change ${s.change}`}>{s.change === "added" ? "+" : s.change === "removed" ? "−" : "~"}</span>
                <span className="mono">{s.name}</span>
                <span className="muted small">
                  {s.agent} · {s.change}
                </span>
              </li>
            ))}
          </ul>

          <label className="field">
            <span className="small muted">Title</span>
            <input className="search" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={250} />
          </label>
          <label className="field">
            <span className="small muted">Description</span>
            <textarea className="search mono" rows={Math.min(12, body.split("\n").length + 1)} value={body} onChange={(e) => setBody(e.target.value)} />
          </label>

          <p className="small muted">
            {!preview.hasPendingChanges ? (
              <>Pushes the existing skill commits on <code>{preview.branch}</code> and opens or updates the pull request.</>
            ) : preview.continuing ? (
              <>
                Commits only <code>.claude/skills</code> and <code>.agents/skills</code> to <code>{preview.branch}</code>, pushes it and
                updates its pull request.
              </>
            ) : (
              <>
                Commits only <code>.claude/skills</code> and <code>.agents/skills</code> to a new branch <code>skillsync/update-…</code>,
                pushes it to <code>origin</code> and opens a pull request into <code>{preview.base ?? "the default branch"}</code>. Your
                other uncommitted work is left as it is. Afterwards this repo is on the new branch.
              </>
            )}
          </p>
        </>
      )}

      {error && <div className="notice error">{error}</div>}

      <div className="actions">
        <button type="button" className="btn ghost" onClick={onCancel} disabled={sending}>
          Cancel
        </button>
        {!blocked && (
          <button className="btn primary" disabled={sending || !title.trim()}>
            {sending ? (
              <>
                <Spinner /> {preview.continuing ? "Pushing…" : "Opening…"}
              </>
            ) : !preview.hasPendingChanges ? (
              "Push and open PR"
            ) : preview.continuing ? (
              "Commit and update PR"
            ) : (
              "Create pull request"
            )}
          </button>
        )}
      </div>
    </form>
  );
}
