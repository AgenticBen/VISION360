// Acceptance tests for the Vision 360 CONNECT web voice + chat demo.
// Drives the real API in-process with an in-memory database.
// Run: npm run test:demo
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { makeApp, call, startSession, talker } from "./helpers.mjs";
import { hashPassword } from "../server/lib/auth.mjs";

// The data and rules this demo runs on are recorded in data/corpus.lock.json.
// Changing them is fine when deliberate: `npm run lock`, review, commit.
const LOCK = JSON.parse(readFileSync(new URL("../data/corpus.lock.json", import.meta.url)));

// Fictional personas (from the PRD scenarios): an opening sentence, then what
// the person says to each question if it is asked. The driver answers whatever
// question the server actually asks, so the test follows the real flow.
const PERSONAS = {
  A_low_vision_phone: {
    opening: "I have low vision and want help magnifying things on my phone",
    answers: { actor: "myself", county: "Mecklenburg", goals: "technology", age_band: "I'm 67", hearing_loss: "no", eye_doctor: "yes", eye_exam_recency: "within the last year", insurance: "Medicare", veteran: "no" },
    section: "skip this section",
  },
  B_blind_mobility_books: {
    opening: "I'm blind. I want to learn to get around with a cane, manage at home, and get talking books",
    answers: { actor: "just me", county: "Charlotte", goals: "travel", age_band: "45", hearing_loss: "no", eye_doctor: "yes", eye_exam_recency: "within the last year", insurance: "Medicaid", veteran: "no" },
    section: "skip this section",
  },
  C_diabetic_worker: {
    opening: "I work full time, I'm diabetic and losing my sight, I can't drive to work any more and I want to keep my job",
    answers: { actor: "myself", county: "Charlotte", goals: "work and technology", age_band: "38", hearing_loss: "no", eye_doctor: "yes", eye_exam_recency: "more than a year ago", insurance: "private insurance", veteran: "no",
      housing_stable: "yes", food_worry: "never", utilities: "never", transport_barrier: "often", legal_matter: "none", loneliness: "never", broadband: "yes", devices: "a smartphone" },
    section: "answer them",
  },
};

async function runPersona(app, persona, mode = "text") {
  const s = await startSession(app, mode);
  const say = talker(app, s);
  let r = await say(persona.opening, { mode });
  for (let i = 0; i < 40 && r.state.phase === "intake"; i++) {
    if (r.turn.expect === "block_offer") { r = await say(persona.section, { mode }); continue; }
    const qid = r.state.currentQuestion && r.state.currentQuestion.id;
    const line = persona.answers[qid];
    if (!line) throw new Error("persona has no answer for " + qid + ": " + r.turn.text);
    r = await say(line, { mode });
  }
  return { s, say, r };
}

async function toResults(app, persona, mode = "text") {
  const { s, say, r } = await runPersona(app, persona, mode);
  assert.equal(r.state.phase, "recap", "persona should reach the recap: " + r.turn.text);
  assert.equal(r.state.results, null, "no results before confirmation");
  const done = await say("yes", { mode, revision: r.state.revision });
  assert.equal(done.state.phase, "results", done.turn.text);
  return { s, say, r: done };
}

test("data and rules match the reviewed corpus lock", () => {
  for (const [file, hash] of Object.entries(LOCK.files)) {
    const got = createHash("sha256").update(readFileSync(new URL("../" + file, import.meta.url))).digest("hex");
    assert.equal(got, hash, `${file} changed since the last lock. If intended, run \`npm run lock\` and review the golden routing output.`);
  }
});

test("three fictional personas complete typed and voice intake with identical confirmed answers and results", async () => {
  const app = await makeApp();
  for (const [name, persona] of Object.entries(PERSONAS)) {
    const t = await toResults(app, persona, "text");
    const v = await toResults(app, persona, "voice");
    const simplify = (st) => st.answers.map((a) => [a.questionId, a.kind, JSON.stringify(a.value), a.status]);
    assert.deepEqual(simplify(t.r.state), simplify(v.r.state), name + ": answers differ between modes");
    assert.ok(t.r.state.answers.every((a) => a.status === "confirmed"), name + ": all answers confirmed");
    assert.deepEqual(t.r.state.results.matches.map((m) => m.id), v.r.state.results.matches.map((m) => m.id), name + ": results differ between modes");
    assert.ok(t.r.state.results.matches.length >= 1 && t.r.state.results.matches.length <= 8, name + ": 1-8 matches");
  }
});

