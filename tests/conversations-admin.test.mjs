// Admin › Conversations: filters, and permanent delete that needs "DELETE".
import test from "node:test";
import assert from "node:assert/strict";
import { makeApp, call, startSession } from "./helpers.mjs";

test("filters: by workflow, staff status, stage and paging; list includes deleted workflows by stored title", async () => {
  const app = await makeApp();
  const a = await startSession(app), b = await startSession(app), c = await startSession(app);
  // One conversation from a workflow that no longer exists.
  app.store.db.prepare("UPDATE sessions SET flow_id='old-form', flow_title='Old form' WHERE id=?").run(c.id);
  await call(app, "POST", `/api/staff/sessions/${b.id}/status`, { staffStatus: "reviewed" });
  let r = await call(app, "GET", "/api/staff/sessions");
  assert.equal(r.json.total, 3);
  const old = r.json.flows.find((f) => f.id === "old-form");
  assert.deepEqual(old, { id: "old-form", title: "Old form", live: false, tool: null });
  assert.ok(r.json.flows.some((f) => f.id === "referral" && f.live));
  r = await call(app, "GET", "/api/staff/sessions?flow=referral");
  assert.deepEqual(r.json.sessions.map((s) => s.id).sort(), [a.id, b.id].sort());
  r = await call(app, "GET", "/api/staff/sessions?flow=old-form");
  assert.equal(r.json.sessions[0].flowLive, false);
  r = await call(app, "GET", "/api/staff/sessions?status=reviewed");
  assert.deepEqual(r.json.sessions.map((s) => s.id), [b.id]);
  const phase = r.json.sessions[0].phase;
  r = await call(app, "GET", "/api/staff/sessions?stage=" + phase);
  assert.ok(r.json.total >= 1 && r.json.sessions.every((s) => s.phase === phase));
  r = await call(app, "GET", "/api/staff/sessions?stage=ended");
  assert.equal(r.json.total, 0);
  r = await call(app, "GET", "/api/staff/sessions?limit=2");
  assert.equal(r.json.sessions.length, 2);
  r = await call(app, "GET", "/api/staff/sessions?limit=2&offset=2");
  assert.equal(r.json.sessions.length, 1);
  r = await call(app, "GET", `/api/staff/sessions/${c.id}`);
  assert.equal(r.json.flow.title, "Old form");
  assert.equal(r.json.flow.live, false);
});

test("delete: one or many, only with DELETE, and everything about them goes", async () => {
  const app = await makeApp();
  const a = await startSession(app), b = await startSession(app), keep = await startSession(app);
  let r = await call(app, "POST", "/api/admin/conversations/delete", { ids: [a.id], confirm: "Delete" });
  assert.equal(r.status, 400);
  r = await call(app, "POST", "/api/admin/conversations/delete", { ids: [], confirm: "DELETE" });
  assert.equal(r.status, 400);
  r = await call(app, "POST", "/api/admin/conversations/delete", { ids: ["not-a-uuid"], confirm: "DELETE" });
  assert.equal(r.status, 400);
  r = await call(app, "POST", "/api/admin/conversations/delete", { ids: [a.id], confirm: "DELETE" });
  assert.equal(r.json.deleted, 1);
  r = await call(app, "POST", "/api/admin/conversations/delete", { ids: [b.id, keep.id + ""].slice(0, 1), confirm: "DELETE" });
  assert.equal(r.json.deleted, 1);
  const n = (tbl, id) => app.store.db.prepare(`SELECT COUNT(*) n FROM ${tbl} WHERE session_id=?`).get(id).n;
  assert.equal(n("answer_events", a.id) + n("audit_events", a.id), 0);
  r = await call(app, "GET", "/api/staff/sessions");
  assert.deepEqual(r.json.sessions.map((s) => s.id), [keep.id]);
  // The participant's link stops working.
  r = await call(app, "GET", `/api/session/${a.id}/state`, undefined, { authorization: "Bearer " + a.token });
  assert.equal(r.status, 404);
  r = await call(app, "GET", "/api/changelog");
  assert.ok(r.json.entries.some((e) => e.title === "Conversations deleted" && /1 conversation/.test(e.summary)));
});

