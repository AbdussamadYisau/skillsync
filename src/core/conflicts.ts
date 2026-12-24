import * as fs from "node:fs";
import * as path from "node:path";
import { hubDir, SkillsyncError, type Config } from "./config.js";
import { archivePath, copyFiles, hashFiles, linkDir, listSkills, parseFrontmatter, replacePath, walkContained } from "./fsutil.js";
import { resolveTargets } from "./sync.js";
import type { SkillConflict, SkillComparison } from "./types.js";

function readVersion(dir: string) {
  const { files, skipped } = walkContained(dir, dir);
  const doc = files.find((file) => file.rel === "SKILL.md");
  if (!doc || skipped.length) throw new SkillsyncError("This version has a missing or external file. Review it on disk.");
  const fd = fs.openSync(doc.abs, "r");
  let text: string;
  try {
    const buffer = Buffer.alloc(Math.min(doc.bytes, 128 * 1024));
    text = buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, 0)).toString("utf8");
    if (doc.bytes > buffer.length) text += "\n\n[Preview truncated]";
  } finally {
    fs.closeSync(fd);
  }
  return { files, preview: { text, files: files.map((file) => file.rel), revision: hashFiles(files) } };
}

function versions(cfg: Config, conflict: SkillConflict) {
  const hub = hubDir(cfg);
  const names = listSkills(hub);
  let source: string;
  let name: string;
  if (conflict.kind === "agent") {
    const target = resolveTargets(cfg).find((t) => t.agent === conflict.agent);
    if (!target || !listSkills(target.dir).includes(conflict.name)) {
      throw new SkillsyncError("This agent skill no longer exists.", "NOT_FOUND");
    }
    name = conflict.name;
    source = path.join(target.dir, name);
    const sourceReal = fs.realpathSync(source);
    const existing = path.join(hub, name);
    if (names.includes(name) && sourceReal === fs.realpathSync(existing))
      throw new SkillsyncError("This agent already links to the hub version.");
  } else {
    const dir = path.join(hub, "_conflicts");
    if (path.basename(conflict.folder) !== conflict.folder || conflict.folder.startsWith("."))
      throw new SkillsyncError("Invalid conflict folder.");
    source = path.join(dir, conflict.folder);
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ||
        !fs.lstatSync(source, { throwIfNoEntry: false })?.isDirectory())
      throw new SkillsyncError("This saved conflict no longer exists.", "NOT_FOUND");
    name = conflict.folder.split("--")[0];
  }
  const other = readVersion(source);
  if (conflict.kind === "saved") {
    const declared = parseFrontmatter(other.preview.text)?.name;
    if (declared && conflict.folder.startsWith(declared + "--")) name = declared;
  }
  if (!name || name === "synced" || /^[._]|[\\/]/.test(name)) throw new SkillsyncError("Invalid skill name.");
  const dest = path.join(hub, name);
  const current = names.includes(name) ? readVersion(dest) : null;
  const comparison: SkillComparison = { name, hub: current?.preview ?? null, other: other.preview };
  return { comparison, source, dest, files: other.files };
}

export function compareSkillConflict(cfg: Config, conflict: SkillConflict): SkillComparison {
  return versions(cfg, conflict).comparison;
}

export function resolveSkillConflict(
  cfg: Config,
  conflict: SkillConflict,
  choice: "hub" | "other",
  revision: { hub: string | null; other: string },
) {
  const { comparison, source, dest, files } = versions(cfg, conflict);
  if ((comparison.hub?.revision ?? null) !== revision.hub || comparison.other.revision !== revision.other)
    throw new SkillsyncError("A version changed since you opened the comparison. Review it again.");
  if (choice === "hub" && !comparison.hub) throw new SkillsyncError("There is no hub version yet.");

  if (conflict.kind === "saved") {
    const savedBackup = archivePath(source);
    const hubBackup = choice === "other" ? replacePath(dest, (next) => copyFiles(files, next), true) : undefined;
    fs.rmSync(source, { recursive: true });
    return { backedUpTo: hubBackup ?? savedBackup };
  }
  if (choice === "other") return { backedUpTo: replacePath(dest, (next) => copyFiles(files, next), true) };
  return { backedUpTo: replacePath(source, (next) => linkDir(dest, next), true) };
}
