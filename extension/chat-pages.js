export const chats = {
  claude: { name: "Claude", origin: "https://claude.ai", newChat: "https://claude.ai/new" },
  chatgpt: { name: "ChatGPT", origin: "https://chatgpt.com", newChat: "https://chatgpt.com/" },
};

export function providerFor(url) {
  try {
    const { protocol, origin } = new URL(url);
    if (protocol !== "https:") return undefined;
    return Object.keys(chats).find((provider) => chats[provider].origin === origin);
  } catch {
    return undefined;
  }
}

// Chrome serializes this function into the active tab, so everything it uses lives here.
export function captureChat(provider, origin, maxLength) {
  if (location.origin !== origin) return { kind: "missing" };
  const title = document.title.replace(/\s*(?:[|–—-]\s*|·\s+)(?:Claude|ChatGPT)$/i, "").trim().slice(0, 120);
  const selected = window.getSelection()?.toString().trim();
  if (selected) return {
    kind: "selection", title, context: selected.slice(0, maxLength), truncated: selected.length > maxLength,
  };

  const userSelector = provider === "chatgpt" ? '[data-message-author-role="user"]' : '[data-testid="user-message"]';
  const assistantSelector = provider === "chatgpt"
    ? '[data-message-author-role="assistant"]'
    : '[data-testid="assistant-message"], .font-claude-response';
  const selector = `${userSelector}, ${assistantSelector}`;
  const root = document.querySelector('main, [role="main"]') ?? document;
  const messages = [...root.querySelectorAll(selector)]
    .filter((node) => node.getClientRects().length && !node.closest('[hidden], [aria-hidden="true"]'))
    .filter((node) => !node.parentElement?.closest(selector))
    .map((node) => ({
      role: node.matches(userSelector) ? "User" : provider === "chatgpt" ? "ChatGPT" : "Claude",
      text: node.innerText.trim(),
    }))
    .filter(({ text }) => text);
  if (!messages.length) return { kind: "missing", title };

  const recent = messages.slice(-8);
  const blocks = [];
  let remaining = maxLength;
  let truncated = messages.length > recent.length;
  for (const { role, text } of recent.reverse()) {
    const prefix = `${role}:\n`;
    const available = remaining - prefix.length - (blocks.length ? 2 : 0);
    if (available < 100) { truncated = true; break; }

    if (text.length > available) {
      const marker = "[Earlier part of this message omitted]\n";
      blocks.unshift(prefix + marker + text.slice(-(available - marker.length)));
      truncated = true;
      break;
    }
    blocks.unshift(prefix + text);
    remaining = available - text.length;
  }
  return { kind: "recent", title, context: blocks.join("\n\n"), count: blocks.length, truncated };
}

// Runs in the destination tab. Only fill a visible, empty composer on the new-chat route.
export async function draftInChat(provider, origin, prompt, waitMs = 12_000) {
  const selectors = provider === "chatgpt"
    ? '#prompt-textarea[contenteditable="true"], textarea#prompt-textarea'
    : '[contenteditable="true"][data-testid="chat-input"], .tiptap.ProseMirror[contenteditable="true"], .ProseMirror[contenteditable="true"][data-placeholder]';
  const newChat = () => location.origin === origin && (provider === "chatgpt"
    ? location.pathname === "/"
    : location.pathname === "/new" || location.pathname === "/new/" || location.pathname === "/");
  const deadline = Date.now() + waitMs;
  let editor;
  do {
    if (!newChat()) return { kind: "wrong-page" };
    editor = [...document.querySelectorAll(selectors)].find((el) => (
      el.getClientRects().length > 0 && !el.closest('[inert], [hidden], [aria-hidden="true"], [aria-disabled="true"]')
      && !el.disabled && !el.readOnly
    ));
    if (editor) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  } while (Date.now() < deadline);
  if (!editor) return { kind: "no-composer" };

  const text = () => editor instanceof HTMLTextAreaElement ? editor.value : editor.innerText;
  if (text().trim()) return { kind: "existing-draft" };
  editor.focus();
  if (!newChat() || !editor.isConnected || document.activeElement !== editor || text().trim())
    return { kind: "unavailable" };

  // Chromium inserts through the editable control, preserving the app's normal input events.
  document.execCommand("insertText", false, prompt);
  await new Promise((resolve) => setTimeout(resolve, 50));
  // innerText can report extra newlines for block elements and empty paragraphs.
  const normalize = (value) => value.replace(/\r\n/g, "\n").replace(/\u00a0/g, " ")
    .replace(/\n(?:[ \t]*\n)*/g, "\n").trim();
  return normalize(text()) === normalize(prompt) ? { kind: "drafted" } : { kind: "verify-draft" };
}
