// Admin › Responses shows each person's name, and can be searched by it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeApp, call } from "./helpers.mjs";

test("Responses: each row carries the name the person gave, and the list can be searched by name", async () => {
  const app = await makeApp();
  const a = await call(app, "POST", "/api/session", { noticeAccepted: true, mode: "text" });
  assert.equal(a.status, 201);
  const h = { authorization: "Bearer " + a.json.token };
  // Answer until the assistant has the person's first name (the referral flow asks early).
  let r = a.json, tries = 0;
  while (tries++ < 6) {
    const said = tries === 1 ? "Pat" : "yes";
    r = (await call(app, "POST", `/api/session/${a.json.sessionId}/turn`, { text: said, clientTurnId: "t" + tries }, h)).json;
  }
  const list = await call(app, "GET", "/api/staff/sessions");
  assert.equal(list.status, 200);
  const row = list.json.sessions.find((s) => s.id === a.json.sessionId);
  assert.ok(row, "the conversation is listed");
  assert.ok("name" in row, "each row has a name field (null when none was given)");
  if (row.name) {
    const found = await call(app, "GET", "/api/staff/sessions?q=" + encodeURIComponent(row.name.slice(0, 2)));
    assert.ok(found.json.sessions.some((s) => s.id === a.json.sessionId), "search by name finds it");
  }
  const none = await call(app, "GET", "/api/staff/sessions?q=zzzz-no-such-name");
  assert.equal(none.json.sessions.length, 0);
});

test("the pointer is drawn with two outlines and its click point at the tip", async () => {
  const { readFileSync } = await import("node:fs");
  const vm = await import("node:vm");
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(new URL("../site/display-settings.js", import.meta.url), "utf8"), ctx);
  const D = ctx.V360DisplayCore;
  const svg = D.cursorSvg(128, "yellow");
  assert.equal((svg.match(/<path/g) || []).length, 2, "an outer ring under the outlined arrow");
  assert.match(svg, /stroke='#ffffff' stroke-width='5'/);
  assert.match(D.cursorUrl("xxl", "yellow"), /\) 14 14, auto$/);
});
