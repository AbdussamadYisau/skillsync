# skillsync

One hub of agent skills, synced into Claude Code and Codex. Use it from the terminal, or open the browser UI with `skillsync ui`.

![The skills grid: every skill in the hub and whether each agent has it](docs/screenshots/skills.png)

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/import.png" alt="Import from GitHub: pick skills from a repo, with new, update and differs states" /></td>
    <td width="50%"><img src="docs/screenshots/repos.png" alt="Repos: each project's copies compared with the hub" /></td>
  </tr>
  <tr>
    <td align="center"><b>Import from GitHub</b>: pick skills from any repo, public or private</td>
    <td align="center"><b>Repos</b>: see which projects are behind, edited or diverged</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/pull-request.png" alt="Open a pull request with a project's skill changes" /></td>
    <td width="50%"><img src="docs/screenshots/skill-panel-dark.png" alt="A skill's details in dark mode" /></td>
  </tr>
  <tr>
    <td align="center"><b>Pull requests</b>: share a project's skill changes with your team</td>
    <td align="center"><b>Skill details</b>, in dark mode</td>
  </tr>
</table>

Claude Code and Codex both use the same skill format: a folder that holds a `SKILL.md` with `name` and `description` in its frontmatter. skillsync keeps one copy of each skill in a hub folder and symlinks it into each agent. Edit a skill once and every agent sees the change.

| Agent | Personal skills folder | Project folder |
|---|---|---|
| Claude Code | `~/.claude/skills` | `.claude/skills` |
| Codex | `~/.agents/skills` | `.agents/skills` |

## Install

Use Node.js 20.19+ on the Node 20 release line, or Node.js 22.12 or later.

```bash
cd skillsync
npm install        # builds dist/
npm link           # puts `skillsync` on your PATH
```

## First run

```bash
skillsync init                                   # creates ~/skills-hub
skillsync import ~/work/golemon ~/work/admin     # pulls skills from agent folders + these projects
skillsync sync                                   # symlinks the hub into Claude Code and Codex
skillsync list
cd ~/skills-hub && git init && git add . && git commit -m "skills hub"
```

`import` reads `~/.claude/skills`, `~/.agents/skills` and `~/.codex/skills`, plus the `.claude/skills`, `.agents/skills` and `.codex/skills` folders of each project you pass. If two copies of a skill have the same name but different content, the first copy goes in the hub. The other copy goes to `_conflicts/` so you can merge it by hand. Nothing is ever deleted from your projects.

## Day to day

```bash
skillsync new figma-to-rn --description "Turn a Figma frame into a React Native + NativeWind component"
skillsync doctor               # checks every SKILL.md's frontmatter
skillsync sync                 # after adding or renaming skills
skillsync sync --project . --only tanstack-query,rn-component   # copy chosen skills into a repo for the team
skillsync add owner/repo       # import skills from GitHub
skillsync ui                   # see it all in your browser
```

- Edit skills in the hub, not in the agent folders, which only hold links.
- Codex loads skills when it starts, so restart it after a sync. Claude Code picks up changes live.
- `~/.claude/skills/synced` belongs to Claude Code (skills from claude.ai), and skillsync leaves it alone.
- If an agent folder already has a different version of a skill, sync skips it. `--force` replaces it and backs up the old version to `~/.skillsync/backups/`.
- Project installs are copies, not links, so teammates and CI get real files.

## Import from GitHub

```bash
skillsync add anthropics/skills --list                          # see what's there, nothing is copied
skillsync add anthropics/skills                                 # import every new skill (and updates)
skillsync add https://github.com/owner/repo/tree/main/skills --only pdf,xlsx
skillsync add owner/repo --force                                # also replace hub skills that differ (backed up first)
```

Works with `owner/repo`, GitHub links to a branch, folder or file (`/tree/…`, `/blob/…`), `git@` addresses and other git hosts. Private repos work: skillsync runs `git` with your own login and never asks for a password.

- skillsync remembers where each imported skill came from in `<hub>/.skillsync-sources.json`, so the hub's git repo carries that history too. Running `add` again updates skills you haven't edited. A skill you **have** edited shows as `differs` and is only replaced with `--force`.
- A repo is untrusted content. A symlink that points outside the repo (say, to `~/.ssh`) is never followed, and the skill is imported without it.
- If two skills in a repo share a name, neither is imported until you pick one by its path: `--only skills/pdf-tools`.

## Repos

Track the projects that carry their own copies of skills:

```bash
skillsync repo add ~/work/mobile-app
skillsync repo ls
```

```
~/work/mobile-app (main, 2 uncommitted change(s) in skill folders)
  skill           claude      codex
  code-review     diverged    —
  expo-eas        repo only   —
  rn-component    behind      —
  tanstack-query  edited      —
```

skillsync records each skill's content when it copies it into a project (in `~/.skillsync/state.json`), so it can tell who changed what:

| State | Meaning |
|---|---|
| `current` | Same as the hub |
| `behind` | The hub changed since the last sync. Updating is safe. |
| `edited` | Someone edited the repo's copy; the hub didn't change |
| `diverged` | Both changed |
| `differs` | Different, and there's no sync on record |
| `repo only` | Not in the hub. Copy it in to share it with your other repos. |

