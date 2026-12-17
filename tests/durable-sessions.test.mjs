// Conversations kept in a shared database: two server copies, each with its
// own SQLite cache, serve the same conversation (Supabase in production).
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server/lib/api.mjs";
import { openStore } from "../server/lib/store.mjs";
import { createSupabaseSessions, createDurableSessions } from "../server/lib/supabase-sessions.mjs";
import { call } from "./helpers.mjs";

function fakeRemote() {
  const rows = new Map();
  return {
    rows,
    kind: "fake",
    async get(id) { const r = rows.get(id); return r ? JSON.parse(JSON.stringify(r)) : null; },
    async versions({ since, due } = {}) {
      return [...rows.values()].filter((r) => due ? r.next_action_at && r.next_action_at <= new Date().toISOString() : r.bundle.session.created_at >= since).map((r) => ({ id: r.bundle.session.id, version: r.version }));
    },
    async put(bundle, expected) {
      const id = bundle.session.id;
      const cur = rows.get(id);
      if (expected === null && cur) return false;
      if (expected !== null && expected !== undefined && (!cur || cur.version !== expected)) return false;
      const due = (bundle.rows.actions || []).filter((a) => a.status === "queued" || a.status === "retrying").map((a) => a.next_attempt_at).sort()[0] || null;
      rows.set(id, JSON.parse(JSON.stringify({ version: bundle.session.version, next_action_at: due, bundle })));
      return true;
    },
    async purge() { return 0; },
    async remove(ids) { let n = 0; for (const id of ids) if (rows.delete(id)) n++; return n; },
  };
}

let n = 0;
async function copy(remote) {
  const tmp = process.env.TMPDIR || "/tmp";
  return createApp({ store: openStore(":memory:"), sessionRemote: remote, env: { V360_ADMIN_SIGNIN: "off", V360_OUTBOX_DIR: tmp + "/v360-outbox", V360_ADMIN_STORE_DIR: `${tmp}/v360-durable-${process.pid}-${++n}` } });
}
const turn = (app, s, text) => call(app, "POST", `/api/session/${s.id}/turn`, { text, clientTurnId: "c" + Math.random() }, { authorization: "Bearer " + s.token });

test("a conversation started on one server copy continues on another", async () => {
  const remote = fakeRemote();
  const a = await copy(remote), b = await copy(remote);
  const r = await call(a, "POST", "/api/session", { noticeAccepted: true, mode: "text" });
  assert.equal(r.status, 201);
  const s = { id: r.json.sessionId, token: r.json.token };
  assert.ok(remote.rows.has(s.id), "saved to the database on start");
  const t1 = await turn(b, s, "Sam");
  assert.equal(t1.status, 200, JSON.stringify(t1.json));
  const t2 = await turn(a, s, "I can't read the newspaper any more");
  assert.equal(t2.status, 200, JSON.stringify(t2.json));
  const st = await call(b, "GET", `/api/session/${s.id}/state`, undefined, { authorization: "Bearer " + s.token });
  assert.equal(st.status, 200);
  assert.equal(remote.rows.get(s.id).version, a.store.getSession(s.id).version);
  // The other copy's admin list sees it too.
  const list = await call(b, "GET", "/api/staff/sessions");
  assert.ok(list.json.sessions.some((x) => x.id === s.id));
  const health = await call(b, "GET", "/api/health");
  assert.equal(health.json.stores.sessions, "supabase");
});

test("a turn saved elsewhere since this copy loaded is refused with 409", async () => {
  const remote = fakeRemote();
  const a = await copy(remote);
  const r = await call(a, "POST", "/api/session", { noticeAccepted: true, mode: "text" });
  const id = r.json.sessionId;
  // Simulate another copy saving a newer version behind this one's back.
  const row = remote.rows.get(id);
  const realGet = remote.get;
  remote.get = async () => null; // this copy can't see the newer version when loading
  row.version += 5;
  const t = await turn(a, { id, token: r.json.token }, "Sam");
  remote.get = realGet;
  assert.equal(t.status, 409);
});

