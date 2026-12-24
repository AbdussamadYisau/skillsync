import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { CONFIG_DIR, SkillsyncError } from "./config.js";
import {
  HANDOFF_ASSISTANTS, MAX_HANDOFF_LENGTH,
  type Handoff, type HandoffAssistant, type HandoffDraft, type HandoffSummary,
} from "./handoff-format.js";

const directory = path.join(CONFIG_DIR, "handoffs");
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function handoffAssistant(value: unknown): HandoffAssistant {
  if (typeof value !== "string" || !Object.hasOwn(HANDOFF_ASSISTANTS, value))
    throw new SkillsyncError("Choose an assistant: claude, chatgpt, or codex.");
  return value as HandoffAssistant;
}

function parseDraft(input: Record<string, unknown>): HandoffDraft {
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const context = typeof input.context === "string" ? input.context.trim() : "";
  if (!title || title.length > 120 || /[\r\n]/.test(title))
    throw new SkillsyncError("Give the handoff a title of 1 to 120 characters on one line.");
  if (!context || context.length > MAX_HANDOFF_LENGTH)
    throw new SkillsyncError(`Paste context of 1 to ${MAX_HANDOFF_LENGTH.toLocaleString("en-US")} characters.`);
  const from = handoffAssistant(input.from);
  const to = handoffAssistant(input.to);
  if (from === to) throw new SkillsyncError("Choose two different assistants.");
  return { title, context, from, to };
}

function handoffPath(id: string): string {
  if (!idPattern.test(id)) throw new SkillsyncError("Handoff not found.", "NOT_FOUND");
  return path.join(directory, id + ".json");
}

export function saveHandoff(input: Record<string, unknown>): Handoff {
  const handoff = { ...parseDraft(input), id: randomUUID(), createdAt: new Date().toISOString() };
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = handoffPath(handoff.id);
  const tmp = file + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify(handoff, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return handoff;
}

export function readHandoff(id: string): Handoff {
  const file = handoffPath(id);
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new SkillsyncError("Handoff not found.", "NOT_FOUND");
    throw error;
  }

  try {
    const data = JSON.parse(raw);
    if (data.id !== id || typeof data.createdAt !== "string" || Number.isNaN(Date.parse(data.createdAt))) throw new Error();
    return { ...parseDraft(data), id, createdAt: data.createdAt };
  } catch {
    throw new SkillsyncError(`Handoff ${id} has an invalid file.`);
  }
}

export function listHandoffs(): HandoffSummary[] {
  if (!fs.existsSync(directory)) return [];
  const list: HandoffSummary[] = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const id = entry.name.slice(0, -5);
    if (!entry.isFile() || !entry.name.endsWith(".json") || !idPattern.test(id)) continue;
    try {
      const { context, ...summary } = readHandoff(id);
      list.push(summary);
    } catch (error) {
      if (!(error instanceof SkillsyncError)) throw error;
    }
  }
  return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function removeHandoff(id: string): void {
  try {
    fs.unlinkSync(handoffPath(id));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new SkillsyncError("Handoff not found.", "NOT_FOUND");
    throw error;
  }
}
