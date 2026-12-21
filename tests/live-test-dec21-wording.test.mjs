// Resource Assistant wording from the Dec 21 live test: fewer "Great"s, eye
// exam dates worked out from today's date, a plainer legal question, spelled
// email addresses, and every suggestion read aloud.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { interpretAnswer, parseEmail } from "../server/lib/understand.mjs";
import { askOpen, ack, greetingText, aboutPerson, askWithChoices } from "../server/lib/phrasing.mjs";
import { makeApp, startSession, talker } from "./helpers.mjs";
import { resultsSpeech } from "../server/lib/results.mjs";

const flow = JSON.parse(readFileSync(new URL("../site/data/assessment.json", import.meta.url), "utf8"));
const Q = (id) => flow.questions.find((q) => q.id === id);
const self = { self: true, name: null };

test("the assistant doesn't say Great", () => {
  assert.ok(!greetingText().join(" ").includes("Great"));
  for (let n = 0; n < 10; n++) assert.ok(!/great/i.test(ack({ id: "x", type: "text" }, "answer", "x", null, self, n)));
});

test("eye exam months and seasons are worked out against today's date", () => {
  const today = new Date(2026, 11, 21); // 21 December 2026
  const exam = (t) => interpretAnswer(t, Q("eye_exam_recency"), { today });
  assert.equal(exam("last March").value, "within_year");
  assert.equal(exam("in the fall").value, "within_year");
  assert.equal(exam("last spring").value, "within_year");
  assert.equal(exam("June 2025").value, "more_than_year");
  assert.equal(exam("March of last year").value, "more_than_year");
  assert.equal(exam("January 2026").value, "within_year");
  // "it may have been" is not the month of May.
  assert.notEqual(exam("it may have been a while").value, "within_year");
  // Truly on the line: asked about, never guessed.
  assert.equal(exam("about a year ago").kind, "ambiguous");
  assert.equal(exam("2025").kind, "ambiguous");
  // In April, "last spring" means the spring before this one: on the line.
  assert.equal(interpretAnswer("last spring", Q("eye_exam_recency"), { today: new Date(2027, 3, 10) }).kind, "ambiguous");
});

test("after 'you said 2025', a month means that month of 2025", () => {
  const today = new Date(2026, 11, 21);
  const clarify = { type: "clarify", questionId: "eye_exam_recency", options: ["within_year", "more_than_year"], year: 2025 };
  const q = Q("eye_exam_recency");
  assert.equal(interpretAnswer("March", q, { today, clarify }).value, "more_than_year");
  assert.equal(interpretAnswer("December", q, { today, clarify }).value, "within_year");
  assert.equal(interpretAnswer("longer ago", q, { today, clarify }).value, "more_than_year");
  assert.equal(interpretAnswer("in the last 12 months", q, { today, clarify }).value, "within_year");
});

test("the legal question names what it covers and doesn't sound like trouble", () => {
  const said = askOpen(Q("legal_matter"), self);
  assert.match(said, /legal help/);
  assert.match(said, /turned down/);
  assert.match(said, /military discharge/);
  assert.ok(!/getting in the way|legal issue|legal matter in the way/i.test(said), said);
  assert.ok(!/in the way/i.test(Q("legal_matter").prompt_screen));
});

test("spelled-out email addresses are put back together", () => {
  assert.equal(parseEmail("s a m at g m a i l dot com"), "sam@gmail.com");
  assert.equal(parseEmail("b e n dot d u d l e y at gmail dot com"), "ben.dudley@gmail.com");
  assert.equal(parseEmail("capital J o e 1 2 at yahoo dot com"), "joe12@yahoo.com");
  assert.equal(parseEmail("j o e underscore s m i t h at a o l dot com"), "joe_smith@aol.com");
  assert.equal(parseEmail("sam at example dot com"), "sam@example.com");
});

test("every suggestion is read aloud, best match first", () => {
  const m = (i) => ({ name: `Service ${i}`, reasons: [`Reason ${i}.`], oneLine: "" });
  const { text } = resultsSpeech({ matches: [1, 2, 3, 4, 5].map(m), handoffs: [], unresolved: [] }, { name: "Sam" });
  for (const i of [1, 2, 3, 4, 5]) assert.ok(text.includes(`Number ${i}: Service ${i}. Reason ${i}.`), text);
  assert.match(text, /I have 5 suggestions/);
});

test("hearing has a sometimes answer", () => {
  const q = Q("hearing_loss");
  assert.ok(q.options.some((o) => o.value === "sometimes"));
  assert.equal(interpretAnswer("sometimes", q).value, "sometimes");
  assert.equal(interpretAnswer("a little", q).value, "sometimes");
  assert.equal(interpretAnswer("yes, I wear hearing aids", q).value, "yes");
  assert.equal(interpretAnswer("no", q).value, "no");
  assert.match(askWithChoices(q, self), /sometimes/);
  assert.equal(ack(q, "answer", "sometimes", null, self), "Okay, some trouble with hearing now and then.");
});

test("a named insurance company is followed by: work or bought, Medicare or Medicaid?", () => {
  const q = Q("insurance");
  const r = interpretAnswer("Blue Cross", q);
  assert.equal(r.kind, "ambiguous");
  assert.ok(r.planName);
  assert.deepEqual(r.options, ["private", "medicare", "medicaid"]);
  assert.equal(interpretAnswer("Aetna Medicare", q).value, "medicare");
  assert.equal(interpretAnswer("through work", q).value, "private");
  assert.equal(interpretAnswer("I bought it myself", q).value, "private");
});

test("reasons say you, or the person's name, never 'the person' to their face", () => {
  const t = "You said the person is enrolled in VA health care. The person's status matters.";
  assert.equal(aboutPerson(t, { self: true }), "You said you are enrolled in VA health care. Your status matters.");
  assert.equal(aboutPerson(t, { self: false, name: "Maria" }), "You said Maria is enrolled in VA health care. Maria's status matters.");
  assert.equal(aboutPerson(t, { self: false, name: null }), t);
});

test("the opening says what the assistant does, then the plan-name follow-up and results talk to you", async () => {
  const app = await makeApp();
  const s = await startSession(app);
  const say = talker(app, s);
  const opening = s.afterName.turn.text;
  assert.match(opening, /Here's how this works/);
  assert.match(opening, /suggest local services/);
  assert.ok(!/what's going on/i.test(opening), opening);
  let r = await say("just ask me questions");
  for (const l of ["myself", "Charlotte", "reading", "70", "sometimes", "yes", "within the last year"]) r = await say(l);
  r = await say("Aetna");
  assert.match(r.turn.text, /through work or one you bought, or is it a Medicare or Medicaid plan\?/);
  r = await say("through work");
  assert.equal(r.state.answers.find((a) => a.questionId === "insurance").value, "private");
  for (const l of ["no", "skip them", "yes"]) r = await say(l);
  assert.ok(!/the person/i.test(r.turn.text), r.turn.text);
});
