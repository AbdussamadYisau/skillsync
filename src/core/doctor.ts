import * as path from "node:path";
import { hubDir, type Config } from "./config.js";
import { listSkills, parseFrontmatter, readSkillMd, SKILL_NAME_RE } from "./fsutil.js";

export type DoctorResult = { skill: string; issues: string[] }[];

/** Check every hub skill's frontmatter. Skills with no issues get an empty list. */
export function doctor(cfg: Config): DoctorResult {
  const hub = hubDir(cfg);
  const seen = new Map<string, string>();
  return listSkills(hub).map((dirName) => {
    const issues: string[] = [];
    const fm = parseFrontmatter(readSkillMd(path.join(hub, dirName)));
    if (!fm) issues.push("missing --- frontmatter ---");
    else {
      if (!fm.name) issues.push("no `name`");
      else {
        if (fm.name !== dirName) issues.push(`name "${fm.name}" doesn't match folder "${dirName}"`);
        if (!SKILL_NAME_RE.test(fm.name)) issues.push("name should be lowercase kebab-case");
        if (fm.name.length > 64) issues.push("name longer than 64 chars");
        if (seen.has(fm.name)) issues.push(`same name as ${seen.get(fm.name)}`);
        seen.set(fm.name, dirName);
      }
      if (!fm.description) issues.push("no `description` (agents use it to decide when to load the skill)");
      else if (fm.description.length > 1024) issues.push("description longer than 1024 chars");
      else if (fm.description.startsWith("TODO")) issues.push("description is still the TODO placeholder");
    }
    return { skill: dirName, issues };
  });
}
