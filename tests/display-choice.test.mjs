// The display choice before the first test (Dec 21 live test): people say
// what they already use, the page changes, and the tests start from there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { makeApp, call } from "./helpers.mjs";
import * as check from "../server/lib/screen-check.mjs";

const box = vm.createContext({});
vm.runInContext(readFileSync("site/voice-commands.js", "utf8"), box);
const needs = (t) => { const n = box.V360Commands.needs(t); return n && { ...n }; };

test("what people say they use becomes display settings", () => {
  for (const [said, want] of [
    ["I use high contrast and big text", { theme: "high", textSize: "200" }],
    ["big text", { textSize: "200" }],
    ["I need really big letters", { textSize: "300" }],
    ["dark background please", { theme: "dark" }],
    ["dark mode and bold", { theme: "dark", bold: "on" }],
    ["high contrast with a dark background", { theme: "high" }],
    ["yellow on black", { theme: "high" }],
    ["black text on a white background", { theme: "standard" }],
    ["white text on black", { theme: "dark" }],
    ["it's too bright", { theme: "dark" }],
    ["I can't see small print", { textSize: "200" }],
    ["a bigger mouse pointer", { cursor: "xl" }],
    ["I don't use dark mode but I like large print", { textSize: "200" }],
  ]) assert.deepEqual(needs(said), want, said);
  for (const said of ["no", "it's fine the way it is", "ready", "I don't use dark mode", "I don't need big text", "small text is fine", "yes", ""]) assert.equal(needs(said), null, said);
});

const ctx = { phrases: ["pay the bill", "feed the dog", "lock the door"], seed: "s" };
function readAll(start) {
  const trials = [];
  for (;;) {
    const r = check.next("magnification", trials, { ...ctx, start });
    if (r.done) return r.result;
    trials.push(check.cleanTrial("magnification", { answer: r.prompt.word }, r.prompt));
  }
}

test("the text test never makes the page smaller than the size asked for", () => {
  assert.equal(readAll({}).recommended_value, "150");
  const r = readAll({ textSize: "300" });
  assert.equal(r.apply.textSize, "300");
  assert.equal(r.recommended_value, "300");
  assert.equal(r.measured_limit, "12", "what was measured is unchanged");
  assert.match(check.describe("magnification", r), /^Text size 300% \(the size asked for at the start; smallest text read correctly: 12px/);
  assert.equal(readAll({ textSize: "100" }).recommended_value, "150", "a smaller choice changes nothing");
});

test("the colors asked for are compared first, and 'same' keeps them", () => {
  const first = check.next("contrast", [], { start: { theme: "dark" } }).prompt;
  assert.deepEqual([first.left, first.right], ["dark", "high"]);
  const same = [{ answer: "same" }, { answer: "same" }];
  assert.equal(check.next("contrast", same, { start: { theme: "dark" } }).result.recommended_value, "dark");
  const blue = [...same, { answer: "same" }];
  assert.equal(check.next("contrast", same, { start: { theme: "blue" } }).done, false, "blue meets all three others");
  assert.equal(check.next("contrast", blue, { start: { theme: "blue" } }).result.recommended_value, "blue");
  assert.equal(check.next("contrast", [], {}).prompt.left, "high", "nothing asked for: the usual order");
});

test("kept with the check in one request, used by the tests, and shown to staff", async () => {
  const app = await makeApp();
  await call(app, "PUT", "/api/admin/settings", { features: { screenCheck: true } });
  const s = (await call(app, "POST", "/api/check/start", { device: { type: "computer", os: "windows" } })).json;
  const h = { authorization: "Bearer " + s.token };
  const post = (sub, body) => call(app, "POST", `/api/check/${s.id}/${sub}`, body, h);
  await post("details", { start: { textSize: "300", theme: "high" } });
  // Answered again: the new answer replaces the old one. Anything else is dropped.
  assert.equal((await post("details", { start: { textSize: "200", theme: "dark", cursor: "enormous", rate: "9" } })).status, 200);
  assert.equal((await post("step", { setting: "contrast" })).json.prompt.left, "dark");
  const d = (await call(app, "GET", `/api/admin/checks/${s.id}`)).json;
  assert.deepEqual(d.check.change_words, ["text size → 200% (asked for at the start)", "colors → light on dark (asked for at the start)"]);
});
