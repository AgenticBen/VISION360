// The always-on microphone (Dec 21): the app's own voice, heard through
// speakers, is taken off the front of what the person said (site/echo-filter.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import "../site/echo-filter.js";

const strip = globalThis.V360Echo.strip;
const q = "Which is easier to read: left or right?";

test("the app's voice at the front is taken off; the person's answer stays", () => {
  assert.equal(strip("which is easier to read left or right left", q), "left");
  assert.equal(strip("which is easier to reed left or right right", q), "right", "one misheard word in the echo is allowed");
  assert.equal(strip("easier to read left or right", q), "", "only the echo: nothing left");
});

test("a short answer that is also in the question is never lost", () => {
  assert.equal(strip("left", q), "left");
  assert.equal(strip("right", q), "right");
  assert.equal(strip("pay the bill", "Read this out loud."), "pay the bill");
  assert.equal(strip("I live in Charlotte", "Do you live in Charlotte?"), "I live in Charlotte");
});