test("Supabase adapter: guarded update and new-row insert", async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers });
    if (init.method === "PATCH") return new Response(url.includes("version=eq.3") ? "[]" : "[{}]", { status: 200 });
    if (init.method === "POST") return new Response("", { status: 201 });
    return new Response("[]", { status: 200 });
  };
  const remote = createSupabaseSessions({ V360_SUPABASE_URL: "https://x.supabase.co", V360_SUPABASE_SERVICE_KEY: "sb_secret_abc" }, fetch);
  const bundle = { session: { id: "11111111-1111-1111-1111-111111111111", version: 4, created_at: "t", updated_at: "t", expires_at: "t", status: "active", staff_status: "pending" }, rows: { actions: [], staff_reviews: [] } };
  assert.equal(await remote.put(bundle, 3), false);
  assert.equal(await remote.put(bundle, 2), true);
  assert.equal(await remote.put(bundle, null), true);
  assert.match(calls[0].url, /session_bundles\?id=eq\.1111.*&version=eq\.3/);
  assert.equal(calls[0].headers.apikey, "sb_secret_abc");
  assert.equal(calls[0].headers.Authorization, undefined);
});

test("deleting conversations removes them from the database, so another copy can't bring them back", async () => {
  const remote = fakeRemote();
  const a = await copy(remote), b = await copy(remote);
  const ids = [];
  for (let i = 0; i < 3; i++) { const r = await call(a, "POST", "/api/session", { noticeAccepted: true, mode: "text" }); ids.push(r.json.sessionId); }
  let list = await call(b, "GET", "/api/staff/sessions");
  assert.equal(list.json.total, 3);
  let r = await call(a, "POST", "/api/admin/conversations/delete", { ids: ids.slice(0, 2), confirm: "delete" });
  assert.equal(r.status, 400, "lower-case delete isn't enough");
  r = await call(a, "POST", "/api/admin/conversations/delete", { ids: ids.slice(0, 2) });
  assert.equal(r.status, 400, "the confirm word is required");
  r = await call(a, "POST", "/api/admin/conversations/delete", { ids: ids.slice(0, 2), confirm: "DELETE" }, { origin: "https://evil.example" });
  assert.equal(r.status, 403);
  r = await call(a, "POST", "/api/admin/conversations/delete", { ids: ids.slice(0, 2), confirm: "DELETE" });
  assert.equal(r.status, 200);
  assert.equal(r.json.deleted, 2);
  assert.equal(remote.rows.size, 1);
  assert.equal(a.store.getSession(ids[0]), null);
  // Copy b still had them cached; the database no longer lists them, and a
  // fresh copy never sees them.
  const c = await copy(remote);
  list = await call(c, "GET", "/api/staff/sessions");
  assert.deepEqual(list.json.sessions.map((s) => s.id), [ids[2]]);
});

// Dec 17 walkthrough: the assistant asked "Where do they live?" again after it
// had been answered. The browser asks for each reply to be voiced, and that
// request can land on another server copy. That copy marked the conversation
// for copying and later wrote its older copy over the newer turn.
test("voicing a reply on another copy never undoes a later turn", async () => {
  const remote = fakeRemote();
  const tts = async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer });
  const tmp = process.env.TMPDIR || "/tmp";
  const voiced = async () => {
    const app = await createApp({ store: openStore(":memory:"), sessionRemote: remote, ttsFetch: tts, env: { ELEVENLABS_API_KEY: "k", V360_ADMIN_SIGNIN: "off", V360_OUTBOX_DIR: tmp + "/v360-outbox", V360_ADMIN_STORE_DIR: `${tmp}/v360-durable-${process.pid}-${++n}` } });
    await call(app, "PUT", "/api/admin/settings", { voice: { elevenlabs: true } });
    return app;
  };
  const a = await voiced(), b = await voiced();
  const r = await call(a, "POST", "/api/session", { noticeAccepted: true, mode: "text" });
  const s = { id: r.json.sessionId, token: r.json.token };
  let t = await turn(a, s, "Sam");
  const v = await call(b, "POST", `/api/session/${s.id}/tts`, { turnId: t.json.turn.turnId }, { authorization: "Bearer " + s.token });
  assert.equal(v.status, 200);
  t = await turn(a, s, "just ask me questions");
  assert.match(t.json.turn.text, /for you, or/);
  await call(b, "GET", "/api/health"); // any later reply from copy b
  t = await turn(a, s, "myself");
  assert.match(t.json.turn.text, /so this is for you/, "the previous turn is still there");
});

