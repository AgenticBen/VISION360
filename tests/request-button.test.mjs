// The round "Request a change" button is for the admin only: no public page
// loads it (Ben, Dec 22), every admin page with it still does.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const files = (dir) => readdirSync(new URL(`../${dir}/`, import.meta.url), { recursive: true })
  .map(String).filter((f) => f.endsWith(".html")).map((f) => `${dir}/${f}`);
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("no public page loads the request button", () => {
  assert.deepEqual(files("site").filter((f) => read(f).includes("request-button.js")), []);
});

test("the admin dashboard and Requests page still load it", () => {
  for (const f of ["admin/index.html", "admin/requests/index.html"]) assert.match(read(f), /\/request-button\.js/);
});
