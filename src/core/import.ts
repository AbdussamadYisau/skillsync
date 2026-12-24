import * as fs from "node:fs";
import * as path from "node:path";
import { expand, hubDir, type Config } from "./config.js";
import { copyDir, hashDir, isSkillDir, listSkills, parseFrontmatter, readSkillMd, replacePath } from "./fsutil.js";

export type ImportEvent =
  | { kind: "added"; name: string; from: string }
  | { kind: "conflict"; name: string; from: string; savedTo: string };

export type ImportResult = {
  events: ImportEvent[];
  added: number;
  same: number;
  conflicts: number;
  dryRun: boolean;
};

/** Where to look for existing skills under a project root. */
export function projectSkillDirs(root: string): string[] {
  const dirs = [".claude/skills", ".agents/skills", ".codex/skills"].map((d) => path.join(root, d));
  // Also accept a path that is itself a skills folder, or a single skill.
  return [...dirs, root];
}

/**
 * Copy skills from every agent folder (and the given projects) into the hub.
 * A skill whose name is taken by different content goes to _conflicts/ instead.
 */
export function importSkills(cfg: Config, projects: string[], opts: { dryRun?: boolean } = {}): ImportResult {
  const hub = hubDir(cfg);
  const dry = !!opts.dryRun;

  const sources = new Set<string>();
  for (const t of Object.values(cfg.targets)) sources.add(expand(t));
  sources.add(expand("~/.codex/skills")); // older Codex location
  for (const p of projects) for (const d of projectSkillDirs(expand(p))) sources.add(d);

  const hubHashes = new Map(listSkills(hub).map((n) => [n, hashDir(path.join(hub, n))]));
  const result: ImportResult = { events: [], added: 0, same: 0, conflicts: 0, dryRun: dry };

  const consider = (skillDir: string) => {
    const real = fs.realpathSync(skillDir);
    if (real.startsWith(hub + path.sep)) return; // already a hub link
    const fm = parseFrontmatter(readSkillMd(skillDir));
    const declared = fm?.name;
    const name = declared && path.basename(declared) === declared && !/^[._]|[\\/]/.test(declared) && declared !== "synced"
      ? declared : path.basename(skillDir);
    const hash = hashDir(real);
    const existing = hubHashes.get(name);

    if (existing === undefined) {
      if (!dry) replacePath(path.join(hub, name), (next) => copyDir(real, next), true);
      hubHashes.set(name, hash);
      result.added++;
      result.events.push({ kind: "added", name, from: skillDir });
    } else if (existing === hash) {
      result.same++;
    } else {
      const tag = path.basename(path.dirname(path.dirname(path.dirname(skillDir)))) || "src";
      const dest = path.join(hub, "_conflicts", `${name}--${tag}-${hash.slice(0, 6)}`);
      if (!fs.existsSync(dest)) {
        if (!dry) replacePath(dest, (next) => copyDir(real, next));
        result.conflicts++;
        result.events.push({ kind: "conflict", name, from: skillDir, savedTo: path.relative(hub, dest) });
      }
    }
  };

  for (const src of sources) {
    if (!fs.existsSync(src)) continue;
    if (isSkillDir(src)) consider(src);
    else for (const n of listSkills(src)) consider(path.join(src, n));
  }
  return result;
}
