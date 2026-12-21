// Admin › Change requests › Build dashboard: a live build log, admins only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApp } from "../server/lib/api.mjs";
import { openStore } from "../server/lib/store.mjs";
import { call } from "./helpers.mjs";

const OPEN = [{ number: 54, title: "Waiting one", html_url: "https://github.com/x/y/pull/54", created_at: "2026-12-21T17:00:00Z", draft: false }];
const CLOSED = [
  { number: 53, title: "Merged one", html_url: "https://github.com/x/y/pull/53", created_at: "2026-12-21T16:00:00Z", merged_at: "2026-12-21T17:29:00Z", merge_commit_sha: "0b182c2abc" },
  { number: 52, title: "Closed, not merged", html_url: "u", created_at: "2026-12-21T15:00:00Z", merged_at: null },
];

function fakeGithub(log, { failAuth = false } = {}) {
  return async (url, opts) => {
    log.push({ url, auth: !!opts.headers.Authorization });
    if (failAuth && opts.headers.Authorization) return { status: 403, json: async () => ({}) };
    return { status: 200, json: async () => (url.includes("state=open") ? OPEN : CLOSED) };
  };
}

async function app(env = {}, opts = {}) {
  const tmp = process.env.TMPDIR || "/tmp";
  return createApp({ store: openStore(":memory:"), githubFetch: opts.fetch, env: { V360_OUTBOX_DIR: tmp + "/v360-outbox", V360_ADMIN_STORE_DIR: `${tmp}/v360-bl-${process.pid}-${Math.random()}`, V360_ADMIN_SIGNIN: "off", VERCEL_GIT_COMMIT_SHA: "0b182c2abcdef", ...env } });
}

test("build log: open PRs wait for a go, merged PRs only, live commit, cached", async () => {
  const log = [];
  const a = await app({}, { fetch: fakeGithub(log) });
  await call(a, "POST", "/api/requests", { kind: "app", body: "Make it bigger" });
  const r = await call(a, "GET", "/api/admin/build-log");
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.openPrs.map((p) => p.number), [54]);
  assert.deepEqual(r.json.mergedPrs.map((p) => p.number), [53], "a closed, unmerged PR is left out");
  assert.equal(r.json.mergedPrs[0].sha, "0b182c2abc");
  assert.equal(r.json.live.commit, "0b182c2abcdef");
  assert.equal(r.json.requests.open, 1);
  await call(a, "GET", "/api/admin/build-log");
  assert.equal(log.length, 2, "GitHub is asked once, then cached");
  await call(a, "GET", "/api/admin/build-log?fresh=1");
  assert.equal(log.length, 4, "Refresh now asks GitHub again");
});

test("build log: a token without PR access falls back to the public API; GitHub down still answers", async () => {
  const log = [];
  const { createBuildLog } = await import("../server/lib/build-log.mjs");
  const bl = createBuildLog({ env: { V360_GITHUB_TOKEN: "t" }, requests: { list: async () => [], changelog: async () => [] }, fetchImpl: fakeGithub(log, { failAuth: true }) });
  const out = await bl.get();
  assert.equal(out.github.ok, true);
  assert.deepEqual(out.mergedPrs.map((p) => p.number), [53]);
  const down = createBuildLog({ env: {}, requests: { list: async () => [], changelog: async () => [{ at: "2026-12-21T00:00:00Z", title: "x" }] }, fetchImpl: async () => ({ status: 500 }) });
  const d = await down.get();
  assert.equal(d.github.ok, false);
  assert.equal(d.changelog.length, 1);
});

test("build log: signed out gets 401, and the page is behind sign-in", async () => {
  const a = await app({ V360_ADMIN_SIGNIN: "on", V360_ADMIN_PASSWORD_HASH: "scrypt$x$y" }, { fetch: fakeGithub([]) });
  assert.equal((await call(a, "GET", "/api/admin/build-log")).status, 401);
  assert.equal((await call(a, "GET", "/admin/requests/build/")).status, 302);
});

test("page: nothing to load, values set as text, linked from Requests", () => {
  const js = readFileSync("admin/requests/build/build.js", "utf8");
  assert.doesNotMatch(js, /innerHTML|type="file"|status\.json/);
  assert.doesNotMatch(readFileSync("admin/requests/build/index.html", "utf8"), /type="file"/);
  assert.match(readFileSync("admin/requests/index.html", "utf8"), /href="\/admin\/requests\/build\/"/);
});
