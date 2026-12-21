// The screen check's scoring rules (server/lib/screen-check.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as C from "../server/lib/screen-check.mjs";

const words = ["apple", "house", "river", "green", "chair", "bread", "music", "phone"];
const ctx = { words, soundsLike: { bread: ["bred"] }, seed: "abc" };

// Plays the magnification test, answering right while the word is at least
// `seePx` big, and wrong (or "can't tell") below that.
function playMag(seePx, { cantTell = false } = {}) {
  const trials = [];
  for (let i = 0; i < 60; i++) {
    const out = C.next("magnification", trials, ctx);
    if (out.done) return { out, trials };
    const p = out.prompt;
    trials.push(C.cleanTrial("magnification", p.px >= seePx ? { answer: p.word } : cantTell ? { cant_tell: true } : { answer: "something else" }, p));
  }
  throw new Error("never finished");
}

test("magnification: starts big and gets smaller; a size missed twice is too small; recommended is about twice the smallest read", () => {
  assert.equal(C.next("magnification", [], ctx).prompt.px, 80, "starts big");
  const { out, trials } = playMag(34);
  assert.equal(out.result.measured_limit, "34");
  assert.equal(out.result.comfort_px, 68);
  assert.equal(out.result.recommended_value, "400", "68px needs 400% (72px)");
  assert.ok(!out.result.flags.includes("needs_magnifier_or_zoom"), "400% is enough");
  assert.deepEqual(trials.map((t) => t.px), [80, 52, 34, 22, 22, 28, 28, 34, 34], "two sizes down per right answer, two misses at a size go up one, two right there ends it");
  const tiny = playMag(12);
  assert.equal(tiny.out.result.measured_limit, "12");
  assert.equal(tiny.out.result.recommended_value, "150", "24px fits at 150% (27px)");
  assert.deepEqual(tiny.trials.map((t) => t.px), [80, 52, 34, 22, 15, 12, 12], "good eyesight: seven phrases");
  assert.deepEqual(tiny.out.result.flags.filter((f) => f !== "slow_step"), []);
  const big = playMag(100);
  assert.deepEqual(big.trials.map((t) => t.px), [80, 80, 200, 128, 100, 100], "too small at the start: goes to the largest, then back down");
  assert.equal(big.out.result.recommended_value, "400");
  assert.ok(big.out.result.flags.includes("needs_magnifier_or_zoom"), "200px is more than 400% text");
});

test("magnification: 'I can't tell' counts as a miss; can't read the largest is flagged", () => {
  const { out } = playMag(1000, { cantTell: true });
  assert.equal(out.result.measured_limit, null);
  assert.equal(out.result.tries, 4, "two tries at 80px, then two at 200px (Dec 21: it was ten)");
  assert.ok(out.result.flags.includes("could_not_read_largest"));
  assert.ok(out.result.flags.includes("needs_magnifier_or_zoom"));
  assert.equal(out.result.recommended_value, "400");
  assert.match(C.describe("magnification", out.result), /could not read the largest text \(200px\)/);
});

test("magnification: one miss gets a second try at the same size; spoken variants, other guesses and typing count", () => {
  assert.ok(C.wordMatches("I see bred", "bread", { bread: ["bred"] }));
  assert.ok(C.wordMatches("  APPLE. ", "apple"));
  assert.ok(C.wordMatches("it says house", "house"));
  assert.ok(!C.wordMatches("horse", "house"));
  const p1 = C.next("magnification", [], ctx).prompt;
  const t1 = C.cleanTrial("magnification", { answer: p1.word }, p1);
  const p2 = C.next("magnification", [t1], ctx).prompt;
  assert.equal(p2.px, 52, "one right: two sizes smaller");
  const t2 = C.cleanTrial("magnification", { answer: "nope" }, p2);
  const p3 = C.next("magnification", [t1, t2], ctx).prompt;
  assert.equal(p3.px, 52, "one miss: the same size again");
  assert.notEqual(p1.word, p2.word, "a new word each time");
  // The best guess was wrong but another guess was right: that counts.
  const t3 = C.cleanTrial("magnification", { answer: "nope", alts: ["", p3.word, 7] }, p3);
  assert.deepEqual(t3.alts, [p3.word], "only non-empty text guesses are kept");
  assert.equal(C.next("magnification", [t1, t2, t3], ctx).prompt.px, 34, "right through another guess: keeps getting smaller");
  assert.equal(C.cleanTrial("magnification", { answer: "x" }, p3).alts, undefined, "no guesses sent, none kept");
});

