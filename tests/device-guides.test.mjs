// Which phone or computer the person uses, and the makers' own guides to
// the vision settings on each (asked for by a Dec 21 test participant).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeApp, startSession, talker } from "./helpers.mjs";
import { resultsSpeech } from "../server/lib/results.mjs";

const flow = JSON.parse(readFileSync(new URL("../site/data/assessment.json", import.meta.url), "utf8"));
const Q = (id) => flow.questions.find((q) => q.id === id);

test("every device type but other/not sure links an official maker guide", () => {
  const q = Q("device_kind");
  assert.deepEqual(q.ask_if, { q: "devices", in: ["smartphone", "computer_tablet"] });
  for (const o of q.options) {
    if (["other", "not_sure"].includes(o.value)) { assert.ok(!o.settings_guide); continue; }
    assert.match(o.settings_guide.url, /^https:\/\/support\.(apple|google|microsoft)\.com\//, o.value);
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
  const kinds = r.state.answers.find((a) => a.questionId === "device_kind");
  assert.ok(kinds, "follow-up filled from the same words");
  assert.deepEqual([...kinds.value].sort(), ["iphone", "windows"]);
  assert.equal(r.state.phase, "recap", r.turn.text);
  r = await say("yes");
  const g = r.state.results.settingsGuides;
  assert.deepEqual(g.map((x) => x.device), ["an iPhone", "a Windows computer"]);
  assert.match(r.turn.text, /guide to the vision settings on an iPhone and a Windows computer/);
});

test("'a smartphone' asks which kind", async () => {
  const app = await makeApp();
  const { say, r } = await toDevices(app, "a smartphone");
  assert.match(r.turn.text, /Which kinds do you have\?/);
  const r2 = await say("an Android");
  assert.deepEqual(r2.state.answers.find((a) => a.questionId === "device_kind").value, ["android"]);
});

test("no devices named, no guide line spoken", () => {
  const { text } = resultsSpeech({ matches: [], handoffs: [], unresolved: [], settingsGuides: [] });
  assert.ok(!/settings/.test(text));
});
