// Project repos: the folders whose .claude/skills and .agents/skills hold copies of hub skills.
// Project installs are copies (teammates and CI need real files), so we remember the hash of
// each copy we make (state.ts). That's what tells "the hub moved on" apart from "someone
// edited the repo's copy".
import * as fs from "node:fs";
import * as path from "node:path";
import { hubDir, projectRoot, REAL_HOME, saveConfig, SkillsyncError, type Config } from "./config.js";
import {
  backup,
  copyDir,
  copyFiles,
  hashDir,
  isLinkTo,
  isSkillDir,
  lexists,
  listSkills,
  parseFrontmatter,
  readSkillMd,
  tildify,
  walkContained,
} from "./fsutil.js";
import { gitMaybe } from "./git.js";
import { recordSynced, syncedHashes } from "./state.js";
import { PROJECT_SKILL_DIRS } from "./sync.js";
import type { RepoCell, RepoEvent, RepoInfo } from "./types.js";

// ---------- the list of repos ----------

export const listRepos = (cfg: Config) => (cfg.repos ?? []).map(projectRoot);

export function addRepo(cfg: Config, input: string): string {
  const root = projectRoot(input.trim());
  const hub = projectRoot(hubDir(cfg));
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new SkillsyncError(`${input} isn't a folder.`);
  if (root === REAL_HOME) throw new SkillsyncError(`That's your home folder: its skills are your personal ones, which "sync" already handles.`);
  if (root === hub || root.startsWith(hub + path.sep) || hub.startsWith(root + path.sep))
    throw new SkillsyncError(`A repo can't be the hub, or contain it.`);
  if (!listRepos(cfg).includes(root)) {
    cfg.repos = [...(cfg.repos ?? []), tildify(root, REAL_HOME)];
    saveConfig(cfg);
  }
  return root;
}

export function removeRepo(cfg: Config, input: string) {
  const root = projectRoot(input.trim());
  const before = cfg.repos?.length ?? 0;
  cfg.repos = (cfg.repos ?? []).filter((r) => projectRoot(r) !== root);
  if (cfg.repos.length === before) throw new SkillsyncError(`${input} isn't in your repo list.`, "NOT_FOUND");
  saveConfig(cfg);
}

/** Only act on folders the user added: the API must not write anywhere it's asked to. */
export function requireRepo(cfg: Config, input: string): string {
  const root = projectRoot(input);
  if (!listRepos(cfg).includes(root)) throw new SkillsyncError(`${input} isn't in your repo list.`, "NOT_FOUND");
  if (!fs.existsSync(root)) throw new SkillsyncError(`${input} doesn't exist any more.`);
  return root;
}

export const repoTargets = (cfg: Config, root: string) =>
  Object.keys(cfg.targets)
    .filter((a) => PROJECT_SKILL_DIRS[a])
    .map((agent) => ({ agent, dir: path.join(root, PROJECT_SKILL_DIRS[agent]) }));

// ---------- status ----------

/** Compare a project's copy with the hub, using the hash recorded at the last sync. */
export function repoCell(hubSkill: string | null, dest: string, recorded: string | undefined): RepoCell {
  if (!lexists(dest)) return "absent";
  if (!hubSkill) return "local";
  if (isLinkTo(dest, hubSkill)) return "linked";
  let destHash: string;
  try {
    destHash = hashDir(dest);
  } catch {
    return "differs"; // e.g. a broken link
  }
  const hubHash = hashDir(hubSkill);
  if (destHash === hubHash) return "current";
  if (!recorded) return "differs";
  if (destHash === recorded) return "behind";
  if (hubHash === recorded) return "edited";
  return "diverged";
}

