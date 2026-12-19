import type { SyncResult } from "../../src/core/types";

export function SyncReport({ result, onClose }: { result: SyncResult; onClose: () => void }) {
  const skipped = result.targets.flatMap((t) =>
    t.events.filter((e) => e.kind === "skipped").map((e) => ({ agent: t.agent, name: e.name }))
  );
  const changed = result.targets.reduce((n, t) => n + t.made, 0);
  const pruned = result.targets.flatMap((t) => t.events.filter((e) => e.kind === "pruned").map((e) => `${e.name} (${t.agent})`));
  const backedUp = result.targets.flatMap((t) => t.events.flatMap((e) => (e.kind === "synced" && e.backedUpTo ? [e.backedUpTo] : [])));

  return (
    <div className={`notice ${skipped.length ? "" : "success"}`} role="status">
      <div className="notice-row">
        <strong>{changed
            ? `Synced ${changed} skill${changed === 1 ? "" : "s"}.`
            : skipped.length
              ? "Nothing changed."
              : "Everything was already in sync."}</strong>
        <button className="link" onClick={onClose}>
          Dismiss
        </button>
      </div>
      <ul className="sync-lines">
        {result.targets.map((t) => (
          <li key={t.agent}>
            <span className="mono">{t.agent}</span>: {t.made} synced, {t.ok} up to date
            {t.skipped ? `, ${t.skipped} skipped` : ""}
          </li>
        ))}
      </ul>
      {pruned.length > 0 && <p className="small">Removed links to skills no longer in the hub: {pruned.join(", ")}.</p>}
      {backedUp.length > 0 && <p className="small">Backed up: {backedUp.join(", ")}.</p>}
      {skipped.length > 0 && (
        <p className="small">
          Skipped because a different version is already there:{" "}
          {skipped.map((s) => `${s.name} (${s.agent})`).join(", ")}. Run <code>skillsync import</code> to keep those
          versions, or <code>skillsync sync --force</code> to replace them (the old ones are backed up).
        </p>
      )}
      {result.targets.some((t) => t.agent === "codex" && t.made) && (
        <p className="small muted">Codex reads skills when it starts, so restart it to see the changes.</p>
      )}
    </div>
  );
}
