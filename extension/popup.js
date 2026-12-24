import { captureChat, chats, draftInChat, providerFor } from "./chat-pages.js";
import { handoffResumePrompt, MAX_HANDOFF_LENGTH } from "./handoff-format.js";

const $ = (id) => document.getElementById(id);
const title = $("title");
const context = $("context");
const prompt = $("prompt");
const status = $("status");
const continueButton = $("continue");
const copyButton = $("copy");
const openButton = $("open");
const contextLimit = Math.min(MAX_HANDOFF_LENGTH, 14_000);

let source;
let destination;
let windowId;
let failedTabId;
let busy = false;

context.maxLength = contextLimit;

function refreshDraft() {
  const ready = Boolean(source && context.value.trim());
  prompt.value = ready ? handoffResumePrompt({
    title: title.value.trim() || "Continue the conversation",
    from: source,
    to: destination,
    context: context.value,
  }) : "";
  $("preview").hidden = !ready;
  continueButton.disabled = !ready || busy;
  copyButton.disabled = !ready || busy;
  title.disabled = busy;
  context.disabled = busy;
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  source = providerFor(tab?.url);
  if (!source || tab.id === undefined) return;

  windowId = tab.windowId;
  destination = source === "claude" ? "chatgpt" : "claude";
  $("direction").textContent = `${chats[source].name} → ${chats[destination].name}`;
  continueButton.textContent = `Continue in ${chats[destination].name}`;
  $("editor").hidden = false;
  busy = true;
  refreshDraft();
  $("capture-status").textContent = "Reading the current chat…";
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: captureChat,
      args: [source, chats[source].origin, contextLimit],
    });
    title.value = result?.title ?? "";
    context.value = result?.context ?? "";
    let note = "No chat messages found. Select text in the chat and reopen the extension, or paste context here.";
    if (result?.kind === "selection") note = "Using your selection.";
    if (result?.kind === "recent") note = `Using the last ${result.count} readable message${result.count === 1 ? "" : "s"}.`;
    if (result?.truncated) note += " Some earlier text was left out.";
    $("capture-status").textContent = note;
  } catch {
    $("capture-status").textContent = "Couldn’t read this chat. Reload the tab or paste context here.";
  } finally {
    busy = false;
    refreshDraft();
  }
}

async function waitForDocument(tabId, origin) {
  for (let i = 0; i < 40; i++) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete" && !tab.pendingUrl) {
      if (providerFor(tab.url) !== providerFor(origin)) throw new Error("Sign into the destination, then try again.");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("The destination took too long to load.");
}

title.addEventListener("input", refreshDraft);
context.addEventListener("input", refreshDraft);

copyButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(prompt.value);
    status.textContent = `Prompt copied. Paste it into ${chats[destination].name}.`;
  } catch {
    $("preview").open = true;
    prompt.focus();
    prompt.select();
    status.textContent = "Press Ctrl+C or ⌘C to copy the selected prompt.";
  }
});

openButton.addEventListener("click", async () => {
  try {
    if (failedTabId !== undefined) await chrome.tabs.update(failedTabId, { active: true });
    else await chrome.tabs.create({ url: chats[destination].newChat, windowId });
  } catch {
    await chrome.tabs.create({ url: chats[destination].newChat });
  }
});

continueButton.addEventListener("click", async () => {
  const target = chats[destination];
  const text = prompt.value;
  busy = true;
  failedTabId = undefined;
  openButton.hidden = true;
  status.textContent = `Preparing a new chat in ${target.name}…`;
  refreshDraft();
  let tab;
  try {
    const allowed = await chrome.permissions.request({ origins: [target.origin + "/*"] });
    if (!allowed) {
      openButton.hidden = false;
      status.textContent = "Access was declined. You can still copy the prompt.";
      return;
    }
    tab = await chrome.tabs.create({ url: target.newChat, active: false, windowId });
    await waitForDocument(tab.id, target.origin);
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: draftInChat,
      args: [destination, target.origin, text],
    });
    if (result?.kind !== "drafted") {
      throw new Error(result?.kind === "existing-draft"
        ? "The destination already has draft text."
        : result?.kind === "verify-draft"
          ? "Check the destination. The draft may be incomplete."
          : "Couldn’t find an empty composer. Check that you’re signed in.");
    }
    status.textContent = "Draft ready to review.";
    await chrome.tabs.update(tab.id, { active: true });
  } catch (error) {
    failedTabId = tab?.id;
    openButton.hidden = failedTabId === undefined;
    status.textContent = `${error instanceof Error ? error.message : "Couldn’t open the destination."} The prompt is available to copy.`;
  } finally {
    busy = false;
    refreshDraft();
  }
});

init().catch(() => { status.textContent = "Couldn’t access the current tab."; });