test("persona expectations from the PRD (reported, using the unchanged rules)", async () => {
  const app = await makeApp();
  const a = await toResults(app, PERSONAS.A_low_vision_phone);
  const ids = a.r.state.results.matches.map((m) => m.id);
  assert.ok(ids.includes("lions-services-lionsdenn"), "A: LionsDENN appears");
  const b = await toResults(app, PERSONAS.B_blind_mobility_books);
  const bids = b.r.state.results.matches.map((m) => m.id);
  assert.ok(bids.includes("nc-dsb-independent-living"), "B: DSB independent living appears");
  assert.ok(bids.some((id) => id.startsWith("metrolina-association-for-the-blind")), "B: MAB appears");
  const c = await toResults(app, PERSONAS.C_diabetic_worker);
  const cids = c.r.state.results.matches.map((m) => m.id);
  assert.ok(cids.includes("nc-dsb-vocational-rehabilitation"), "C: DSB VR appears");
  assert.ok(cids.some((id) => ["cats-special-transportation-service", "mecklenburg-transportation-system"].includes(id)), "C: a transport service appears");
});

test("every displayed fact is grounded in a directory record", async () => {
  const app = await makeApp();
  const orgs = JSON.parse(readFileSync(new URL("../site/data/organizations.json", import.meta.url)));
  const byId = new Map(orgs.map((o) => [o.id, o]));
  for (const persona of Object.values(PERSONAS)) {
    const { r } = await toResults(app, persona);
    for (const m of r.state.results.matches) {
      const o = byId.get(m.id);
      assert.ok(o, "unknown record " + m.id);
      assert.equal(m.name, o.name);
      assert.equal(m.oneLine, o.one_line);
      assert.equal(m.cost, o.cost || null);
      assert.equal(m.contacts.general_phone, o.contacts.general_phone || null);
      assert.equal(m.contacts.website, o.contacts.website || null);
      assert.equal(m.accessPath.length, (o.access_path || []).length, "full access path preserved");
      assert.equal(m.url, "https://vision360.agenticarc.ai/directory/#org-" + m.id);
    }
  }
});

