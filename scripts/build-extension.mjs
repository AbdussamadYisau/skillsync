import { copyFile, cp, mkdir } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const out = new URL("dist/extension/", root);
await mkdir(out, { recursive: true });
await cp(new URL("extension/", root), out, { recursive: true });
await copyFile(new URL("dist/core/handoff-format.js", root), new URL("handoff-format.js", out));