test("magnification: a check started on the Nov 10 growing order still adds up", () => {
  const grow = [{ px: 12, word: "apple", answer: "x" }];
  assert.equal(C.next("magnification", grow, ctx).prompt.px, 15, "a miss still moves up one size");
});

test("magnification: a check started with the first, shrinking version still adds up", () => {
  const old = [{ px: 72, word: "apple", answer: "apple" }, { px: 72, word: "house", answer: "house" }, { px: 60, word: "river", answer: "x" }, { px: 60, word: "green", answer: "y" }];
  const out = C.next("magnification", old, ctx);
  assert.equal(out.done, true);
  assert.equal(out.result.measured_limit, "72");
  const going = C.next("magnification", old.slice(0, 2), ctx);
  assert.equal(going.prompt.px, 60, "keeps shrinking");
});

test("pictures: start big and get smaller too", () => {
  const first = C.next("pictures", [], ctx).prompt;
  assert.equal(first.px, 96);
  const right = [C.cleanTrial("pictures", { answer: first.picture }, first)];
  assert.equal(C.next("pictures", right, ctx).prompt.px, 56, "two sizes smaller");
  const t = [C.cleanTrial("pictures", { cant_tell: true }, first)];
  assert.equal(C.next("pictures", t, ctx).prompt.px, 96, "one miss: the same size again");
  const grow = [{ px: 14, picture: "house", answer: "x" }];
  assert.equal(C.next("pictures", grow, ctx).prompt.px, 18, "the Nov 10 growing order still adds up");
});

test("speech rate: starts at normal, steps with faster/slower, keeps on 'keep'", () => {
  let p = C.next("speech_rate", []).prompt;
  assert.equal(p.rate, "1");
  const tr = (a) => ({ answer: a });
  assert.equal(C.next("speech_rate", [tr("slower"), tr("slower")]).prompt.rate, "0.7");
  assert.equal(C.next("speech_rate", [tr("slower"), tr("slower"), tr("faster")]).prompt.rate, "0.85");
  assert.equal(C.next("speech_rate", [tr("slower"), tr("slower"), tr("slower")]).prompt.rate, "0.7", "never below the slowest");
  assert.equal(C.next("speech_rate", [tr("faster"), tr("faster"), tr("faster")]).prompt.rate, "1.4", "never above the fastest");
  const done = C.next("speech_rate", [tr("slower"), tr("keep")]);
  assert.equal(done.done, true);
  assert.equal(done.result.recommended_value, "0.85");
  assert.equal(done.result.apply.rate, "0.85");
});

test("contrast: left-or-right pairs narrow to one scheme", () => {
  let out = C.next("contrast", []);
  assert.deepEqual([out.prompt.left, out.prompt.right], ["high", "dark"], "starts with yellow on black vs white on black");
  out = C.next("contrast", [{ answer: "right" }]);
  assert.deepEqual([out.prompt.left, out.prompt.right], ["dark", "standard"]);
  out = C.next("contrast", [{ answer: "right" }, { answer: "left" }]);
  assert.equal(out.result.recommended_value, "dark");
  assert.equal(C.next("contrast", [{ answer: "same" }, { answer: "same" }]).result.recommended_value, "high", "'same' keeps the left one");
});

