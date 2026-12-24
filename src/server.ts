/**
 * The `skillsync ui` server: a small JSON API over ./core plus the built web app.
 *
 * It listens on 127.0.0.1 only, and refuses requests whose Host or Origin isn't local.
 * The Host check stops DNS-rebinding; the Origin + JSON content-type checks stop other
 * websites from triggering writes (sync) through your browser.
 */
import * as http from "node:http";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONFIG_FILE,
  HOME,
  REAL_HOME,
  SkillsyncError,
  addRepo,
  compareSkillConflict,
  resolveSkillConflict,
  type SkillConflict,
  doctor,
  importFromRepo,
  installToRepo,
  listRepos,
  listHandoffs,
  readHandoff,
  removeHandoff,
  saveHandoff,
  loadConfig,
  openPr,
  previewPr,
  pullFromRepo,
  readSkill,
  removeRepo,
  repoStatus,
  scanRepo,
  status,
  sync,
  tildify,
  type Overview,
} from "./core/index.js";

const WEB_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "web");
export const DEFAULT_PORT = 4590;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function hostnameOf(value: string | undefined, withScheme: boolean): string | null {
  if (!value) return null;
  try {
    return new URL(withScheme ? value : `http://${value}`).hostname;
  } catch {
    return "";
  }
}

// ---------- API ----------

/** Paths for display: ~/… instead of /Users/<you>/… */
const short = (p: string) => (p.startsWith(REAL_HOME + "/") ? tildify(p, REAL_HOME) : tildify(p, HOME));

function overview(): Overview {
  const cfg = loadConfig();
  const s = status(cfg);
  const issues = new Map(doctor(cfg).map((d) => [d.skill, d.issues]));
  return {
    ...s,
    hub: short(s.hub),
    targets: s.targets.map((t) => ({ ...t, dir: short(t.dir) })),
    configFile: CONFIG_FILE,
    syncPlan: sync(cfg, { dryRun: true }),
    skills: s.skills.map((k) => ({ ...k, issues: issues.get(k.name) ?? [] })),
  };
}

type Body = Record<string, unknown>;
type Handler = (params: Record<string, string>, body: Body) => unknown;

const MAX_BODY = 1024 * 1024;

function readBody(req: http.IncomingMessage): Promise<Body> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new SkillsyncError("Request too large."));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolve({});
      try {
        const v = JSON.parse(text);
        resolve(v && typeof v === "object" && !Array.isArray(v) ? v : {});
      } catch {
        reject(new SkillsyncError("Request body isn't valid JSON."));
      }
    });
    req.on("error", reject);
  });
}

/** Read a required string field. */
function str(body: Body, key: string): string {
  const v = body[key];
  if (typeof v !== "string" || !v.trim()) throw new SkillsyncError(`Missing "${key}".`);
  return v;
}

