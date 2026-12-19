// Bookkeeping skillsync keeps for itself.
//
// <hub>/.skillsync-sources.json  Where each hub skill was imported from (repo, path, commit) and
//                                its content hash at the time. Lives in the hub so it travels with
//                                the hub's git repo. Lets us tell "upstream changed" from
//                                "you edited it".
// ~/.skillsync/state.json        The hash of each skill when it was last copied into a project.
//                                Lets the Repos screen tell "the hub moved on" from "someone edited
//                                the repo's copy".
import * as fs from "node:fs";
import * as path from "node:path";
import { CONFIG_DIR, hubDir, type Config } from "./config.js";
import type { SkillSource } from "./types.js";

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

// ---------- hub sources ----------

const sourcesFile = (cfg: Config) => path.join(hubDir(cfg), ".skillsync-sources.json");

export function readSources(cfg: Config): Record<string, SkillSource> {
  return readJson(sourcesFile(cfg), {});
}

export function setSources(cfg: Config, updates: Record<string, SkillSource | null>) {
  const all = readSources(cfg);
  for (const [name, src] of Object.entries(updates)) {
    if (src) all[name] = src;
    else delete all[name];
  }
  const sorted = Object.fromEntries(Object.entries(all).sort(([a], [b]) => a.localeCompare(b)));
  writeJson(sourcesFile(cfg), sorted);
}

// ---------- project sync records ----------

type State = { projectSync?: Record<string, Record<string, string>> };
const STATE_FILE = path.join(CONFIG_DIR, "state.json");

/** Skill name → hash at last sync, for one project skills folder (absolute path). */
export function syncedHashes(targetDir: string): Record<string, string> {
  return readJson<State>(STATE_FILE, {}).projectSync?.[targetDir] ?? {};
}

export function recordSynced(targetDir: string, hashes: Record<string, string | null>) {
  if (!Object.keys(hashes).length) return;
  const state = readJson<State>(STATE_FILE, {});
  const forDir = { ...(state.projectSync?.[targetDir] ?? {}) };
  for (const [name, hash] of Object.entries(hashes)) {
    if (hash) forDir[name] = hash;
    else delete forDir[name];
  }
  state.projectSync = { ...state.projectSync, [targetDir]: forDir };
  writeJson(STATE_FILE, state);
}