test("cursor: four sizes, then four colors; can't see any changes nothing; skipped on touch devices", () => {
  const sz = (a) => ({ kind: "size", answer: a });
  const col = (a) => ({ kind: "color", answer: a });
  let out = C.next("cursor", [], ctx);
  assert.equal(out.prompt.kind, "pick_cursor_size");
  assert.deepEqual([...out.prompt.choices], ["default", "large", "xl", "xxl"]);
  out = C.next("cursor", [sz("xl")], ctx);
  assert.equal(out.prompt.kind, "pick_cursor_color");
  assert.equal(out.prompt.size, "xl");
  assert.deepEqual([...out.prompt.choices], ["black", "white", "yellow", "pink"]);
  out = C.next("cursor", [sz("xxl"), col("pink")], ctx);
  assert.equal(out.result.recommended_value, "xxl/pink");
  assert.deepEqual({ ...out.result.apply }, { cursor: "xxl", cursorColor: "pink" });
  out = C.next("cursor", [sz("default")], ctx);
  assert.equal(out.done, true, "the normal pointer can't be recolored: no color round");
  assert.deepEqual({ ...out.result.apply }, { cursor: "default" });
  out = C.next("cursor", [sz("none")], ctx);
  assert.equal(out.result.recommended_value, "not_found");
  assert.deepEqual({ ...out.result.apply }, {}, "nothing changes on the page");
  assert.ok(out.result.flags.includes("could_not_find_largest_pointer"));
  assert.equal(C.cleanTrial("cursor", { answer: "giant" }, { kind: "pick_cursor_size" }).answer, "none");
  assert.equal(C.cleanTrial("cursor", { answer: "pink" }, { kind: "pick_cursor_color", size: "xl" }).answer, "pink");
  // A check started with the first version (find the pointer, then left or right) still adds up.
  out = C.next("cursor", [sz("found"), sz("lost"), col("right"), col("right")], ctx);
  assert.equal(out.result.recommended_value, "xxl/yellow", "the old largest (128px) is now called huge");
  assert.equal(C.next("cursor", [], { ...ctx, device: { skipPointer: true } }).result.recommended_value, "not_tested");
  assert.deepEqual(C.plan({ skipPointer: true }), ["speech_rate", "magnification", "pictures", "contrast", "bold"], "screen-reader users skip the mouse and highlight tests");
  const touch = C.next("cursor", [], { ...ctx, device: { touchOnly: true } });
  assert.equal(touch.done, true);
  assert.equal(touch.result.recommended_value, "not_tested");
  assert.deepEqual(C.plan({ touchOnly: true }), ["speech_rate", "magnification", "pictures", "contrast", "bold", "highlight"]);
  assert.deepEqual(C.plan({}), ["speech_rate", "magnification", "pictures", "contrast", "cursor", "bold", "highlight"]);
});

test("phrases: numbers said as words or digits, kinds take turns", () => {
  for (const [said, shown] of [["meet at three thirty", "meet at 3:30"], ["meet at 3:30", "meet at 3:30"], ["room two fourteen", "room 214"], ["room two hundred fourteen", "room 214"], ["pay twelve dollars today", "pay $12 today"], ["doctor Lee at two", "Dr. Lee at 2"], ["bus at ten fifteen", "bus at 10:15"], ["best by May four", "best by May 4"], ["twelve Oak Street", "12 Oak Street"], ["save five dollars now", "save $5 now"]]) {
    assert.ok(C.phraseMatches(said, shown), `"${said}" reads "${shown}"`);
  }
  assert.ok(!C.phraseMatches("take three pills", "take 2 pills"), "a wrong number is wrong");
  assert.ok(!C.phraseMatches("meet at four", "meet at 3:30"));
  const phrases = [{ text: "pay the bill", kind: "everyday" }, { text: "feed the dog", kind: "everyday" }, { text: "room 214", kind: "numbers" }, { text: "take 2 pills", kind: "numbers" }, { text: "exit only", kind: "labels" }, { text: "12 Oak Street", kind: "places" }];
  const list = C.phraseList({ phrases, seed: "abc" });
  assert.equal(list.length, phrases.length);
  const kindOf = (t) => phrases.find((p) => p.text === t).kind;
  assert.equal(new Set(list.slice(0, 4).map(kindOf)).size, 4, "the first four are one of each kind");
  assert.deepEqual(C.phraseList({ phrases: ["a b", "c d"], seed: "x" }).sort(), ["a b", "c d"], "plain strings still work");
});

test("bold, struggle flags, codes and the trial limit", () => {
  assert.equal(C.next("bold", [{ answer: "right" }]).result.apply.bold, "on");
  assert.equal(C.next("bold", [{ answer: "left" }]).result.apply.bold, "off");
  const r = C.next("contrast", [{ answer: "left", repeats: 2 }, { answer: "left", repeats: 2, ms: 200000 }]).result;
  assert.ok(r.flags.includes("asked_to_repeat_often"));
  assert.ok(r.flags.includes("slow_step"));
  const code = C.newCode(() => 0.5);
  assert.match(code, /^[a-z]+ \d{3} [a-z]+$/);
  assert.equal(C.normalizeCode(code.toUpperCase().replace(/ /g, "-")), code);
  assert.equal(C.normalizeCode("Maple 472 River"), "maple 472 river");
  assert.equal(C.normalizeCode("maple472river"), "maple 472 river");
  assert.equal(C.normalizeCode("banana 47 river"), null);
  const many = Array.from({ length: 40 }, () => ({ answer: "faster" }));
  assert.equal(C.next("speech_rate", many).done, true, "never runs forever");
  assert.equal(C.cleanTrial("contrast", { answer: "left", ms: 12.7 }, { left: "high", right: "dark" }).ms, 13, "whole milliseconds");
  assert.throws(() => C.next("nope", []));
});

