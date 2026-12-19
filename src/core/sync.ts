import * as fs from "node:fs";
import * as path from "node:path";
import { expand, hubDir, projectRoot, SkillsyncError, type Config } from "./config.js";
import { backup, copyDir, hashDir, isLinkTo, lexists, linkDir, listSkills } from "./fsutil.js";
import { recordSynced, syncedHashes } from "./state.js";
import type { SyncResult, SyncTargetResult, Target } from "./types.js";

export type TargetOptions = {
  /** Only these agents (default: every agent in the config). */
  agents?: string[] | null;
  /** Install into this project's .claude/skills and .agents/skills instead of the personal folders. */
  project?: string;
  /** Copy instead of symlinking (personal folders). */
  copy?: boolean;
  /** Symlink instead of copying (project installs). */
  link?: boolean;
};

/** Where each agent reads skills inside a project. */
export const PROJECT_SKILL_DIRS: Record<string, string> = { claude: ".claude/skills", codex: ".agents/skills" };

export function resolveTargets(cfg: Config, opts: TargetOptions = {}): Target[] {
  const agents = opts.agents ?? Object.keys(cfg.targets);
  for (const a of agents)
    if (!cfg.targets[a]) throw new SkillsyncError(`Unknown agent "${a}". Known: ${Object.keys(cfg.targets).join(", ")}`);

  if (opts.project) {
    // Project installs are copies: symlinks into your home folder break for teammates and CI.
    const root = projectRoot(opts.project);
    return agents
      .filter((a) => PROJECT_SKILL_DIRS[a])
      .map((a) => ({ agent: a, dir: path.join(root, PROJECT_SKILL_DIRS[a]), copy: !opts.link }));
  }
  return agents.map((a) => ({ agent: a, dir: expand(cfg.targets[a]), copy: !!opts.copy }));
}

export type SyncOptions = TargetOptions & { only?: string[] | null; force?: boolean; dryRun?: boolean };

/** Link (or copy) every hub skill into each target folder. */
export function sync(cfg: Config, opts: SyncOptions = {}): SyncResult {
  const hub = hubDir(cfg);
  const only = opts.only ?? null;
  const force = !!opts.force;
  const dry = !!opts.dryRun;
  const skills = listSkills(hub).filter((n) => !only || only.includes(n));
  const missing = only ? only.filter((n) => !skills.includes(n)) : [];
  if (!skills.length) {
    const prefix = missing.length ? `No skill named ${missing.map((n) => `"${n}"`).join(", ")} in the hub. ` : "";
    throw new SkillsyncError(`${prefix}No skills in ${hub}. Run "skillsync import" or "skillsync new <name>".`);
  }

  const result: SyncResult = { missing, targets: [], project: !!opts.project, dryRun: dry };

  for (const target of resolveTargets(cfg, opts)) {
    const { dir, copy } = target;
    const t: SyncTargetResult = { ...target, events: [], ok: 0, made: 0, skipped: 0 };
    // For project copies: what we put there last time. A copy still matching it is just out of date.
    const recorded = opts.project ? syncedHashes(dir) : {};
    result.targets.push(t);
    if (!dry) fs.mkdirSync(dir, { recursive: true });

    for (const name of skills) {
      const src = path.join(hub, name);
      const dest = path.join(dir, name);
      let exists = false;
      try { fs.lstatSync(dest); exists = true; } catch {}

      if (exists && !copy && isLinkTo(dest, src)) { t.ok++; continue; }
      if (exists && copy && !fs.lstatSync(dest).isSymbolicLink() && hashDir(dest) === hashDir(src)) { t.ok++; continue; }

      let backedUpTo: string | undefined;
      if (exists) {
        const st = fs.lstatSync(dest);
        const ourLink = st.isSymbolicLink() && path.resolve(dir, fs.readlinkSync(dest)).startsWith(hub);
        const destHash = st.isSymbolicLink() ? null : hashDir(dest);
        const sameContent = destHash === hashDir(src);
        const unchangedSinceSync = !!destHash && destHash === recorded[name];
        if (!(ourLink || sameContent || unchangedSinceSync || force)) {
          t.skipped++;
          t.events.push({ kind: "skipped", name });
          continue;
        }
        if (!dry) {
          if (st.isSymbolicLink()) fs.unlinkSync(dest);
          else if (sameContent || unchangedSinceSync) fs.rmSync(dest, { recursive: true });
          else backedUpTo = backup(dest);
        }
      }
      if (!dry) copy ? copyDir(src, dest) : linkDir(src, dest);
      t.made++;
      t.events.push({ kind: "synced", name, ...(backedUpTo && { backedUpTo }) });
    }

    if (opts.project && copy && !dry) {
      const record: Record<string, string> = {};
      for (const name of skills) {
        const dest = path.join(dir, name);
        if (!lexists(dest) || fs.lstatSync(dest).isSymbolicLink()) continue;
        const h = hashDir(dest);
        if (h === hashDir(path.join(hub, name))) record[name] = h;
      }
      recordSynced(dir, record);
    }

    // Prune links that point into the hub at skills that no longer exist.
    if (fs.existsSync(dir)) {
      for (const n of fs.readdirSync(dir)) {
        const p = path.join(dir, n);
        try {
          if (!fs.lstatSync(p).isSymbolicLink()) continue;
          const linkTarget = path.resolve(dir, fs.readlinkSync(p));
          if (linkTarget.startsWith(hub + path.sep) && !fs.existsSync(linkTarget)) {
            if (!dry) fs.unlinkSync(p);
            t.events.push({ kind: "pruned", name: n });
          }
        } catch {}
      }
    }
  }
  return result;
}

/** Remove every link that points into the hub. Returns how many were removed per agent. */
export function unsync(cfg: Config, opts: TargetOptions = {}): { agent: string; removed: number }[] {
  const hub = hubDir(cfg);
  return resolveTargets(cfg, opts).map(({ agent, dir }) => {
    let removed = 0;
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      const p = path.join(dir, name);
      try {
        if (fs.lstatSync(p).isSymbolicLink() && path.resolve(dir, fs.readlinkSync(p)).startsWith(hub + path.sep)) {
          fs.unlinkSync(p);
          removed++;
        }
      } catch {}
    }
    return { agent, removed };
  });
}
