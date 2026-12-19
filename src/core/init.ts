import * as fs from "node:fs";
import * as path from "node:path";
import { CONFIG_FILE, DEFAULT_CONFIG, hubDir, loadConfig, saveConfig, type Config } from "./config.js";

export type InitResult = { hub: string; configFile: string; targets: Config["targets"] };

/** Create (or update) the config and the hub folder. */
export function init(opts: { hub?: string } = {}): InitResult {
  const cfg: Config = fs.existsSync(CONFIG_FILE) ? loadConfig() : structuredClone(DEFAULT_CONFIG);
  if (opts.hub) cfg.hub = opts.hub;
  saveConfig(cfg);
  const hub = hubDir(cfg);
  fs.mkdirSync(hub, { recursive: true });
  const readme = path.join(hub, "README.md");
  if (!fs.existsSync(readme)) {
    fs.writeFileSync(
      readme,
      `# Skills hub\n\nOne folder per skill, each with a SKILL.md. Managed by skillsync.\n\n` +
        `- \`skillsync sync\` links every skill here into Claude Code and Codex.\n` +
        `- Edit skills here, never in the agent folders.\n`
    );
  }
  return { hub, configFile: CONFIG_FILE, targets: cfg.targets };
}
