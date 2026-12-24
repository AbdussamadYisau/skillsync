#!/usr/bin/env node
/**
 * skillsync — keep one hub of agent skills and sync it into every agent.
 *
 * Hub:     a plain folder (ideally a git repo) of <skill-name>/SKILL.md folders.
 * Targets: each agent's personal skills folder. Defaults:
 *            claude → ~/.claude/skills
 *            codex  → ~/.agents/skills
 *
 * This file only parses arguments and prints. The work happens in ./core.
 */
import * as path from "node:path";
import * as fs from "node:fs";
import {
  CONFIG_FILE,
  MAX_HANDOFF_LENGTH,
  handoffAssistant,
  handoffCapturePrompt,
  handoffResumePrompt,
  listHandoffs,
  readHandoff,
  removeHandoff,
  saveHandoff,
  SkillsyncError,
  addRepo,
  doctor,
  hubDir,
  importFromRepo,
  importSkills,
  init,
  listRepos,
  loadConfig,
  newSkill,
  openPr,
  previewPr,
  removeRepo,
  repoStatus,
  resolveTargets,
  scanRepo,
  status,
  sync,
  unsync,
  type LinkState,
  type RemoteImportEvent,
  type RemoteSkillState,
  type RepoCell,
  type TargetOptions,
} from "./core/index.js";

// ---------- output ----------

const c = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
};

/** padEnd by visible width (ignores colour codes). */
const pad = (s: string, n: number) => s + " ".repeat(Math.max(1, n - s.replace(/\x1b\[[0-9;]*m/g, "").length));

function fail(msg: string): never {
  console.error(c.red("✖ ") + msg);
  process.exit(1);
}

// ---------- args ----------

type Flags = Record<string, string | boolean>;
const VALUE_FLAGS = ["hub", "only", "agent", "project", "description", "port", "title", "from", "to"];

function parseArgs(argv: string[]) {
  const flags: Flags = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=");
      if (v !== undefined) flags[k] = v;
      else if (argv[i + 1] && !argv[i + 1].startsWith("--") && VALUE_FLAGS.includes(k)) flags[k] = argv[++i];
      else flags[k] = true;
    } else positional.push(a);
  }
  return { flags, positional };
}

const csv = (v: string | boolean | undefined) => (typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : null);
const str = (v: string | boolean | undefined) => (typeof v === "string" ? v : undefined);

const targetOptions = (flags: Flags): TargetOptions => ({
  agents: csv(flags.agent),
  project: str(flags.project),
  copy: !!flags.copy,
  link: !!flags.link,
});

// ---------- commands ----------

function cmdInit(flags: Flags) {
  const r = init({ hub: str(flags.hub) });
  console.log(c.green("✔ ") + `Hub ready at ${r.hub}`);
  console.log(c.dim(`  Config: ${r.configFile}`));
  for (const [agent, dir] of Object.entries(r.targets)) console.log(c.dim(`  ${agent} → ${dir}`));
  console.log(`\nNext: ${c.bold("skillsync import")} to pull in the skills you already have.`);
  console.log(c.dim(`Tip: run "git init" in the hub so every agent's skills are versioned and portable.`));
}

function cmdImport(positional: string[], flags: Flags) {
  const r = importSkills(loadConfig(), positional, { dryRun: !!flags["dry-run"] });
  for (const e of r.events) {
    if (e.kind === "added") console.log(c.green("+ ") + `${e.name} ${c.dim("← " + e.from)}`);
    else {
      console.log(c.yellow("! ") + `${e.name} differs ${c.dim("← " + e.from)}`);
      console.log(c.dim(`    saved to ${e.savedTo} — merge it by hand, then delete it`));
    }
  }
  console.log(
    `\n${r.dryRun ? c.yellow("[dry run] ") : ""}${r.added} added, ${r.same} already in hub, ${r.conflicts} conflict${r.conflicts === 1 ? "" : "s"}.`
  );
  if (r.added && !r.dryRun) console.log(`Next: ${c.bold("skillsync sync")} to point every agent at the hub.`);
}

