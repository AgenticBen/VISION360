// Found walking through the live tools on Dec 17: rough spots in the
// Resource Assistant's questions and results.
import test from "node:test";
import assert from "node:assert/strict";
import { makeApp, startSession, talker } from "./helpers.mjs";

async function toQuestion(app, qid) {
  const s = await startSession(app);
  const say = talker(app, s);
  let r = await say("just ask me questions");
  const A = { actor: "myself", county: "Charlotte", goals: "technology", age_band: "70", hearing_loss: "no", eye_doctor: "yes", eye_exam_recency: "within the last year", insurance: "Medicare", veteran: "no" };
  for (let i = 0; i < 40 && r.state.phase === "intake"; i++) {
    const cur = r.state.currentQuestion && r.state.currentQuestion.id;
    if (cur === qid) break;
    if (r.turn.expect === "block_offer") { r = await say(qid === "devices" ? "answer them" : "skip this section"); continue; }
    r = await say(A[cur] || (r.turn.question.options[r.turn.question.options.length - 1] || {}).label || "no");
  }
  return { s, say, r };
}

test("an answer it can't read three times is marked not sure, and the conversation moves on", async () => {
  const app = await makeApp();
  const { say, r: start } = await toQuestion(app, "veteran");
  assert.equal(start.state.currentQuestion.id, "veteran");
  let r = await say("purple elephant");
  assert.match(r.turn.text, /didn't quite catch/);
  r = await say("purple elephant");
  assert.match(r.turn.text, /didn't quite catch/);
  r = await say("purple elephant");
  assert.match(r.turn.text, /mark it as not sure for now/);
  assert.notEqual(r.state.currentQuestion && r.state.currentQuestion.id, "veteran", "moved on");
  const a = r.state.answers.find((x) => x.questionId === "veteran");
  assert.equal(a.kind, "unknown");
});

test("a result never says 'ask first whether the person served' after they said no", async () => {
  const app = await makeApp();
  const s = await startSession(app);
  const say = talker(app, s);
  let r = await say("I'm 70 and losing my sight, I live in Charlotte and want to learn to get around safely");
  const A = { actor: "myself", county: "Charlotte", goals: "travel", age_band: "70", hearing_loss: "no", eye_doctor: "yes", eye_exam_recency: "within the last year", insurance: "Medicare", veteran: "no" };
  for (let i = 0; i < 40 && r.state.phase === "intake"; i++) r = await say(r.turn.expect === "block_offer" ? "skip this section" : A[r.state.currentQuestion.id]);
  r = await say("yes", { revision: r.state.revision });
  assert.equal(r.state.phase, "results");
  const asking = r.state.results.matches.filter((m) => /served in the military/.test(m.firstStep || ""));
  assert.deepEqual(asking.map((m) => m.id), []);
  const dsb = r.state.results.matches.find((m) => (m.accessPath || []).some((x) => /served in the military/.test(x.action)));
  assert.ok(dsb, "a DSB record with that step is suggested");
  assert.ok(dsb.firstStep, "it still has a first step");
  // No reason that is only the start of another reason on the same card.
  for (const m of r.state.results.matches) {
    for (const t of m.reasons) assert.ok(!m.reasons.some((o) => o !== t && o.startsWith(t)), m.name + ": " + t);
  }
  // Asking about one: one number to call, never the fax.
  const n = r.state.results.matches.indexOf(dsb) + 1;
  const t = await say(`tell me about number ${n}`);
  assert.doesNotMatch(t.turn.text, /fax/i);
  assert.doesNotMatch(t.turn.text, /served in the military/);
  assert.doesNotMatch(t.turn.text, /\.\./);
});
