import { useEffect, useMemo, useState } from "react";
import type { SkillComparison, SkillConflict } from "../../src/core/types";
import { api } from "./api";

function changedLines(before: string[], after: string[]) {
  let start = 0;
  let left = before.length;
  let right = after.length;
  while (start < left && start < right && before[start] === after[start]) start++;
  while (left > start && right > start && before[left - 1] === after[right - 1]) {
    left--;
    right--;
  }

  const removed = new Set<number>();
  const added = new Set<number>();
  const width = right - start + 1;
  if ((left - start + 1) * width > 1_000_000) {
    for (let i = start; i < left; i++) removed.add(i);
    for (let j = start; j < right; j++) added.add(j);
    return [removed, added];
  }

  // Find matching lines inside the changed region so insertions don't mark every later line.
  const matches = new Uint32Array((left - start + 1) * width);
  const offset = (i: number, j: number) => (i - start) * width + j - start;
  for (let i = left - 1; i >= start; i--) {
    for (let j = right - 1; j >= start; j--) {
      matches[offset(i, j)] = before[i] === after[j]
        ? 1 + matches[offset(i + 1, j + 1)]
        : Math.max(matches[offset(i + 1, j)], matches[offset(i, j + 1)]);
    }
  }
  let i = start;
  let j = start;
  while (i < left || j < right) {
    if (i < left && j < right && before[i] === after[j]) {
      i++;
      j++;
    } else if (j === right || (i < left && matches[offset(i + 1, j)] >= matches[offset(i, j + 1)])) {
      removed.add(i++);
    } else {
      added.add(j++);
    }
  }
  return [removed, added];
}

export function ConflictReview({ conflict, onResolved, onClose }: {
  conflict: SkillConflict;
  onResolved: (message: string) => void;
  onClose: () => void;
}) {
  const [comparison, setComparison] = useState<SkillComparison | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setComparison(null);
    setError("");
    api.compareConflict(conflict)
      .then((result) => { if (active) setComparison(result); })
      .catch((err: Error) => { if (active) setError(err.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [conflict, attempt]);

  async function apply(choice: "hub" | "other") {
    if (!comparison) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.resolveConflict(conflict, choice, comparison);
      onResolved(result.backedUpTo ? `Version saved. Backup: ${result.backedUpTo}` : "Version added to the hub.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const left = comparison?.hub?.text;
  const right = comparison?.other.text;
  const { lines, changes } = useMemo(() => {
    const lines = [left?.split("\n") ?? [], right?.split("\n") ?? []];
    return { lines, changes: changedLines(lines[0], lines[1]) };
  }, [left, right]);
  const otherLabel = conflict.kind === "agent" ? conflict.agent : "Saved conflict";
  return (
    <section className="conflict-review" aria-label="Skill comparison" aria-busy={loading || busy}>
      {loading && <p role="status">Loading comparison…</p>}
      {comparison && (
        <>
          <h3>{comparison.name}</h3>
          <div className="version-columns">
            {([{ label: "Hub", version: comparison.hub }, { label: otherLabel, version: comparison.other }]).map(({ label, version }, i) => (
              <div key={i}>
                <h4>{label}</h4>
                {version ? (
                  <>
                    <pre className="skill-md" tabIndex={0} aria-label={`${label} SKILL.md`}>
                      {lines[i].map((line, index) => (
                        <span key={index} className={changes[i].has(index) ? (i === 0 ? "line-removed" : "line-added") : undefined}>
                          {line}{index < lines[i].length - 1 ? "\n" : ""}
                        </span>
                      ))}
                    </pre>
                    <details>
                      <summary>{version.files.length} files</summary>
                      <ul className="files mono small">{version.files.map((file) => <li key={file}>{file}</li>)}</ul>
                    </details>
                  </>
                ) : <p className="muted">This skill is missing from the hub.</p>}
              </div>
            ))}
          </div>
        </>
      )}
      {error && <p className="notice error" role="alert">{error}</p>}
      <div className="actions">
        <button className="btn ghost" onClick={onClose} disabled={busy}>Close comparison</button>
        {error && <button className="btn" onClick={() => setAttempt(attempt + 1)} disabled={busy}>Reload comparison</button>}
        {comparison && !error && (
          <>
            {comparison.hub && <button className="btn" onClick={() => apply("hub")} disabled={busy}>Keep hub version</button>}
            <button className="btn primary" onClick={() => apply("other")} disabled={busy}>
              {comparison.hub ? "Use this version in hub" : "Add to hub"}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
