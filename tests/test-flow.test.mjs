// Workflows > See the steps: the full-screen test laid out for staff. It must
// match what the live test runs: the order from plan(), every spoken line from
// the wording file, every screen title from check.js, and size examples played
// through the real scoring rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeApp, call } from "./helpers.mjs";
import { testFlow } from "../server/lib/test-flow.mjs";
import * as check from "../server/lib/screen-check.mjs";

const content = JSON.parse(readFileSync("site/data/screen-check.json", "utf8"));
const checkJs = readFileSync("site/screen-check/check.js", "utf8");

test("steps follow the live order, and every line and title exists", () => {
  const f = testFlow(content);
  const tests = f.stages.filter((s) => s.part === "test").map((s) => s.id);
  assert.deepEqual(tests, check.plan({}));
  assert.deepEqual(f.stages.map((s) => s.part).filter((p, i, a) => p !== a[i - 1]), ["before", "test", "after"]);
  for (const s of f.stages) {
    for (const l of s.lines) assert.equal(typeof l.text, "string", `${s.id}: say.${l.key} is missing from the wording file`);
    for (const t of s.screens) assert.ok(checkJs.includes(`"${t}"`), `${s.id}: screen title "${t}" is not in check.js`);
  }
  assert.deepEqual(f.devices.map((d) => d.tests.length), [check.plan({}).length, check.plan({ touchOnly: true }).length, check.plan({ skipPointer: true }).length]);
  assert.equal(f.phrases.length, content.phrases.length);
});

test("size examples are real runs that start big and end with a result", () => {
  const f = testFlow(content);
  const mag = f.stages.find((s) => s.id === "magnification");
  assert.equal(mag.start, check.START_PX);
  for (const ex of mag.examples) {
    assert.equal(ex.shown[0].px, check.START_PX);
    assert.match(ex.result, /^Text size \d+%/);
  }
  // Reads 34px and up: the run ends on two right answers at 34px.
  const at34 = mag.examples.find((e) => /34px/.test(e.label));
  assert.deepEqual(at34.shown.slice(-2), [{ px: 34, right: true }, { px: 34, right: true }]);
  const pic = f.stages.find((s) => s.id === "pictures");
  assert.equal(pic.examples[0].shown[0].px, check.PICTURE_START_PX);
});

test("the API serves it to staff only", async () => {
  const app = await makeApp({ V360_ADMIN_SIGNIN: "on" });
  await app.ctx.settings.setPassword("test-admin-pass-1");
  let r = await call(app, "GET", "/api/admin/test-flow");
  assert.equal(r.status, 401);
  r = await call(app, "GET", "/admin/workflows/test/");
  assert.equal(r.status, 302);
  const open = await makeApp();
  r = await call(open, "GET", "/api/admin/test-flow");
  assert.equal(r.status, 200);
  assert.equal(r.json.stages.length, testFlow(content).stages.length);
  r = await call(open, "GET", "/admin/workflows/test/");
  assert.equal(r.status, 200);
  assert.match(String(r.raw), /Full-screen test: the steps/);
});
