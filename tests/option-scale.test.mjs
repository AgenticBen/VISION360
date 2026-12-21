// How-often questions are asked as "how often...", a plain yes or no is
// understood, and the choices are named if an answer isn't clear.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { interpretAnswer } from "../server/lib/understand.mjs";
import { askOpen, askWithChoices } from "../server/lib/phrasing.mjs";

const flow = JSON.parse(readFileSync(new URL("../site/data/assessment.json", import.meta.url), "utf8"));
const Q = (id) => flow.questions.find((q) => q.id === id);
const SCALE = flow.questions.filter((q) => ["often", "sometimes", "never"].every((v) => (q.options || []).some((o) => o.value === v)));
const w = { S: "you", pos: "your", obj: "you", self: true };

test("every often/sometimes/never question asks how often, without a tacked-on list of choices", () => {
  // Testers found "Would you say often, sometimes, or never?" clunky (Dec 21).
  // A "how often" question invites those answers; the choices are offered
  // only if an answer isn't clear (askWithChoices).
  assert.ok(SCALE.length >= 4);
  for (const q of SCALE) {
    for (const said of [q.prompt_voice, q.voice_template, askOpen(q, w)]) {
      if (!said) continue;
      const t = said.toLowerCase();
      assert.ok(t.includes("how often"), `${q.id}: ${said}`);
      assert.ok(!/would you say|often, sometimes,? or never/.test(t), `${q.id}: ${said}`);
    }
    const again = askWithChoices(q, w).toLowerCase();
    assert.ok(again.includes("often") && again.includes("sometimes") && again.includes("never"), `${q.id} re-ask: ${again}`);
  }
});

test("past-year questions don't name a specific month or year", () => {
  for (const id of ["food_worry", "utilities", "transport_barrier"]) {
    const said = askOpen(Q(id), w);
    assert.match(said, /^In the past year, how often/, said);
    assert.ok(!/\b(19|20)\d\d\b|January|February|March|April|June|July|August|September|October|November|December/.test(said), said);
  }
});

test("a plain no to a has-this-happened question means never; a plain yes asks often or sometimes", () => {
  for (const id of ["food_worry", "utilities", "transport_barrier"]) {
    const no = interpretAnswer("no", Q(id));
    assert.equal(no.kind, "answer", id);
    assert.equal(no.value, "never", id);
    const yes = interpretAnswer("yes", Q(id));
    assert.equal(yes.kind, "ambiguous", id);
    assert.deepEqual(yes.options, ["often", "sometimes"], id);
  }
  // Words that name a choice still win over the yes/no reading.
  assert.equal(interpretAnswer("yes, often", Q("food_worry")).value, "often");
  assert.equal(interpretAnswer("sometimes", Q("utilities")).value, "sometimes");
});