test("delete needs admin sign-in", async () => {
  const app = await makeApp({ V360_ADMIN_SIGNIN: "on" });
  const r = await call(app, "POST", "/api/admin/conversations/delete", { ids: [], confirm: "DELETE" });
  assert.equal(r.status, 401);
});

test("tool toggle: list, counts and dashboard split Resource Assistant from Vision Assessment", async () => {
  const app = await makeApp();
  const a = await startSession(app), b = await startSession(app), v = await startSession(app);
  app.store.db.prepare("UPDATE sessions SET flow_id='vision-assessment', flow_title='Vision Assessment' WHERE id=?").run(v.id);
  // A full-screen test is its own record, counted beside the conversations.
  assert.equal((await call(app, "PUT", "/api/admin/settings", { features: { screenCheck: true } })).status, 200);
  assert.equal((await call(app, "POST", "/api/check/start", { device: { type: "computer" } })).status, 200);

  let r = await call(app, "GET", "/api/staff/sessions");
  assert.deepEqual(r.json.toolCounts, { all: 3, assistant: 2, assessment: 1 });
  assert.equal(r.json.sessions.find((s) => s.id === v.id).tool, "assessment");
  assert.equal(r.json.flows.find((f) => f.id === "referral").tool, "assistant");
  r = await call(app, "GET", "/api/staff/sessions?tool=assistant");
  assert.deepEqual(r.json.sessions.map((s) => s.id).sort(), [a.id, b.id].sort());
  assert.equal(r.json.total, 2);
  r = await call(app, "GET", "/api/staff/sessions?tool=assessment");
  assert.deepEqual(r.json.sessions.map((s) => s.id), [v.id]);
  r = await call(app, "GET", "/api/staff/sessions?tool=nonsense");
  assert.equal(r.json.total, 3);
  // Counts follow the other filters.
  r = await call(app, "GET", "/api/staff/sessions?tool=assessment&flow=referral");
  assert.equal(r.json.total, 0);
  assert.deepEqual(r.json.toolCounts, { all: 2, assistant: 2, assessment: 0 });

  r = await call(app, "GET", "/api/admin/overview");
  assert.equal(r.json.usage.conversations, 3);
  assert.equal(r.json.byTool.assistant.conversations, 2);
  assert.equal(r.json.byTool.assessment.conversations, 1);
  assert.equal(r.json.byTool.assessment.fullScreenTests.started, 1);
  assert.equal(Object.values(r.json.byTool.assistant.byDay).reduce((x, y) => x + y, 0), 2);
});

test("staff alert email link opens that conversation in Responses (?id= is read, not ignored)", async () => {
  const { buildStaffAlert } = await import("../server/lib/email-settings.mjs");
  const { readFileSync } = await import("node:fs");
  const id = "123e4567-e89b-42d3-a456-426614174000";
  const mail = buildStaffAlert({ V360_PUBLIC_URL: "https://example.test" }, { sessionId: id, reason: "Requested by the person", contact: { method: "email", value: "a@b.test", callerName: "Pat" } });
  const link = /https:\/\/example\.test(\/admin\/conversations\/\S*)/.exec(mail.text)[1];
  const u = new URL(link, "https://example.test");
  const page = readFileSync(new URL("../admin/conversations/conversations.js", import.meta.url), "utf8");
  // The page opens a conversation from the hash or from ?id=.
  const fromHash = /^#([0-9a-f-]{36})$/.exec(u.hash);
  const fromQuery = /^([0-9a-f-]{36})$/.exec(u.searchParams.get("id") || "");
  assert.equal((fromHash || fromQuery)[1], id);
  if (fromQuery) assert.match(page, /URLSearchParams\(location\.search\)\.get\("id"\)/);
});
