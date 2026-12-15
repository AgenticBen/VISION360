// How-often questions name their choices when they're asked, and a plain
// yes or no to "has this happened?" is understood, so nobody is told to say
// "often, sometimes or never" before hearing those words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { interpretAnswer } from "../server/lib/understand.mjs";
import { askOpen } from "../server/lib/phrasing.mjs";

const flow = JSON.parse(readFileSync(new URL("../site/data/assessment.json", import.meta.url), "utf8"));
const Q = (id) => flow.questions.find((q) => q.id === id);
const SCALE = flow.questions.filter((q) => ["often", "sometimes", "never"].every((v) => (q.options || []).some((o) => o.value === v)));
const w = { S: "you", pos: "your", obj: "you", self: true };

test("every often/sometimes/never question names its choices when it's first asked", () => {
  assert.ok(SCALE.length >= 4);
  for (const q of SCALE) {
    for (const said of [q.prompt_voice, q.voice_template, askOpen(q, w)]) {
      if (!said) continue;
      const t = said.toLowerCase();
      assert.ok(t.includes("often") && t.includes("sometimes") && t.includes("never"), `${q.id}: ${said}`);
    }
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
