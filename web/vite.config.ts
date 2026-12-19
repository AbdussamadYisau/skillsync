import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Built into dist/web, which `skillsync ui` serves.
// For UI work: run `skillsync ui --no-open` in one terminal and `npm run dev:web` in another;
// the dev server forwards /api to it.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "../dist/web", emptyOutDir: true },
  server: {
    proxy: { "/api": { target: "http://127.0.0.1:4590", changeOrigin: true } },
  },
});