test("a flush never writes an older copy over a newer one in the database", async () => {
  const remote = fakeRemote();
  const a = await copy(remote);
  const r = await call(a, "POST", "/api/session", { noticeAccepted: true, mode: "text" });
  const s = { id: r.json.sessionId, token: r.json.token };
  await turn(a, s, "Sam");
  // Another server copy holds this version...
  const other = createDurableSessions({ store: openStore(":memory:"), sqliteRepo: null, remote, log: { error() {}, warn() {} } });
  await other.pull(s.id);
  // ...the conversation moves on elsewhere...
  await turn(a, s, "just ask me questions");
  const newer = remote.rows.get(s.id).version;
  // ...and the other copy's end-of-request flush must not win.
  await other.flush([s.id]);
  assert.equal(remote.rows.get(s.id).version, newer);
});

// Dec 17 walkthrough: the plan email arrived, but the screen said "queued"
// for ever. After sending, the turn reloaded the conversation and the older
// database copy replaced the copy that knew the email had gone.
test("a sent email shows as sent, not queued, on the hosted setup", async () => {
  const remote = fakeRemote();
  const tmp = process.env.TMPDIR || "/tmp";
  const app = await createApp({ store: openStore(":memory:"), sessionRemote: remote, env: { V360_SERVERLESS: "1", V360_ADMIN_SIGNIN: "off", V360_OUTBOX_DIR: tmp + "/v360-outbox", V360_ADMIN_STORE_DIR: `${tmp}/v360-durable-${process.pid}-${++n}` } });
  const r0 = await call(app, "POST", "/api/session", { noticeAccepted: true, mode: "text" });
  const s = { id: r0.json.sessionId, token: r0.json.token };
  const say = async (text, extra = {}) => (await call(app, "POST", `/api/session/${s.id}/turn`, { text, clientTurnId: "c" + Math.random(), ...extra }, { authorization: "Bearer " + s.token })).json;
  await say("Sam");
  let r = await say("I have low vision and want help magnifying things on my phone");
  const A = { actor: "myself", county: "Mecklenburg", goals: "technology", age_band: "I'm 67", hearing_loss: "no", eye_doctor: "yes", eye_exam_recency: "within the last year", insurance: "Medicare", veteran: "no" };
  for (let i = 0; i < 40 && r.state.phase === "intake"; i++) r = await say(r.turn.expect === "block_offer" ? "skip this section" : A[r.state.currentQuestion.id]);
  r = await say("yes", { revision: r.state.revision });
  assert.equal(r.state.phase, "results");
  await say("email me the plan");
  await say("sam at example dot com");
  await say("yes");
  r = await say("yes send it");
  assert.deepEqual(r.state.actions.map((a) => a.status), ["mock_written"], "the reply shows the real status");
  const st = await call(app, "GET", `/api/session/${s.id}/state`, undefined, { authorization: "Bearer " + s.token });
  assert.deepEqual(st.json.state.actions.map((a) => a.status), ["mock_written"]);
  assert.deepEqual(remote.rows.get(s.id).bundle.rows.actions.map((a) => a.status), ["mock_written"], "the database copy knows it was sent");
});
