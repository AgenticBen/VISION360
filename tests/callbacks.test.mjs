// Call backs page and the dashboard's "Needs you" list (Dec 21 page review).
import test from "node:test";
import assert from "node:assert/strict";
import { makeApp, call, startSession } from "./helpers.mjs";
import { reviewKind, emailFailReason } from "../server/lib/followups.mjs";

const H = { origin: "http://localhost:8360" };

test("follow-ups are sorted into call backs, notes, email failures and tasks", () => {
  assert.equal(reviewKind({ reason: "Requested by the person during the conversation", callback_ok: 1 }), "callback");
  assert.equal(reviewKind({ reason: "Requested by the person during the conversation", callback_ok: 0 }), "note");
  assert.equal(reviewKind({ reason: "Form submitted: V360 TECH — do not contact", callback_ok: 0 }), "note");
  assert.equal(reviewKind({ reason: "Form submitted: V360 TECH", callback_ok: 1 }), "callback");
  assert.equal(reviewKind({ reason: "Automatic: email plan failed to send — 422", callback_ok: 0 }), "email");
  assert.equal(reviewKind({ reason: "Automatic: the emailed plan bounced — please follow up another way", callback_ok: 0 }), "email");
  assert.equal(reviewKind({ reason: "Automatic: couldn't fill X's online form (timeout).", callback_ok: 1 }), "task");
});

