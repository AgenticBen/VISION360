// Admin › API: spend all time and last 30 days, and the "taking an
// assessment now" count on the dashboard (server/lib/api.mjs adminOverview).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server/lib/api.mjs";
import { openStore } from "../server/lib/store.mjs";
import { call, startSession } from "./helpers.mjs";

async function appWithStore() {
  const store = openStore(":memory:");
  const tmp = process.env.TMPDIR || "/tmp";
  const app = await createApp({ store, env: { V360_OUTBOX_DIR: tmp + "/v360-outbox", V360_ADMIN_STORE_DIR: `${tmp}/v360-spend-${process.pid}-${Math.random()}`, V360_ADMIN_SIGNIN: "off" } });
  return { app, store };
}

test("spend: all time includes older usage; last 30 days doesn't", async () => {
  const { app, store } = await appWithStore();
  const s = await startSession(app);
  store.audit("system", s.id, "ai_interpret", { inTok: 1000, outTok: 100, costUsd: 0.002 });
  store.audit("system", s.id, "tts", { chars: 10000 });
  // An old AI call and old speech, 90 days ago.
  const old = new Date(Date.now() - 90 * 864e5).toISOString();
  store.db.prepare(`INSERT INTO audit_events (session_id, actor, event, detail_json, at) VALUES (?,?,?,?,?)`).run(s.id, "system", "ai_interpret", JSON.stringify({ inTok: 500, outTok: 50, costUsd: 0.001 }), old);
  store.db.prepare(`INSERT INTO audit_events (session_id, actor, event, detail_json, at) VALUES (?,?,?,?,?)`).run(s.id, "system", "tts", JSON.stringify({ chars: 5000 }), old);
  const o = (await call(app, "GET", "/api/admin/overview")).json;
  assert.equal(o.spend.last30.aiUsd, 0.002);
  assert.equal(o.spend.allTime.aiUsd, 0.003);
  assert.equal(o.spend.last30.aiCalls, 1);
  assert.equal(o.spend.allTime.aiCalls, 2);
  assert.equal(o.spend.last30.ttsUsd, 0.3, "10,000 characters at 3 cents per 1,000 on the Starter plan");
  assert.equal(o.spend.allTime.ttsUsd, 0.45);
  assert.equal(o.spend.allTime.totalUsd, 0.453);
  assert.equal(o.spend.voicePlanUsd, 6);
  assert.ok(o.spend.since, "the first conversation's date");
});

test("live: a conversation started just now counts; a finished one doesn't", async () => {
  const { app, store } = await appWithStore();
  let o = (await call(app, "GET", "/api/admin/overview")).json;
  assert.equal(o.live.count, 0);
  const a = await startSession(app);
  await startSession(app);
  o = (await call(app, "GET", "/api/admin/overview")).json;
  assert.equal(o.live.count, 2);
  assert.equal(o.live.byTool.assistant, 2);
  store.audit("caller", a.id, "session_completed", null);
  o = (await call(app, "GET", "/api/admin/overview")).json;
  assert.equal(o.live.count, 1);
});
