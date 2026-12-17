// At the end of one assessment the assistant offers the other one: the
// Resource Assistant offers the Vision Assessment, and the Vision Assessment
// offers the Resource Assistant. It is not offered again when this person
// already did the other one, which is known only through the hand-off itself
// (the earlier conversation's own id and token), never a flag on the device.
import test from "node:test";
import assert from "node:assert/strict";
import { makeApp, call, talker } from "./helpers.mjs";

const ANSWERS = { actor: "myself", county: "Mecklenburg", goals: "technology", age_band: "I'm 67", hearing_loss: "no", eye_doctor: "yes", eye_exam_recency: "within the last year", insurance: "Medicare", veteran: "no" };

async function start(app, body = {}) {
  const r = await call(app, "POST", "/api/session", { noticeAccepted: true, mode: "text", ...body });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return { id: r.json.sessionId, token: r.json.token, first: r.json };
}

// Resource Assistant: name, intake, confirm, then "no" to email, staff and
// "anything else". Returns the reply to that last "no".
async function referralToEnd(app, body = {}) {
  const s = await start(app, body);
  const say = talker(app, s);
  await say("Sam");
  let r = await say("I have low vision and want help magnifying things on my phone");
  for (let i = 0; i < 40 && r.state.phase === "intake"; i++) {
    if (r.turn.expect === "block_offer") { r = await say("skip this section"); continue; }
    r = await say(ANSWERS[r.state.currentQuestion.id]);
  }
  r = await say("yes", { revision: r.state.revision });
  assert.equal(r.state.phase, "results");
  r = await say("no"); // email
  assert.match(r.turn.text, /someone from Lions Services/);
  r = await say("no"); // staff
  assert.match(r.turn.text, /anything else/);
  r = await say("no"); // anything else
  return { s, say, r };
}

// Vision Assessment (question-and-answer version) up to the summary, then confirm.
async function assessmentToSubmit(app, body = {}) {
  const s = await start(app, { for: "assessment", ...body });
  assert.equal(s.first.flow.id, "vision-assessment");
  const say = talker(app, s);
  let t = s.first;
  for (let guard = 0; guard < 80 && t.turn.expect !== "confirm_recap"; guard++) {
    if (t.turn.expect === "yes_no") { t = await say("yes"); continue; }
    const qn = t.turn.question;
    if (!qn) { t = await say(t.turn.expect === "name" ? "Sam" : "yes"); continue; }
    if (qn.type === "consent") { t = await say("yes"); continue; }
    if (qn.options && qn.options.length) { t = await say("", { choice: { questionId: qn.id, value: qn.type === "multi" ? [qn.options[0].value] : qn.options[0].value } }); continue; }
    t = await say(qn.required ? "Sam Test" : "skip");
  }
  assert.equal(t.turn.expect, "confirm_recap");
  t = await say("", { action: "confirm_recap", revision: t.state.revision });
  return { s, say, t };
}

