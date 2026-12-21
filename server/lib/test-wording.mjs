// Editing the full-screen test's wording from the admin: the spoken lines
// ("say") and the reading phrases in site/data/screen-check.json. Nothing
// else in the file can change here, and the scoring rules stay in code.
//
// Publishing works like a workflow publish: hosted with GitHub it opens a
// pull request from a publish/* branch, which the publish workflow merges
// once `npm run verify` passes; Vercel then deploys main. Locally it commits
// to the admin store's main.
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { ROOT_DIR } from "./corpus.mjs";

export const WORDING_FILE = "site/data/screen-check.json";
export const PHRASE_KINDS = ["everyday", "numbers", "labels", "places"];
const MAX_LINE = 600;
const MAX_PHRASE = 40;
const MIN_PER_KIND = 3;
const MAX_PHRASES = 80;

// The same command parser the test runs, so a phrase can't be one.
let commands = null;
function parseCommand(t) {
  if (!commands) {
    const ctx = vm.createContext({});
    vm.runInContext(readFileSync(path.join(ROOT_DIR, "site", "voice-commands.js"), "utf8"), ctx);
    commands = ctx.V360Commands;
  }
  return commands.parse(t);
}

const clean = (s) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
const placeholders = (s) => (String(s).match(/\{[a-z]+\}/gi) || []).sort().join(",");
const problem = (where, message) => ({ where, message });

// Checks proposed wording against the current file. Returns { problems,
// next } where next is the whole file with the changes applied.
export function applyWording(current, { say = {}, phrases } = {}) {
  const problems = [];
  const next = JSON.parse(JSON.stringify(current));
  const changed = [];
  if (say && typeof say === "object") {
    for (const [key, raw] of Object.entries(say)) {
      if (!Object.prototype.hasOwnProperty.call(current.say, key)) { problems.push(problem(key, "There's no spoken line with this name.")); continue; }
      const text = clean(raw);
      if (!text) problems.push(problem(key, "This line can't be empty."));
      else if (text.length > MAX_LINE) problems.push(problem(key, `Keep it under ${MAX_LINE} characters.`));
      else if (/[<>]/.test(text)) problems.push(problem(key, "Leave out < and >."));
      else if (placeholders(text) !== placeholders(current.say[key])) problems.push(problem(key, `Keep ${placeholders(current.say[key]) || "no {placeholders}"} exactly as written; the test fills it in.`));
      if (text && text !== current.say[key]) { next.say[key] = text; changed.push("say." + key); }
    }
  }
  if (phrases !== undefined) {
    if (!Array.isArray(phrases)) problems.push(problem("phrases", "Phrases must be a list."));
    else {
      const list = phrases.map((p) => ({ text: clean(p && p.text), kind: clean(p && p.kind) })).filter((p) => p.text);
      const seen = new Set();
      list.forEach((p, i) => {
        const at = `phrases.${i}`;
        const words = p.text.split(" ").length;
        if (!PHRASE_KINDS.includes(p.kind)) problems.push(problem(at, `"${p.text}": pick a kind (${PHRASE_KINDS.join(", ")}).`));
        if (p.text.length > MAX_PHRASE || words > 5) problems.push(problem(at, `"${p.text}" is too long. Keep phrases to 2 to 4 short words.`));
        if (/[<>{}]/.test(p.text)) problems.push(problem(at, `"${p.text}": leave out < > { }.`));
        if (p.kind === "numbers" && !/\d/.test(p.text)) problems.push(problem(at, `"${p.text}" is in Numbers but has no digits.`));
        if (parseCommand(p.text)) problems.push(problem(at, `"${p.text}" sounds like a spoken command, so reading it aloud would change a setting.`));
        const k = p.text.toLowerCase();
        if (seen.has(k)) problems.push(problem(at, `"${p.text}" is listed twice.`));
        seen.add(k);
      });
      if (list.length > MAX_PHRASES) problems.push(problem("phrases", `Keep it to ${MAX_PHRASES} phrases or fewer.`));
      for (const kind of PHRASE_KINDS) {
        if (list.filter((p) => p.kind === kind).length < MIN_PER_KIND) problems.push(problem("phrases", `Keep at least ${MIN_PER_KIND} ${kind} phrases.`));
      }
      if (JSON.stringify(list) !== JSON.stringify(current.phrases)) { next.phrases = list; changed.push("phrases"); }
    }
  }
  return { problems, next, changed };
}

export function createTestWording({ gh, requests }) {
  async function current() {
    const r = await gh.readText("main", WORDING_FILE);
    if (!r) throw Object.assign(new Error("The wording file wasn't found."), { status: 500 });
    return JSON.parse(r.text);
  }
  return {
    async get() {
      const c = await current();
      return { say: c.say, phrases: c.phrases, kinds: PHRASE_KINDS, version: c.version, status: c.status };
    },
    check: async (body) => applyWording(await current(), body),
    async publish(body, { name, note } = {}) {
      const cur = await current();
      const { problems, next, changed } = applyWording(cur, body);
      if (problems.length) throw Object.assign(new Error("Some wording needs fixing first."), { status: 400, details: problems });
      if (!changed.length) throw Object.assign(new Error("Nothing changed."), { status: 400 });
      next.version = (Number(cur.version) || 0) + 1;
      const who = clean(name).slice(0, 60) || "Someone";
      const why = clean(note).slice(0, 300);
      const lines = changed.filter((c) => c !== "phrases").map((c) => c.slice(4));
      const what = [lines.length ? `${lines.length} spoken line${lines.length === 1 ? "" : "s"} (${lines.slice(0, 6).join(", ")}${lines.length > 6 ? ", …" : ""})` : "", changed.includes("phrases") ? "the reading phrases" : ""].filter(Boolean).join(" and ");
      const head = `Full-screen test wording v${next.version}: ${what}`.slice(0, 120);
      const message = [head, "", `Published by ${who} from the VISION360 admin.`, why ? `Note: ${why}` : ""].filter(Boolean).join("\n");
      const files = [{ path: WORDING_FILE, text: JSON.stringify(next, null, 2) + "\n" }];
      let sha, proposal = null;
      if (gh.proposeToMain) {
        const body2 = [`**Full-screen test wording v${next.version}**, published by ${who} from the VISION360 admin.`, "", why ? `Note: ${why}\n` : "", `Changed: ${what}.`, "", "Only site/data/screen-check.json changes. The publish workflow merges this automatically once `npm run verify` passes. Vercel then deploys main, and the admin change log marks it live."].join("\n");
        proposal = await gh.proposeToMain(files, message, { branch: `publish/test-wording-v${next.version}-${Date.now().toString(36)}`, title: head, body: body2 });
        sha = proposal.sha;
      } else {
        ({ sha } = await gh.commitFiles("main", files, message));
      }
      if (requests) {
        await requests.logChange({
          title: `Full-screen test wording v${next.version} published`, summary: [why, `Changed ${what}.`].filter(Boolean).join(" "),
          kind: "content", ref: sha, highlight: { page: "/admin/workflows/test/", target: "edit-wording" },
          ...(proposal ? { state: "proposed", pr: proposal.pr, pr_url: proposal.url } : {}),
        }).catch(() => {});
      }
      return { version: next.version, sha, changed, ...(proposal ? { state: "proposed", pr: proposal.pr, prUrl: proposal.url } : { state: "live" }) };
    },
  };
}