Update copies with `skillsync sync --project <folder> --only a,b`, or from the UI. Copies that are just out of date (`behind`) are replaced; copies someone edited are skipped unless you pass `--force`.

### Sharing changes with a pull request

```bash
skillsync repo pr ~/work/mobile-app --title "Update agent skills"
```

Commits **only** `.claude/skills` and `.agents/skills` to a new `skillsync/update-<time>` branch, pushes it and opens a PR into the repo's default branch with the GitHub CLI (`brew install gh`, then `gh auth login`). The Repos screen has the same thing as **Open pull request**, with the title and description editable.

- Your other uncommitted work is left as it is. Afterwards the repo is on the new branch; `git switch main` takes you back.
- If you're on a branch with commits that aren't on the default branch yet, it stops rather than put them in the PR.
- If you're on a `skillsync/` branch already, the commit goes there and its open PR is updated.
- If a pre-commit hook rejects the commit, your staged and unstaged work stays as it was.
- If the commit succeeds but the push or PR creation fails, run the same command again from the skillsync branch to resume.

## Pass context between assistants

### Chrome extension

For a direct handoff between signed-in browser tabs, run `npm run build`, open `chrome://extensions`, enable **Developer mode**, then choose **Load unpacked** and select `dist/extension`. Pin **Skillsync Handoff** from Chrome’s Extensions menu so it is easy to reach.

1. Open a conversation on `claude.ai` or `chatgpt.com`. Select the text you want to carry over, or leave it unselected to use up to eight recent readable messages.
2. Click **Skillsync Handoff**, review or edit the captured text, then choose **Continue in ChatGPT** or **Continue in Claude**.
3. Allow site access when Chrome asks. The extension opens a new chat and fills its composer. Review the draft before sending it yourself.

The extension uses your existing sign-ins in that browser profile. It reads text only when you invoke it, doesn't read passwords or cookies, and doesn't need the Skillsync server. It doesn't carry attachments. If it can't find the conversation or composer, you can paste text into the popup or use **Copy prompt**. After rebuilding, click **Reload** on the extension card in Chrome.

### Saved handoffs and CLI

Open **Handoffs** in `skillsync ui`, choose **From** and **To**, and copy the summary request to the source chat. Paste the reply into skillsync, review it, and use **Copy for ChatGPT**, **Copy for Claude**, or **Copy for Codex** to continue in the destination chat. You can also download the continuation prompt as Markdown.

A handoff carries the goal, decisions, constraints, file references, verification, and the next action. It uses the text you provide. It does not pull chat history, upload files, or post to the destination chat. Saved handoffs live in `~/.skillsync/handoffs/` (or under `SKILLSYNC_HOME`), outside the skills hub and its Git history.

The terminal supports the same workflow:

```bash
skillsync handoff capture --to chatgpt       # paste this request into Claude
id=$(skillsync handoff save "Finish onboarding" --from claude --to chatgpt < claude-summary.md)
skillsync handoff show "$id"                # paste the output into ChatGPT
skillsync handoff ls
```

For the reverse direction, ask ChatGPT for the summary using `skillsync handoff capture --to claude`, then save with `--from chatgpt --to claude`. Delete a saved item with `skillsync handoff rm <id>`.

## Browser UI

```bash
skillsync ui                   # opens http://127.0.0.1:4590 in your browser
skillsync ui --port 5000 --no-open
```

- **Skills**: every hub skill, which agents have it (linked, copy, differs or not synced), `doctor` issues, where it was imported from, skills that aren't in the hub yet and unresolved conflicts. Click a skill to see its SKILL.md and files. Compare local and saved versions side by side and choose which one to keep. **Sync to agents** does the same as `skillsync sync` (never `--force`).
- **Import from GitHub**: paste a repo or link, tick the skills you want, import. Repos you've imported from are listed, so checking for updates takes one click.
- **Repos**: each tracked project's skills compared with the hub, with **Update** (safe), **Use hub version** / **Copy to hub** (when the copy has its own changes; the overwritten side is backed up), **Add to hub** for repo-only skills, and **Add skills from the hub**.

The server listens on 127.0.0.1 only and refuses requests from other sites, so nothing on the web can reach your skills through it. It only writes to repos you've added to the list.

To work on the UI itself, run `skillsync ui --port 4590 --no-open` and `npm run dev:web` side by side. Vite reloads the page on every edit and forwards `/api` to the running server.

### Code layout

```
src/core/       the engine. Returns data, never prints.
  sync.ts         link/copy hub skills into agent folders and projects
  import.ts       pull existing local skills into the hub
  remote.ts       clone a git repo, scan it, import from it
  repos.ts        tracked projects: status, install, copy to hub
  pr.ts           commit skill changes and open a pull request with gh
  state.ts        .skillsync-sources.json and ~/.skillsync/state.json
src/cli.ts      parses arguments and prints
src/server.ts   JSON API over src/core + serves the built UI
web/            React + Vite app, built into dist/web
```

## New machine

```bash
git clone <your-hub-repo> ~/skills-hub
skillsync init && skillsync sync
```

## Adding another agent

Add a line under `targets` in `~/.skillsync/config.json`:

```json
{ "hub": "~/skills-hub", "targets": { "claude": "~/.claude/skills", "codex": "~/.agents/skills", "gemini": "~/.gemini/skills" } }
```