test("describe gives plain words for staff and the results page", () => {
  assert.match(C.describe("magnification", { recommended_value: "400", measured_limit: "40" }), /400%.*40px.*80px.*extra zoom/);
  assert.match(C.describe("contrast", { recommended_value: "high" }), /high contrast/);
  assert.match(C.describe("cursor", { recommended_value: "large/white" }), /large \(64px\), white/);
  assert.match(C.describe("cursor", { recommended_value: "xxl/pink" }), /huge \(128px\), pink/);
  assert.match(C.describe("speech_rate", { recommended_value: "1" }), /1x/);
});

// ------------------------------------------------- Vision Assessment additions
test("phrases: read aloud, main words count, small slips allowed", () => {
  assert.ok(C.phraseMatches("find my glasses", "find my glasses"));
  assert.ok(C.phraseMatches("Find glasses.", "find my glasses"), "small words don't count");
  assert.ok(C.phraseMatches("pay the bell", "pay the bill"), "one letter off in a longer word is fine");
  assert.ok(!C.phraseMatches("pay the rent", "pay the bill"));
  assert.ok(C.phraseMatches("the water plants", "water the plants"), "order doesn't matter");
  assert.ok(C.phraseMatches("turn the light", "turn on the light"));
  assert.ok(!C.phraseMatches("", "pay the bill"));
  assert.ok(C.phraseMatches("apple", "apple"), "a single word still works");
});

test("magnification shows phrases when the wording has them", () => {
  const phrases = ["call my sister", "pay the bill", "open the mail", "feed the dog"];
  const c2 = { ...ctx, phrases };
  const trials = [];
  for (let i = 0; i < 60; i++) {
    const r = C.next("magnification", trials, c2);
    if (r.done) { assert.equal(r.result.measured_limit, "28", "24px is not on the ladder: the first size at or above it"); assert.equal(r.result.recommended_value, "400"); return; }
    assert.ok(phrases.includes(r.prompt.word), "a phrase is shown");
    trials.push(C.cleanTrial("magnification", r.prompt.px >= 24 ? { answer: r.prompt.word } : { cant_tell: true }, r.prompt));
  }
  assert.fail("the test never ended");
});

test("pictures: a staircase over house, apple, circle and square", () => {
  assert.ok(C.pictureMatches("it's a house", "house"));
  assert.ok(C.pictureMatches("ball", "circle"));
  assert.ok(C.pictureMatches("box", "square"));
  assert.ok(!C.pictureMatches("a house or a circle", "house"), "naming two pictures is a guess");
  assert.ok(!C.pictureMatches("apple", "house"));
  const play = (seePx) => {
    const trials = [];
    for (let i = 0; i < 60; i++) {
      const r = C.next("pictures", trials, ctx);
      if (r.done) return r.result;
      assert.ok(C.PICTURES.includes(r.prompt.picture));
      trials.push(C.cleanTrial("pictures", r.prompt.px >= seePx ? { answer: r.prompt.picture } : { cant_tell: true }, r.prompt));
    }
    assert.fail("the test never ended");
  };
  const a = play(36);
  assert.equal(a.measured_limit, "36");
  assert.equal(a.recommended_value, "72");
  assert.deepEqual(a.apply, {}, "pictures change nothing on the page");
  const b = play(1000);
  assert.equal(b.measured_limit, null);
  assert.ok(b.flags.includes("could_not_see_largest_picture"));
  assert.ok(C.needsAttention([{ flags: b.flags }]));
  assert.match(C.describe("pictures", a), /36px.*72px/);
  assert.match(C.describe("pictures", b), /could not recognize/);
});

test("word highlighting: plain or lit up, skipped for screen readers", () => {
  let out = C.next("highlight", [], ctx);
  assert.equal(out.prompt.kind, "pair_highlight");
  assert.deepEqual([out.prompt.left, out.prompt.right], ["off", "on"]);
  out = C.next("highlight", [C.cleanTrial("highlight", { answer: "right" }, out.prompt)], ctx);
  assert.deepEqual({ ...out.result.apply }, { highlight: "on" });
  assert.match(C.describe("highlight", out.result), /on, each word lights up/);
  assert.equal(C.next("highlight", [{ answer: "same" }], ctx).result.recommended_value, "off", "'same' keeps plain text");
  assert.equal(C.next("highlight", [], { ...ctx, device: { skipPointer: true } }).result.recommended_value, "not_tested");
});
