import { useEffect, useState } from "react";
import {
  HANDOFF_ASSISTANTS, MAX_HANDOFF_LENGTH, handoffCapturePrompt, handoffResumePrompt,
  type HandoffAssistant, type HandoffDraft, type HandoffSummary,
} from "../../src/core/handoff-format";
import { api } from "./api";

const initialDraft: HandoffDraft = { title: "", from: "claude", to: "chatgpt", context: "" };
const assistants = Object.entries(HANDOFF_ASSISTANTS);

export function HandoffsPage({ active }: { active: boolean }) {
  const [draft, setDraft] = useState(initialDraft);
  const [saved, setSaved] = useState<HandoffSummary[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const sourceName = HANDOFF_ASSISTANTS[draft.from];
  const targetName = HANDOFF_ASSISTANTS[draft.to];
  const ready = Boolean(draft.title.trim() && draft.context.trim());
  const capture = handoffCapturePrompt(draft.to);
  const resume = ready ? handoffResumePrompt(draft) : "";

  useEffect(() => {
    if (!active) return;
    let live = true;
    setLoading(true);
    api.handoffs()
      .then((items) => { if (live) setSaved(items); })
      .catch((e: Error) => { if (live) setError(e.message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [active]);

  function update(patch: Partial<HandoffDraft>) {
    setDraft((previous) => ({ ...previous, ...patch }));
    setDirty(true);
    setMessage("");
    setError("");
  }

  function reset() {
    setDraft({ ...initialDraft, from: draft.from, to: draft.to });
    setCurrentId(null);
    setDirty(false);
    setMessage("");
    setError("");
  }

  async function copy(text: string, feedback: string) {
    try {
      await navigator.clipboard.writeText(text);
      setError("");
      setMessage(feedback);
    } catch {
      setError("The clipboard is unavailable. Select and copy the prompt text manually.");
      setMessage("");
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const item = await api.saveHandoff(draft);
      const { context, ...summary } = item;
      setSaved((items) => [summary, ...items]);
      setDraft({ title: item.title, context, from: item.from, to: item.to });
      setCurrentId(item.id);
      setDirty(false);
      setMessage("Handoff saved on this device.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function open(id: string) {
    setBusy(true);
    setRemoveId(null);
    setMessage("");
    setError("");
    try {
      const item = await api.handoff(id);
      setDraft({ title: item.title, context: item.context, from: item.from, to: item.to });
      setCurrentId(id);
      setDirty(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    setError("");
    try {
      await api.removeHandoff(id);
      setSaved((items) => items.filter((item) => item.id !== id));
      setRemoveId(null);
      if (currentId === id) {
        setCurrentId(null);
        setDirty(ready);
      }
      setMessage("Saved handoff deleted.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([resume + "\n"], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    const filename = draft.title.trim().replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "");
    link.download = (filename || "handoff") + ".md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const discardDraft = () =>
    !dirty || (!draft.title.trim() && !draft.context.trim()) || window.confirm("Discard the unsaved handoff draft?");

  return (
    <section className="handoffs-page">
      <header className="handoff-heading">
        <div>
          <h2>Context handoff</h2>
          <p className="muted">Summarize work in one chat and pick it up in another.</p>
        </div>
        {Boolean(draft.title || draft.context || currentId) && (
          <button className="btn ghost" disabled={busy} onClick={() => { if (discardDraft()) reset(); }}>New handoff</button>
        )}
      </header>
      {message && <p className="notice" role="status">{message}</p>}
      {error && <p className="notice error" role="alert">{error}</p>}

      <div className="handoff-layout">
        <form className="handoff-editor" onSubmit={save}>
          <fieldset disabled={busy}>
            <legend>Handoff details</legend>
            <div className="handoff-direction">
              <label className="field">
                <span className="small muted">From</span>
                <select className="search" value={draft.from} onChange={(event) => {
                  const from = event.target.value as HandoffAssistant;
                  update({ from, to: from === draft.to ? draft.from : draft.to });
                }}>
                  {assistants.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
              <label className="field">
                <span className="small muted">To</span>
                <select className="search" value={draft.to} onChange={(event) => {
                  const to = event.target.value as HandoffAssistant;
                  update({ to, from: to === draft.from ? draft.to : draft.from });
                }}>
                  {assistants.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
            </div>

            <details className="handoff-capture">
              <summary>Ask {sourceName} for a summary</summary>
              <textarea className="search mono" aria-label="Summary request" readOnly value={capture} rows={7} />
              <button className="btn" type="button" onClick={() => copy(capture, `Summary request copied. Paste it into ${sourceName}.`)}>
                Copy summary request
              </button>
            </details>

            <label className="field">
              <span className="small muted">Task title</span>
              <input className="search" placeholder="e.g. Finish the onboarding review" value={draft.title}
                onChange={(event) => update({ title: event.target.value })} maxLength={120} required />
            </label>
            <label className="field">
              <span className="small muted">Context from {sourceName}</span>
              <textarea className="search" placeholder="Paste the summary or write your own notes." value={draft.context}
                onChange={(event) => update({ context: event.target.value })} rows={10} maxLength={MAX_HANDOFF_LENGTH} required />
            </label>
            <div className="actions">
              <button type="button" className="btn primary" disabled={!ready}
                onClick={() => copy(resume, `Prompt copied. Paste it into ${targetName}.`)}>
                Copy for {targetName}
              </button>
              <button className="btn" disabled={!ready || Boolean(currentId && !dirty)}>
                {currentId ? (dirty ? "Save as new handoff" : "Saved on this device") : "Save locally"}
              </button>
            </div>
          </fieldset>
          {ready && (
            <details className="handoff-capture">
              <summary>Preview continuation prompt</summary>
              <textarea className="search mono" aria-label="Continuation prompt" readOnly value={resume} rows={10} />
              <button type="button" className="btn" onClick={download}>Download Markdown</button>
            </details>
          )}
        </form>

        <aside className="handoff-history" aria-label="Saved handoffs">
          <h3>Saved handoffs</h3>
          <p className="muted small">Saved context stays on this device, outside the skills hub.</p>
          {loading && <p className="muted small">Loading…</p>}
          {!loading && !saved.length && <p className="muted small">No saved handoffs yet.</p>}
          <ul>
            {saved.map((item) => (
              <li key={item.id}>
                <button className="link" aria-current={currentId === item.id ? "true" : undefined} disabled={busy}
                  onClick={() => { if (discardDraft()) void open(item.id); }}>
                  {item.title}
                </button>
                <p className="small muted">
                  {HANDOFF_ASSISTANTS[item.from]} → {HANDOFF_ASSISTANTS[item.to]} · {new Date(item.createdAt).toLocaleDateString()}
                </p>
                {removeId === item.id ? (
                  <div className="actions">
                    <button className="btn small" disabled={busy} onClick={() => remove(item.id)}>Delete handoff</button>
                    <button className="btn ghost small" disabled={busy} onClick={() => setRemoveId(null)}>Cancel</button>
                  </div>
                ) : (
                  <button className="link small" aria-label={`Delete ${item.title}`} disabled={busy} onClick={() => setRemoveId(item.id)}>Delete</button>
                )}
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </section>
  );
}
