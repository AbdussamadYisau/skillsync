import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

const fixtures = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "skillsync-tests-")));
process.env.SKILLSYNC_HOME = path.join(fixtures, "config");
after(() => fs.rmSync(fixtures, { recursive: true, force: true }));

const { compareSkillConflict, openPr, previewPr, replacePath, resolveSkillConflict, sync } =
  await import("../dist/core/index.js");

function writeSkill(dir, body) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: demo\ndescription: A test skill\n---\n${body}\n`);
}

test("sync can convert identical copies and prune the last stale link", () => {
  const root = fs.mkdtempSync(path.join(fixtures, "sync-"));
  const cfg = { hub: path.join(root, "hub"), targets: { codex: path.join(root, "agent") } };
  const hubSkill = path.join(cfg.hub, "demo");
  const agentSkill = path.join(cfg.targets.codex, "demo");
  writeSkill(hubSkill, "original");
  writeSkill(agentSkill, "original");

  const plan = sync(cfg, { dryRun: true });
  assert.deepEqual(plan.targets[0].events, [{ kind: "synced", name: "demo" }]);
  assert.equal(fs.lstatSync(agentSkill).isDirectory(), true);
  assert.deepEqual(sync(cfg).targets, plan.targets);
  assert.equal(fs.readlinkSync(agentSkill), hubSkill);

  fs.rmSync(hubSkill, { recursive: true });
  const cleanup = sync(cfg, { dryRun: true });
  assert.deepEqual(cleanup.targets[0].events, [{ kind: "pruned", name: "demo" }]);
  assert.equal(fs.lstatSync(agentSkill).isSymbolicLink(), true);
  assert.deepEqual(sync(cfg).targets, cleanup.targets);
  assert.equal(fs.lstatSync(agentSkill, { throwIfNoEntry: false }), undefined);
});

test("replacement failures preserve the live version and completed replacements keep a backup", () => {
  const dest = path.join(fixtures, "replace", "demo");
  writeSkill(dest, "original");
  assert.throws(() => replacePath(dest, (next) => {
    writeSkill(next, "partial");
    throw new Error("write failed");
  }, true), /write failed/);
  assert.match(fs.readFileSync(path.join(dest, "SKILL.md"), "utf8"), /original/);
  assert.deepEqual(fs.readdirSync(path.dirname(dest)), ["demo"]);

  assert.throws(() => replacePath(dest, () => {}), /ENOENT/);
  assert.match(fs.readFileSync(path.join(dest, "SKILL.md"), "utf8"), /original/);

  const backup = replacePath(dest, (next) => writeSkill(next, "replacement"), true);
  assert.match(fs.readFileSync(path.join(backup, "SKILL.md"), "utf8"), /original/);
  assert.match(fs.readFileSync(path.join(dest, "SKILL.md"), "utf8"), /replacement/);
});

test("conflict review rejects stale choices and preserves discarded versions", () => {
  const root = fs.mkdtempSync(path.join(fixtures, "conflicts-"));
  const cfg = { hub: path.join(root, "hub"), targets: { codex: path.join(root, "agent") } };
  const hubSkill = path.join(cfg.hub, "demo");
  const agentSkill = path.join(cfg.targets.codex, "demo");
  const conflict = { kind: "agent", agent: "codex", name: "demo" };
  writeSkill(hubSkill, "hub version");
  writeSkill(agentSkill, "agent version");
  const first = compareSkillConflict(cfg, conflict);
  assert.match(first.hub.text, /hub version/);
  assert.match(first.other.text, /agent version/);

  writeSkill(agentSkill, "new agent version");
  assert.throws(() => resolveSkillConflict(cfg, conflict, "hub", {
    hub: first.hub.revision, other: first.other.revision,
  }), /changed since/);
  const fresh = compareSkillConflict(cfg, conflict);
  const kept = resolveSkillConflict(cfg, conflict, "hub", { hub: fresh.hub.revision, other: fresh.other.revision });
  assert.equal(fs.readlinkSync(agentSkill), hubSkill);
  assert.match(fs.readFileSync(path.join(kept.backedUpTo, "SKILL.md"), "utf8"), /new agent version/);

  const folder = "demo--saved-abcdef";
  const saved = path.join(cfg.hub, "_conflicts", folder);
  writeSkill(saved, "saved version");
  const savedConflict = { kind: "saved", folder };
  const comparison = compareSkillConflict(cfg, savedConflict);
  const updated = resolveSkillConflict(cfg, savedConflict, "other", {
    hub: comparison.hub.revision, other: comparison.other.revision,
  });
  assert.equal(fs.existsSync(saved), false);
  assert.match(fs.readFileSync(path.join(hubSkill, "SKILL.md"), "utf8"), /saved version/);
  assert.match(fs.readFileSync(path.join(updated.backedUpTo, "SKILL.md"), "utf8"), /hub version/);
});

test("PR hook rejection preserves partial staging and failed publication is retryable", async () => {
  const root = fs.mkdtempSync(path.join(fixtures, "pr-"));
  const repo = path.join(root, "repo");
  const bare = path.join(root, "origin.git");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-b", "main");
  git("init", "--bare", bare);
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.hooksPath", path.join(repo, ".git", "hooks"));
  const fakeUrl = "https://github.com/fixture/skillsync.git";
  git("config", `url.file://${bare}.insteadOf`, fakeUrl);
  git("remote", "add", "origin", fakeUrl);
  const skill = ".agents/skills/demo/SKILL.md";
  const newSkill = ".agents/skills/new/SKILL.md";
  const recreated = ".agents/skills/recreated/SKILL.md";
  writeSkill(path.join(repo, path.dirname(skill)), "original");
  writeSkill(path.join(repo, path.dirname(recreated)), "original");
  fs.writeFileSync(path.join(repo, "unrelated.txt"), "original");
  git("add", ".");
  git("commit", "-m", "Initial");
  git("push", "-u", "origin", "main");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");

  writeSkill(path.join(repo, path.dirname(skill)), "staged");
  git("add", skill);
  writeSkill(path.join(repo, path.dirname(skill)), "unstaged");
  writeSkill(path.join(repo, path.dirname(newSkill)), "new");
  git("rm", recreated);
  writeSkill(path.join(repo, path.dirname(recreated)), "recreated");
  fs.writeFileSync(path.join(repo, "unrelated.txt"), "staged outside skills");
  git("add", "unrelated.txt");
  const before = git("status", "--porcelain");
  const staged = git("show", `:${skill}`);

  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh
case "$1 $2" in
  "auth status") exit 0 ;;
  "pr view") exit 1 ;;
  "pr create")
    if [ -f .git/fail-gh ]; then exit 1; fi
    echo https://github.com/fixture/skillsync/pull/1 ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = bin + path.delimiter + oldPath;
  const cfg = { hub: path.join(root, "hub"), targets: { codex: path.join(root, "agent") }, repos: [repo] };

  try {
    const hooks = path.join(repo, ".git", "hooks");
    const rejectCommit = path.join(hooks, "pre-commit");
    fs.writeFileSync(rejectCommit, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await assert.rejects(openPr(cfg, repo), /Couldn't commit/);
    assert.equal(git("status", "--porcelain"), before);
    assert.equal(git("show", `:${skill}`), staged);
    assert.equal(git("branch", "--show-current"), "main");

    fs.rmSync(rejectCommit);
    const rejectPush = path.join(hooks, "pre-push");
    fs.writeFileSync(rejectPush, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await assert.rejects(openPr(cfg, repo), /couldn't push/i);
    const commit = git("rev-parse", "HEAD");
    assert.deepEqual(git("diff-tree", "--no-commit-id", "--name-only", "-r", commit).split("\n"), [skill, newSkill, recreated]);
    assert.equal(git("diff", "--cached", "--name-only"), "unrelated.txt");
    const retry = await previewPr(cfg, repo);
    assert.deepEqual(retry.problems, []);
    assert.equal(retry.hasPendingChanges, false);
    assert.equal(retry.skills.length, 3);

    fs.rmSync(rejectPush);
    const failGh = path.join(repo, ".git", "fail-gh");
    fs.writeFileSync(failGh, "");
    await assert.rejects(openPr(cfg, repo), /couldn't open the pull request/i);
    fs.rmSync(failGh);
    const result = await openPr(cfg, repo);
    assert.match(result.url, /pull\/1$/);
    assert.equal(git("rev-parse", "HEAD"), commit);
    assert.equal(git("diff", "--cached", "--name-only"), "unrelated.txt");
  } finally {
    process.env.PATH = oldPath;
  }
});

test("CLI handoffs can move context in both directions without putting it in the skills hub", () => {
  const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const run = (args, input) => execFileSync(process.execPath, [cliPath, "handoff", ...args], {
    input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
  }).trim();
  const forward = run(["save", "Finish the review", "--from", "claude", "--to", "chatgpt"],
    "Goal: finish review.\n\nNext: inspect src/server.ts.");
  const reverse = run(["save", "Follow up", "--from", "chatgpt", "--to", "claude"],
    "Decision: preserve previous behavior.\nNext: run tests.");
  assert.match(run(["capture", "--to", "chatgpt"]), /paste into ChatGPT/);
  assert.match(run(["capture", "--to", "claude"]), /paste into Claude/);
  assert.match(run(["show", forward]), /handoff from Claude[\s\S]*> Next: inspect src\/server\.ts/);
  assert.match(run(["show", reverse]), /handoff from ChatGPT[\s\S]*> Next: run tests/);
  const listing = run(["ls"]);
  assert.match(listing, /claude → chatgpt  Finish the review/);
  assert.match(listing, /chatgpt → claude  Follow up/);
  assert.doesNotMatch(listing, /Decision:|Goal:/);
  const stored = path.join(process.env.SKILLSYNC_HOME, "handoffs", forward + ".json");
  if (process.platform !== "win32") assert.equal(fs.statSync(stored).mode & 0o777, 0o600);
  assert.throws(() => run(["save", "Invalid", "--from", "claude", "--to", "claude"], "invalid context"),
    /Choose two different assistants/);
  assert.throws(() => run(["show", "../config"]), /Handoff not found/);
  run(["rm", reverse]);
  assert.throws(() => run(["show", reverse]), /Handoff not found/);
  assert.match(run(["show", forward]), /Finish the review/);
});