test("no personalised matching before an explicit recap confirmation", async () => {
  const app = await makeApp();
  const { s, say, r } = await runPersona(app, PERSONAS.A_low_vision_phone);
  assert.equal(r.state.phase, "recap");
  let x = await say("email me the plan");
  assert.equal(x.state.results, null);
  assert.match(x.turn.text, /once you've confirmed/);
  x = await say("hmm");
  assert.equal(x.state.phase, "recap");
  x = await say("yes but change the county to Gaston");
  assert.notEqual(x.state.phase, "results", "a yes with a correction is not a confirmation");
  const county = x.state.answers.find((a) => a.questionId === "county");
  assert.equal(county.value, "neighbouring");
  assert.equal(county.status, "proposed");
  void s;
});

// Someone with no eye doctor, used to check that a correction at the summary
// is never mistaken for "yes, that's right".
const NO_EYE_DOCTOR = {
  opening: "just ask me questions",
  section: "skip this section",
  answers: { actor: "myself", county: "Charlotte", goals: "reading", age_band: "60", hearing_loss: "no", eye_doctor: "no", eye_exam_recency: "within the last year", insurance: "Medicare", veteran: "no" },
};
const eyeDoctor = (r) => r.state.answers.find((a) => a.questionId === "eye_doctor").value;

test("a correction that sounds like yes is applied, not taken as confirmation", async () => {
  const app = await makeApp();
  const { say, r } = await runPersona(app, NO_EYE_DOCTOR);
  assert.equal(r.state.phase, "recap");
  assert.equal(eyeDoctor(r), "none");
  // "I do ..." contains a yes-word, but it names an answer: it is a correction.
  // The wording isn't a clear yes/no, so the eye-doctor question is asked again.
  const c = await say("I do have an eye doctor", { revision: r.state.revision });
  assert.equal(c.state.results, null, "no suggestions from a correction");
  assert.match(c.turn.text, /eye doctor/i, "it asks about the eye doctor again");
  const fixed = await say("yes", { revision: c.state.revision });
  assert.equal(eyeDoctor(fixed), "has", "the answer was changed");
  assert.equal(fixed.state.phase, "recap", "the new summary is read back");
  assert.equal(fixed.state.results, null, "still nothing suggested until the summary is confirmed");
  const done = await say("yes", { revision: fixed.state.revision });
  assert.equal(done.state.phase, "results");
});

test("after 'what should I change?', the same correction is applied too", async () => {
  const app = await makeApp();
  const { say, r } = await runPersona(app, NO_EYE_DOCTOR);
  const ask = await say("no", { revision: r.state.revision });
  assert.match(ask.turn.text, /What should I change/);
  const c = await say("I do have an eye doctor", { revision: ask.state.revision });
  assert.equal(c.state.results, null, "no suggestions from a correction");
  assert.match(c.turn.text, /eye doctor/i, "it asks about the eye doctor again");
  const fixed = await say("yes", { revision: c.state.revision });
  assert.equal(eyeDoctor(fixed), "has", "the answer was changed");
  assert.equal(fixed.state.results, null);
});

test("a correction with a clear answer is applied straight away", async () => {
  const app = await makeApp();
  const { say, r } = await runPersona(app, NO_EYE_DOCTOR);
  const c = await say("yes I have an eye doctor", { revision: r.state.revision });
  assert.equal(c.state.results, null, "not taken as confirmation");
  assert.equal(eyeDoctor(c), "has");
  assert.equal(c.state.phase, "recap");
});

test("after 'what should I change?', a bare yes reads the summary back instead of confirming", async () => {
  const app = await makeApp();
  const { say, r } = await runPersona(app, NO_EYE_DOCTOR);
  const ask = await say("no", { revision: r.state.revision });
  const y = await say("yes", { revision: ask.state.revision });
  assert.equal(y.state.results, null, "an unrelated yes does not confirm");
  assert.equal(y.state.phase, "recap");
  assert.match(y.turn.text, /sound right/i, "the summary is offered again");
  const done = await say("yes", { revision: y.state.revision });
  assert.equal(done.state.phase, "results", "a yes to the re-read summary confirms");
});

test("a plain yes at the summary still confirms", async () => {
  const app = await makeApp();
  const { say, r } = await runPersona(app, NO_EYE_DOCTOR);
  for (const words of ["yes that's right"]) {
    const done = await say(words, { revision: r.state.revision });
    assert.equal(done.state.phase, "results", words);
  }
});

test("a stale confirmation is rejected after a correction", async () => {
  const app = await makeApp();
  const { say, r } = await runPersona(app, PERSONAS.A_low_vision_phone);
  const oldRevision = r.state.revision;
  const c = await say("change the county to Gaston");
  assert.ok(c.state.revision > oldRevision);
  const stale = await say("", { action: "confirm_recap", revision: oldRevision });
  assert.equal(stale.state.phase, "recap");
  assert.match(stale.turn.text, /changed since that summary/);
  const ok = await say("", { action: "confirm_recap", revision: stale.state.revision });
  assert.equal(ok.state.phase, "results");
});

test("misheard county is corrected before it affects a referral", async () => {
  const app = await makeApp();
  const s = await startSession(app);
  const say = talker(app, s);
  await say("just ask me questions");
  await say("myself");
  let r = await say("Gaston");
  assert.equal(r.state.answers.find((a) => a.questionId === "county").value, "neighbouring");
  r = await say("actually I live in Charlotte");
  assert.equal(r.state.answers.find((a) => a.questionId === "county").value, "mecklenburg");
  assert.equal(r.state.currentQuestion.id, "goals", "goes back to the current question");
  assert.equal(r.state.results, null);
});

test("correcting veteran status changes recommendations as the rules require", async () => {
  const app = await makeApp();
  const persona = { opening: "just ask me questions", section: "skip this section", answers: { actor: "myself", county: "Charlotte", goals: "technology", age_band: "70", hearing_loss: "no", eye_doctor: "yes", eye_exam_recency: "within the last year", insurance: "Medicare", veteran: "yes", va_enrolled: "yes" } };
  const { say, r } = await runPersona(app, persona);
  assert.equal(r.state.phase, "recap");
  let res = await say("yes", { revision: r.state.revision });
  const vaBefore = res.state.results.matches.filter((m) => m.id.startsWith("va-")).length;
  assert.ok(vaBefore > 0, "veteran sees VA services");
  res = await say("actually I never served in the military");
  assert.equal(res.state.phase, "recap", res.turn.text);
  assert.equal(res.state.results, null, "old results invalidated");
  assert.ok(!res.state.answers.some((a) => a.questionId === "va_enrolled"), "VA follow-up answer removed");
  res = await say("yes", { revision: res.state.revision });
  const vaAfter = res.state.results.matches.filter((m) => m.id.startsWith("va-")).length;
  assert.equal(vaAfter, 0, "VA services drop after correction");
});

test("an eye-exam date on the one-year line asks with a real month, not a guess", async () => {
  const app = await makeApp();
  const s = await startSession(app);
  const say = talker(app, s);
  for (const l of ["just ask me questions", "myself", "Charlotte", "reading", "60", "no", "yes"]) await say(l);
  let r = await say("about a year ago");
  assert.ok(!r.state.answers.some((a) => a.questionId === "eye_exam_recency"), "no date guessed");
  assert.match(r.turn.text, /Just to check/);
  assert.match(r.turn.text, /since (January|February|March|April|May|June|July|August|September|October|November|December) 20\d\d, or before then\?/);
  r = await say("before");
  assert.equal(r.state.answers.find((a) => a.questionId === "eye_exam_recency").value, "more_than_year");
});

test("I don't know, skipped and declined stay distinct from no", async () => {
  const app = await makeApp();
  const s = await startSession(app);
  const say = talker(app, s);
  for (const l of ["just ask me questions", "myself", "Charlotte", "reading", "60"]) await say(l);
  await say("I don't know");             // hearing_loss
  await say("skip");                     // eye_doctor
  await say("", { action: "decline" });  // eye_exam_recency
  const r = await say("I'd rather not say"); // insurance (sensitive)
  const kinds = Object.fromEntries(r.state.answers.map((a) => [a.questionId, a.kind]));
  assert.equal(kinds.hearing_loss, "unknown");
  assert.equal(kinds.eye_doctor, "skipped");
  assert.equal(kinds.eye_exam_recency, "declined");
  assert.equal(kinds.insurance, "declined");
  assert.ok(!r.state.answers.some((a) => a.value === "no"), "nothing became no");
});

test("a partial correction changes only that fact and is read back", async () => {
  const app = await makeApp();
  const { say, r } = await runPersona(app, PERSONAS.B_blind_mobility_books);
  const before = Object.fromEntries(r.state.answers.map((a) => [a.questionId, JSON.stringify(a.value)]));
  const c = await say("change my age to 58");
  const after = Object.fromEntries(c.state.answers.map((a) => [a.questionId, JSON.stringify(a.value)]));
  for (const k of Object.keys(before)) if (k !== "age_band") assert.equal(after[k], before[k], k + " should not change");
  assert.equal(after.age_band, JSON.stringify("55_plus"));
  assert.match(c.turn.text, /changed that — you're 58/);
  assert.equal(c.state.phase, "recap");
});

test("consented email: one action, retry-safe, sent once to the test outbox", async () => {
  const app = await makeApp();
  const { say } = await toResults(app, PERSONAS.A_low_vision_phone);
  await say("email me the plan");
  let r = await say("sam at example dot com");
  assert.match(r.turn.speech, /s a m, at, example dot com/);
  r = await say("yes");
  assert.equal(r.state.phase, "email_consent");
  assert.equal(r.state.actions.length, 0, "nothing queued before consent");
  // The same consent turn sent twice (client retry) must not create two actions.
  const sess = JSON.parse(JSON.stringify(r.state));
  void sess;
  const turnId = "consent-retry-1";
  const a1 = await say("yes", { clientTurnId: turnId });
  const a2 = await say("yes", { clientTurnId: turnId });
  assert.equal(a2.replayed, true);
  assert.equal(a1.state.actions.length, 1);
  const drained = await app.ctx.actions.drain(10);
  const statuses = drained.map((d) => d.status);
  assert.ok(statuses.includes("mock_written") || app.store.actionsForSession(a1.state.sessionId)[0].status === "mock_written");
  const actions = app.store.actionsForSession(a1.state.sessionId);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].status, "mock_written", "local outbox is reported as mock, not as sent");
});

