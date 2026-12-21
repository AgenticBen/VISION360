// Admin › Change requests › Build dashboard: a live build log that fills
// itself, with nothing to upload. Sources:
//   - GitHub (this repo): pull requests waiting for a go, and merged ones,
//     newest first. Only number, title, link and dates are used.
//   - The deploy this server is running (Vercel sets VERCEL_GIT_COMMIT_SHA).
//   - The admin change log and change requests (private admin data store).
// Served only to signed-in admins. GitHub answers are cached for a short
// while so the page doesn't spend the rate limit.
const PR_LIMIT = 100;

function pr(p) {
  return { number: p.number, title: String(p.title || "").slice(0, 300), url: p.html_url, created_at: p.created_at, merged_at: p.merged_at || null, draft: !!p.draft, sha: p.merge_commit_sha || null, branch: p.head && p.head.ref ? String(p.head.ref).slice(0, 120) : null };
}

export function createBuildLog({ env = {}, requests, fetchImpl = globalThis.fetch, ttlMs = 120000 }) {
  const repo = env.V360_GITHUB_REPO || "AgenticBen/VISION360";
  let cache = null;

  async function gh(path) {
    const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "vision360-admin" };
    if (env.V360_GITHUB_TOKEN) headers.Authorization = `Bearer ${env.V360_GITHUB_TOKEN}`;
    let res = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, { headers });
    // The site's token may not be allowed to read pull requests; the repo is
    // public, so try once without it.
    if ((res.status === 401 || res.status === 403) && headers.Authorization) {
      delete headers.Authorization;
      res = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, { headers });
    }
    if (res.status !== 200) throw new Error(`GitHub answered ${res.status}`);
    return res.json();
  }

  async function github() {
    if (cache && Date.now() - cache.at < ttlMs) return cache.value;
    const [open, closed] = await Promise.all([
      gh(`/pulls?state=open&sort=created&direction=desc&per_page=50`),
      gh(`/pulls?state=closed&sort=updated&direction=desc&per_page=${PR_LIMIT}`),
    ]);
    const value = {
      open: open.map(pr),
      merged: closed.filter((p) => p.merged_at).map(pr).sort((a, b) => (a.merged_at < b.merged_at ? 1 : -1)),
      fetchedAt: new Date().toISOString(),
    };
    cache = { at: Date.now(), value };
    return value;
  }

  async function get() {
    const [g, reqs, log] = await Promise.all([
      github().then((v) => ({ ok: true, ...v }), (e) => ({ ok: false, error: e.message, open: [], merged: [] })),
      requests.list().catch(() => []),
      requests.changelog({ limit: 100 }).catch(() => []),
    ]);
    const openReqs = reqs.filter((r) => r.status === "open" || r.status === "in_progress" || r.status === "needs_ben");
    return {
      live: { commit: env.VERCEL_GIT_COMMIT_SHA || null, environment: env.VERCEL_ENV || "local" },
      github: { ok: g.ok, error: g.error || null, fetchedAt: g.fetchedAt || null, repoUrl: `https://github.com/${repo}` },
      openPrs: g.open,
      mergedPrs: g.merged,
      requests: {
        needsYou: reqs.filter((r) => r.status === "needs_ben").map((r) => ({ id: r.id, body: String(r.body || "").slice(0, 400), created_at: r.created_at })),
        open: openReqs.length,
        inProgress: reqs.filter((r) => r.status === "in_progress").length,
        done: reqs.filter((r) => r.status === "done").length,
      },
      changelog: log.map((e) => ({ at: e.at, title: e.title, summary: e.summary, kind: e.kind, pr: e.pr || null, pr_url: e.pr_url || null, state: e.state || null })),
    };
  }

  return { get, clearCache: () => { cache = null; } };
}
