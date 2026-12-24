import * as fs from "node:fs";
import * as path from "node:path";
import { hubDir, SkillsyncError, type Config } from "./config.js";
import { hashDir, lexists, isLinkTo, listFiles, listSkills, parseFrontmatter, readSkillMd } from "./fsutil.js";
import type { LinkState, SkillDetail, Status } from "./types.js";
import { resolveTargets, type TargetOptions } from "./sync.js";
import { readSources } from "./state.js";

export function linkState(src: string, dest: string): LinkState {
  if (isLinkTo(dest, src)) return "linked";
  if (!lexists(dest)) return "missing";
  return fs.statSync(dest, { throwIfNoEntry: false })?.isDirectory() && hashDir(dest) === hashDir(src) ? "copy" : "differs";
}

export function status(cfg: Config, opts: TargetOptions = {}): Status {
  const hub = hubDir(cfg);
  const targets = resolveTargets(cfg, opts);
  const names = listSkills(hub);
  const sources = readSources(cfg);

  const skills = names.map((name) => {
    const src = path.join(hub, name);
    const fm = parseFrontmatter(readSkillMd(src));
    const source = sources[name];
    return {
      name,
      description: fm?.description ?? "",
      targets: Object.fromEntries(targets.map(({ agent, dir }) => [agent, linkState(src, path.join(dir, name))])),
      ...(source && { source, editedSinceImport: hashDir(src) !== source.hash }),
    };
  });

  const strays: Status["strays"] = [];
  for (const { agent, dir } of targets)
    for (const n of listSkills(dir)) if (!names.includes(n)) strays.push({ name: n, agent });

  const dangling: Status["dangling"] = [];
  for (const { agent, dir } of targets) {
    if (!fs.existsSync(dir)) continue;
    for (const n of fs.readdirSync(dir)) {
      const p = path.join(dir, n);
      try {
        if (!fs.lstatSync(p).isSymbolicLink()) continue;
        const to = path.resolve(dir, fs.readlinkSync(p));
        if (to.startsWith(hub + path.sep) && !fs.existsSync(to)) dangling.push({ name: n, agent });
      } catch {}
    }
  }

  const conflictDir = path.join(hub, "_conflicts");
  const conflicts = fs.existsSync(conflictDir)
    ? fs.readdirSync(conflictDir).filter((n) => !n.startsWith(".")).sort()
    : [];

  return { hub, targets: targets.map(({ agent, dir }) => ({ agent, dir })), skills, strays, conflicts, dangling };
}

/** Everything about one hub skill. Only names that are real hub skills are accepted. */
export function readSkill(cfg: Config, name: string): SkillDetail {
  const hub = hubDir(cfg);
  if (!listSkills(hub).includes(name)) throw new SkillsyncError(`No skill "${name}" in the hub.`, "NOT_FOUND");
  const dir = path.join(hub, name);
  const text = readSkillMd(dir);
  return {
    name,
    dir,
    frontmatter: parseFrontmatter(text),
    body: text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trimStart(),
    files: listFiles(dir),
  };
}
