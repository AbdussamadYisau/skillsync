// Open a GitHub pull request with a project's skill changes.
//
// Only .claude/skills and .agents/skills are committed, on a new skillsync/update-<time> branch
// made from where you are. Your other uncommitted work is left alone (it stays uncommitted).
// If you're already on a skillsync/ branch, the commit goes there and its open PR is updated.
import * as path from "node:path";
import { SkillsyncError, type Config } from "./config.js";
import { gh, git, gitMaybe } from "./git.js";
import { repoTargets, requireRepo } from "./repos.js";
import type { PrPreview, PrResult, SkillChange } from "./types.js";

const BRANCH_PREFIX = "skillsync/";

/** owner/repo (and host) from a GitHub remote URL: https, git@ or ssh:// forms. */
export function githubRepo(url: string): { host: string; owner: string; repo: string } | null {
  const m = url.trim().match(/^(?:https:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)([^/:]+)[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
  return m ? { host: m[1], owner: m[2], repo: m[3] } : null;
}

type ChangeEntry = { file: string; status: string };
type Pending = { skills: SkillChange[]; dirs: string[]; untracked: string[] };

function groupChanges(cfg: Config, root: string, entries: ChangeEntry[], prefix: string): Pending {
  const targets = repoTargets(cfg, root).map((t) => ({ ...t, relative: path.relative(root, t.dir).split(path.sep).join("/") }));
  const bySkill = new Map<string, { name: string; agent: string; kinds: Set<SkillChange["change"]>; files: number }>();
  const dirs = new Set<string>();
  const untracked: string[] = [];
  for (const { file, status } of entries) {
    const target = targets.find((t) => file.startsWith(prefix + t.relative + "/"));
    if (!target) continue;
    const relative = file.slice(prefix.length);
    const name = relative.slice(target.relative.length + 1).split("/")[0];
    dirs.add(target.relative);
    if (status === "??") untracked.push(relative);
    const key = `${target.agent}/${name}`;
    const entry = bySkill.get(key) ?? { name, agent: target.agent, kinds: new Set<SkillChange["change"]>(), files: 0 };
    entry.kinds.add(status === "??" || status.includes("A") ? "added" : status.includes("D") ? "removed" : "updated");
    entry.files++;
    bySkill.set(key, entry);
  }

  const skills = [...bySkill.values()]
    .map(({ name, agent, kinds, files }): SkillChange => ({
      name, agent, files, change: kinds.size === 1 ? [...kinds][0] : "updated",
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.agent.localeCompare(b.agent));
  return { skills, dirs: [...dirs], untracked };
}

async function pendingChanges(cfg: Config, root: string): Promise<Pending> {
  const dirs = repoTargets(cfg, root).map((t) => path.relative(root, t.dir));
  const prefix = (await git(["rev-parse", "--show-prefix"], { cwd: root, raw: true })).stdout.replace(/\r?\n$/, "");
  if (!dirs.length) return groupChanges(cfg, root, [], prefix);
  const out = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", ...dirs], { cwd: root, raw: true });
  const entries = out.stdout.split("\0").filter(Boolean).map((line) => ({ status: line.slice(0, 2), file: line.slice(3) }));
  return groupChanges(cfg, root, entries, prefix);
}

async function committedChanges(cfg: Config, root: string, ref: string): Promise<Pending> {
  const prefix = (await git(["rev-parse", "--show-prefix"], { cwd: root, raw: true })).stdout.replace(/\r?\n$/, "");
  const diff = await git(["diff", "--no-relative", "--name-status", "--no-renames", "-z", `${ref}...HEAD`, "--"], { cwd: root, raw: true });
  const fields = diff.stdout.split("\0");
  const entries: ChangeEntry[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) entries.push({ status: fields[i], file: fields[i + 1] });
  const result = groupChanges(cfg, root, entries, prefix);
  if (result.skills.reduce((total, skill) => total + skill.files, 0) !== entries.length)
    throw new SkillsyncError("This branch contains committed changes outside the selected project's skill folders.");
  return result;
}

function suggestTitle(skills: SkillChange[]): string {
  const names = [...new Set(skills.map((s) => s.name))];
  const shown = names.slice(0, 3).join(", ");
  const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
  const verbs = new Set(skills.map((s) => s.change));
  const verb = verbs.size === 1 && verbs.has("added") ? "Add" : verbs.size === 1 && verbs.has("removed") ? "Remove" : "Update";
  return `${verb} agent skill${names.length === 1 ? "" : "s"}: ${shown}${more}`;
}

function suggestBody(skills: SkillChange[], targets: { agent: string; dir: string }[], root: string): string {
  const lines = ["Agent skill changes, synced from my skills hub with skillsync.", ""];
  for (const t of targets) {
    const mine = skills.filter((s) => s.agent === t.agent);
    if (!mine.length) continue;
    lines.push(`**${t.agent}** (\`${path.relative(root, t.dir)}\`)`, "");
    for (const s of mine) lines.push(`- \`${s.name}\`: ${s.change}`);
    lines.push("");
  }
  return lines.join("\n").trim();
}

/** The default branch on origin: from the local clone if it knows, else from GitHub. */
async function defaultBranch(root: string, repoArg: string | null): Promise<string | null> {
  const local = await gitMaybe(["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"], root);
  if (local) return local.replace(/^origin\//, "");
  if (!repoArg) return null;
  return gh(["repo", "view", repoArg, "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name"], { cwd: root }).then(
    (r) => r.stdout || null,
    () => null
  );
}

/** What a PR would contain, and anything stopping one. Changes nothing. */
export async function previewPr(cfg: Config, input: string): Promise<PrPreview> {
  const root = requireRepo(cfg, input);
  const preview: PrPreview = { branch: null, base: null, github: null, continuing: false, hasPendingChanges: false, skills: [], title: "", body: "", problems: [] };

  if ((await gitMaybe(["rev-parse", "--is-inside-work-tree"], root)) !== "true") {
    preview.problems.push("This folder isn't a git repo.");
    return preview;
  }
  const pending = await pendingChanges(cfg, root);
  preview.skills = pending.skills;
  preview.hasPendingChanges = pending.skills.length > 0;

  preview.branch = await gitMaybe(["symbolic-ref", "--short", "-q", "HEAD"], root);
  if (!preview.branch) preview.problems.push("You're not on a branch (detached HEAD). Switch to one first.");
  preview.continuing = !!preview.branch?.startsWith(BRANCH_PREFIX);

  // The URL as configured: `remote get-url` would apply insteadOf rewrites.
  const origin = await gitMaybe(["config", "--get", "remote.origin.url"], root);
  const gr = origin ? githubRepo(origin) : null;
  if (!origin) preview.problems.push(`This repo has no "origin" remote to push to.`);
  else if (!gr) preview.problems.push(`Its origin (${origin}) doesn't look like a GitHub repo.`);
  else preview.github = gr.host === "github.com" ? `${gr.owner}/${gr.repo}` : `${gr.host}/${gr.owner}/${gr.repo}`;

  if (preview.github) preview.base = await defaultBranch(root, preview.github);
  if (preview.continuing && preview.base) {
    const ref = `refs/remotes/origin/${preview.base}`;
    if (await gitMaybe(["rev-parse", "--verify", "--quiet", ref], root)) {
      try {
        const committed = await committedChanges(cfg, root, ref);
        if (!preview.hasPendingChanges) preview.skills = committed.skills;
      } catch (e) {
        preview.problems.push(message(e));
      }
    }
  }
  if (!preview.skills.length) preview.problems.push("There are no skill changes to share from this branch.");
  preview.title = suggestTitle(preview.skills);
  preview.body = suggestBody(preview.skills, repoTargets(cfg, root), root);
  return preview;
}

function stamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Commit the skill changes, push them and open (or update) a pull request. */
export async function openPr(cfg: Config, input: string, opts: { title?: string; body?: string } = {}): Promise<PrResult> {
  const root = requireRepo(cfg, input);
  const preview = await previewPr(cfg, root);
  if (preview.problems.length) throw new SkillsyncError(preview.problems[0]);
  const repoArg = preview.github!;
  const start = preview.branch!;
  const title = (opts.title ?? "").trim() || preview.title;
  const body = (opts.body ?? "").trim() || preview.body;

  // Fail before touching anything if gh can't act for you.
  await gh(["auth", "status", "--hostname", repoArg.split("/").length === 3 ? repoArg.split("/")[0] : "github.com"]).catch(() => {
    throw new SkillsyncError(`gh isn't logged in. Run "gh auth login", then try again.`);
  });

  const base = preview.base ?? (await defaultBranch(root, repoArg));
  if (!base) throw new SkillsyncError(`Couldn't work out ${repoArg}'s default branch.`);

  await git(["fetch", "--quiet", "origin", base], { cwd: root }).catch((e) => {
    throw new SkillsyncError(`Couldn't fetch ${base} from origin: ${message(e)}`);
  });
  if (await gitMaybe(["symbolic-ref", "--short", "-q", "HEAD"], root) !== start)
    throw new SkillsyncError("The current branch changed while preparing the pull request. Try again.");
  const { dirs, untracked } = await pendingChanges(cfg, root);
  if (preview.hasPendingChanges && !dirs.length)
    throw new SkillsyncError("The skill changes have changed since the preview. Try again.");

  let branch = start;
  let created = false;
  if (preview.continuing) {
    const committed = await committedChanges(cfg, root, "FETCH_HEAD");
    if (!preview.hasPendingChanges && !committed.skills.length)
      throw new SkillsyncError("The selected branch's skill changes are already on the default branch.");
  } else {
    // Branch from here only if the default branch already contains our commits.
    const clean = await git(["merge-base", "--is-ancestor", "HEAD", "FETCH_HEAD"], { cwd: root }).then(
      () => true,
      () => false
    );
    if (!clean)
      throw new SkillsyncError(
        `You're on ${start}, which has commits that aren't on ${base}. Run "git switch ${base}" (your skill changes come with you), then try again.`
      );
    branch = `${BRANCH_PREFIX}update-${stamp()}`;
    for (let n = 2; await gitMaybe(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], root); n++)
      branch = `${BRANCH_PREFIX}update-${stamp()}-${n}`;
    await git(["switch", "--quiet", "-c", branch], { cwd: root });
    created = true;
  }

  if (dirs.length) {
    try {
      // Path-limited commit uses the working copies. Intent-to-add makes new files
      // eligible without replacing any partially staged version already in the index.
      if (untracked.length) await git(["--literal-pathspecs", "add", "--intent-to-add", "--", ...untracked], { cwd: root });
      await git(["--literal-pathspecs", "commit", "--quiet", "-m", title, "-m", body, "--", ...dirs], { cwd: root });
    } catch (e) {
      try {
        if (untracked.length) await git(["--literal-pathspecs", "rm", "--cached", "--force", "--quiet", "--ignore-unmatch", "--", ...untracked], { cwd: root });
        if (created) {
          await git(["switch", "--quiet", start], { cwd: root });
          await git(["branch", "-d", branch], { cwd: root });
        }
      } catch (rollback) {
        throw new SkillsyncError(`Couldn't commit the skill changes: ${message(e)}. Cleanup also failed: ${message(rollback)}`);
      }
      throw new SkillsyncError(`Couldn't commit the skill changes: ${message(e)}`);
    }
  }

  await git(["push", "--quiet", "-u", "origin", branch], { cwd: root }).catch((e) => {
    throw new SkillsyncError(`Committed on branch ${branch}, but couldn't push it: ${message(e)}`);
  });

  if (preview.continuing) {
    const existing = await gh(["pr", "view", branch, "--repo", repoArg, "--json", "url,state", "-q", 'select(.state == "OPEN") | .url'], {
      cwd: root,
    }).then(
      (r) => r.stdout,
      () => ""
    );
    if (existing) return { url: existing, branch, base, updated: true, skills: preview.skills };
  }

  const pr = await gh(["pr", "create", "--repo", repoArg, "--base", base, "--head", branch, "--title", title, "--body", body], {
    cwd: root,
  }).catch((e) => {
    throw new SkillsyncError(`Pushed ${branch}, but couldn't open the pull request: ${message(e)}`);
  });
  const url = pr.stdout.split("\n").filter((l) => l.startsWith("http")).pop() ?? pr.stdout;
  return { url, branch, base, updated: false, skills: preview.skills };
}
