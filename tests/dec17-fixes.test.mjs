// Fixes before the Dec 17 in-person test (PRD-05): standard colors by
// default, a friendlier welcome, screen reader mode, and answers in
// everyday words or by number.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeApp, startSession, talker } from "./helpers.mjs";
import { interpretAnswer } from "../server/lib/understand.mjs";
import { voicePhrases } from "../server/lib/phrases.mjs";
import "../site/display-settings.js";

const flow = JSON.parse(readFileSync(new URL("../site/data/assessment.json", import.meta.url), "utf8"));
const Q = (id) => flow.questions.find((q) => q.id === id);
const value = (text, id, ctx = {}) => { const r = interpretAnswer(text, Q(id), ctx); return r.kind === "answer" ? r.value : r.kind; };

test("the assistant pages open in standard colors at 100% (Dec 21), and an old untouched default resets once", () => {
  for (const f of ["site/demo/index.html", "site/index.html"]) {
    const html = readFileSync(new URL("../" + f, import.meta.url), "utf8");
    assert.match(html, /data-default-size="100" data-default-theme="standard"/, f);
    assert.match(html, /<html lang="en" data-textsize="100"/, f);
    assert.doesNotMatch(html, /data-theme="high"/, f);
  }
  assert.match(readFileSync(new URL("../site/demo/demo.js", import.meta.url), "utf8"), /textSize: "100", theme: "standard"/);
  const D = globalThis.V360DisplayCore;
  assert.equal(D.isOldAssistantDefault({ textSize: "150", theme: "high" }), true);
  assert.equal(D.isOldAssistantDefault({ textSize: "150", theme: "high", cursor: "default", cursorColor: "black", bold: "off", highlight: "off" }), true);
  assert.equal(D.isOldAssistantDefault({ textSize: "200", theme: "high" }), false, "a real choice stays");
  assert.equal(D.isOldAssistantDefault({ textSize: "150", theme: "high", cursor: "xl" }), false, "a real choice stays");
  assert.equal(D.isOldAssistantDefault(null), false);
});

test("the welcome says who it is and offers display help or just talking, without describing the display", () => {
  const { P, allowed } = voicePhrases();
  const w = P.welcome(P.ASKS.demo, "150", "standard");
  assert.match(w, /^Hi, I'm the Resource Assistant\. Would you like help changing the text size or colors, or would you like to just talk with me about the services available\?/);
  assert.doesNotMatch(w, /text is|contrast/);
  assert.match(w, /screen reader/);
  for (const k of ["demo", "assessment"]) assert.ok(allowed.has(P.welcome(P.ASKS[k])), k);
  for (const s of P.SIZES) for (const t of P.THEMES) assert.ok(allowed.has(P.displayHelp(s, t)));
  assert.ok(allowed.has(P.voice.on) && allowed.has(P.listening) && allowed.has(P.notReady));
  assert.doesNotMatch(P.listening + P.notReady, /contrast/);
});

test("the page has a screen reader button, and screen reader mode stops the voice and the microphone", () => {
  const html = readFileSync(new URL("../site/demo/index.html", import.meta.url), "utf8");
  assert.match(html, /id="start-sr"[^>]*>I use a screen reader/);
  const js = readFileSync(new URL("../site/demo/demo.js", import.meta.url), "utf8");
  assert.match(js, /settings\.screenReader = true; settings\.readAloud = false; settings\.announce = true;/);
  assert.match(js, /pre\.speaking \|\| settings\.screenReader\) return;/, "no listening on the start screen in screen reader mode");
  assert.match(js, /function announceReply\(text\) \{ if \(!speaksAloud\(\)\) announce\(text\); \}/, "a reply is spoken or announced, never both");
});

test("everyday how-often words are understood on every often/sometimes/never question", () => {
  for (const id of ["loneliness", "transport_barrier", "utilities", "food_worry"]) {
    assert.equal(value("a lot", id), "often", id);
    assert.equal(value("all the time", id), "often", id);
    assert.equal(value("now and then", id), "sometimes", id);
    assert.equal(value("not a lot", id), "sometimes", id);
    assert.equal(value("not really", id), "never", id);
  }
});

test("after a miss the choices are read as a numbered list, and a number answers", async () => {
  assert.equal(value("3", "loneliness"), "unclear", "a bare number needs the list first");
  assert.equal(value("3", "loneliness", { attempts: 1 }), "never");
  assert.equal(value("two", "utilities", { attempts: 1 }), "sometimes");
  assert.deepEqual(value("2 and 8", "goals", { attempts: 1 }), ["work", "recreation"]);
  assert.equal(value("9", "loneliness", { attempts: 1 }), "unclear");

  const app = await makeApp();
  const s = await startSession(app);
  const say = talker(app, s);
  await say("just ask me the questions");
  await say("it's for me");
  let r = await say("Mecklenburg");
  assert.equal(r.turn.question.id, "goals");
  r = await say("purple elephants");
  assert.match(r.turn.text, /You can say a number\. 1, .*2, .*8, /);
  r = await say("2");
  assert.deepEqual(r.state.answers.find((a) => a.questionId === "goals").value, ["work"]);
});

test("everyday words for the eight help areas", () => {
  assert.deepEqual(value("a job", "goals"), ["work"]);
  assert.deepEqual(value("I'd like to get my eyes checked", "goals"), ["eye_care"]);
  assert.deepEqual(value("hobbies like tandem biking", "goals"), ["recreation"]);
  assert.deepEqual(value("make friends", "goals"), ["meeting_people"]);
});
