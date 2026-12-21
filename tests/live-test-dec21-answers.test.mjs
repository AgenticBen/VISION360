// Replays of answers people really gave in the Dec 21 live test that the
// Resource Assistant didn't understand: a phone number said as words, "phone
// and computer", and an insurance company named instead of a kind of plan.
// Names and phone numbers here are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { interpretAnswer, parsePhone } from "../server/lib/understand.mjs";
import { makeApp, startSession, talker } from "./helpers.mjs";

const flow = JSON.parse(readFileSync(new URL("../site/data/assessment.json", import.meta.url), "utf8"));
const Q = (id) => flow.questions.find((q) => q.id === id);
const answer = (r, id) => r.state.answers.find((a) => a.questionId === id);

const START = ["just ask me questions", "myself", "Charlotte", "technology", "75", "no", "yes", "back in March"];
const EVERYDAY = ["go through them", "yes", "never", "never", "never", "no", "never", "yes"];
async function talk(lines) {
  const app = await makeApp();
  const s = await startSession(app, "voice");
  const say = talker(app, s);
  let r;
  for (const l of lines) r = await say(l);
  return { app, s, say, r };
}

// ---------------------------------------------------------- phone numbers
test("phone numbers said as words are read, however they are said", () => {
  for (const t of [
    "Seven zero four five five five zero one four two. That's my number.",
    "seven oh four five five five oh one four two",
    "one seven zero four five five five zero one four two",
    "it's 704 five fifty five zero one forty two",
    "seven zero four triple five zero one four two",
    "seven zero four five five five zero one four to",
    "704 555 0142 for calls",
    "704-555-0142, that's the one",
    "(704) 555-0142",
  ]) assert.equal(parsePhone(t), "704-555-0142", t);
  assert.equal(parsePhone("eight hundred five five five zero one four two"), "800-555-0142");
  for (const t of ["I'm 75", "for me", "seven zero four five five five", "no contact"]) assert.equal(parsePhone(t), null, t);
});

async function toStaffContact() {
  const c = await talk([...START, "Medicare", "no", "skip them", "yes", "no", "yes"]);
  assert.equal(c.r.state.phase, "staff_contact");
  return c;
}

test("a spoken number reaches the staff request", async () => {
  const { app, s, say } = await toStaffContact();
  let r = await say("Seven zero four five five five zero one four two. That's my number.");
  assert.match(r.turn.text, /call you at 7 0 4, 5 5 5, 0 1 4 2/);
  r = await say("yes");
  const review = app.store.staffReviews(s.id).find((x) => x.reason.startsWith("Requested"));
  assert.equal(review.contact.value, "704-555-0142");
});

test("a number split by a pause is joined, and a wrong one can be corrected in one breath", async () => {
  const { say } = await toStaffContact();
  let r = await say("seven zero four five five five");
  assert.match(r.turn.text, /7 0 4 5 5 5 so far/);
  r = await say("zero one four two");
  assert.match(r.turn.text, /7 0 4, 5 5 5, 0 1 4 2/);
  r = await say("no, it's seven zero four five five five zero one nine nine");
  assert.match(r.turn.text, /7 0 4, 5 5 5, 0 1 9 9/);
});

// -------------------------------------------------------- phone and computer
test("which devices: both are kept, and 'no computer' is never a yes", () => {
  const dev = (t) => interpretAnswer(t, Q("devices"));
  const both = ["smartphone", "computer_tablet"];
  for (const t of ["Phone and computer.", "I have a phone and a computer", "a phone, a laptop and an iPad", "both"]) assert.deepEqual(dev(t).value, both, t);
  for (const t of ["a phone but no computer", "I don't have a computer just a phone", "no, just a phone", "I have no computer but I have a phone"]) assert.deepEqual(dev(t).value, ["smartphone"], t);
  for (const t of ["an android tablet", "a computer"]) assert.deepEqual(dev(t).value, ["computer_tablet"], t);
  for (const t of ["no", "neither", "I don't have a phone or a computer"]) assert.deepEqual(dev(t).value, ["neither"], t);
  assert.deepEqual(dev("no computer").options, ["smartphone", "neither"]);
});

test("'phone and computer' saves both and asks what kind of each", async () => {
  const { say, r } = await talk([...START, "Medicare", "no", ...EVERYDAY, "Phone and computer."]);
  assert.deepEqual(answer(r, "devices").value, ["smartphone", "computer_tablet"]);
  assert.equal(r.state.currentQuestion.id, "phone_kind");
  let n = await say("an iPhone");
  assert.equal(n.state.currentQuestion.id, "computer_kind");
  n = await say("Windows");
  assert.deepEqual(answer(n, "computer_kind").value, ["windows"]);
  assert.equal(n.state.phase, "recap");
});

