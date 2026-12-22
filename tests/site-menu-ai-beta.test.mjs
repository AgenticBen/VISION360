// The AI beta sits in the site menu (Ben, Dec 22). Its page is behind a
// password, so it must carry the menu and point everyone else to the open tools.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

test("the site menu links to the AI beta", () => {
  assert.match(read("site/site-menu.js"), /\["\/talk\/", "AI beta"\]/);
});

test("the AI beta page has the site menu and tells people without a password where to go", () => {
  const html = read("site/talk/index.html");
  assert.match(html, /src="\/site-menu\.js"/);
  const lock = html.slice(html.indexOf('id="lock"'), html.indexOf("</form>"));
  assert.match(lock, /needs a password/);
  assert.match(lock, /href="\/assessment\/"/);
  assert.match(lock, /href="\/demo\/"/);
});
