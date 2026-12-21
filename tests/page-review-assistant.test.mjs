// Dec 21 page review: the opening reply is used, not thrown away.
import test from "node:test";
import assert from "node:assert/strict";
import { makeApp, startSession, talker } from "./helpers.mjs";

for (const [said, expectQ] of [["for me", "county"], ["Myself", "county"], ["me", "county"], ["for me, I need help reading", "county"]]) {
  test(`opening reply "${said}" answers who it's for, so it isn't asked again`, async () => {
    const app = await makeApp();
    const s = await startSession(app, "text", { name: "Sam" });
    const r = await talker(app, s)(said);
    assert.equal(r.state.currentQuestion && r.state.currentQuestion.id, expectQ, r.turn.text);
    assert.match(r.turn.text, /this is for you/);
  });
}

test("help named in the opening reply is kept", async () => {
  const app = await makeApp();
  const s = await startSession(app, "text", { name: "Sam" });
  const say = talker(app, s);
  const r = await say("I need help reading");
  assert.ok(r.state.answers.some((a) => a.questionId === "goals" && [].concat(a.value).includes("reading")), JSON.stringify(r.state.answers));
});