test("'an iPhone and a Dell' answers both kinds at once", async () => {
  const { r } = await talk([...START, "Medicare", "no", ...EVERYDAY, "phone and computer", "an iPhone and a Dell"]);
  assert.equal(answer(r, "phone_kind").value, "iphone");
  assert.deepEqual(answer(r, "computer_kind").value, ["windows"]);
  assert.equal(r.state.phase, "recap");
});

// ---------------------------------------------------------------- insurance
test("'UnitedHealth' gets one short question, never the numbered list, and is kept by name", async () => {
  const { say, r } = await talk([...START, "UnitedHealth"]);
  assert.match(r.turn.text, /UnitedHealthcare\. Is that plan through work or one you bought, or is it a Medicare or Medicaid plan\?/);
  assert.doesNotMatch(r.turn.text, /say a number|didn't quite catch/);
  let n = await say("Medicare");
  assert.equal(answer(n, "insurance").value, "medicare");
  assert.match(answer(n, "insurance").display, /UnitedHealthcare/);
  for (const l of ["no", "skip them"]) n = await say(l);
  assert.match(n.turn.text, /you have Medicare with UnitedHealthcare/);
});

test("a kind of plan that stays unclear is left as not sure, with the company kept", async () => {
  for (const reply of ["I don't know", "it's just the regular one", "UnitedHealth"]) {
    const { r } = await talk([...START, "UnitedHealth", reply]);
    const a = answer(r, "insurance");
    assert.equal(a.kind, "unknown", reply);
    assert.equal(a.value, "not_sure", reply);
    assert.match(a.display, /UnitedHealthcare/, reply);
    assert.equal(r.state.currentQuestion.id, "veteran", reply);
    assert.doesNotMatch(r.turn.text, /say a number/, reply);
  }
});

test("'the first one' means the first kind that was just offered", async () => {
  const { r } = await talk([...START, "Blue Cross", "the first one"]);
  assert.equal(answer(r, "insurance").value, "private");
});

test("a company named with its kind, or that only sells one kind, isn't asked about", () => {
  const ins = (t) => interpretAnswer(t, Q("insurance"));
  for (const [t, value, detail] of [["UnitedHealthcare through my job", "private", "UnitedHealthcare"], ["Aetna Medicare", "medicare", "Aetna"], ["Carolina Complete Health", "medicaid", "Carolina Complete Health"], ["TRICARE", "private", "TRICARE"]]) {
    assert.equal(ins(t).value, value, t);
    assert.equal(ins(t).detail, detail, t);
  }
  assert.equal(ins("I had Aetna but now I have no insurance").value, "uninsured");
  assert.ok(!ins("Medicaid").detail);
});

// ------------------------------------------------- changing the summary by voice
const toRecap = (insurance = "Medicare") => talk([...START, insurance, "no", ...EVERYDAY, "a phone", "an iPhone"]);

test("'No, I need internet' fixes the internet answer and leaves the help they want alone", async () => {
  const { say, r } = await toRecap();
  assert.equal(r.state.phase, "recap");
  assert.equal(answer(r, "broadband").value, "yes");
  const n = await say("No, I need internet");
  assert.equal(answer(n, "broadband").value, "no");
  assert.deepEqual(answer(n, "goals").value, ["technology"]);
  assert.equal(n.state.phase, "recap");
});

test("after 'no', a plain answer is enough to say what's wrong", async () => {
  for (const [said, id, value, detail] of [["76", "age_band", "55_plus", "76"], ["I'm forty", "age_band", "22_to_54", "40"], ["I live in Gaston", "county", "neighbouring", undefined], ["it's Medicaid", "insurance", "medicaid", undefined]]) {
    const { say } = await toRecap();
    let r = await say("no");
    assert.match(r.turn.text, /What should I change/);
    r = await say(said);
    assert.equal(answer(r, id).value, value, said);
    if (detail) assert.equal(answer(r, id).detail, detail, said);
    assert.equal(r.state.phase, "recap", said);
  }
});

test("still unclear what to change: the answers are read out by number, and a number picks one", async () => {
  const { say } = await toRecap();
  let r = await say("no");
  r = await say("it's just off");
  assert.doesNotMatch(r.turn.text, /What should I change/);
  const step = r.turn.steps.find((x) => x.id === "age_band");
  r = await say(`number ${step.n}`);
  assert.match(r.turn.text, /how old are you/i);
  r = await say("76");
  assert.equal(answer(r, "age_band").detail, "76");
  assert.equal(r.state.phase, "recap");
  r = await say("yes");
  assert.equal(r.state.phase, "results");
});

test("naming the wrong part asks it again; 'wrong' is not taken as a no", async () => {
  const { say } = await toRecap();
  const r = await say("my eye doctor is wrong");
  assert.equal(answer(r, "eye_doctor").value, "has");
  assert.match(r.turn.text, /eye doctor right now\?/);
});

test("a change that is already in the summary isn't announced as a change", async () => {
  const { say } = await toRecap();
  let r = await say("No, I'm 75");
  assert.match(r.turn.text, /I already have that you're 75/);
  r = await say("yes");
  assert.equal(r.state.phase, "results");
});

test("more help is added to what they asked for, unless they say to swap it", async () => {
  const { say } = await toRecap();
  let r = await say("I need help with cooking");
  assert.deepEqual(answer(r, "goals").value, ["technology", "home"]);
  r = await say("just help with reading instead");
  assert.deepEqual(answer(r, "goals").value, ["reading"]);
});

// ------------------------------------------------------------ everyday answers
test("everyday yes, no and how-often words are understood without a list", () => {
  const val = (t, id) => { const r = interpretAnswer(t, Q(id)); return [].concat(r.value ?? r.options)[0]; };
  for (const id of ["food_worry", "utilities", "transport_barrier", "loneliness"]) {
    for (const t of ["rarely", "hardly ever", "once or twice", "a little"]) assert.equal(val(t, id), "sometimes", `${id}: ${t}`);
    for (const t of ["nah", "no", "not really"]) assert.equal(val(t, id), "never", `${id}: ${t}`);
  }
  assert.equal(val("nah", "legal_matter"), "none");
  assert.equal(val("nah", "devices"), "neither");
  assert.equal(val("yeah", "eye_doctor"), "has");
  assert.equal(val("not right now", "eye_doctor"), "none");
  assert.equal(val("no", "insurance"), "uninsured");
  assert.equal(interpretAnswer("no, I have Kaiser", Q("insurance")).company, "Kaiser");
});

test("'yes' to the legal question asks which kind, once", async () => {
  for (const [said, value] of [["the military one", "discharge_upgrade"], ["they turned down my accommodation", "service_refused"], ["my rent", "other_legal"], ["yes", "other_legal"], ["no", "none"]]) {
    const { say, r } = await talk([...START, "Medicare", "no", "go through them", "yes", "never", "never", "never", "yes"]);
    assert.match(r.turn.text, /military discharge, a disability service or accommodation that was turned down, or something else\?/);
    assert.doesNotMatch(r.turn.text, /say a number/);
    const n = await say(said);
    assert.deepEqual(answer(n, "legal_matter").value, [value], said);
  }
});

test("'it's been a year' gets the one 12-month question, and never loops", async () => {
  const upTo = START.slice(0, -1);
  let c = await talk([...upTo, "it's been a year"]);
  assert.match(c.r.turn.text, /in the last 12 months, or longer ago\?/);
  let r = await c.say("longer");
  assert.equal(answer(r, "eye_exam_recency").value, "more_than_year");
  // What really happened: "last year", then "it's been a year".
  c = await talk([...upTo, "Last year.", "Uh, it's been a year."]);
  assert.equal(answer(c.r, "eye_exam_recency").value, "more_than_year");
  assert.equal(c.r.state.currentQuestion.id, "insurance");
});

test("'yes' then 'yes' to a how-often question moves on", async () => {
  const { r } = await talk([...START, "Medicare", "no", "go through them", "yes", "yes", "yes"]);
  assert.equal(answer(r, "food_worry").value, "sometimes");
});

// ------------------------------------------------------------------- wording
test("people are told once they can just talk, can skip, and needn't give an exact age", async () => {
  const app = await makeApp();
  const s = await startSession(app, "voice");
  assert.match(s.afterName.turn.text, /talk to me the way you'd talk to a person/);
  const say = talker(app, s);
  let said = "";
  for (const l of ["just ask me questions", "myself", "Charlotte", "technology"]) said = (await say(l)).turn.text;
  assert.match(said, /A rough age is fine, or say skip/);
  let r;
  for (const l of [...START.slice(4), "Medicare", "no", "go through them"]) r = await say(l);
  assert.match(r.turn.text, /You can say skip on any of these/);
  r = await say("skip");
  assert.equal(answer(r, "housing_stable").kind, "skipped");
  assert.doesNotMatch(r.turn.text, /skip on any/);
});

test("an age range or decade is enough", () => {
  const age = (t) => interpretAnswer(t, Q("age_band"));
  for (const t of ["in my seventies", "70s", "late fifties", "between 70 and 75", "over 65"]) assert.equal(age(t).value, "55_plus", t);
  assert.equal(age("early 50s").value, "22_to_54");
  assert.deepEqual(age("in my fifties").options, ["22_to_54", "55_plus"]);
});

test("changing an answer never loops: after three misses the old answer is kept", async () => {
  const { say } = await toRecap();
  let r = await say("the county is wrong");
  assert.match(r.turn.text, /Where do you live/);
  for (const l of ["purple elephant", "purple elephant", "purple elephant"]) r = await say(l);
  assert.match(r.turn.text, /keep it as it was: you live in Charlotte/);
  assert.equal(answer(r, "county").value, "mecklenburg");
  assert.equal(r.state.phase, "recap");
  r = await say("yes");
  assert.equal(r.state.phase, "results");
});
