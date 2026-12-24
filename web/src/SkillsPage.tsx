import { useMemo, useState } from "react";
import type { Overview, SkillConflict } from "../../src/core/types";
import { Empty } from "./ui";
import { ConflictReview } from "./ConflictReview";
import { SkillDrawer } from "./SkillDrawer";
import { plural, STATE_LABEL } from "./labels";

type Skill = Overview["skills"][number];
type Filter = "all" | "attention";

/** A skill needs attention if its frontmatter has issues or any agent isn't up to date. */
const needsAttention = (s: Skill) =>
  s.issues.length > 0 || Object.values(s.targets).some((t) => t === "differs" || t === "missing");

type Props = {
  data: Overview;
  selected: string | null;
  onSelect: (name: string | null) => void;
  onHubChanged: () => void;
};

export function SkillsPage({ data, selected, onSelect, onHubChanged }: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [review, setReview] = useState<SkillConflict | null>(null);
  const [resolution, setResolution] = useState("");


  const skills = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.skills.filter(
      (s) =>
        (filter === "all" || needsAttention(s)) &&
        (!q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q) || s.source?.repo.includes(q))
    );
  }, [data, query, filter]);

  const attention = data.skills.filter(needsAttention).length;
  const agents = data.targets.map((t) => t.agent);

  return (
    <>
      <section className="stats" aria-label="Summary">
        <Stat label="Skills in hub" value={data.skills.length} />
        <Stat label="In sync everywhere" value={data.skills.length - attention} tone="good" />
        <Stat label="Need attention" value={attention} tone={attention ? "warn" : undefined} />
        <Stat label="Agents" value={agents.length} hint={agents.join(", ")} />
      </section>

      {resolution && <p className="notice" role="status">{resolution}</p>}
      <LocalConflicts data={data} onReview={(conflict) => {
        setResolution("");
        setReview(conflict);
      }} />
      {review && (
        <ConflictReview
          conflict={review}
          onClose={() => setReview(null)}
          onResolved={(message) => {
            setReview(null);
            setResolution(message);
            onHubChanged();
          }}
        />
      )}

      {data.skills.length === 0 ? (
        <Empty title="Your hub is empty">
          <a href="#/import">Import skills from GitHub</a>, run <code>skillsync import</code> to pull in the skills you already
          have, or <code>skillsync new &lt;name&gt;</code> to start one.
        </Empty>
      ) : (
        <>
          <div className="toolbar">
            <input
              className="search"
              type="search"
              placeholder="Search skills"
              aria-label="Search skills"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="segmented" role="group" aria-label="Filter">
              <button aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
                All <span className="count">{data.skills.length}</span>
              </button>
              <button aria-pressed={filter === "attention"} onClick={() => setFilter("attention")}>
                Need attention <span className="count">{attention}</span>
              </button>
            </div>
          </div>

          {skills.length === 0 ? (
            <p className="muted center">No skills match.</p>
          ) : (
            <ul className="grid">
              {skills.map((s) => (
                <li key={s.name}>
                  <SkillCard skill={s} agents={agents} onOpen={() => onSelect(s.name)} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {selected && (
        <SkillDrawer
          name={selected}
          status={data.skills.find((s) => s.name === selected)}
          targets={data.targets}
          onClose={() => onSelect(null)}
        />
      )}
    </>
  );
}

function LocalConflicts({ data, onReview }: { data: Overview; onReview: (conflict: SkillConflict) => void }) {
  const differing = data.skills.flatMap((skill) =>
    Object.entries(skill.targets)
      .filter(([, state]) => state === "differs")
      .map(([agent]) => ({ name: skill.name, agent }))
  );
  const local = [...data.strays, ...differing];
  if (!local.length && !data.conflicts.length) return null;
  return (
    <section className="notice local-conflicts" aria-label="Local skills to review">
      <strong>Local skills to review</strong>
      <ul>
        {local.map(({ name, agent }) => (
          <li key={`${agent}/${name}`}>
            <button className="link" onClick={() => onReview({ kind: "agent", name, agent })}>{name} ({agent})</button>
          </li>
        ))}
        {data.conflicts.map((folder) => (
          <li key={folder}>
            <button className="link" onClick={() => onReview({ kind: "saved", folder })}>{folder} (saved conflict)</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Stat({ label, value, tone, hint }: { label: string; value: number; tone?: "good" | "warn"; hint?: string }) {
  return (
    <div className={`stat ${tone ?? ""}`}>
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  );
}

function SkillCard({ skill, agents, onOpen }: { skill: Skill; agents: string[]; onOpen: () => void }) {
  return (
    <button className="card" onClick={onOpen}>
      <div className="card-head">
        <span className="card-name">{skill.name}</span>
        {skill.issues.length > 0 && (
          <span className="badge warn" title={skill.issues.join("\n")}>
            {plural(skill.issues.length, "issue")}
          </span>
        )}
      </div>
      <p className={`card-desc ${skill.description ? "" : "muted"}`}>{skill.description || "No description"}</p>
      {skill.source && (
        <p className="card-source small muted">
          from <span className="mono">{skill.source.repo.replace(/^github\.com\//, "")}</span>
          {skill.editedSinceImport && <span className="badge subtle">edited</span>}
        </p>
      )}
      <div className="pills">
        {agents.map((a) => (
          <span key={a} className={`pill ${skill.targets[a]}`}>
            <span className="dot" aria-hidden />
            {a}
            <span className="pill-state">{STATE_LABEL[skill.targets[a]]}</span>
          </span>
        ))}
      </div>
    </button>
  );
}
