// Which phone or computer the person uses, and the makers' own guides to
// the vision settings on each (asked for by a Dec 21 test participant).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeApp, startSession, talker } from "./helpers.mjs";
import { resultsSpeech } from "../server/lib/results.mjs";

const flow = JSON.parse(readFileSync(new URL("../site/data/assessment.json", import.meta.url), "utf8"));
const Q = (id) => flow.questions.find((q) => q.id === id);

test("phone and computer follow-ups link official maker guides", () => {
  assert.deepEqual(Q("phone_kind").ask_if, { q: "devices", in: ["smartphone"] });
  assert.deepEqual(Q("computer_kind").ask_if, { q: "devices", in: ["computer_tablet"] });
  assert.equal(Q("phone_kind").voice_template, "What kind of phone is it?");
  assert.match(Q("devices").voice_template, /have a phone, a computer/);
  for (const id of ["phone_kind", "computer_kind"]) {
    for (const o of Q(id).options) {
      if (["other", "not_sure"].includes(o.value)) { assert.ok(!o.settings_guide); continue; }
      assert.match(o.settings_guide.url, /^https:\/\/support\.(apple|google|microsoft)\.com\//, o.value);
    }
  }
});

async function toDevices(app, devicesAnswer) {
  const s = await startSession(app);
  const say = talker(app, s);
  let r;
  for (const l of ["just ask me questions", "myself", "Charlotte", "technology", "60", "no", "yes", "within the last year", "Medicare", "no", "go through them", "yes", "never", "never", "never", "no", "never", "yes"]) r = await say(l);
  r = await say(devicesAnswer);
  return { say, r };
}

test("'an iPhone and a Windows laptop' answers both questions; guides reach screen, speech and email plan", async () => {
  const app = await makeApp();
  let { say, r } = await toDevices(app, "an iPhone and a Windows laptop");
  assert.equal(r.state.answers.find((a) => a.questionId === "phone_kind").value, "iphone", "phone follow-up filled from the same words");
  assert.deepEqual(r.state.answers.find((a) => a.questionId === "computer_kind").value, ["windows"]);
  assert.equal(r.state.phase, "recap", r.turn.text);
  r = await say("yes");
  const g = r.state.results.settingsGuides;
  assert.deepEqual(g.map((x) => x.device), ["an iPhone", "a Windows computer"]);
  assert.match(r.turn.text, /guide to the vision settings on an iPhone and a Windows computer/);
});

test("'a phone' asks what kind of phone, with no list", async () => {
  const app = await makeApp();
  const { say, r } = await toDevices(app, "a phone");
  assert.match(r.turn.text, /What kind of phone is it\?$/);
  const r2 = await say("a Samsung");
  assert.equal(r2.state.answers.find((a) => a.questionId === "phone_kind").value, "android");
});

test("no devices named, no guide line spoken", () => {
  const { text } = resultsSpeech({ matches: [], handoffs: [], unresolved: [], settingsGuides: [] });
  assert.ok(!/settings/.test(text));
});