function cmdSync(flags: Flags) {
  const r = sync(loadConfig(), {
    ...targetOptions(flags),
    only: csv(flags.only),
    force: !!flags.force,
    dryRun: !!flags["dry-run"],
  });
  for (const n of r.missing) console.log(c.yellow("! ") + `No skill "${n}" in hub`);

  for (const t of r.targets) {
    console.log(c.bold(`\n${t.agent}`) + c.dim(` → ${t.dir}${t.copy ? " (copy)" : ""}`));
    for (const e of t.events) {
      if (e.kind === "skipped")
        console.log(c.yellow("  ! ") + `${e.name}: a different version is already here. Import it or use --force (old one is backed up).`);
      else if (e.kind === "pruned") console.log(c.red("  - ") + `${e.name} ${c.dim("(removed from hub)")}`);
      else {
        if (e.backedUpTo) console.log(c.dim(`    backed up to ${e.backedUpTo}`));
        console.log(c.green("  + ") + e.name);
      }
    }
    console.log(c.dim(`  ${t.ok} up to date, ${t.made} ${r.dryRun ? "would change" : "synced"}, ${t.skipped} skipped`));
  }
  if (r.project) console.log(c.dim(`\nProject skills are copies; commit them with the project.`));
  else console.log(c.dim(`\nCodex reads skills at start-up: restart it to see changes. Claude Code picks them up live.`));
}

const STATE_CELL: Record<LinkState, (s: string) => string> = {
  linked: c.green,
  copy: c.green,
  differs: c.yellow,
  missing: c.dim,
};

function cmdList(flags: Flags) {
  const s = status(loadConfig(), targetOptions(flags));
  const width = Math.max(10, ...s.skills.map((k) => k.name.length)) + 2;

  console.log(c.bold("skill".padEnd(width)) + s.targets.map((t) => c.bold(t.agent.padEnd(10))).join(""));
  for (const skill of s.skills) {
    const cells = s.targets.map(({ agent }) => {
      const state = skill.targets[agent];
      return STATE_CELL[state]((state === "missing" ? "—" : state).padEnd(10));
    });
    console.log(skill.name.padEnd(width) + cells.join(""));
  }

  if (s.strays.length) {
    console.log(c.yellow(`\nNot in hub yet: `) + s.strays.map((x) => `${x.name} (${x.agent})`).join(", "));
    console.log(c.dim(`Run "skillsync import" to bring them in.`));
  }
  if (s.conflicts.length) console.log(c.yellow(`\nUnresolved conflicts in ${path.join(s.hub, "_conflicts")}`));
}

function cmdNew(positional: string[], flags: Flags) {
  const cfg = loadConfig();
  const file = newSkill(cfg, positional[0], str(flags.description));
  console.log(c.green("✔ ") + `Created ${file}`);
  console.log(`Edit it, then run ${c.bold("skillsync sync")}.`);
}

function cmdDoctor() {
  let problems = 0;
  for (const { skill, issues } of doctor(loadConfig())) {
    if (issues.length) {
      problems += issues.length;
      console.log(c.yellow("! ") + skill);
      for (const i of issues) console.log(c.dim("    " + i));
    } else console.log(c.green("✔ ") + skill);
  }
  console.log(problems ? `\n${problems} issue(s) found.` : c.green("\nAll skills look good."));
  if (problems) process.exitCode = 1;
}

function cmdUnsync(flags: Flags) {
  for (const { agent, removed } of unsync(loadConfig(), targetOptions(flags)))
    console.log(`${agent}: removed ${removed} hub link(s). Your hub is untouched.`);
}

const REMOTE_STATE: Record<RemoteSkillState, string> = {
  new: c.green("new"),
  same: c.dim("in hub"),
  update: c.green("update"),
  differs: c.yellow("differs"),
};