test("a correction after the email was already sent is flagged for staff, not hidden", async () => {
  const app = await makeApp();
  const { say } = await toResults(app, PERSONAS.A_low_vision_phone);
  await say("email me the plan");
  await say("sam@example.com");
  await say("yes");
  const sent = await say("yes");
  await app.ctx.actions.drain(5);
  const c = await say("actually change the county to Gaston");
  assert.equal(app.store.actionsForSession(c.state.sessionId)[0].status, "mock_written", "a sent email is not pretended away");
  assert.match(c.turn.text, /already gone out/);
  assert.ok(app.store.staffReviews(c.state.sessionId).some((r) => /reconcile/.test(r.reason)));
  void sent;
});

test("direct double-enqueue with the same authorisation is deduplicated", async () => {
  const app = await makeApp();
  const { s } = await toResults(app, PERSONAS.A_low_vision_phone);
  const session = app.store.getSession(s.id);
  const rec = app.store.currentRecommendation(s.id);
  const { buildPlan } = await import("../server/lib/plan.mjs");
  const plan = buildPlan(app.corpus, rec.result);
  const { createSqliteSessionRepo } = await import("../server/lib/session-repo.mjs");
  const repo = createSqliteSessionRepo(app.store);
  const loaded = await repo.load(s.id);
  const one = loaded.work.enqueueEmail(session, { recipient: "sam@example.com", plan, recommendationId: rec.id, method: "test" });
  const two = loaded.work.enqueueEmail(session, { recipient: "sam@example.com", plan, recommendationId: rec.id, method: "test" });
  await repo.save(loaded);
  assert.equal(one.action.id, two.action.id);
  assert.equal(two.duplicate, true);
  assert.equal(app.store.actionsForSession(s.id).filter((a) => a.type === "email_plan").length, 1);
});

