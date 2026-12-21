// Editing the full-screen test's wording from admin: only spoken lines and
// reading phrases change, bad wording is refused with reasons, and a publish
// commits only site/data/screen-check.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeApp, call } from "./helpers.mjs";
import { applyWording } from "../server/lib/test-wording.mjs";

const content = JSON.parse(readFileSync("site/data/screen-check.json", "utf8"));

test("good edits apply; nothing else in the file changes", () => {
  const r = applyWording(content, { say: { readNext: "Please read this out loud." } });
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.changed, ["say.readNext"]);
  assert.equal(r.next.say.readNext, "Please read this out loud.");
  assert.deepEqual({ ...r.next, say: content.say }, content);
});

test("bad edits are refused with a reason", () => {
  const p = (body) => applyWording(content, body).problems.map((x) => x.where + ": " + x.message).join("\n");
  assert.match(p({ say: { nope: "x" } }), /nope: There's no spoken line/);
  assert.match(p({ say: { readNext: "  " } }), /readNext: This line can't be empty/);
  assert.match(p({ say: { deviceAsk: "Is that your device?" } }), /deviceAsk: Keep \{device\}/);
  assert.match(p({ say: { readNext: "<b>Read</b>" } }), /Leave out < and >/);
  const ph = content.phrases.slice();
  assert.match(p({ phrases: [...ph, { text: "go back", kind: "everyday" }] }), /sounds like a spoken command/);
  assert.match(p({ phrases: [...ph, { text: "ten dollars", kind: "numbers" }] }), /has no digits/);
  assert.match(p({ phrases: [...ph, { text: ph[0].text, kind: ph[0].kind }] }), /listed twice/);
  assert.match(p({ phrases: [...ph, { text: "please remember to buy the milk today", kind: "everyday" }] }), /too long/);
  assert.match(p({ phrases: ph.filter((x) => x.kind !== "places") }), /at least 3 places/);
  assert.match(p({ phrases: [...ph, { text: "new thing", kind: "other" }] }), /pick a kind/);
});

test("publish over the API: staff, checks, one file, change log", async () => {
  const app = await makeApp();
  let r = await call(app, "GET", "/api/admin/test-wording");
  assert.equal(r.status, 200);
  assert.equal(r.json.say.readNext, content.say.readNext);
  r = await call(app, "POST", "/api/admin/test-wording/check", { say: { deviceAsk: "Right device?" } });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, false);
  r = await call(app, "POST", "/api/admin/test-wording/publish", { say: { deviceAsk: "Right device?" } });
  assert.equal(r.status, 400);
  assert.ok(r.json.details.some((d) => d.where === "deviceAsk"));
  r = await call(app, "POST", "/api/admin/test-wording/publish", {});
  assert.equal(r.status, 400);
  r = await call(app, "POST", "/api/admin/test-wording/publish", { say: { readNext: "Please read this out loud." }, name: "Ben", note: "Softer" });
  assert.equal(r.status, 200);
  assert.equal(r.json.version, content.version + 1);
  assert.deepEqual(r.json.changed, ["say.readNext"]);
  r = await call(app, "GET", "/api/admin/test-wording");
  assert.equal(r.json.say.readNext, "Please read this out loud.");
  const log = await app.ctx.requests.changelog();
  assert.ok(log.some((e) => /Full-screen test wording v2 published/.test(e.title)));
  // The repository's own file is untouched by a local publish.
  assert.equal(JSON.parse(readFileSync("site/data/screen-check.json", "utf8")).say.readNext, content.say.readNext);
});

test("changes need the same site", async () => {
  const app = await makeApp();
  const r = await call(app, "POST", "/api/admin/test-wording/publish", { say: { readNext: "x y" } }, { origin: "https://evil.example" });
  assert.equal(r.status, 403);
});

test("the wording as it stands passes the editor's own checks", () => {
  assert.deepEqual(applyWording(content, { say: content.say, phrases: content.phrases }).problems, []);
});
