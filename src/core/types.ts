// Data shapes shared by the core, the server and the web UI.
// Keep this file free of runtime imports so the browser bundle can use it.

export type Frontmatter = Record<string, string>;

/** How a hub skill shows up in one agent's folder. */
export type LinkState = "linked" | "copy" | "differs" | "missing";

export type SkillStatus = {
  name: string;
  description: string;
  /** Agent name → state in that agent's folder. */
  targets: Record<string, LinkState>;
  /** Set when the skill was added from a git repo. */
  source?: SkillSource;
  /** True when the hub copy has changed since it was imported from `source`. */
  editedSinceImport?: boolean;
};

/** Where a hub skill came from. Stored in <hub>/.skillsync-sources.json. */
export type SkillSource = {
  /** Display name, e.g. github.com/anthropics/skills */
  repo: string;
  /** What we cloned. */
  url: string;
  /** Browsable link to the skill's folder, when the host is known. */
  webUrl: string | null;
  ref: string;
  /** Folder inside the repo ("" for the repo root). */
  path: string;
  commit: string;
  /** Content hash when imported. */
  hash: string;
  importedAt: string;
};

export type Status = {
  hub: string;
  targets: { agent: string; dir: string }[];
  skills: SkillStatus[];
  /** Skills that exist in an agent folder but not in the hub. */
  strays: { name: string; agent: string }[];
  /** Folder names in the hub's _conflicts/ that still need merging. */
  conflicts: string[];
  /** Links in agent folders that point at hub skills which no longer exist. Sync removes them. */
  dangling: { name: string; agent: string }[];
};

export type SkillConflict = { kind: "agent"; agent: string; name: string } | { kind: "saved"; folder: string };

type SkillVersion = { text: string; files: string[]; revision: string };
export type SkillComparison = { name: string; hub: SkillVersion | null; other: SkillVersion };

export type SkillDetail = {
  name: string;
  dir: string;
  frontmatter: Frontmatter | null;
  /** SKILL.md with the frontmatter block removed. */
  body: string;
  files: string[];
};

export type Target = { agent: string; dir: string; copy: boolean };

export type SyncEvent =
  | { kind: "synced"; name: string; backedUpTo?: string }
  | { kind: "skipped"; name: string }
  | { kind: "pruned"; name: string };

export type SyncTargetResult = Target & { events: SyncEvent[]; ok: number; made: number; skipped: number };

export type SyncResult = {
  /** Names passed in `only` that are not in the hub. */
  missing: string[];
  targets: SyncTargetResult[];
  project: boolean;
  dryRun: boolean;
};

// ---------- import from a git repo ----------

/**
 * new:     not in the hub
 * same:    the hub has identical content
 * update:  the hub has it from this source, unedited, and the repo has a newer version
 * differs: the hub has a different skill by that name, or you edited the imported copy
 */
export type RemoteSkillState = "new" | "same" | "update" | "differs";

export type RemoteSkill = {
  name: string;
  description: string;
  /** Folder inside the repo ("" for the repo root). */
  path: string;
  state: RemoteSkillState;
  files: number;
  bytes: number;
  warnings: string[];
  /** False when the skill can't be imported at all (see warnings). */
  importable: boolean;
};

export type RepoScan = {
  repo: string;
  webUrl: string | null;
  url: string;
  ref: string;
  commit: string;
  skills: RemoteSkill[];
};

export type RemoteImportEvent = {
  name: string;
  path: string;
  result: "added" | "updated" | "replaced" | "unchanged" | "skipped";
  message?: string;
  backedUpTo?: string;
};

export type RemoteImportResult = { repo: string; commit: string; events: RemoteImportEvent[] };

// ---------- project repos ----------

/**
 * How a skill looks in one agent folder of a project, compared with the hub.
 * current:  same content as the hub          linked:   a symlink to the hub
 * behind:   the hub changed since last sync  edited:   the repo's copy changed since last sync
 * diverged: both changed                     differs:  different, and no sync on record
 * absent:   not in this folder               local:    only in this repo, not in the hub
 */
export type RepoCell = "current" | "linked" | "behind" | "edited" | "diverged" | "differs" | "absent" | "local";

export type RepoSkillRow = {
  name: string;
  description: string;
  inHub: boolean;
  /** Agent → state in that agent's project folder. */
  cells: Record<string, RepoCell>;
};

export type RepoInfo = {
  path: string;
  /** ~-shortened path. */
  display: string;
  exists: boolean;
  /** Null when the folder isn't a git repo. */
  git: { branch: string | null; changes: number } | null;
  targets: { agent: string; dir: string; exists: boolean }[];
  skills: RepoSkillRow[];
  /** Hub skills this repo doesn't have in any agent folder. */
  available: string[];
};

export type RepoEvent = {
  agent: string;
  name: string;
  result: "installed" | "updated" | "replaced" | "skipped" | "pulled";
  message?: string;
  backedUpTo?: string;
};

// ---------- pull requests ----------

export type SkillChange = {
  name: string;
  agent: string;
  change: "added" | "updated" | "removed";
  files: number;
};

export type PrPreview = {
  /** The branch you're on (null when detached). */
  branch: string | null;
  /** Where the PR will go, e.g. main. Null when it can't be worked out yet. */
  base: string | null;
  /** owner/repo on GitHub, from the origin remote. */
  github: string | null;
  /** True when you're on a skillsync/ branch already: the commit goes there and its PR is updated. */
  continuing: boolean;
  hasPendingChanges: boolean;
  skills: SkillChange[];
  title: string;
  body: string;
  /** Reasons a PR can't be opened right now. Empty when it can. */
  problems: string[];
};

export type PrResult = {
  url: string;
  branch: string;
  base: string;
  /** True when an open PR for this branch already existed and was updated. */
  updated: boolean;
  skills: SkillChange[];
};

// ---------- HTTP API (server ↔ web UI) ----------

export type Overview = Omit<Status, "skills"> & {
  configFile: string;
  syncPlan: SyncResult;
  skills: (SkillStatus & { issues: string[] })[];
};

export type ApiError = { error: string; code?: string };
