import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { chats, providerFor } from "../dist/extension/chat-pages.js";

test("extension build only permits the two supported chat origins", () => {
  const manifest = JSON.parse(fs.readFileSync(new URL("../dist/extension/manifest.json", import.meta.url), "utf8"));
  for (const [provider, config] of Object.entries(chats)) {
    assert.equal(providerFor(config.newChat), provider);
    assert.equal(providerFor(config.origin + ".invalid"), undefined);
    assert.equal(providerFor(config.origin.replace("https:", "http:")), undefined);
  }
  assert.deepEqual(manifest.optional_host_permissions.toSorted(), Object.values(chats).map(({ origin }) => origin + "/*").toSorted());
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
  assert.ok(fs.existsSync(new URL("../dist/extension/handoff-format.js", import.meta.url)));
});