/** Read an optional list of strings. */
function strs(body: Body, key: string): string[] | undefined {
  const v = body[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new SkillsyncError(`"${key}" must be a list of strings.`);
  return v;
}

async function allRepos() {
  const cfg = loadConfig();
  return Promise.all(listRepos(cfg).map((p) => repoStatus(cfg, p)));
}

const routes: { method: string; pattern: RegExp; keys: string[]; handler: Handler }[] = [];
function route(method: string, pathPattern: string, handler: Handler) {
  const keys: string[] = [];
  const pattern = new RegExp(
    "^" + pathPattern.replace(/:([a-z]+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "$"
  );
  routes.push({ method, pattern, keys, handler });
}

route("GET", "/api/overview", () => overview());
route("GET", "/api/skills/:name", ({ name }) => {
  const skill = readSkill(loadConfig(), name);
  return { ...skill, dir: short(skill.dir) };
});
function conflictFrom(body: Body): SkillConflict {
  if (body.kind === "agent") return { kind: "agent", agent: str(body, "agent"), name: str(body, "name") };
  if (body.kind === "saved") return { kind: "saved", folder: str(body, "folder") };
  throw new SkillsyncError("Invalid skill conflict.");
}

route("POST", "/api/conflicts/compare", (_, b) => compareSkillConflict(loadConfig(), conflictFrom(b)));
route("POST", "/api/conflicts/resolve", (_, b) => {
  if (b.choice !== "hub" && b.choice !== "other") throw new SkillsyncError("Choose a version to keep.");
  return resolveSkillConflict(loadConfig(), conflictFrom(b), b.choice, {
    hub: b.hubRevision === null ? null : str(b, "hubRevision"),
    other: str(b, "otherRevision"),
  });
});

route("GET", "/api/handoffs", () => listHandoffs());
route("GET", "/api/handoffs/:id", ({ id }) => readHandoff(id));
route("POST", "/api/handoffs", (_, b) => saveHandoff(b));
route("DELETE", "/api/handoffs/:id", ({ id }) => {
  removeHandoff(id);
  return { ok: true };
});

// Same as `skillsync sync` with no flags: personal folders, never --force.
route("POST", "/api/sync", () => sync(loadConfig()));

// Import from GitHub (or any git URL).
route("POST", "/api/remote/scan", (_, b) => scanRepo(loadConfig(), str(b, "repo")));
route("POST", "/api/remote/import", (_, b) =>
  importFromRepo(loadConfig(), str(b, "repo"), {
    paths: strs(b, "paths") ?? [],
    replace: strs(b, "replace") ?? [],
    commit: typeof b.commit === "string" ? b.commit : undefined,
  })
);

// Project repos.
route("GET", "/api/repos", () => allRepos());
route("POST", "/api/repos/add", (_, b) => {
  const cfg = loadConfig();
  return repoStatus(cfg, addRepo(cfg, str(b, "path")));
});
route("POST", "/api/repos/remove", (_, b) => {
  removeRepo(loadConfig(), str(b, "path"));
  return { ok: true };
});
route("POST", "/api/repos/install", async (_, b) => {
  const cfg = loadConfig();
  const path = str(b, "path");
  const events = installToRepo(cfg, path, {
    skills: strs(b, "skills") ?? [],
    agents: strs(b, "agents") ?? null,
    replace: strs(b, "replace") ?? [],
  });
  return { events, repo: await repoStatus(cfg, path) };
});
route("POST", "/api/repos/pr/preview", (_, b) => previewPr(loadConfig(), str(b, "path")));
route("POST", "/api/repos/pr", async (_, b) => {
  const cfg = loadConfig();
  const path = str(b, "path");
  const opt = (k: string) => (typeof b[k] === "string" ? (b[k] as string) : undefined);
  const result = await openPr(cfg, path, { title: opt("title"), body: opt("body") });
  return { result, repo: await repoStatus(cfg, path) };
});
route("POST", "/api/repos/pull", async (_, b) => {
  const cfg = loadConfig();
  const path = str(b, "path");
  const event = pullFromRepo(cfg, path, { name: str(b, "name"), agent: str(b, "agent") });
  return { events: [event], repo: await repoStatus(cfg, path) };
});

function sendJson(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
  if (req.method !== "GET") {
    const origin = hostnameOf(req.headers.origin, true);
    if (origin !== null && !LOCAL_HOSTS.has(origin)) return sendJson(res, 403, { error: "Cross-site request refused." });
    if (!req.headers["content-type"]?.startsWith("application/json"))
      return sendJson(res, 415, { error: "Send requests as application/json." });
  }
  for (const r of routes) {
    const m = pathname.match(r.pattern);
    if (!m) continue;
    if (r.method !== req.method) continue;
    try {
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const body = req.method === "GET" ? {} : await readBody(req);
      return sendJson(res, 200, await r.handler(params, body));
    } catch (e) {
      if (e instanceof SkillsyncError) {
        const code = e.code === "NOT_FOUND" ? 404 : e.code === "NO_CONFIG" ? 409 : 400;
        return sendJson(res, code, { error: e.message, code: e.code });
      }
      console.error(e);
      return sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
    }
  }
  sendJson(res, 404, { error: `No API route ${req.method} ${pathname}` });
}

// ---------- static files ----------

function serveStatic(res: http.ServerResponse, pathname: string) {
  const index = path.join(WEB_DIR, "index.html");
  if (!fs.existsSync(index)) {
    res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    return res.end(`The web UI hasn't been built. Run "npm run build" in the skillsync folder.`);
  }
  let file = path.join(WEB_DIR, path.normalize(decodeURIComponent(pathname)));
  if (!file.startsWith(WEB_DIR + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = index; // SPA fallback
  const ext = path.extname(file);
  res.writeHead(200, {
    "content-type": MIME[ext] ?? "application/octet-stream",
    // Vite puts a content hash in asset names, so they can be cached for good.
    "cache-control": file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
  });
  fs.createReadStream(file).pipe(res);
}

// ---------- server ----------

export function createServer() {
  return http.createServer((req, res) => {
    try {
      const host = hostnameOf(req.headers.host, false);
      if (!host || !LOCAL_HOSTS.has(host)) {
        res.writeHead(403, { "content-type": "text/plain" });
        return res.end("skillsync only answers requests for localhost.");
      }
      const { pathname } = new URL(req.url ?? "/", "http://localhost");
      if (pathname.startsWith("/api/"))
        return void handleApi(req, res, pathname).catch((e) => {
          console.error(e);
          if (!res.headersSent) sendJson(res, 500, { error: "Internal error." });
          else res.end();
        });
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405);
        return res.end();
      }
      serveStatic(res, pathname);
    } catch {
      // e.g. a malformed %-escape in the URL
      if (!res.headersSent) res.writeHead(400);
      res.end();
    }
  });
}

/** Start listening and resolve with the URL. With no port, tries 4590 and falls back to any free port. */
export function startServer(opts: { port?: number } = {}): Promise<string> {
  const server = createServer();
  const listen = (port: number) =>
    new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve((server.address() as { port: number }).port);
      });
    });

  return listen(opts.port ?? DEFAULT_PORT)
    .catch((e: NodeJS.ErrnoException) => {
      if (e.code === "EADDRINUSE" && opts.port === undefined) return listen(0);
      if (e.code === "EADDRINUSE") throw new SkillsyncError(`Port ${opts.port} is in use. Try another with --port.`);
      throw e;
    })
    .then((port) => `http://127.0.0.1:${port}`);
}
