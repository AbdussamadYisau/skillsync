import * as fs from "node:fs";
import * as path from "node:path";
import { hubDir, SkillsyncError, type Config } from "./config.js";
import { SKILL_NAME_RE } from "./fsutil.js";

/** Create <hub>/<name>/SKILL.md. Returns the file's path. */
export function newSkill(cfg: Config, name: string | undefined, description?: string): string {
  if (!name || !SKILL_NAME_RE.test(name)) throw new SkillsyncError(`Give a name in kebab-case, e.g. "skillsync new rn-component".`);
  const dir = path.join(hubDir(cfg), name);
  if (fs.existsSync(dir)) throw new SkillsyncError(`${name} already exists in the hub.`);
  fs.mkdirSync(dir, { recursive: true });
  const desc = description ?? "TODO: what this does and when to use it.";
  const file = path.join(dir, "SKILL.md");
  fs.writeFileSync(file, `---\nname: ${name}\ndescription: ${desc}\n---\n\n# ${name}\n\n## Steps\n\n1. \n`);
  return file;
}