const IMPORT_MARK: Record<RemoteImportEvent["result"], string> = {
  added: c.green("+ "),
  updated: c.green("↑ "),
  replaced: c.yellow("↺ "),
  unchanged: c.dim("= "),
  skipped: c.yellow("! "),
};

async function cmdAdd(positional: string[], flags: Flags) {
  const input = positional[0];
  if (!input) fail(`Give a repo, e.g. "skillsync add owner/repo" or a GitHub URL.`);
  const cfg = loadConfig();
  console.log(c.dim(`Fetching ${input}…`));

  if (flags.list) {
    const scan = await scanRepo(cfg, input);
    console.log(c.bold(scan.repo) + c.dim(` @ ${scan.ref} (${scan.commit.slice(0, 7)})`));
    if (!scan.skills.length) return console.log(`No SKILL.md found.`);
    const width = Math.max(10, ...scan.skills.map((s) => s.name.length)) + 2;
    for (const s of scan.skills) {
      console.log(`  ${s.name.padEnd(width)}${pad(REMOTE_STATE[s.state], 10)}${c.dim(s.path || "(repo root)")}`);
      for (const w of s.warnings) console.log(c.yellow(`    ! ${w}`));
    }
    console.log(c.dim(`\nImport with: skillsync add ${input} [--only name,name] [--force]`));
    return;
  }

  const r = await importFromRepo(cfg, input, {
    names: csv(flags.only),
    replace: flags.force ? "all" : [],
    dryRun: !!flags["dry-run"],
  });
  console.log(c.bold(r.repo) + c.dim(` (${r.commit.slice(0, 7)})`));
  if (!r.events.length) console.log(`Nothing new: every skill there is already in the hub. ${c.dim("(--list shows them)")}`);
  for (const e of r.events) {
    const extra = e.message ? c.dim(` — ${e.message}`) : e.backedUpTo ? c.dim(` (old version backed up to ${e.backedUpTo})`) : "";
    console.log(IMPORT_MARK[e.result] + `${e.name} ${e.result}${extra}`);
  }
  const changed = r.events.filter((e) => ["added", "updated", "replaced"].includes(e.result)).length;
  if (flags["dry-run"]) console.log(c.yellow(`\n[dry run] nothing was copied.`));
  else if (changed) console.log(`\nNext: ${c.bold("skillsync sync")} to give your agents the new skills.`);
  if (r.events.some((e) => e.message?.startsWith("the hub has a different version")))
    console.log(c.dim(`Use --force to replace those (the hub's versions are backed up).`));
}

const REPO_CELL: Record<RepoCell, string> = {
  current: c.green("current"),
  linked: c.green("linked"),
  behind: c.yellow("behind"),
  edited: c.yellow("edited"),
  diverged: c.red("diverged"),
  differs: c.yellow("differs"),
  absent: c.dim("—"),
  local: c.dim("repo only"),
};