test("a correction after consent cancels the queued email", async () => {
  const app = await makeApp({ V360_INLINE_WORKER: "off" });
  const { say } = await toResults(app, PERSONAS.A_low_vision_phone);
  await say("email me the plan");
  await say("sam@example.com");
  await say("yes");
  const queued = await say("yes");
  assert.equal(queued.state.actions[0].status, "queued");
  const c = await say("actually change the county to Gaston");
  assert.equal(c.state.actions[0].status, "cancelled");
  await app.ctx.actions.drain(5);
  assert.equal(app.store.actionsForSession(c.state.sessionId)[0].status, "cancelled", "worker never sends a cancelled action");
});

test("an interrupted consent question must be asked again before sending", async () => {
  const app = await makeApp();
  const { s, say } = await toResults(app, PERSONAS.A_low_vision_phone);
  await say("email me the plan");
  await say("sam@example.com");
  const consentTurn = await say("yes");
  const ev = await call(app, "POST", `/api/session/${s.id}/event`, { type: "speech_interrupted", turnId: consentTurn.turn.turnId }, { authorization: "Bearer " + s.token });
  assert.equal(ev.json.consentMustBeRepeated, true);
  const r = await say("yes");
  assert.equal(r.state.actions.length, 0, "no send on a yes to an unheard question");
  assert.match(r.turn.text, /cut off/);
  const r2 = await say("yes");
  assert.equal(r2.state.actions.length, 1);
});

test("real-provider mode only sends to allowlisted test inboxes and reports failures honestly", async () => {
  const app = await makeApp({ V360_EMAIL_TRANSPORT: "resend", V360_EMAIL_ALLOWLIST: "@test.example" });
  const { say } = await toResults(app, PERSONAS.A_low_vision_phone);
  await say("email me the plan");
  await say("someone@gmail.com");
  let r = await say("yes");
  assert.match(r.turn.text, /approved test inboxes/);
  assert.equal(r.state.actions.length, 0);
  await say("email me the plan");
  await say("demo@test.example");
  await say("yes");
  r = await say("yes");
  assert.equal(r.state.actions.length, 1);
  // No RESEND_API_KEY in this test env: the provider call must fail, never "sent".
  await app.ctx.actions.drain(5);
  const a = app.store.actionsForSession(r.state.sessionId)[0];
  assert.equal(a.status, "failed");
  assert.ok(app.store.staffReviews(r.state.sessionId).some((x) => /email plan failed/.test(x.reason)));
});

