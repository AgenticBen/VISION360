// Admin › Change requests › Build dashboard: the Vision 360 CONNECT build
// tracker (phases, tasks, "needs you" items, key facts, work log).
//
// The page is in this public repo; its data is not. The status document holds
// internal build notes, so it lives only in the private admin data store
// (Supabase admin_documents on the live site, a local folder in dev and
// tests) and is only ever sent to a signed-in admin. When the admin data
// would land on the public admin-data branch (GitHub without Supabase), saving
// is refused.
import { DATA_BRANCH } from "./gh-store.mjs";

export const BUILD_STATUS_FILE = "build/status.json";
export const TASK_STATUSES = ["done", "partial", "in_progress", "pending", "blocked", "mocked", "deferred"];
export const MAX_STATUS_BYTES = 900 * 1024; // admin_documents rows are capped at 1 MiB

function bad(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  return e;
}
const str = (v, max = 4000) => (v == null ? "" : String(v)).slice(0, max);
const arr = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
const obj = (v) => v && typeof v === "object" && !Array.isArray(v);

// Accepts the dashboard's status.json, or the text of status.js
// ("window.V360_STATUS = {...};"), and returns a clean copy with only the
// fields the page shows. Throws a 400 with a plain message when it isn't one.
export function parseBuildStatus(input) {
  let doc = input;
  if (typeof doc === "string") {
    const text = doc.replace(/^\uFEFF/, "").replace(/^\s*\/\*[\s\S]*?\*\/\s*/, "").replace(/^\s*window\.V360_STATUS\s*=\s*/, "").replace(/;\s*$/, "");
    try { doc = JSON.parse(text); } catch { throw bad("That file isn't a dashboard status file (status.json or status.js)."); }
  }
  if (!obj(doc) || !Array.isArray(doc.phases)) throw bad("That file isn't a dashboard status file: it has no phases.");
  const out = {
    project: str(doc.project, 300),
    updated: str(doc.updated, 40),
    current: str(doc.current, 2000),
    phases: arr(doc.phases, 60).filter(obj).map((p) => ({
      id: str(p.id, 80),
      title: str(p.title, 300),
      source: str(p.source, 500),
      tasks: arr(p.tasks, 300).filter(obj).map((t) => ({
        id: str(t.id, 80),
        title: str(t.title, 500),
        status: TASK_STATUSES.includes(t.status) ? t.status : "pending",
        note: str(t.note, 4000),
        updated: str(t.updated, 40),
      })),
    })),
    interventions: arr(doc.interventions, 60).filter(obj).map((n) => ({
      id: str(n.id, 80),
      title: str(n.title, 300),
      blocking: n.blocking === true,
      state: str(n.state, 40),
      why: str(n.why, 2000),
      steps: arr(n.steps, 30).map((s) => str(s, 1000)),
      blocks: str(n.blocks, 1000),
      then: str(n.then, 1000),
      updated: str(n.updated, 40),
    })),
    facts: arr(doc.facts, 100).filter(obj).map((f) => ({ label: str(f.label, 200), value: str(f.value, 2000) })),
    log: arr(doc.log, 1000).filter(obj).map((l) => ({ at: str(l.at, 40), level: ["info", "success", "warn", "error"].includes(l.level) ? l.level : "info", text: str(l.text, 2000) })),
  };
  if (Buffer.byteLength(JSON.stringify(out)) > MAX_STATUS_BYTES) throw bad("That status file is too big to save (over 900 KB). Trim the work log and try again.", 413);
  return out;
}

export function createBuildStatus(gh) {
  const privateData = (gh.dataKind || gh.kind) !== "github";

  async function get() {
    if (!privateData) return { privateData, status: null, savedAt: null };
    const cur = await gh.readText(DATA_BRANCH, BUILD_STATUS_FILE);
    if (!cur) return { privateData, status: null, savedAt: null };
    const doc = JSON.parse(cur.text);
    return { privateData, status: doc.status || null, savedAt: doc.savedAt || null };
  }

  async function save(input, by) {
    if (!privateData) throw bad("The build dashboard can only be saved in private storage (Supabase). It isn't connected here.", 503);
    const status = parseBuildStatus(input);
    const savedAt = new Date().toISOString();
    await gh.updateJson(DATA_BRANCH, BUILD_STATUS_FILE, (d) => {
      Object.keys(d).forEach((k) => delete d[k]);
      Object.assign(d, { status, savedAt, savedBy: str(by, 80) });
    }, "Build dashboard updated", {});
    return { privateData, status, savedAt };
  }

  return { privateData, get, save };
}
