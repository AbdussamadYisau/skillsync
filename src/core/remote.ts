// Import skills from a git repo (GitHub, or any host git can clone from).
//
// The repo is shallow-cloned into ~/.skillsync/cache/repos/, scanned for SKILL.md folders,
// and the chosen skills are copied into the hub. Everything in a cloned repo is untrusted:
// symlinks are only followed when they stay inside the clone, so a skill can't smuggle
// files such as ~/.ssh/id_rsa into your hub.
import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { CONFIG_DIR, hubDir, SkillsyncError, type Config } from "./config.js";
import {
  backup,
  copyFiles,
  hashDir,
  hashFiles,
  lexists,
  parseFrontmatter,
  SKILL_NAME_RE,
  walkContained,
  type ContainedFile,
} from "./fsutil.js";
import { git } from "./git.js";
import { readSources, setSources } from "./state.js";
import type { RemoteImportEvent, RemoteImportResult, RemoteSkill, RepoScan, SkillSource } from "./types.js";

// ---------- parsing ----------

export type RepoSpec = {
  host: string;
  owner: string;
  repo: string;
  /** What we pass to git clone. */
  url: string;
  /** e.g. github.com/owner/repo */
  display: string;
  /** Path segments after /tree/ or /blob/ in a web URL: a ref followed by a folder. */
  treePath: string[] | null;
};

const SEGMENT = /^[A-Za-z0-9_.-]+$/;
const safeSegment = (s: string) => SEGMENT.test(s) && s !== "." && s !== ".." && !s.startsWith("-");
/** A skill name we're willing to use as a hub folder name. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const MAX_SKILL_BYTES = 20 * 1024 * 1024;
const MAX_SKILLS = 500;

export function parseRepoSpec(input: string): RepoSpec {
  const s = input.trim();
  const bad = () =>
    new SkillsyncError(
      `"${s}" doesn't look like a repo. Use owner/repo, or a URL such as https://github.com/owner/repo/tree/main/skills.`
    );
  let host = "github.com";
  let owner: string;
  let repo: string;
  let url: string;
  let treePath: string[] | null = null;
  let m: RegExpMatchArray | null;

  if ((m = s.match(/^([^/\s:@]+)\/([^/\s:]+?)(?:\.git)?$/))) {
    [owner, repo] = [m[1], m[2]];
    url = `https://github.com/${owner}/${repo}.git`;
  } else if ((m = s.match(/^git@([^:\s]+):([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/))) {
    [host, owner, repo] = [m[1], m[2], m[3]];
    url = `git@${host}:${owner}/${repo}.git`;
  } else {
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      throw bad();
    }
    if (u.protocol !== "https:") throw new SkillsyncError(`Use an https:// or git@ address for the repo.`);
    if (u.username || u.password) throw new SkillsyncError(`Leave the login out of the URL: git uses your usual credentials.`);
    let parts: string[];
    try {
      parts = u.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    } catch {
      throw bad();
    }
    if (parts.length < 2) throw bad();
    host = u.hostname;
    owner = parts[0];
    repo = parts[1].replace(/\.git$/, "");
    let rest = parts.slice(2);
    if (rest[0] === "-") rest = rest.slice(1); // GitLab: /owner/repo/-/tree/main/path
    if ((rest[0] === "tree" || rest[0] === "blob") && rest.length > 1) {
      treePath = rest.slice(1);
      if (rest[0] === "blob") treePath.pop(); // a link to a file: use its folder
    }
    url = `https://${host}/${owner}/${repo}.git`;
  }

  if (!safeSegment(owner) || !safeSegment(repo) || !/^[A-Za-z0-9.-]+$/.test(host)) throw bad();
  if (treePath && !treePath.every(safeSegment)) throw bad();
  return { host, owner, repo, url, display: `${host}/${owner}/${repo}`, treePath };
}

function webUrl(spec: RepoSpec, ref: string, folder: string): string | null {
  const tail = folder ? `/${folder}` : "";
  if (spec.host === "github.com") return `https://github.com/${spec.owner}/${spec.repo}/tree/${ref}${tail}`;
  if (spec.host === "gitlab.com") return `https://gitlab.com/${spec.owner}/${spec.repo}/-/tree/${ref}${tail}`;
  return null;
}

// ---------- fetching ----------

type Fetched = { dir: string; commit: string; ref: string; subdir: string };

const cacheBase = (spec: RepoSpec) =>
  path.join(CONFIG_DIR, "cache", "repos", spec.host, spec.owner, spec.repo + (spec.treePath ? "@" + spec.treePath.join("~") : ""));

function cloneError(spec: RepoSpec, ref: string | null, e: unknown): Error {
  if (e instanceof SkillsyncError) return e;
  const detail = e instanceof Error ? e.message : String(e);
  const all = `${detail}\n${(e as { stderr?: string })?.stderr ?? ""}`;
  if (ref && /Remote branch .* not found|couldn't find remote ref/i.test(all))
    return new SkillsyncError(`${spec.display} has no branch or tag called "${ref}".`);
  if (/not found|could not read Username|Authentication failed|Permission denied|terminal prompts disabled|access denied|does not appear to be a git repository|Could not read from remote/i.test(all))
    return new SkillsyncError(
      `Couldn't get ${spec.display}. Check the name, and if it's private, make sure "git clone ${spec.url}" works in your terminal.`
    );
  return new SkillsyncError(`Couldn't clone ${spec.display}: ${detail}`);
}

/**
 * Split /tree/<ref>/<folder> into ref and folder. Branch names can contain slashes
 * (feature/x), so ask the remote which refs exist and take the longest match.
 */
