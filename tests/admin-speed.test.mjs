// Admin speed (Dec 21 page review): one sidebar call, cached remote reads.
import test from "node:test";
import assert from "node:assert/strict";
import { makeApp, call, startSession } from "./helpers.mjs";
import { withReadCache } from "../server/lib/supabase-store.mjs";

test("one call fills every sidebar badge", async () => {
  const app = await makeApp();
  const s = await startSession(app, "text");
  app.store.createStaffReview(s.id, "Requested by the person during the conversation", { method: "phone", value: "704-555-0100" }, true);
  const r = await call(app, "GET", "/api/admin/nav");
  assert.equal(r.status, 200);
  assert.equal(r.json.followups, 1);
  for (const k of ["requestsOpen", "checksNeedsReview", "feedbackAt", "changelogAt"]) assert.ok(k in r.json, k);
});

test("remote reads are cached briefly and a write forgets them", async () => {
  let reads = 0;
  const files = new Map([["admin-data\u0000a.json", { text: "1", sha: "s1" }]]);
  const inner = {
    kind: "github",
    async readText(ref, f) { reads++; return files.get(ref + "\u0000" + f) || null; },
    async writeText(b, f, text) { files.set(b + "\u0000" + f, { text, sha: "s2" }); return { sha: "s2" }; },
    async updateJson() {}, async commitFiles() { return { sha: "c" }; },
  };
  const st = withReadCache(inner, 60000);
  assert.equal((await st.readText("admin-data", "a.json")).text, "1");
  await st.readText("admin-data", "a.json");
  assert.equal(reads, 1, "second read came from the cache");
  await st.writeText("admin-data", "a.json", "2", "s1", "m");
  assert.equal((await st.readText("admin-data", "a.json")).text, "2");
  assert.equal(reads, 2);
});
