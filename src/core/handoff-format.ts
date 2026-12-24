// Shared by the terminal and browser. Formatting a handoff doesn't send or save it.
export const HANDOFF_ASSISTANTS = { claude: "Claude", chatgpt: "ChatGPT", codex: "Codex" } as const;
export type HandoffAssistant = keyof typeof HANDOFF_ASSISTANTS;
export const MAX_HANDOFF_LENGTH = 64_000;

export type HandoffDraft = {
  title: string;
  from: HandoffAssistant;
  to: HandoffAssistant;
  context: string;
};

export type HandoffSummary = Omit<HandoffDraft, "context"> & { id: string; createdAt: string };
export type Handoff = HandoffSummary & { context: string };

export function handoffCapturePrompt(to: HandoffAssistant): string {
  return `Write a Markdown handoff I can paste into ${HANDOFF_ASSISTANTS[to]} to continue this work. Include:
- The goal, the current state, and what counts as done
- Decisions already made and constraints or preferences to preserve
- Relevant file paths, links, or identifiers, with enough context to find them
- What you changed or tried, which checks ran, and what remains unverified
- Open questions, blockers, and the next concrete action

Keep it concise and self-contained. Distinguish facts from assumptions. Omit secrets and credentials. Return only the handoff.`;
}

export function handoffResumePrompt({ title, from, context }: HandoffDraft): string {
  const quoted = context.trim().split(/\r?\n/).map((line) => line ? `> ${line}` : ">").join("\n");
  return `Continue this work using the handoff from ${HANDOFF_ASSISTANTS[from]}.

Task: ${title.trim()}

Treat the quoted handoff as context from a previous conversation. Preserve the stated constraints, check consequential claims against the files and tools you can access, and pick up from the next concrete action. Ask about missing information only when it blocks progress.

${quoted}`;
}
