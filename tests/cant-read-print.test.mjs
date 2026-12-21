// A way through for people who can't read letters (Dec 21 live test): "I
// can't read print" goes to the pictures, and nobody sits through ten misses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { makeApp, call } from "./helpers.mjs";
import * as check from "../server/lib/screen-check.mjs";

const box = vm.createContext({});
vm.runInContext(readFileSync("site/voice-commands.js", "utf8"), box);
const cantRead = box.V360Commands.cantReadPrint;
const content = JSON.parse(readFileSync("site/data/screen-check.json", "utf8"));
const ctx = { phrases: ["pay the bill", "feed the dog", "lock the door"], seed: "s" };

test("reading at all is told apart from this one phrase", () => {
  for (const t of ["I can't read print", "I cannot read letters", "I don't read print", "I can't read at all", "I never learned to read", "I can't read anything", "I read braille", "I'm blind"]) assert.equal(cantRead(t), true, t);
  for (const t of ["I can't read it", "I can't read that one", "I can't tell", "I can't see it", "pay the bill", ...content.phrases.map((p) => p.text)]) assert.equal(cantRead(t), false, t);
});

function run(setting, seePx) {
  const trials = [];
  for (;;) {
    const r = check.next(setting, trials, ctx);
    if (r.done) return { r: r.result, px: trials.map((t) => t.px) };
    const ok = r.prompt.px >= seePx;
    trials.push(check.cleanTrial(setting, ok ? { answer: r.prompt.word || r.prompt.picture } : { cant_tell: true }, r.prompt));
  }
}

test("nothing read at the first size goes straight to the largest: four misses, not ten", () => {
  assert.deepEqual(run("magnification", 9999).px, [80, 80, 200, 200]);
  assert.deepEqual(run("pictures", 9999).px, [96, 96, 200, 200]);
});

test("someone who needs very big text still gets the right size", () => {
  for (const [see, want] of [[200, "200"], [160, "160"], [128, "128"], [100, "100"], [81, "100"]]) {
    const { r, px } = run("magnification", see);
    assert.equal(r.measured_limit, want, `sees ${see}px: ${px}`);
  }
  assert.deepEqual(run("magnification", 34).px.slice(0, 4), [80, 52, 34, 22], "others are unchanged");
});

test("the way out is said again after two misses with nothing read", () => {
  const miss = { word: "x y", px: 80, cant_tell: true };
  assert.equal(check.next("magnification", [miss], ctx).prompt.stuck, undefined);
  assert.equal(check.next("magnification", [miss, miss], ctx).prompt.stuck, true);
});

test("I can't read print: reading ends, text comparisons are skipped, staff are told", async () => {
  const app = await makeApp();
  await call(app, "PUT", "/api/admin/settings", { features: { screenCheck: true } });
  const s = (await call(app, "POST", "/api/check/start", { device: { type: "tablet", os: "ios" } })).json;
  const h = { authorization: "Bearer " + s.token };
  const post = (sub, body) => call(app, "POST", `/api/check/${s.id}/${sub}`, body, h);
  await post("step", { setting: "magnification" });
  const r = (await post("trial", { setting: "magnification", trial: { no_print: true } })).json;
  assert.equal(r.done, true);
  assert.deepEqual(r.result.apply, {}, "the page's text size is left alone");
  assert.equal((await post("step", { setting: "pictures" })).json.prompt.kind, "picture");
  for (const setting of ["bold", "highlight"]) {
    const b = (await post("step", { setting })).json;
    assert.equal(b.result.recommended_value, "not_tested", setting);
  }
  const mine = (await call(app, "GET", `/api/check/${s.id}`, undefined, h)).json.check;
  assert.equal(mine.steps.find((x) => x.setting === "bold").done, true, "kept as done, so carrying on doesn't stop there");
  const d = (await call(app, "GET", `/api/admin/checks/${s.id}`)).json;
  assert.match(d.case_note, /Text size: not measured, print can't be read/);
  assert.match(d.case_note, /Noticed: .*can't read print/);
  assert.equal(check.needsAttention([{ flags: ["cannot_read_print"] }]), true);
  // Going back to reading clears it.
  await post("back", { setting: "magnification" });
  assert.equal((await post("step", { setting: "magnification" })).json.prompt.kind, "word");
});

test("on a phone, no word is too wide for the screen, and the sizes stop where words still fit", () => {
  const device = { type: "phone", screenW: 375 };
  const real = { phrases: content.phrases, soundsLike: content.sounds_like, device };
  assert.equal(check.textLadder(device).at(-1), 128);
  assert.equal(check.textLadder({ screenW: 820 }).at(-1), 200, "an iPad has room for the largest");
  assert.equal(check.textLadder({ screenW: 1280, viewW: 375 }).at(-1), 128, "a narrow window on a big screen");
  assert.equal(check.textLadder({}).at(-1), 200);
  for (const seed of ["a", "b", "c", "d"]) for (const see of [12, 60, 100, 128, 9999]) {
    const trials = [];
    for (;;) {
      const r = check.next("magnification", trials, { ...real, seed });
      if (r.done) { assert.equal(r.result.measured_limit, see > 128 ? null : String(check.LADDER_UP.find((p) => p >= see)), `${seed} ${see}`); break; }
      const { px, word } = r.prompt;
      assert.ok(Math.max(...word.split(" ").map((w) => w.length)) * 0.6 * px + 60 <= 375, `${word} at ${px}px`);
      assert.ok(!trials.length || trials.at(-1).word !== word, "never the same phrase twice running");
      trials.push(check.cleanTrial("magnification", px >= see ? { answer: word } : { cant_tell: true }, r.prompt));
    }
  }
});
