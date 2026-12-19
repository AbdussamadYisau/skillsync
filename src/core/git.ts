import { execFile } from "node:child_process";
import { SkillsyncError } from "./config.js";

export type GitResult = { stdout: string; stderr: string };

/**
 * Run git without ever waiting on a prompt: the UI server has no terminal to answer one.
 * Credentials come from your usual helper (keychain, gh, ssh-agent); if none works, git fails fast.
 */
export function git(args: string[], opts: { cwd?: string; timeoutMs?: number; raw?: boolean } = {}): Promise<GitResult> {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -o BatchMode=yes",
  };
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd: opts.cwd, env, timeout: opts.timeoutMs ?? 120_000, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        // raw: keep whitespace, e.g. for porcelain output whose first column can be a space.
        if (!err) return resolve({ stdout: opts.raw ? stdout : stdout.trim(), stderr: stderr.trim() });
        const e = err as NodeJS.ErrnoException & { killed?: boolean };
        if (e.code === "ENOENT") return reject(new SkillsyncError("git isn't installed, or isn't on your PATH."));
        if (e.killed) return reject(new SkillsyncError(`git ${args[0]} took too long and was stopped.`));
        const lines = stderr.trim().split("\n").filter(Boolean);
        const detail = (lines.filter((l) => /^(fatal|error):/.test(l)).pop() ?? lines.pop() ?? e.message).replace(/^(fatal|error):\s*/, "");
        reject(Object.assign(new Error(detail), { stderr }));
      }
    );
  });
}

/** Like git(), but resolves null instead of failing (for optional info such as the branch name). */
export const gitMaybe = (args: string[], cwd: string) =>
  git(args, { cwd, timeoutMs: 15_000 }).then((r) => r.stdout, () => null);

/** Run the GitHub CLI without prompts. Errors carry gh's own message. */
export function gh(args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<GitResult> {
  const env = { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
  return new Promise((resolve, reject) => {
    execFile("gh", args, { cwd: opts.cwd, env, timeout: opts.timeoutMs ?? 60_000 }, (err, stdout, stderr) => {
      if (!err) return resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
      const e = err as NodeJS.ErrnoException & { killed?: boolean };
      if (e.code === "ENOENT")
        return reject(new SkillsyncError(`The GitHub CLI (gh) isn't installed. Install it with "brew install gh", then run "gh auth login".`));
      if (e.killed) return reject(new SkillsyncError(`gh ${args[0]} took too long and was stopped.`));
      const detail = stderr.trim().split("\n").filter(Boolean).pop() ?? e.message;
      reject(Object.assign(new Error(detail), { stderr }));
    });
  });
}
