import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { CONFIG_DIR } from "./config.js";
import type { Frontmatter } from "./types.js";

// Folders inside agent skill dirs that we must never touch.
// ~/.claude/skills/synced holds skills Claude Code downloads from claude.ai.
export const RESERVED = new Set(["synced"]);

export const SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function parseFrontmatter(text: string): Frontmatter | null {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const out: Frontmatter = {};
  let key: string | null = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) {
      key = kv[1];
      let v = kv[2].trim();
      if (v === ">" || v === "|" || v === ">-" || v === "|-") v = "";
      out[key] = v.replace(/^["']|["']$/g, "");
    } else if (key && /^\s+\S/.test(line)) {
      out[key] = (out[key] ? out[key] + " " : "") + line.trim(); // folded / multi-line value
    }
  }
  return out;
}

export const isSkillDir = (dir: string) => fs.existsSync(path.join(dir, "SKILL.md"));

export const readSkillMd = (dir: string) => fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");

/** Skill folders directly inside `dir` (follows symlinks). */
export function listSkills(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => !n.startsWith(".") && !n.startsWith("_") && !RESERVED.has(n))
    .filter((n) => {
      try {
        return fs.statSync(path.join(dir, n)).isDirectory() && isSkillDir(path.join(dir, n));
      } catch {
        return false; // broken symlink
      }
    })
    .sort();
}

/** Content hash of a whole folder, so we can tell identical copies apart from edited ones. */
export function hashDir(dir: string): string {
  const h = crypto.createHash("sha256");
  const walk = (d: string) => {
    for (const n of fs.readdirSync(d).sort()) {
      if (n === ".git" || n === ".DS_Store") continue;
      const p = path.join(d, n);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else {
        h.update(path.relative(dir, p));
        h.update(fs.readFileSync(p));
      }
    }
  };
  walk(dir);
  return h.digest("hex");
}

/** Relative paths of every file in a folder (skips .git and .DS_Store). */
export function listFiles(dir: string, limit = 500): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of fs.readdirSync(d).sort()) {
      if (out.length >= limit) return;
      if (n === ".git" || n === ".DS_Store") continue;
      const p = path.join(d, n);
      if (fs.statSync(p).isDirectory()) walk(p);
      else out.push(path.relative(dir, p));
    }
  };
  walk(dir);
  return out;
}

export type ContainedFile = { rel: string; abs: string; bytes: number };

/**
 * Files under `dir`, in the same order hashDir uses. Symlinks are followed only when
 * they resolve inside `root`; links that escape it (or are broken) are listed in `skipped`.
 * Use this for content you don't control, such as a cloned repo: a link to ~/.ssh
 * must never be copied into the hub.
 */
export function walkContained(dir: string, root: string): { files: ContainedFile[]; skipped: string[] } {
  const rootReal = fs.realpathSync(root);
  const inside = (p: string) => p === rootReal || p.startsWith(rootReal + path.sep);
  const files: ContainedFile[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>(); // symlink loops
  const walk = (d: string, base: string) => {
    for (const n of fs.readdirSync(d).sort()) {
      if (n === ".git" || n === ".DS_Store") continue;
      const rel = base ? path.join(base, n) : n;
      let real: string;
      try {
        real = fs.realpathSync(path.join(d, n));
      } catch {
        skipped.push(rel);
        continue;
      }
      if (!inside(real)) {
        skipped.push(rel);
        continue;
      }
      const st = fs.statSync(real);
      if (st.isDirectory()) {
        if (seen.has(real)) continue;
        seen.add(real);
        walk(real, rel);
      } else if (st.isFile()) files.push({ rel, abs: real, bytes: st.size });
    }
  };
  walk(fs.realpathSync(dir), "");
  return { files, skipped };
}

/** Same result as hashDir for the same content. */
export function hashFiles(files: ContainedFile[]): string {
  const h = crypto.createHash("sha256");
  for (const f of files) {
    h.update(f.rel);
    h.update(fs.readFileSync(f.abs));
  }
  return h.digest("hex");
}

export function copyFiles(files: ContainedFile[], dest: string) {
  fs.mkdirSync(dest, { recursive: true });
  for (const f of files) {
    const to = path.join(dest, f.rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(f.abs, to);
  }
}

/** True if `p` exists, without following a final symlink. */
export function lexists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Short form of a path for display: /Users/me/x → ~/x. */
export function tildify(p: string, home: string): string {
  return p === home || p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p;
}

export function copyDir(src: string, dest: string) {
  fs.cpSync(src, dest, { recursive: true, dereference: true, filter: (s) => !s.endsWith(".git") });
}

export function linkDir(target: string, linkPath: string) {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

export function isLinkTo(p: string, target: string): boolean {
  try {
    if (!fs.lstatSync(p).isSymbolicLink()) return false;
    return path.resolve(path.dirname(p), fs.readlinkSync(p)) === path.resolve(target);
  } catch {
    return false;
  }
}

/** Archive a copy before changing the live path. Copies also work across filesystems. */
export function archivePath(source: string, original = source): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const root = path.join(CONFIG_DIR, "backups");
  fs.mkdirSync(root, { recursive: true });
  const folder = fs.mkdtempSync(path.join(root, stamp + "-"));
  const dest = path.join(folder, path.basename(path.dirname(original)), path.basename(original));
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.cpSync(source, dest, { recursive: true, verbatimSymlinks: true });
    return dest;
  } catch (error) {
    fs.rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

/** Prepare the next version on the destination filesystem before moving the live version. */
export function replacePath(dest: string, prepare: (next: string) => void, archive = false): string | undefined {
  const parent = path.dirname(dest);
  fs.mkdirSync(parent, { recursive: true });
  const staging = fs.mkdtempSync(path.join(parent, ".skillsync-"));
  const next = path.join(staging, "next");
  const previous = path.join(staging, "previous");
  let recoverHere = false;
  try {
    prepare(next);
    const exists = lexists(dest);
    const backedUpTo = exists && archive ? archivePath(dest) : undefined;
    if (exists) fs.renameSync(dest, previous);
    try {
      fs.renameSync(next, dest);
    } catch (error) {
      if (exists) {
        try {
          fs.renameSync(previous, dest);
        } catch {
          recoverHere = true;
          throw new Error(`Couldn't restore ${dest}. The previous version is at ${previous}.`, { cause: error });
        }
      }
      throw error;
    }
    return backedUpTo;
  } finally {
    if (!recoverHere) fs.rmSync(staging, { recursive: true, force: true });
  }
}
