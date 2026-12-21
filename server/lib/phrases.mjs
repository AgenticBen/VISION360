// The assistant's fixed lines (site/voice-phrases.js, shared with the page,
// and the screen check's lines in site/data/screen-check.json).
// Only these exact lines may be voiced by /api/tts-phrase, so it can't be used
// to turn arbitrary text into speech.
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { ROOT_DIR } from "./corpus.mjs";

let cached = null;
export function voicePhrases() {
  if (cached) return cached;
  const code = readFileSync(path.join(ROOT_DIR, "site", "voice-phrases.js"), "utf8");
  const ctx = vm.createContext({});
  vm.runInContext(code, ctx, { timeout: 1000 });
  const P = ctx.V360_PHRASES;
  const allowed = new Set(P.all());
  // The screen check's fixed lines (site/data/screen-check.json).
  const sc = JSON.parse(readFileSync(path.join(ROOT_DIR, "site", "data", "screen-check.json"), "utf8"));
  for (const [k, line] of Object.entries(sc.say || {})) {
    if (k === "deviceAsk") for (const name of Object.values(sc.deviceNames || {})) allowed.add(line.replace("{device}", name));
    else allowed.add(line);
  }
  if (sc.say && sc.say.magIntro) allowed.add(sc.say.magIntro + " " + sc.say.magWord);
  // Device setup steps are read one at a time.
  for (const [os, g] of Object.entries(sc.guides || {})) {
    if (os.startsWith("_")) continue;
    for (const [k, steps] of Object.entries(g)) if (Array.isArray(steps)) steps.forEach((x) => allowed.add(x));
  }
  cached = { P, allowed };
  return cached;
}

// The words the Vision Assessment's results page can contain, apart from the
// person's own results: its fixed wording, the organizations it may suggest,
// and the page's own labels. The results read-out may use the natural voice
// only for lines made of these words and the words of that person's results
// (api.mjs, /api/check/:id/tts), so it can't voice arbitrary text.
let vocab = null;
export function wordsOf(t) { return String(t || "").toLowerCase().match(/[a-z0-9]+/g) || []; }
export function resultsVocabulary() {
  if (vocab) return vocab;
  const files = [["site", "data", "screen-check.json"], ["site", "data", "organizations.json"], ["site", "screen-check", "check.js"], ["site", "screen-check", "index.html"]];
  vocab = new Set();
  for (const f of files) { try { for (const w of wordsOf(readFileSync(path.join(ROOT_DIR, ...f), "utf8"))) vocab.add(w); } catch (e) { /* missing file: fewer words */ } }
  return vocab;
}