test("no-email path: plan stays on screen and staff handoff works without an address", async () => {
  const app = await makeApp();
  const { s, say } = await toResults(app, PERSONAS.B_blind_mobility_books);
  let r = await say("I don't have email");
  assert.match(r.turn.text, /don't need email/);
  r = await say("talk to a person");
  r = await say("no contact");
  r = await say("yes");
  assert.equal(r.state.staffRequested, true);
  assert.equal(r.state.phase, "results");
  const reviews = app.store.staffReviews(s.id);
  assert.ok(reviews.some((x) => x.reason.startsWith("Requested") && x.callback_ok === 0));
});

test("session and staff routes reject unauthorised access when admin sign-in is on", async () => {
  const app = await makeApp({ V360_ADMIN_SIGNIN: "on" });
  const s = await startSession(app);
  let r = await call(app, "POST", `/api/session/${s.id}/turn`, { text: "hi" }, { authorization: "Bearer wrong" });
  assert.equal(r.status, 404);
  r = await call(app, "GET", `/api/session/${s.id}/state`);
  assert.equal(r.status, 404);
  r = await call(app, "GET", "/api/staff/sessions");
  assert.equal(r.status, 401);
  r = await call(app, "GET", `/api/staff/sessions/${s.id}`);
  assert.equal(r.status, 401);
  app.store.createStaffUser("tester", hashPassword("correct horse"));
  r = await call(app, "POST", "/api/staff/login", { username: "tester", password: "nope" });
  assert.equal(r.status, 401);
  r = await call(app, "POST", "/api/staff/login", { username: "tester", password: "correct horse" });
  assert.equal(r.status, 200);
  const cookie = String(r.headers["Set-Cookie"]).split(";")[0];
  assert.match(String(r.headers["Set-Cookie"]), /HttpOnly; SameSite=Strict/);
  r = await call(app, "GET", "/api/staff/sessions", undefined, { cookie });
  assert.equal(r.status, 200);
  assert.ok(r.json.sessions.some((x) => x.id === s.id));
  r = await call(app, "GET", `/api/staff/sessions/${s.id}`, undefined, { cookie });
  assert.equal(r.status, 200);
  r = await call(app, "POST", `/api/staff/sessions/${s.id}/status`, { staffStatus: "reviewed" }, { cookie, origin: "https://evil.example" });
  assert.equal(r.status, 403, "cross-origin write rejected");
  r = await call(app, "POST", "/api/session", { noticeAccepted: false });
  assert.equal(r.status, 400, "notice must be accepted");
});

test("staff view distinguishes confirmed answers, unknowns, actions and versioned reasons", async () => {
  const app = await makeApp();
  const persona = { opening: "just ask me questions", section: "skip this section", answers: { actor: "myself", county: "Charlotte", goals: "reading", age_band: "60", hearing_loss: "I don't know", eye_doctor: "yes", eye_exam_recency: "within the last year", insurance: "Medicare", veteran: "no" } };
  const { s, say, r } = await runPersona(app, persona);
  await say("yes", { revision: r.state.revision });
  app.store.createStaffUser("tester", hashPassword("pw-123456"));
  const login = await call(app, "POST", "/api/staff/login", { username: "tester", password: "pw-123456" });
  const cookie = String(login.headers["Set-Cookie"]).split(";")[0];
  const d = await call(app, "GET", `/api/staff/sessions/${s.id}`, undefined, { cookie });
  assert.equal(d.status, 200);
  const hearing = d.json.snapshot.answers.find((a) => a.questionId === "hearing_loss");
  assert.equal(hearing.kind, "unknown");
  assert.ok(d.json.snapshot.answers.every((a) => a.status === "confirmed"));
  assert.ok(d.json.recommendations[0].corpusVersion.startsWith("corpus-"));
  assert.ok(d.json.recommendations[0].matches[0].reasons.length > 0);
  assert.ok(!JSON.stringify(d.json).includes("lastAssistant"), "staff view holds no transcript");
});

test("health and saved recommendations say which code and data produced them", async () => {
  const local = await makeApp();
  const h1 = await call(local, "GET", "/api/health");
  assert.equal(h1.json.commit, "local", "no Vercel commit outside a deployment");

  const app = await makeApp({ VERCEL_GIT_COMMIT_SHA: "abc1234def" });
  const h2 = await call(app, "GET", "/api/health");
  assert.equal(h2.json.commit, "abc1234def");
  assert.ok(h2.json.corpusVersion.startsWith("corpus-"));

  const { s } = await toResults(app, PERSONAS.A_low_vision_phone);
  const rec = app.store.currentRecommendation(s.id);
  assert.equal(rec.result.commit, "abc1234def");
  assert.equal(rec.result.corpusVersion, rec.corpus_version);
  assert.ok(rec.result.policyVersion);
});

test("repeat returns the same assistant turn without changing state", async () => {
  const app = await makeApp();
  const s = await startSession(app);
  const say = talker(app, s);
  const a = await say("just ask me questions");
  const b = await say("can you repeat that");
  assert.equal(b.turn.text, a.turn.text);
  assert.equal(b.state.revision, a.state.revision);
});

test.after(() => {
  try { rmSync((process.env.TMPDIR || "/tmp") + "/v360-outbox", { recursive: true, force: true }); } catch {}
  void readdirSync;
});

test("local open mode (V360_ADMIN_SIGNIN=off): staff queue and overview need no password, writes stay same-origin", async () => {
  const app = await makeApp();
  const persona = { opening: "just ask me questions", section: "skip this section", answers: { actor: "myself", county: "Charlotte", goals: "reading", age_band: "60", hearing_loss: "no", eye_doctor: "yes", eye_exam_recency: "within the last year", insurance: "Medicare", veteran: "no" } };
  const { s } = await runPersona(app, persona);
  let r = await call(app, "GET", "/api/staff/me");
  assert.equal(r.status, 200);
  assert.equal(r.json.signInRequired, false);
  r = await call(app, "GET", "/api/staff/sessions");
  assert.equal(r.status, 200);
  assert.ok(r.json.sessions.some((x) => x.id === s.id));
  r = await call(app, "GET", `/api/staff/sessions/${s.id}`);
  assert.equal(r.status, 200);
  r = await call(app, "POST", `/api/staff/sessions/${s.id}/status`, { staffStatus: "reviewed" }, { origin: "https://evil.example" });
  assert.equal(r.status, 403, "cross-origin write still rejected");
  r = await call(app, "GET", "/api/admin/overview");
  assert.equal(r.status, 200);
  assert.equal(r.json.days, 30);
  assert.ok(r.json.usage.conversations >= 1);
  assert.equal(r.json.usage.byMode.text >= 1, true);
  assert.equal(r.json.costs.ai.estimateUsd, 0, "AI off means no AI cost");
  assert.equal(r.json.settings.storage.kind, "local");
  assert.equal(r.json.settings.editsOn, true);
  const locked = await makeApp({ V360_ADMIN_SIGNIN: "on" });
  r = await call(locked, "GET", "/api/admin/overview");
  assert.equal(r.status, 401);
});

test("plan email blind-copies staff and sets Reply-To; outbox shows both", async () => {
  const dir = (process.env.TMPDIR || "/tmp") + "/v360-outbox-bcc-" + process.pid;
  const app = await makeApp({ V360_OUTBOX_DIR: dir, V360_STAFF_EMAILS: "staff1@lions.test, staff2@lions.test", V360_EMAIL_REPLY_TO: "help@lions.test" });
  const { say } = await toResults(app, PERSONAS.A_low_vision_phone);
  await say("email me the plan");
  await say("sam@example.com");
  await say("yes");
  const r = await say("yes");
  assert.equal(r.state.actions.length, 1);
  await app.ctx.actions.drain(5);
  const a = app.store.actionsForSession(r.state.sessionId).find((x) => x.type === "email_plan");
  assert.equal(a.status, "mock_written");
  const eml = readFileSync(`${dir}/${a.id}.eml`, "utf8");
  assert.match(eml, /^Bcc: staff1@lions\.test, staff2@lions\.test$/m);
  assert.match(eml, /^Reply-To: help@lions\.test$/m);
  assert.match(eml, /^To: sam@example\.com$/m);
  rmSync(dir, { recursive: true, force: true });
});

test("asking for staff contact queues one staff alert email, sent only to staff inboxes", async () => {
  const dir = (process.env.TMPDIR || "/tmp") + "/v360-outbox-alert-" + process.pid;
  const app = await makeApp({ V360_OUTBOX_DIR: dir, V360_STAFF_EMAILS: "staff1@lions.test" });
  const { s, say } = await toResults(app, PERSONAS.B_blind_mobility_books);
  await say("talk to a person");
  await say("704-555-0100");
  let r = await say("yes");
  assert.equal(r.state.staffRequested, true);
  assert.match(r.turn.text, /nobody will actually contact you/, "allowlist mode keeps the honest demo line");
  await app.ctx.actions.drain(5);
  const alerts = app.store.actionsForSession(s.id).filter((x) => x.type === "email_staff");
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].status, "mock_written");
  const eml = readFileSync(`${dir}/${alerts[0].id}.eml`, "utf8");
  assert.match(eml, /^To: staff1@lions\.test$/m);
  assert.match(eml, /Phone: 704-555-0100/);
  assert.match(eml, /\/admin\/conversations\/\?id=/);
  assert.doesNotMatch(eml, /Medicaid|cane|talking books/i, "the alert carries no answers");
  rmSync(dir, { recursive: true, force: true });
});

