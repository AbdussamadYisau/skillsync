import { useCallback, useEffect, useState } from "react";
import type { Overview, SyncResult } from "../../src/core/types";
import { api, RequestError } from "./api";
import { HandoffsPage } from "./HandoffsPage";
import { ImportPage } from "./ImportPage";
import { ReposPage } from "./ReposPage";
import { SkillsPage } from "./SkillsPage";
import { SyncReport } from "./SyncReport";
import { Empty } from "./ui";

export type Route = { page: "skills"; skill: string | null } | { page: "import"; repo: string | null } | { page: "repos" } | { page: "handoffs" };

/** The page lives in the URL hash, so refresh and the back button work. */
function parseHash(): Route {
  const h = location.hash.replace(/^#\/?/, "");
  const [head, ...rest] = h.split("/");
  const tail = rest.join("/");
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return null;
    }
  };
  if (head === "skill" && tail) return { page: "skills", skill: decode(tail) };
  if (head === "import") return { page: "import", repo: tail ? decode(tail) : null };
  if (head === "handoffs") return { page: "handoffs" };
  if (head === "repos") return { page: "repos" };
  return { page: "skills", skill: null };
}

function routeHash(r: Route): string {
  if (r.page === "skills") return r.skill ? `#/skill/${encodeURIComponent(r.skill)}` : "#/";
  if (r.page === "import") return r.repo ? `#/import/${encodeURIComponent(r.repo)}` : "#/import";
  return `#/${r.page}`;
}

export function App() {
  const [route, setRoute] = useState<Route>(parseHash);
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<RequestError | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<SyncResult | null>(null);

  // silent: a background refresh (coming back to the tab) shouldn't make the header flicker.
  const load = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) setLoading(true);
    try {
      setData(await api.overview());
      setError(null);
    } catch (e) {
      setError(e as RequestError);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    // Pick up edits made in the terminal or an editor when you come back to the tab.
    const onVisible = () => document.visibilityState === "visible" && load({ silent: true });
    const onHash = () => setRoute(parseHash());
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("hashchange", onHash);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("hashchange", onHash);
    };
  }, [load]);

  const navigate = useCallback((r: Route, opts: { replace?: boolean } = {}) => {
    const hash = routeHash(r);
    if (opts.replace) history.replaceState(null, "", hash === "#/" ? location.pathname : hash);
    else location.hash = hash;
    setRoute(r);
  }, []);

  const runSync = useCallback(async () => {
    setSyncing(true);
    try {
      setSyncResult(await api.sync());
      await load();
    } catch (e) {
      setError(e as RequestError);
    } finally {
      setSyncing(false);
    }
  }, [load]);

  const targets = data?.syncPlan.targets ?? [];
  const installs = targets.reduce((count, target) => count + target.made, 0);
  const stale = targets.flatMap((target) => target.events).filter((event) => event.kind === "pruned").length;
  const conflicts = targets.reduce((count, target) => count + target.skipped, 0);
  const pending = installs + stale > 0;
  const syncTitle = [
    installs ? `${installs} agent installation${installs === 1 ? "" : "s"} to update` : "",
    stale ? `${stale} stale link${stale === 1 ? "" : "s"} to remove` : "",
    conflicts ? `${conflicts} conflict${conflicts === 1 ? "" : "s"} to review` : "",
  ].filter(Boolean).join(", ");

  if (error?.code === "NO_CONFIG") {
    return (
      <Shell route={route}>
        <Empty title="skillsync isn't set up yet">
          Run <code>skillsync init</code> then <code>skillsync import</code> in your terminal, and refresh this page.
        </Empty>
      </Shell>
    );
  }

  return (
    <Shell
      route={route}
      hub={data?.hub}
      actions={route.page !== "handoffs" && (
        <>
          <button className="btn ghost fixed narrow" onClick={() => load()} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
          <button
            className={`btn fixed ${pending || syncing ? "primary" : "synced"}`}
            onClick={runSync}
            disabled={syncing || !pending}
            title={syncTitle || undefined}
          >
            {syncing ? "Syncing…" : pending ? "Sync to agents" : !data ? "Sync to agents" : conflicts ? "Conflicts to review" : "✓ In sync"}
          </button>
        </>
      )}
    >
      {error && (
        <div className="notice error" role="alert">
          <strong>Something went wrong.</strong> {error.message}
          <button className="link" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {syncResult && <SyncReport result={syncResult} onClose={() => setSyncResult(null)} />}

      {route.page === "skills" && data && (
        <SkillsPage
          data={data}
          selected={route.skill}
          onHubChanged={() => load({ silent: true })}
          onSelect={(skill) => navigate({ page: "skills", skill }, { replace: !skill })}
        />
      )}
      {route.page === "import" && (
        <ImportPage
          initialRepo={route.repo}
          overview={data}
          onRepoChange={(repo) => navigate({ page: "import", repo }, { replace: true })}
          onImported={() => load({ silent: true })}
          onSync={runSync}
          syncing={syncing}
        />
      )}
      <div hidden={route.page !== "handoffs"}><HandoffsPage active={route.page === "handoffs"} /></div>
      {route.page === "repos" && <ReposPage onHubChanged={() => load({ silent: true })} />}
    </Shell>
  );
}

const NAV: { page: Route["page"]; label: string; href: string }[] = [
  { page: "skills", label: "Skills", href: "#/" },
  { page: "import", label: "Import from GitHub", href: "#/import" },
  { page: "handoffs", label: "Handoffs", href: "#/handoffs" },
  { page: "repos", label: "Repos", href: "#/repos" },
];

function Shell({
  route,
  hub,
  actions,
  children,
}: {
  route: Route;
  hub?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden />
          <div>
            <h1>skillsync</h1>
            {hub && <p className="muted mono small">{hub}</p>}
          </div>
        </div>
        <nav className="nav" aria-label="Pages">
          {NAV.map((n) => (
            <a key={n.page} href={n.href} aria-current={route.page === n.page ? "page" : undefined}>
              {n.label}
            </a>
          ))}
        </nav>
        <div className="actions">{actions}</div>
      </header>
      <main>{children}</main>
    </div>
  );
}