test("Resource Assistant: after 'anything else? no', offers the Vision Assessment once; yes opens it", async () => {
  const app = await makeApp();
  const { s, say, r } = await referralToEnd(app);
  assert.equal(r.turn.expect, "yes_no");
  assert.match(r.turn.text, /would you like to do the Vision Assessment next\?/);
  assert.notEqual(r.state.phase, "closed", "still open for the answer");
  // Something unclear: asked again, not closed.
  let t = await say("purple");
  assert.equal(t.turn.expect, "yes_no");
  assert.match(t.turn.text, /Vision Assessment next/);
  t = await say("yes please");
  assert.equal(t.turn.expect, "ended");
  assert.deepEqual(t.turn.next, { kind: "assessment", url: "/assessment/" });
  assert.match(t.turn.text, /I'll open the Vision Assessment for you now/);
  assert.equal(app.store.getSession(s.id).status, "ended");
});

test("Resource Assistant: no to the offer closes as before, with no hand-off", async () => {
  const app = await makeApp();
  const { say } = await referralToEnd(app);
  const t = await say("no thanks");
  assert.equal(t.turn.expect, "ended");
  assert.equal(t.turn.next, undefined);
  assert.match(t.turn.text, /You're all set, Sam/);
});

test("'end session' is never held up by the offer", async () => {
  const app = await makeApp();
  const s = await start(app);
  const say = talker(app, s);
  await say("Sam");
  const t = await say("end session");
  assert.equal(t.turn.expect, "ended");
  assert.equal(t.turn.next, undefined);
});

test("Vision Assessment: the form is sent first, then the Resource Assistant is offered; yes opens it", async () => {
  const app = await makeApp();
  const { s, say, t } = await assessmentToSubmit(app);
  assert.equal(t.turn.expect, "yes_no");
  assert.equal(t.turn.submitted, true);
  assert.match(t.turn.text, /talk with the Resource Assistant next\?/);
  assert.equal(app.store.staffReviews(s.id).length, 1, "the answers already went to the team");
  assert.match(app.store.staffReviews(s.id)[0].reason, /^Form submitted: Vision Assessment/);
  const r = await say("yes");
  assert.equal(r.turn.expect, "ended");
  assert.deepEqual(r.turn.next, { kind: "assistant", url: "/demo/" });
  assert.equal(app.store.getSession(s.id).status, "ended");
  assert.equal(app.store.staffReviews(s.id).length, 1, "nothing sent twice");
});

test("Vision Assessment: no, or two unclear answers, ends without a hand-off", async () => {
  const app = await makeApp();
  let { say } = await assessmentToSubmit(app);
  let r = await say("no");
  assert.equal(r.turn.expect, "ended");
  assert.equal(r.turn.next, undefined);
  ({ say } = await assessmentToSubmit(app));
  r = await say("banana");
  assert.equal(r.turn.expect, "yes_no");
  r = await say("banana");
  assert.equal(r.turn.expect, "ended");
  assert.equal(r.turn.next, undefined);
});

test("not offered again: assistant -> assessment -> no offer back, and the other way round", async () => {
  const app = await makeApp();
  // Did the Resource Assistant, said yes, came to the Vision Assessment.
  const a = await referralToEnd(app);
  await a.say("yes");
  const b = await assessmentToSubmit(app, { from: { sessionId: a.s.id, token: a.s.token } });
  assert.equal(b.t.turn.expect, "ended", "the Resource Assistant is already done");
  assert.match(b.t.turn.text, /that's everything/);
  assert.doesNotMatch(b.t.turn.text, /Resource Assistant/);
  // Did the Vision Assessment, said yes, came to the Resource Assistant.
  const c = await assessmentToSubmit(app);
  await c.say("yes");
  const d = await referralToEnd(app, { from: { sessionId: c.s.id, token: c.s.token } });
  assert.equal(d.r.turn.expect, "ended", "the Vision Assessment is already done");
  assert.equal(d.r.turn.next, undefined);
});

test("a wrong token links nothing, so the next person on a shared computer is still asked", async () => {
  const app = await makeApp();
  const a = await referralToEnd(app);
  await a.say("no");
  const b = await assessmentToSubmit(app, { from: { sessionId: a.s.id, token: "someone-elses" } });
  assert.equal(b.t.turn.expect, "yes_no");
  assert.match(b.t.turn.text, /Resource Assistant next/);
  // And with no hand-off at all.
  const c = await assessmentToSubmit(app);
  assert.equal(c.t.turn.expect, "yes_no");
});

test("full-screen test: offers the Resource Assistant unless it came from it; the assistant then skips the offer", async () => {
  const app = await makeApp();
  assert.equal((await call(app, "PUT", "/api/admin/settings", { features: { screenCheck: true } })).status, 200);
  const bearer = (t) => ({ authorization: "Bearer " + t });
  // Plain start: offered.
  const plain = (await call(app, "POST", "/api/check/start", { device: { type: "computer" } })).json;
  let g = await call(app, "GET", `/api/check/${plain.id}`, undefined, bearer(plain.token));
  assert.equal(g.json.check.offer_assistant, true);
  // From the Resource Assistant's yes: not offered.
  const a = await referralToEnd(app);
  await a.say("yes");
  const linked = (await call(app, "POST", "/api/check/start", { device: { type: "computer" }, from: { sessionId: a.s.id, token: a.s.token } })).json;
  assert.equal(linked.linked, true);
  g = await call(app, "GET", `/api/check/${linked.id}`, undefined, bearer(linked.token));
  assert.equal(g.json.check.offer_assistant, false);
  // From the test to the Resource Assistant: the assistant doesn't offer the assessment.
  const d = await referralToEnd(app, { from: { checkId: plain.id, token: plain.token } });
  assert.equal(d.r.turn.expect, "ended");
  assert.equal(d.r.turn.next, undefined);
  // A wrong check token links nothing.
  const e = await referralToEnd(app, { from: { checkId: plain.id, token: "nope" } });
  assert.equal(e.r.turn.expect, "yes_no");
});