test("the admin email log lists plans and staff alerts, with kind, sent time and no email bodies", async () => {
  const dir = (process.env.TMPDIR || "/tmp") + "/v360-outbox-log-" + process.pid;
  const app = await makeApp({ V360_OUTBOX_DIR: dir, V360_STAFF_EMAILS: "staff1@lions.test" });
  const { s, say } = await toResults(app, PERSONAS.A_low_vision_phone);
  await say("email me the plan");
  await say("sam@example.com");
  await say("yes");
  await say("yes");
  await say("talk to a person");
  await say("704-555-0100");
  await say("yes");
  await app.ctx.actions.drain(5);
  const r = await call(app, "GET", "/api/admin/overview");
  assert.equal(r.status, 200);
  const mine = r.json.emails.filter((e) => e.session_id === s.id);
  assert.deepEqual(mine.map((e) => e.type).sort(), ["email_plan", "email_staff"]);
  const plan = mine.find((e) => e.type === "email_plan");
  assert.equal(plan.to, "s•••@example.com", "addresses stay partly hidden");
  assert.ok(plan.subject);
  assert.equal(plan.status, "mock_written");
  assert.ok(plan.sentAt, "a sent email carries its sent time");
  assert.equal(plan.resendId, null, "the test outbox has no Resend id");
  assert.equal(mine.find((e) => e.type === "email_staff").to, "s•••@lions.test");
  const raw = JSON.stringify(r.json.emails);
  assert.doesNotMatch(raw, /"(text|html|payload_json)":/, "bodies never reach the log");
  rmSync(dir, { recursive: true, force: true });
});