async function cmdRepo(positional: string[], flags: Flags) {
  const [sub, target] = positional;
  const cfg = loadConfig();
  if (sub === "add") {
    if (!target) fail(`Give a folder, e.g. "skillsync repo add ~/work/app".`);
    console.log(c.green("✔ ") + `Added ${addRepo(cfg, target)}`);
    return;
  }
  if (sub === "rm" || sub === "remove") {
    if (!target) fail(`Give a folder from "skillsync repo ls".`);
    removeRepo(cfg, target);
    console.log(c.green("✔ ") + `Removed ${target} from the list. Nothing in the repo was changed.`);
    return;
  }
  if (sub === "pr") {
    if (!target) fail(`Give a folder from "skillsync repo ls", e.g. "skillsync repo pr ~/work/app".`);
    const p = await previewPr(cfg, target);
    if (p.problems.length) fail(p.problems[0]);
    for (const s of p.skills) console.log(`  ${s.change === "removed" ? c.red("-") : c.green("+")} ${s.name} ${c.dim(`(${s.agent}, ${s.change})`)}`);
    console.log(
      c.dim(!p.hasPendingChanges ? `\nPushing the existing skill commits on ${p.branch}…` : p.continuing ? `\nAdding a commit to ${p.branch} and updating its pull request…` : `\nOpening a pull request into ${p.base ?? "the default branch"}…`)
    );
    const r = await openPr(cfg, target, { title: str(flags.title) });
    console.log(c.green("✔ ") + `${r.updated ? "Updated" : "Opened"} ${c.bold(r.url)}`);
    if (!r.updated) console.log(c.dim(`  You're on ${r.branch} now. "git switch ${r.base}" takes you back.`));
    return;
  }
  if (sub && sub !== "ls" && sub !== "list") fail(`Unknown "repo ${sub}". Use repo add, repo rm, repo ls or repo pr.`);

  const repos = listRepos(cfg);
  if (!repos.length) return console.log(`No repos yet. Add one with ${c.bold("skillsync repo add <folder>")}.`);
  for (const p of repos) {
    const r = await repoStatus(cfg, p);
    const git = r.git ? c.dim(` (${r.git.branch ?? "detached"}${r.git.changes ? `, ${r.git.changes} uncommitted change(s) in skill folders` : ""})`) : "";
    console.log("\n" + c.bold(r.display) + git);
    if (!r.exists) {
      console.log(c.red("  missing") + c.dim(` — "skillsync repo rm ${r.display}" to forget it`));
      continue;
    }
    if (!r.skills.length) console.log(c.dim("  no skills yet"));
    else {
      const width = Math.max(10, ...r.skills.map((s) => s.name.length)) + 4;
      console.log("  " + c.bold("skill".padEnd(width - 2)) + r.targets.map((t) => c.bold(t.agent.padEnd(12))).join(""));
      for (const s of r.skills) {
        const cells = r.targets.map((t) => pad(REPO_CELL[s.cells[t.agent]], 12));
        console.log("  " + s.name.padEnd(width - 2) + cells.join(""));
      }
    }
    if (r.available.length) console.log(c.dim(`  ${r.available.length} hub skill(s) not installed here`));
  }
  console.log(c.dim(`\nInstall or update with: skillsync sync --project <folder> --only a,b   (or use "skillsync ui")`));
}

async function cmdHandoff([action, arg, ...extra]: string[], flags: Flags) {
  if (extra.length) fail("Quote the title if it contains spaces. Run \"skillsync help\" for usage.");
  switch (action) {
    case "capture":
      console.log(handoffCapturePrompt(handoffAssistant(str(flags.to))));
      return;
    case "save": {
      if (!arg) fail("Give the handoff a title, and pipe the context in from a file or the clipboard.");
      const from = handoffAssistant(str(flags.from));
      const to = handoffAssistant(str(flags.to));
      if (from === to) fail("Choose two different assistants.");
      if (process.stdin.isTTY) fail("Pipe the handoff context into this command.");
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of process.stdin) {
        size += chunk.length;
        if (size > MAX_HANDOFF_LENGTH * 4) fail("Handoff context is too large.");
        chunks.push(chunk);
      }
      const saved = saveHandoff({ title: arg, from, to, context: Buffer.concat(chunks).toString("utf8") });
      console.log(saved.id);
      return;
    }
    case "show":
      if (!arg) fail("Give the handoff ID from \"skillsync handoff ls\".");
      console.log(handoffResumePrompt(readHandoff(arg)));
      return;
    case "rm":
      if (!arg) fail("Give the handoff ID from \"skillsync handoff ls\".");
      removeHandoff(arg);
      return;
    case "ls":
    case undefined:
      for (const item of listHandoffs())
        console.log(`${item.id}  ${item.from} → ${item.to}  ${item.title}`);
      return;
    default:
      fail("Use \"skillsync handoff capture|save|show|ls|rm\".");
  }
}

