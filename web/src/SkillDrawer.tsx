import { useEffect, useRef, useState } from "react";
import type { Overview, SkillDetail } from "../../src/core/types";
import { api } from "./api";
import { ago, sourceInput, STATE_LABEL } from "./labels";

type Props = {
  name: string;
  status?: Overview["skills"][number];
  targets: Overview["targets"];
  onClose: () => void;
};

const STATE_HELP = {
  linked: "Symlinked to the hub. Edits in the hub show up here.",
  copy: "A copy with the same content as the hub.",
  differs: "This folder has a different version. Import it, or sync with --force (the old one is backed up).",
  missing: "Not in this agent's folder yet. Sync to add it.",
} as const;

export function SkillDrawer({ name, status, targets, onClose }: Props) {
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Closing with the mouse slides the drawer out first; Escape closes at once (keyboard actions aren't animated).
  const [closing, setClosing] = useState(false);
  const close = () => {
    if (closing) return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return onClose();
    setClosing(true);
    closeTimer.current = setTimeout(onClose, 200);
  };

  useEffect(() => {
    let live = true;
    setDetail(null);
    setError(null);
    api
      .skill(name)
      .then((d) => live && setDetail(d))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [name]);

  useEffect(() => {
    const panel = dialog.current;
    const trigger = document.activeElement;
    panel?.showModal();
    return () => {
      clearTimeout(closeTimer.current);
      panel?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  const extraFields = detail?.frontmatter
    ? Object.entries(detail.frontmatter).filter(([k]) => k !== "name" && k !== "description")
    : [];

  return (
    <dialog
      ref={dialog}
      className="drawer-backdrop"
      data-closing={closing || undefined}
      aria-labelledby="drawer-title"
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
    >
      <aside className="drawer">
        <header className="drawer-head">
          <div>
            <h2 id="drawer-title">{name}</h2>
            {detail && <p className="muted mono small">{detail.dir}</p>}
          </div>
          <button className="btn ghost icon" onClick={close} aria-label="Close">
            ✕
          </button>
        </header>

        <div className="drawer-body">
          {status?.description && <p className="lead">{status.description}</p>}

          {status && status.issues.length > 0 && (
            <section>
              <h3>Issues</h3>
              <ul className="issues">
                {status.issues.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
            </section>
          )}

          {status && (
            <section>
              <h3>Agents</h3>
              <ul className="agent-rows">
                {targets.map(({ agent, dir }) => {
                  const state = status.targets[agent];
                  return (
                    <li key={agent}>
                      <span className={`pill ${state}`}>
                        <span className="dot" aria-hidden />
                        {agent}
                        <span className="pill-state">{STATE_LABEL[state]}</span>
                      </span>
                      <div>
                        <div className="mono small">
                          {dir}/{name}
                        </div>
                        <div className="muted small">{STATE_HELP[state]}</div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {status?.source && (
            <section>
              <h3>Source</h3>
              <dl className="fields">
                <div>
                  <dt>repo</dt>
                  <dd>
                    {status.source.webUrl ? (
                      <a href={status.source.webUrl} target="_blank" rel="noreferrer">
                        {status.source.repo}
                        {status.source.path && `/${status.source.path}`}
                      </a>
                    ) : (
                      <span className="mono">{status.source.url}</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>version</dt>
                  <dd>
                    <span className="mono">{status.source.ref}</span> at{" "}
                    <span className="mono">{status.source.commit.slice(0, 7)}</span>, imported {ago(status.source.importedAt)}
                  </dd>
                </div>
              </dl>
              {status.editedSinceImport && (
                <p className="small muted">You've edited this skill since importing it, so updates from the repo won't overwrite it.</p>
              )}
              <p>
                <a className="btn small" href={`#/import/${encodeURIComponent(sourceInput(status.source))}`}>
                  Check for updates
                </a>
              </p>
            </section>
          )}

          {error && <div className="notice error">{error}</div>}
          {!detail && !error && <p className="muted delayed">Loading…</p>}

          {detail && (
            <>
              {extraFields.length > 0 && (
                <section>
                  <h3>Frontmatter</h3>
                  <dl className="fields">
                    {extraFields.map(([k, v]) => (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{v || <span className="muted">—</span>}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              )}

              <section>
                <h3>
                  Files <span className="count">{detail.files.length}</span>
                </h3>
                <ul className="files mono small">
                  {detail.files.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </section>

              <section>
                <h3>SKILL.md</h3>
                <pre className="skill-md">{detail.body || "(empty)"}</pre>
              </section>
            </>
          )}
        </div>
      </aside>
    </dialog>
  );
}
