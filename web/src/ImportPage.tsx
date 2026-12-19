import { useEffect, useMemo, useRef, useState } from "react";
import type { Overview, RemoteImportResult, RemoteSkill, RepoScan } from "../../src/core/types";
import { api } from "./api";
import { ago, plural, REMOTE_LABEL, sourceInput } from "./labels";
import { formatBytes, Spinner } from "./ui";

type Props = {
  initialRepo: string | null;
  overview: Overview | null;
  onRepoChange: (repo: string | null) => void;
  onImported: () => void;
  onSync: () => void;
  syncing: boolean;
};

const defaultPick = (s: RemoteSkill, all: RemoteSkill[]) =>
  s.importable &&
  (s.state === "update" || (s.state === "new" && all.filter((o) => o.name === s.name).length === 1));

export function ImportPage({ initialRepo, overview, onRepoChange, onImported, onSync, syncing }: Props) {
  const [input, setInput] = useState(initialRepo ?? "");
  const [scanning, setScanning] = useState(false);
  const [scan, setScan] = useState<RepoScan | null>(null);
  const [scannedInput, setScannedInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<RemoteImportResult | null>(null);
  const lastScanned = useRef<string | null>(null);

  const runScan = async (repo: string) => {
    repo = repo.trim();
    if (!repo) return;
    setInput(repo);
    lastScanned.current = repo;
    setScanning(true);
    setError(null);
    setResult(null);
    try {
      const s = await api.scan(repo);
      setScan(s);
      setScannedInput(repo);
      setPicked(new Set(s.skills.filter((k) => defaultPick(k, s.skills)).map((k) => k.path)));
      onRepoChange(repo);
    } catch (e) {
      setScan(null);
      setError((e as Error).message);
    } finally {
      setScanning(false);
    }
  };

  // Opening #/import/<repo> (e.g. "Check for updates") scans it straight away.
  useEffect(() => {
    if (initialRepo && initialRepo !== lastScanned.current) runScan(initialRepo);
  }, [initialRepo]);

  const known = useMemo(() => {
    const groups = new Map<string, { input: string; label: string; count: number; last: string }>();
    for (const s of overview?.skills ?? []) {
      if (!s.source) continue;
      const key = sourceInput(s.source);
      const g = groups.get(key) ?? {
        input: key,
        label: s.source.repo.replace(/^github\.com\//, "") + (key.includes("/tree/") ? ` @ ${s.source.ref}` : ""),
        count: 0,
        last: s.source.importedAt,
      };
      g.count++;
      if (s.source.importedAt > g.last) g.last = s.source.importedAt;
      groups.set(key, g);
    }
    return [...groups.values()].sort((a, b) => b.last.localeCompare(a.last));
  }, [overview]);

  const toggle = (path: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      next.has(path) ? next.delete(path) : next.add(path);
      return next;
    });

  const doImport = async () => {
    if (!scan) return;
    const chosen = scan.skills.filter((s) => picked.has(s.path));
    setImporting(true);
    setError(null);
    try {
      const r = await api.importSkills({
        repo: scannedInput,
        commit: scan.commit,
        paths: chosen.map((s) => s.path),
        replace: chosen.filter((s) => s.state === "differs").map((s) => s.path),
      });
      setResult(r);
      // What we just imported is now in the hub.
      const done = new Set(r.events.filter((e) => e.result !== "skipped").map((e) => e.path));
      setScan({ ...scan, skills: scan.skills.map((s) => (done.has(s.path) ? { ...s, state: "same" } : s)) });
      setPicked(new Set());
      onImported();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const counts = scan
    ? {
        new: scan.skills.filter((s) => s.state === "new").length,
        update: scan.skills.filter((s) => s.state === "update").length,
        differs: scan.skills.filter((s) => s.state === "differs").length,
        same: scan.skills.filter((s) => s.state === "same").length,
      }
    : null;
  const changed = result?.events.filter((e) => e.result === "added" || e.result === "updated" || e.result === "replaced") ?? [];

  return (
    <>
      <section className="panel">
        <h2 className="panel-title">Import skills from a repo</h2>
        <form
          className="scan-form"
          onSubmit={(e) => {
            e.preventDefault();
            runScan(input);
          }}
        >
          <input
            className="search"
            placeholder="owner/repo or https://github.com/owner/repo/tree/main/skills"
            aria-label="Repository"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={scanning}
            autoFocus={!initialRepo}
            spellCheck={false}
          />
          <button className="btn primary" disabled={scanning || !input.trim()}>
            {scanning ? (
              <>
                <Spinner /> Fetching…
              </>
            ) : (
              "Look for skills"
            )}
          </button>
        </form>
        <p className="small muted">
          Private repos work too: skillsync clones with your own git login. Link to a branch or folder to narrow it down. Nothing
          is copied until you pick skills and import them.
        </p>

        {known.length > 0 && (
          <div className="known">
            <span className="small muted">Imported from before:</span>
            {known.map((k) => (
              <button key={k.input} className="chip" onClick={() => runScan(k.input)} disabled={scanning} title={`Last import ${ago(k.last)}`}>
                <span className="mono">{k.label}</span>
                <span className="count">{k.count}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      {error && (
        <div className="notice error" role="alert">
          {error}
        </div>
      )}

      {result && (
        <div className={`notice ${changed.length ? "success" : ""}`} role="status">
          <div className="notice-row">
            <strong>
              {changed.length ? `Imported ${plural(changed.length, "skill")} into the hub.` : "Nothing was imported."}
            </strong>
            <button className="link" onClick={() => setResult(null)}>
              Dismiss
            </button>
          </div>
          <ul className="sync-lines">
            {result.events.map((e) => (
              <li key={e.path}>
                <span className="mono">{e.name}</span> {e.result}
                {e.message && <span className="muted">: {e.message}</span>}
                {e.backedUpTo && <span className="muted small"> (old version backed up to {e.backedUpTo})</span>}
              </li>
            ))}
          </ul>
          {changed.length > 0 && (
            <div>
              <button className="btn primary" onClick={onSync} disabled={syncing}>
                {syncing ? "Syncing…" : "Sync to agents now"}
              </button>{" "}
              <span className="small muted">so Claude Code and Codex can use them.</span>
            </div>
          )}
        </div>
      )}

      {scan && counts && (
        <section className="panel">
          <header className="scan-head">
            <div>
              <h2 className="panel-title">
                {scan.webUrl ? (
                  <a href={scan.webUrl} target="_blank" rel="noreferrer">
                    {scan.repo}
                  </a>
                ) : (
                  scan.repo
                )}
              </h2>
              <p className="small muted">
                <span className="mono">{scan.ref}</span> at <span className="mono">{scan.commit.slice(0, 7)}</span> ·{" "}
                {plural(scan.skills.length, "skill")} found
                {counts.new > 0 && ` · ${counts.new} new`}
                {counts.update > 0 && ` · ${plural(counts.update, "update")}`}
                {counts.differs > 0 && ` · ${counts.differs} differ from your hub`}
                {counts.same > 0 && ` · ${counts.same} already in hub`}
              </p>
            </div>
          </header>

          {scan.skills.length === 0 ? (
            <p className="muted">No SKILL.md files in this repo{scan.webUrl?.includes("/tree/") ? " folder" : ""}.</p>
          ) : (
            <ul className="remote-list">
              {scan.skills.map((s) => {
                const disabled = !s.importable || s.state === "same";
                const on = picked.has(s.path);
                return (
                  <li key={s.path} className={disabled ? "disabled" : ""}>
                    <label>
                      <input type="checkbox" checked={on} disabled={disabled} onChange={() => toggle(s.path)} />
                      <div className="remote-main">
                        <div className="remote-head">
                          <span className="card-name">{s.name}</span>
                          <span className={`badge state-${s.state}`}>{REMOTE_LABEL[s.state]}</span>
                          <span className="mono small muted remote-path">{s.path || "(repo root)"}</span>
                          <span className="small muted remote-size">
                            {plural(s.files, "file")} · {formatBytes(s.bytes)}
                          </span>
                        </div>
                        {s.description && <p className="small muted">{s.description}</p>}
                        {s.warnings.map((w) => (
                          <p key={w} className="small warn-text">
                            ⚠ {w}
                          </p>
                        ))}
                        {s.state === "differs" && on && (
                          <p className="small warn-text">Replaces the hub's version of {s.name}. The old one is backed up first.</p>
                        )}
                        {s.state === "update" && (
                          <p className="small muted">You imported this before and haven't edited it; the repo has a newer version.</p>
                        )}
                      </div>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}

          {scan.skills.length > 0 && (
            <footer className="action-bar">
              <span className="muted">{picked.size ? `${picked.size} selected` : "Pick the skills you want"}</span>
              <button className="btn primary" onClick={doImport} disabled={!picked.size || importing}>
                {importing ? "Importing…" : `Import ${picked.size ? plural(picked.size, "skill") : ""}`}
              </button>
            </footer>
          )}
        </section>
      )}
    </>
  );
}
