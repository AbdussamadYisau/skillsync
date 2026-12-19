import type { LinkState, RemoteSkillState, RepoCell, SkillSource } from "../../src/core/types";

export const STATE_LABEL: Record<LinkState, string> = {
  linked: "linked",
  copy: "copy",
  differs: "differs",
  missing: "not synced",
};

export const REMOTE_LABEL: Record<RemoteSkillState, string> = {
  new: "New",
  same: "In hub",
  update: "Update",
  differs: "Differs from hub",
};

export const REPO_LABEL: Record<RepoCell, string> = {
  current: "up to date",
  linked: "linked",
  behind: "hub is newer",
  edited: "edited here",
  diverged: "both changed",
  differs: "differs",
  absent: "—",
  local: "repo only",
};

export const REPO_HELP: Record<RepoCell, string> = {
  current: "Same as the hub.",
  linked: "A symlink to the hub (made with --link). Teammates won't have it.",
  behind: "The hub changed since this copy was made. Updating is safe.",
  edited: "Someone changed this copy since the last sync; the hub didn't change.",
  diverged: "Both this copy and the hub changed since the last sync.",
  differs: "Different from the hub, and skillsync has no record of syncing it.",
  absent: "Not in this agent's folder.",
  local: "Only in this repo. Copy it to the hub to share it with your other repos.",
};

export const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

export const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** What to type on the Import page to look at a skill's repo again. */
export const sourceInput = (s: SkillSource) => {
  if (!s.repo.startsWith("github.com/")) return s.url;
  const short = s.repo.slice("github.com/".length);
  return s.ref === "main" || s.ref === "master" ? short : `https://${s.repo}/tree/${s.ref}`;
};