export async function repoStatus(cfg: Config, input: string): Promise<RepoInfo> {
  const root = projectRoot(input);
  const hub = hubDir(cfg);
  const hubSkills = listSkills(hub);
  const targets = repoTargets(cfg, root).map((t) => ({ ...t, exists: fs.existsSync(t.dir) }));
  const info: RepoInfo = {
    path: root,
    display: tildify(root, REAL_HOME),
    exists: fs.existsSync(root),
    git: null,
    targets,
    skills: [],
    available: hubSkills,
  };
  if (!info.exists) return info;

  const inRepo = new Set(targets.flatMap((t) => listSkills(t.dir)));
  info.available = hubSkills.filter((n) => !inRepo.has(n));
  info.skills = [...inRepo].sort().map((name) => {
    const inHub = hubSkills.includes(name);
    const hubSkill = inHub ? path.join(hub, name) : null;
    const descFrom = hubSkill ?? targets.map((t) => path.join(t.dir, name)).find(isSkillDir)!;
    return {
      name,
      inHub,
      description: parseFrontmatter(readSkillMd(descFrom))?.description ?? "",
      cells: Object.fromEntries(
        targets.map((t) => [t.agent, repoCell(hubSkill, path.join(t.dir, name), syncedHashes(t.dir)[name])])
      ),
    };
  });

  if ((await gitMaybe(["rev-parse", "--is-inside-work-tree"], root)) === "true") {
    const branch = await gitMaybe(["rev-parse", "--abbrev-ref", "HEAD"], root);
    const porcelain = await gitMaybe(["status", "--porcelain", "--", ...Object.values(PROJECT_SKILL_DIRS)], root);
    info.git = { branch, changes: porcelain ? porcelain.split("\n").filter(Boolean).length : 0 };
  }
  return info;
}

// ---------- actions ----------

export type InstallOptions = {
  skills: string[];
  /** Only these agents' folders (default: every agent with a project folder). */
  agents?: string[] | null;
  /** Skills whose repo copy has its own changes and may be overwritten (backed up first). */
  replace?: string[];
};

/** Copy hub skills into a repo, or bring its copies up to date. */
export function installToRepo(cfg: Config, input: string, opts: InstallOptions): RepoEvent[] {
  const root = requireRepo(cfg, input);
  const hub = hubDir(cfg);
  const hubSkills = new Set(listSkills(hub));
  const events: RepoEvent[] = [];

  for (const { agent, dir } of repoTargets(cfg, root).filter((t) => !opts.agents || opts.agents.includes(t.agent))) {
    const recorded = syncedHashes(dir);
    const record: Record<string, string> = {};
    for (const name of opts.skills) {
      if (!hubSkills.has(name)) {
        events.push({ agent, name, result: "skipped", message: "not in the hub" });
        continue;
      }
      const src = path.join(hub, name);
      const dest = path.join(dir, name);
      const cell = repoCell(src, dest, recorded[name]);
      const hubHash = hashDir(src);
      if (cell === "current" || cell === "linked") {
        if (cell === "current") record[name] = hubHash;
        continue;
      }
      const ownChanges = cell === "edited" || cell === "diverged" || cell === "differs";
      if (ownChanges && !opts.replace?.includes(name)) {
        events.push({ agent, name, result: "skipped", message: "the repo's copy has its own changes" });
        continue;
      }
      let backedUpTo: string | undefined;
      if (cell === "behind") fs.rmSync(dest, { recursive: true }); // exactly what we put there last time
      else if (ownChanges) backedUpTo = backup(dest);
      fs.mkdirSync(dir, { recursive: true });
      copyDir(src, dest);
      record[name] = hubHash;
      events.push({
        agent,
        name,
        result: cell === "absent" ? "installed" : cell === "behind" ? "updated" : "replaced",
        ...(backedUpTo && { backedUpTo }),
      });
    }
    recordSynced(dir, record);
  }
  return events;
}

/** Copy a repo's version of a skill into the hub (the hub's version is backed up first). */
export function pullFromRepo(cfg: Config, input: string, opts: { name: string; agent: string }): RepoEvent {
  const root = requireRepo(cfg, input);
  const target = repoTargets(cfg, root).find((t) => t.agent === opts.agent);
  if (!target) throw new SkillsyncError(`Unknown agent "${opts.agent}".`);
  if (!listSkills(target.dir).includes(opts.name))
    throw new SkillsyncError(`${opts.name} isn't in ${tildify(target.dir, REAL_HOME)}.`, "NOT_FOUND");

  const from = path.join(target.dir, opts.name);
  const dest = path.join(hubDir(cfg), opts.name);
  if (isLinkTo(from, dest)) throw new SkillsyncError(`${opts.name} in this repo is a link to the hub already.`);

  // Follow links only within the repo.
  const { files } = walkContained(from, root);
  let backedUpTo: string | undefined;
  if (lexists(dest)) backedUpTo = backup(dest);
  copyFiles(files, dest);
  recordSynced(target.dir, { [opts.name]: hashDir(dest) });
  return { agent: opts.agent, name: opts.name, result: "pulled", ...(backedUpTo && { backedUpTo }) };
}
