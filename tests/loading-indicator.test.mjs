// The "coming into focus" loading indicator: the eye is decoration next to
// visible words, it holds still for reduced motion, and its pieces exist.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = (f) => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const PAGES = ["site/directory/index.html", "admin/index.html", "admin/workflows/index.html",
  "admin/workflows/edit/index.html", "admin/requests/index.html", "admin/outreach/index.html"];

test("every loader pairs a hidden eye with visible loading words", () => {
  for (const f of PAGES) {
    const html = read(f);
    const loaders = html.match(/<span class="v360-loading[^"]*">.*?<\/span><\/span>/g) || [];
    assert.ok(loaders.length, f + " has a loader");
    for (const l of loaders) {
      assert.match(l, /<span class="v360-eye" aria-hidden="true"><\/span>/, f);
      assert.match(l, /<span>Loading[^<]*…<\/span>/, f);
    }
    assert.match(html, /\/brand\/brand\.css/, f + " loads the loader styles");
  }
});

test("the loader waits before showing, and holds still under reduced motion", () => {
  const css = read("site/brand/brand.css");
  assert.match(css, /\.v360-eye \{[^}]*opacity: 0; animation: v360-focus 3s \.4s/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\.v360-eye, \.v360-eye::before, \.v360-eye::after \{ animation: none; opacity: 1; \}/);
  for (const p of ["eye-half-green", "eye-half-blue", "eye-pupil"]) {
    assert.ok(existsSync(new URL(`../site/brand/${p}.png`, import.meta.url)), p);
    assert.match(css, new RegExp(`/brand/${p}\\.png`));
  }
});