test("a misheard address is explained in plain words", () => {
  assert.match(emailFailReason({ status: "failed", to: "sam at gmail dot com", error: "Resend 422: Invalid `to` field" }), /misheard/);
  assert.match(emailFailReason({ status: "bounced", to: "sam@gmial.com", error: "bounced" }), /doesn't exist|refused/);
  assert.match(emailFailReason({ status: "failed", to: "a@b.org", error: "You can only send testing emails to your own email address" }), /test addresses/);
});

test("call backs list, mark done, and the dashboard counts only people", async () => {
  const app = await makeApp();
  const s = await startSession(app, "text");
  app.store.createStaffReview(s.id, "Requested by the person during the conversation", { method: "phone", value: "704-555-0100", callerName: "Sam" }, true);
  app.store.createStaffReview(s.id, "Automatic: email plan failed to send — 422", null, false);
  app.store.createStaffReview(s.id, "Automatic: needs help this directory does not cover — x", null, false);
  let r = await call(app, "GET", "/api/admin/followups");
  assert.equal(r.status, 200);
  assert.equal(r.json.counts.callbacksWaiting, 1);
  assert.equal(r.json.counts.tasksOpen, 1);
  assert.ok(!r.json.items.some((x) => x.kind === "email"), "email failures are handled on the Email log, not counted twice");
  const cb = r.json.items.find((x) => x.kind === "callback");
  assert.equal(cb.name, "Sam");
  assert.equal(cb.contact, "704-555-0100");

  let o = await call(app, "GET", "/api/admin/overview");
  assert.equal(o.json.usage.staffRequests, 1, "only the person who asked to be contacted");
  assert.equal(o.json.needs.callbacks, 1);

  const bad = await call(app, "POST", "/api/admin/followups/" + cb.id, { status: "nope" }, H);
  assert.equal(bad.status, 400);
  const tried = await call(app, "POST", "/api/admin/followups/" + cb.id, { status: "tried", by: "Dana", note: "left voicemail" }, H);
  assert.equal(tried.json.item.status, "tried");
  assert.equal(tried.json.item.attempts, 1);
  assert.equal(tried.json.item.by, "Dana");
  o = await call(app, "GET", "/api/admin/overview");
  assert.equal(o.json.needs.callbacks, 1, "couldn't reach still waits");
  await call(app, "POST", "/api/admin/followups/" + cb.id, { status: "closed", by: "Dana" }, H);
  o = await call(app, "GET", "/api/admin/overview");
  assert.equal(o.json.needs.callbacks, 0, "done clears it");
});

test("a failed email leaves Needs you when fixed or handled, not when viewed", async () => {
  const app = await makeApp();
  const s = await startSession(app, "text");
  const t = new Date().toISOString();
  const ins = (id) => app.store.db.prepare(`INSERT INTO actions (id, session_id, type, status, attempts, idempotency_key, payload_json, error, revision, created_at, updated_at, next_attempt_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, s.id, "email_plan", "failed", 3, "k-" + id, JSON.stringify({ to: "sam at gmail dot com", subject: "Plan" }), "Resend 422: Invalid `to` field", 0, t, t, t);
  ins("22222222-2222-4222-8222-222222222222");
  ins("33333333-3333-4333-8333-333333333333");
  let o = await call(app, "GET", "/api/admin/overview");
  assert.equal(o.json.needs.failedEmails, 2);
  const e = await call(app, "GET", "/api/admin/emails");
  assert.match(e.json.emails[0].reason, /misheard/);
  o = await call(app, "GET", "/api/admin/overview");
  assert.equal(o.json.needs.failedEmails, 2, "viewing doesn't clear it");

  const badTo = await call(app, "POST", "/api/staff/actions/22222222-2222-4222-8222-222222222222/retry", { to: "not an address" }, H);
  assert.equal(badTo.status, 400);
  const fixed = await call(app, "POST", "/api/staff/actions/22222222-2222-4222-8222-222222222222/retry", { to: "sam@example.org" }, H);
  assert.equal(fixed.status, 200);
  assert.equal(JSON.parse(app.store.getAction("22222222-2222-4222-8222-222222222222").payload_json).to, "sam@example.org");
  await call(app, "POST", "/api/staff/actions/33333333-3333-4333-8333-333333333333/handled", { by: "Dana" }, H);
  o = await call(app, "GET", "/api/admin/overview");
  assert.equal(o.json.needs.failedEmails, 0);
});

test("staff can remove someone from call backs, put them back, or delete their data", async () => {
  const app = await makeApp();
  const s = await startSession(app, "text");
  const s2 = await startSession(app, "text");
  app.store.createStaffReview(s.id, "Requested by the person during the conversation", { method: "phone", value: "704-555-0100", callerName: "Test entry" }, true);
  app.store.createStaffReview(s2.id, "Requested by the person during the conversation", { method: "phone", value: "704-555-0101", callerName: "Pat" }, true);
  let r = await call(app, "GET", "/api/admin/followups");
  const test1 = r.json.items.find((x) => x.name === "Test entry");
  const pat = r.json.items.find((x) => x.name === "Pat");
  assert.equal(r.json.counts.callbacksWaiting, 2);

  const rm = await call(app, "POST", "/api/admin/followups/" + test1.id, { status: "removed", by: "Ben" }, H);
  assert.equal(rm.status, 200);
  assert.equal(rm.json.item.status, "removed");
  assert.equal(rm.json.item.by, "Ben");
  r = await call(app, "GET", "/api/admin/followups");
  assert.equal(r.json.counts.callbacksWaiting, 1, "removed people leave the waiting count");
  let o = await call(app, "GET", "/api/admin/overview");
  assert.equal(o.json.usage.staffRequests, 1, "and the dashboard count");
  assert.equal(o.json.needs.callbacks, 1);
  assert.ok(app.store.getSession(s.id), "removing keeps the conversation");
  const audit = app.store.db.prepare(`SELECT * FROM audit_events WHERE event='followup_removed'`).all();
  assert.equal(audit.length, 1, "who removed it is logged");

  await call(app, "POST", "/api/admin/followups/" + test1.id, { status: "pending", by: "Ben" }, H);
  r = await call(app, "GET", "/api/admin/followups");
  assert.equal(r.json.counts.callbacksWaiting, 2, "put back on the list");

  const noConfirm = await call(app, "POST", "/api/admin/conversations/delete", { ids: [s2.id] }, H);
  assert.equal(noConfirm.status, 400);
  const del = await call(app, "POST", "/api/admin/conversations/delete", { ids: [s2.id], confirm: "DELETE", by: "Ben" }, H);
  assert.equal(del.status, 200);
  r = await call(app, "GET", "/api/admin/followups");
  assert.ok(!r.json.items.some((x) => x.id === pat.id), "deleted data is gone from the list");
  assert.equal(r.json.counts.callbacksWaiting, 1);
});
