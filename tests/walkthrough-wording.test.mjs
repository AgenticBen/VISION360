// Found walking through the live tools on Dec 17: everyday wordings the
// assistant didn't understand, and a summary that couldn't take an addition.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { interpretAnswer, extractMany } from "../server/lib/understand.mjs";
import { makeApp, call, startSession, talker } from "./helpers.mjs";

const A = JSON.parse(readFileSync(new URL("../site/data/assessment.json", import.meta.url)));
const Q = (id) => A.questions.find((q) => q.id === id);

test("'no' and 'none' answer the devices question", () => {
  for (const t of ["no", "none", "nothing", "none of those"]) assert.deepEqual(interpretAnswer(t, Q("devices"), {}).value, ["neither"], t);
  assert.deepEqual(interpretAnswer("a smartphone", Q("devices"), {}).value, ["smartphone"]);
});

test("'reading her mail' is a reading goal, and 'I'm the one with low vision' is for themself", () => {
  const found = extractMany("It's for my mom. She needs help reading her mail and getting around.", A, {});
  assert.deepEqual(found.find((f) => f.questionId === "goals").value.sort(), ["reading", "travel"]);
  const me = extractMany("I'm the one with low vision, I want help with email and video calls", A, {});
  assert.equal(me.find((f) => f.questionId === "actor").value, "self");
});

async function toRecap() {
  const app = await makeApp();
  const s = await startSession(app);
  const say = talker(app, s);
  let r = await say("It's for my mom. She is losing her vision and needs help getting around.");
  r = await say("skip"); // her first name
  const ans = { county: "Charlotte", age_band: "78", hearing_loss: "no", eye_doctor: "yes", eye_exam_recency: "within the last year", insurance: "Medicare", veteran: "no" };
  for (let i = 0; i < 40 && r.state.phase === "intake"; i++) r = await say(r.turn.expect === "block_offer" ? "skip this section" : ans[r.state.currentQuestion.id]);
  assert.equal(r.state.phase, "recap", r.turn.text);
  return say;
}

test("at the summary, 'she also needs help reading her mail' adds to the goals", async () => {
  const say = await toRecap();
  const r = await say("she also needs help reading her mail");
  assert.deepEqual(r.state.answers.find((a) => a.questionId === "goals").value.sort(), ["reading", "travel"]);
  assert.match(r.turn.text, /getting around safely and reading/);
});

test("at the summary, two changes in one sentence are both made", async () => {
  const say = await toRecap();
  let r = await say("She does have hearing loss. And she also needs help reading her mail.");
  assert.equal(r.state.answers.find((a) => a.questionId === "hearing_loss").value, "yes");
  assert.deepEqual(r.state.answers.find((a) => a.questionId === "goals").value.sort(), ["reading", "travel"]);
});

test("the typed Vision Assessment reads short labels back, not whole questions", async () => {
  const app = await makeApp();
  const r0 = await call(app, "POST", "/api/session", { noticeAccepted: true, mode: "text", for: "assessment" });
  const s = { id: r0.json.sessionId, token: r0.json.token };
  const say = talker(app, s);
  let r = await say("yes");
  for (let i = 0; i < 30 && !/make sure I have it right/.test(r.turn.text); i++) {
    const qid = r.state.currentQuestion && r.state.currentQuestion.id;
    r = await say(qid === "for_whom" ? "for me" : qid === "contact_consent" ? "no" : "skip");
  }
  assert.match(r.turn.text, /make sure I have it right/);
  assert.doesNotMatch(r.turn.text, /\?:/, "no 'question?: answer' lines");
  assert.match(r.turn.text, /who the check is for: for me/i);
  r = await say("yes");
  assert.doesNotMatch(r.turn.text, /Thank you.{0,40}Thank you/, "thanks once");
});