async function resolveTreePath(spec: RepoSpec): Promise<{ ref: string | null; subdir: string }> {
  const tp = spec.treePath;
  if (!tp?.length) return { ref: null, subdir: "" };
  if (/^[0-9a-f]{7,40}$/.test(tp[0])) return { ref: tp[0], subdir: tp.slice(1).join("/") };
  if (tp.length > 1) {
    const out = await git(["ls-remote", "--heads", "--tags", "--", spec.url]).catch((e) => {
      throw cloneError(spec, null, e);
    });
    const refs = new Set(out.stdout.split("\n").map((l) => l.split("\t")[1]?.replace(/^refs\/(heads|tags)\//, "")));
    for (let i = tp.length; i > 0; i--) {
      const candidate = tp.slice(0, i).join("/");
      if (refs.has(candidate)) return { ref: candidate, subdir: tp.slice(i).join("/") };
    }
  }
  return { ref: tp[0], subdir: tp.slice(1).join("/") };
}

/** Shallow-clone the repo into the cache (replacing any older copy). */
export async function fetchRepo(spec: RepoSpec): Promise<Fetched> {
  const base = cacheBase(spec);
  const { ref, subdir } = await resolveTreePath(spec);
  const tmp = `${base}.tmp-${crypto.randomBytes(4).toString("hex")}`;
  fs.mkdirSync(path.dirname(base), { recursive: true });
  try {
    if (ref && /^[0-9a-f]{7,40}$/.test(ref)) {
      // A commit: clone without checkout, then fetch just that commit.
      await git(["clone", "--depth", "1", "--no-checkout", "--no-tags", "--", spec.url, tmp]);
      await git(["fetch", "--depth", "1", "origin", ref], { cwd: tmp });
      await git(["checkout", "--detach", "FETCH_HEAD"], { cwd: tmp });
    } else {
      await git(["clone", "--depth", "1", "--single-branch", "--no-tags", ...(ref ? ["--branch", ref] : []), "--", spec.url, tmp]);
    }
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw cloneError(spec, ref, e);
  }
  const commit = (await git(["rev-parse", "HEAD"], { cwd: tmp })).stdout;
  const resolvedRef = ref ?? ((await git(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: tmp })).stdout || "HEAD");

  fs.rmSync(base, { recursive: true, force: true });
  fs.renameSync(tmp, base);
  const fetched: Fetched = { dir: base, commit, ref: resolvedRef, subdir };
  fs.writeFileSync(`${base}.json`, JSON.stringify({ commit, ref: resolvedRef, subdir }));
  return fetched;
}

/** The cached clone, if it's at `commit`. Saves a second clone between scan and import. */
function cachedRepo(spec: RepoSpec, commit: string): Fetched | null {
  const base = cacheBase(spec);
  try {
    const meta = JSON.parse(fs.readFileSync(`${base}.json`, "utf8"));
    if (meta.commit === commit && fs.existsSync(path.join(base, ".git"))) return { dir: base, ...meta };
  } catch {}
  return null;
}

// ---------- scanning ----------

/** Folders under `start` that hold a SKILL.md. Symlinked folders are not followed. */
function findSkillDirs(start: string): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    if (out.length >= MAX_SKILLS) return;
    const md = path.join(d, "SKILL.md");
    try {
      if (fs.lstatSync(md).isFile()) return void out.push(d);
    } catch {}
    if (depth >= 8) return;
    for (const n of fs.readdirSync(d).sort()) {
      if (n === ".git" || n === "node_modules") continue;
      const p = path.join(d, n);
      if (fs.lstatSync(p).isDirectory()) walk(p, depth + 1);
    }
  };
  walk(start, 0);
  return out;
}

