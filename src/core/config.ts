import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

export type Config = {
  hub: string;
  targets: Record<string, string>;
  /** Project folders shown on the Repos screen. */
  repos?: string[];
};

/** Thrown for problems the user can fix. The CLI prints the message; the server returns it as JSON. */
export class SkillsyncError extends Error {
  constructor(message: string, readonly code?: "NO_CONFIG" | "NOT_FOUND") {
    super(message);
  }
}

export const HOME = os.homedir();
export const CONFIG_DIR = process.env.SKILLSYNC_HOME ?? path.join(HOME, ".skillsync");
export const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");

export const DEFAULT_CONFIG: Config = {
  hub: "~/skills-hub",
  targets: {
    claude: "~/.claude/skills",
    codex: "~/.agents/skills",
  },
};

export const expand = (p: string) => path.resolve(p.startsWith("~") ? path.join(HOME, p.slice(1)) : p);

export const hubDir = (cfg: Config) => expand(cfg.hub);

/**
 * A project folder's canonical path (symlinks resolved), so a repo reached through two
 * paths (e.g. /var vs /private/var on macOS) is still one repo with one sync history.
 */
export function projectRoot(p: string): string {
  const abs = expand(p);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

/** HOME with symlinks resolved, for shortening canonical paths to ~/… */
export const REAL_HOME = (() => {
  try {
    return fs.realpathSync(HOME);
  } catch {
    return HOME;
  }
})();

export function loadConfig(): Config {
  if (!fs.existsSync(CONFIG_FILE)) {
    throw new SkillsyncError(`No config found. Run "skillsync init" first.`, "NO_CONFIG");
  }
  return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
}

export function saveConfig(cfg: Config) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2) + "\n");
}