async function cmdUi(flags: Flags) {
  // Fail early, in the terminal, rather than in the browser.
  const cfg = loadConfig();
  resolveTargets(cfg);
  if (!fs.existsSync(hubDir(cfg))) fail(`Hub ${hubDir(cfg)} doesn't exist. Run "skillsync init".`);

  const { startServer } = await import("./server.js");
  const port = str(flags.port) ? Number(flags.port) : undefined;
  if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) fail(`--port needs a number from 1 to 65535.`);
  const url = await startServer({ port });
  console.log(c.green("✔ ") + `skillsync UI running at ${c.bold(url)}`);
  console.log(c.dim(`  Only reachable from this computer. Press Ctrl+C to stop.`));
  if (!flags["no-open"]) openBrowser(url);
}

async function openBrowser(url: string) {
  const { spawn } = await import("node:child_process");
  const [cmd, args] =
    process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : ["xdg-open", [url]];
  spawn(cmd, args as string[], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

function help() {
  console.log(`${c.bold("skillsync")} — one hub of skills, every agent in sync

${c.bold("Usage")}
  skillsync init [--hub <path>]          Create the hub (default ~/skills-hub) and config
  skillsync import [project paths...]    Copy existing skills into the hub
                                          (agent folders + each project's .claude/.agents/.codex skills)
  skillsync sync                          Link every hub skill into each agent's folder
  skillsync list                          Show which agents have which skills
  skillsync new <name>                    Scaffold a new skill in the hub
  skillsync doctor                        Check every SKILL.md's frontmatter
  skillsync unsync                        Remove hub links from agent folders
  skillsync add <owner/repo | URL>        Import skills from a GitHub repo (or any git URL)
                                          --list to only show them, --only a,b to pick, --force to replace
  skillsync repo add|rm <folder>          Track a project on the Repos screen
  skillsync repo ls                       Show each tracked project's skills vs the hub
  skillsync repo pr <folder> [--title ..] Commit its skill changes on a new branch and open a GitHub PR
  skillsync handoff capture --to <ai>    Print a summary request for the source chat
  skillsync handoff save <title> --from <ai> --to <ai>  Save context from stdin and print its ID
  skillsync handoff ls|show <id>|rm <id> List saved handoffs, print a continuation prompt, or delete it
                                          Assistants: claude, chatgpt, codex
  skillsync ui [--port <n>] [--no-open]   Open the hub in your browser (local only)

${c.bold("Options")}
  --agent claude,codex   Only these agents
  --only a,b             Only these skills (sync)
  --project <dir>        Install into a project's .claude/skills and .agents/skills (as copies)
  --copy                 Copy instead of symlinking
  --force                Replace different versions (old ones go to ~/.skillsync/backups)
  --dry-run              Show what would happen

${c.bold("Config")}  ${CONFIG_FILE}
  Add an agent by adding a line under "targets", e.g. "gemini": "~/.gemini/skills".`);
}

// ---------- main ----------

const [cmd, ...rest] = process.argv.slice(2);
const { flags, positional } = parseArgs(rest);

try {
  switch (cmd) {
    case "init": cmdInit(flags); break;
    case "import": cmdImport(positional, flags); break;
    case "sync": cmdSync(flags); break;
    case "list": case "ls": cmdList(flags); break;
    case "new": cmdNew(positional, flags); break;
    case "doctor": cmdDoctor(); break;
    case "unsync": cmdUnsync(flags); break;
    case "add": await cmdAdd(positional, flags); break;
    case "repo": case "repos": await cmdRepo(positional, flags); break;
    case "handoff": await cmdHandoff(positional, flags); break;
    case "ui": await cmdUi(flags); break;
    case undefined: case "help": case "--help": case "-h": help(); break;
    default: fail(`Unknown command "${cmd}". Run "skillsync help".`);
  }
} catch (e) {
  if (e instanceof SkillsyncError) fail(e.message);
  throw e;
}