type ScannedSkill = RemoteSkill & { contents: ContainedFile[]; hash: string; ambiguous: boolean };

function scanClone(cfg: Config, spec: RepoSpec, fetched: Fetched): ScannedSkill[] {
  const hub = hubDir(cfg);
  const sources = readSources(cfg);
  const start = path.join(fetched.dir, fetched.subdir);
  if (!fs.existsSync(start)) throw new SkillsyncError(`There's no folder "${fetched.subdir}" in ${spec.display} at ${fetched.ref}.`);

  const dirs = findSkillDirs(start);
  const nameOf = (dir: string, fm: ReturnType<typeof parseFrontmatter>) =>
    fm?.name?.trim() || (path.relative(fetched.dir, dir) ? path.basename(dir) : spec.repo);
  const parsed = dirs.map((dir) => {
    const fm = parseFrontmatter(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"));
    return { dir, fm, name: nameOf(dir, fm) };
  });
  const counts = new Map<string, number>();
  for (const p of parsed) counts.set(p.name, (counts.get(p.name) ?? 0) + 1);

  return parsed.map(({ dir, fm, name }) => {
    const repoPath = path.relative(fetched.dir, dir).split(path.sep).join("/");
    const { files, skipped } = walkContained(dir, fetched.dir);
    const bytes = files.reduce((n, f) => n + f.bytes, 0);
    const warnings: string[] = [];
    let importable = true;

    if (!SAFE_NAME.test(name)) {
      warnings.push(`its name "${name}" can't be used as a folder name`);
      importable = false;
    } else if (!SKILL_NAME_RE.test(name)) warnings.push("name isn't lowercase kebab-case");
    const sameName = counts.get(name)!;
    if (sameName > 1) warnings.push(`${sameName} skills in this repo are called "${name}": pick one`);
    if (!fm) warnings.push("SKILL.md has no frontmatter");
    else if (!fm.description) warnings.push("no description");
    if (skipped.length)
      warnings.push(
        `${skipped.length} link${skipped.length === 1 ? "" : "s"} pointing outside the repo will be left out: ${skipped.slice(0, 3).join(", ")}`
      );
    if (bytes > MAX_SKILL_BYTES) {
      warnings.push(`it's ${(bytes / 1024 / 1024).toFixed(0)} MB; the limit is 20 MB`);
      importable = false;
    }

    const hash = hashFiles(files);
    let state: RemoteSkill["state"] = "new";
    const inHub = SAFE_NAME.test(name) && fs.existsSync(path.join(hub, name, "SKILL.md"));
    if (inHub) {
      const hubHash = hashDir(path.join(hub, name));
      const src = sources[name];
      if (hubHash === hash) state = "same";
      else if (src && src.repo === spec.display && src.path === repoPath && src.hash === hubHash) state = "update";
      else state = "differs";
    }

    return {
      name,
      description: fm?.description ?? "",
      path: repoPath,
      state,
      files: files.length,
      bytes,
      warnings,
      importable,
      contents: files,
      hash,
      ambiguous: sameName > 1,
    };
  });
}

const publicSkill = ({ contents, hash, ambiguous, ...rest }: ScannedSkill): RemoteSkill => rest;

/** Clone a repo and list the skills in it, compared with the hub. Changes nothing in the hub. */
export async function scanRepo(cfg: Config, input: string): Promise<RepoScan> {
  const spec = parseRepoSpec(input);
  const fetched = await fetchRepo(spec);
  const skills = scanClone(cfg, spec, fetched);
  return {
    repo: spec.display,
    url: spec.url,
    webUrl: webUrl(spec, fetched.ref, fetched.subdir),
    ref: fetched.ref,
    commit: fetched.commit,
    skills: skills.map(publicSkill),
  };
}

export type RemoteImportOptions = {
  /** Repo paths of the skills to import. Default: every importable skill that's new or has an update. */
  paths?: string[] | null;
  /** Or pick skills by name (or by path, when two share a name). */
  names?: string[] | null;
  /** Repo paths whose different hub version may be replaced (it's backed up first). */
  replace?: string[] | "all";
  /** Only import if the repo is still at this commit (the one the user looked at). */
  commit?: string;
  dryRun?: boolean;
};

/** Copy skills from a repo into the hub and remember where they came from. */
export async function importFromRepo(cfg: Config, input: string, opts: RemoteImportOptions = {}): Promise<RemoteImportResult> {
  const spec = parseRepoSpec(input);
  let fetched = opts.commit ? cachedRepo(spec, opts.commit) : null;
  if (!fetched) fetched = await fetchRepo(spec);
  if (opts.commit && fetched.commit !== opts.commit)
    throw new SkillsyncError(`${spec.display} has changed since you looked at it. Scan it again to see the latest skills.`);

  const hub = hubDir(cfg);
  const skills = scanClone(cfg, spec, fetched);
  const events: RemoteImportEvent[] = [];
  const chosen = opts.paths
    ? opts.paths.map((p) => skills.find((s) => s.path === p) ?? p)
    : opts.names
      ? opts.names.map((n) => {
          const byName = skills.filter((s) => s.name === n);
          return byName.length === 1 ? byName[0] : (skills.find((s) => s.path === n) ?? (byName.length ? `ambiguous:${n}` : n));
        })
      : skills.filter((s) => s.importable && (s.state === "update" || (s.state === "new" && !s.ambiguous)));
  const replace = (p: string) => opts.replace === "all" || (Array.isArray(opts.replace) && opts.replace.includes(p));
  const sources: Record<string, SkillSource> = {};
  const taken = new Map<string, string>();
  const now = new Date().toISOString();

  for (const s of chosen) {
    if (typeof s === "string") {
      const ambiguous = s.startsWith("ambiguous:");
      const n = ambiguous ? s.slice("ambiguous:".length) : s;
      events.push({
        name: path.basename(n),
        path: n,
        result: "skipped",
        message: ambiguous ? "several skills have this name: give the path of the one you want" : "not found in the repo",
      });
      continue;
    }
    if (taken.has(s.name)) {
      events.push({ name: s.name, path: s.path, result: "skipped", message: `you also picked ${taken.get(s.name)}, which has the same name` });
      continue;
    }
    taken.set(s.name, s.path || "(repo root)");
    const ev = (result: RemoteImportEvent["result"], extra: Partial<RemoteImportEvent> = {}) =>
      events.push({ name: s.name, path: s.path, result, ...extra });
    if (!s.importable) {
      ev("skipped", { message: s.warnings[0] });
      continue;
    }
    const dest = path.join(hub, s.name);
    let backedUpTo: string | undefined;

    if (s.state === "differs" && !replace(s.path)) {
      ev("skipped", { message: "the hub has a different version (replace it to import this one)" });
      continue;
    }
    // "new" can still find a leftover folder without a SKILL.md: move it aside rather than merge into it.
    if (!opts.dryRun && s.state !== "same" && lexists(dest)) backedUpTo = backup(dest);
    if (!opts.dryRun && s.state !== "same") copyFiles(s.contents, dest);
    ev(
      { new: "added", same: "unchanged", update: "updated", differs: "replaced" }[s.state] as RemoteImportEvent["result"],
      backedUpTo ? { backedUpTo } : {}
    );
    sources[s.name] = {
      repo: spec.display,
      url: spec.url,
      webUrl: webUrl(spec, fetched.ref, s.path),
      ref: fetched.ref,
      path: s.path,
      commit: fetched.commit,
      hash: s.hash,
      importedAt: now,
    };
  }
  if (!opts.dryRun) setSources(cfg, sources);
  return { repo: spec.display, commit: fetched.commit, events };
}
