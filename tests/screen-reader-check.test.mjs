// The Vision Assessment with VoiceOver (or another screen reader) running.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { makeApp, call } from "./helpers.mjs";

const box = vm.createContext({});
vm.runInContext(readFileSync("site/voice-commands.js", "utf8"), box);
const uses = box.V360Commands.usesScreenReader;
const content = JSON.parse(readFileSync("site/data/screen-check.json", "utf8"));

test("saying which screen reader you use is understood, and nothing read aloud sounds like it", () => {
  for (const t of ["I use VoiceOver", "voice over", "I use a screen reader", "I'm using JAWS", "TalkBack", "NVDA"]) assert.equal(uses(t), true, t);
  for (const t of ["I don't use a screen reader", "ready", "big text", ...content.phrases.map((p) => p.text)]) assert.equal(uses(t), false, t);
  for (const [k, line] of Object.entries(content.say)) if (k !== "screenReader") assert.equal(uses(line), false, `say.${k} would switch the voice off if the microphone heard it`);
});

test("switching part way changes which tests are left and keeps what's done; switching back restores them", async () => {
  const app = await makeApp();
  await call(app, "PUT", "/api/admin/settings", { features: { screenCheck: true } });
  const s = (await call(app, "POST", "/api/check/start", { device: { type: "tablet", os: "ios" } })).json;
  const h = { authorization: "Bearer " + s.token };
  const post = (sub, body) => call(app, "POST", `/api/check/${s.id}/${sub}`, body, h);
  await post("trial", { setting: "speech_rate", trial: { answer: "keep" } });
  await post("skip", { setting: "magnification" });
  const on = (await post("details", { device: { ...s.device, skipPointer: true } })).json.check;
  assert.deepEqual(on.plan, ["magnification", "pictures", "contrast", "bold"]);
  assert.deepEqual(on.steps.map((x) => x.done), [true, false, false, false]);
  const off = (await post("details", { device: { ...s.device, skipPointer: false } })).json.check;
  assert.deepEqual(off.plan, s.plan);
  assert.equal(off.steps[0].done, true, "the speed they chose is still there");
});