test("hosted: the staff alert is sent before the reply, with no later turn needed", async () => {
  const dir = (process.env.TMPDIR || "/tmp") + "/v360-outbox-alert-sl-" + process.pid;
  const app = await makeApp({ V360_OUTBOX_DIR: dir, V360_STAFF_EMAILS: "staff1@lions.test", V360_SERVERLESS: "1" });
  const { s, say } = await toResults(app, PERSONAS.B_blind_mobility_books);
  await say("talk to a person");
  await say("704-555-0100");
  await say("yes");
  const alerts = app.store.actionsForSession(s.id).filter((x) => x.type === "email_staff");
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].status, "mock_written", "sent within the same request, not left for the daily cron");
  rmSync(dir, { recursive: true, force: true });
});

test("no staff inboxes: no staff alert is queued", async () => {
  const app = await makeApp();
  const { s, say } = await toResults(app, PERSONAS.B_blind_mobility_books);
  await say("talk to a person");
  await say("704-555-0100");
  await say("yes");
  assert.equal(app.store.actionsForSession(s.id).filter((x) => x.type === "email_staff").length, 0);
});

test("live email mode: any confirmed address is allowed and the demo warnings go away", async () => {
  const app = await makeApp({ V360_EMAIL_TRANSPORT: "resend", V360_EMAIL_MODE: "live", V360_STAFF_EMAILS: "staff1@lions.test" });
  assert.equal(app.ctx.actions.recipientAllowed("someone@gmail.com").ok, true);
  const { say } = await toResults(app, PERSONAS.B_blind_mobility_books);
  let r = await say("talk to a person");
  assert.doesNotMatch(r.turn.text, /demo/i);
  await say("704-555-0100");
  r = await say("yes");
  assert.match(r.turn.text, /Someone from Lions Services will get in touch with you/);
  assert.doesNotMatch(r.turn.text, /demo/i);
});

test("live email mode: greeting and plan email carry no demo wording", async () => {
  const dir = (process.env.TMPDIR || "/tmp") + "/v360-outbox-live-" + process.pid;
  const app = await makeApp({ V360_OUTBOX_DIR: dir, V360_EMAIL_MODE: "live" });
  const s = await startSession(app, "text", { name: null });
  assert.doesNotMatch(JSON.stringify(s.first), /demo|made-up/i);
  const { say } = await toResults(app, PERSONAS.A_low_vision_phone);
  let r = await say("email me the plan");
  assert.doesNotMatch(r.turn.text, /demo/i);
  await say("sam@example.com");
  await say("yes");
  r = await say("yes");
  await app.ctx.actions.drain(5);
  const a = app.store.actionsForSession(r.state.sessionId).find((x) => x.type === "email_plan");
  const eml = readFileSync(`${dir}/${a.id}.eml`, "utf8");
  assert.match(eml, /^Subject: Your Vision 360 CONNECT plan$/m);
  assert.doesNotMatch(eml, /demonstration email|prototype/i);
  rmSync(dir, { recursive: true, force: true });
});

test("staff and reply addresses saved in the admin override Vercel and reach the plan email", async () => {
  const dir = (process.env.TMPDIR || "/tmp") + "/v360-outbox-route-" + process.pid;
  const app = await makeApp({ V360_OUTBOX_DIR: dir, V360_STAFF_EMAILS: "vercel@lions.test", V360_EMAIL_REPLY_TO: "vercel-reply@lions.test" });
  let r = await call(app, "GET", "/api/admin/settings");
  assert.deepEqual(r.json.email.staff, ["vercel@lions.test"]);
  assert.equal(r.json.email.source.staff, "vercel");
  r = await call(app, "PUT", "/api/admin/settings", { email: { staff: "not an email" } });
  assert.equal(r.status, 400);
  r = await call(app, "PUT", "/api/admin/settings", { email: { staff: "a@lions.test\nb@lions.test", replyTo: "desk@lions.test" } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.email.staff, ["a@lions.test", "b@lions.test"]);
  assert.equal(r.json.email.source.replyTo, "admin");
  const { say } = await toResults(app, PERSONAS.A_low_vision_phone);
  await say("email me the plan");
  await say("sam@example.com");
  await say("yes");
  const done = await say("yes");
  await app.ctx.actions.drain(5);
  const a = app.store.actionsForSession(done.state.sessionId).find((x) => x.type === "email_plan");
  const eml = readFileSync(`${dir}/${a.id}.eml`, "utf8");
  assert.match(eml, /^Bcc: a@lions\.test, b@lions\.test$/m);
  assert.match(eml, /^Reply-To: desk@lions\.test$/m);
  // Clearing goes back to the Vercel settings.
  r = await call(app, "PUT", "/api/admin/settings", { email: { staff: "", replyTo: "" } });
  assert.deepEqual(r.json.email.staff, ["vercel@lions.test"]);
  rmSync(dir, { recursive: true, force: true });
});
