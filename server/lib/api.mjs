// HTTP API shared by the local dev server and (later) a Vercel function.
// The browser never holds a provider key. Each conversation is bound to a
// random session token the server only stores as a hash.
import { localDay, localDayStart } from "./local-time.mjs";
import { loadCorpus } from "./corpus.mjs";
import { openStore } from "./store.mjs";
import { createDialogue, POLICY_VERSION, newDialogueState } from "./dialogue.mjs";
import { buildPlan } from "./plan.mjs";
import { createSqliteSessionRepo } from "./session-repo.mjs";
import { emailRouting, wantsStaffAlert, buildStaffAlert } from "./email-settings.mjs";
import { EMAIL_RE } from "./site-settings.mjs";
import { createTurnService } from "./turn-service.mjs";
import { createActions } from "./actions.mjs";
import {
  newToken, tokenHash, tokenMatches, verifyPassword, parseCookies, staffCookie, clearStaffCookie, STAFF_COOKIE,
  sessionSecret, signSession, verifySession,
} from "./auth.mjs";
import { RETENTION_DAYS } from "./store.mjs";
import { flowMeta } from "./corpus.mjs";
import { ttsEnabled, ttsInfo, ttsKeySet, synthesize, synthesizeTimed, DEFAULT_VOICE_ID, DEFAULT_TTS_MODEL } from "./tts.mjs";
import { voicePlan } from "./voice-plan.mjs";
import { voicePhrases, resultsVocabulary, wordsOf } from "./phrases.mjs";
import { createFeedbackStore, cleanFeedback } from "./feedback-store.mjs";
import { feedbackMarkdown, feedbackItemMarkdown, TOOL_NAMES } from "./feedback-md.mjs";
import { aiEnabled, aiMode, aiModel, aiProvider, withAiSetting, aiCredentialSet } from "./ai-understanding.mjs";
import { createAdminStore } from "./supabase-store.mjs";
import { createRequests } from "./requests.mjs";
import { createBuildLog } from "./build-log.mjs";
import { createFlowRepo } from "./flow-repo.mjs";
import { createMcp } from "./mcp.mjs";
import { createOAuth } from "./oauth.mjs";
import { verifyWebhook, deliveryEvent } from "./email-webhook.mjs";
import { supabaseConfigured, supabaseKeyProblem, createSupabaseSessions, createDurableSessions } from "./supabase-sessions.mjs";
import { createSiteSettings } from "./site-settings.mjs";
import { createOutreachDirectory } from "./outreach-directory.mjs";
import { createOutreachRoutes } from "./outreach-routes.mjs";
import { createFormRecipes } from "./form-recipes.mjs";
import { createFormRunner } from "./form-runner.mjs";
import { serveAdmin } from "./admin-pages.mjs";
import { createAiBetaRoutes, talkTokenOk, TALK_COOKIE } from "./ai-beta.mjs";
import { qrSvg } from "./qr.mjs";
import * as check from "./screen-check.mjs";
import { createCheckStore } from "./screen-check-store.mjs";
import { testFlow } from "./test-flow.mjs";
import { createTestWording } from "./test-wording.mjs";
import { readFileSync as readFileSyncCheck } from "node:fs";
import pathCheck from "node:path";
import { ROOT_DIR as ROOT_DIR_CHECK } from "./corpus.mjs";

import { randomUUID } from "node:crypto";
import { REVIEW_STATUSES, reviewKind, emailFailReason, emailNeedsHandling, validEmail } from "./followups.mjs";
import { interpretAnswer } from "./understand.mjs";

const MAX_BODY = 16 * 1024;
const ADMIN_USER = "admin";

export async function createApp(opts = {}) {
  const corpus = await loadCorpus();
  const store = opts.store || openStore(opts.dbPath);
  const env = opts.env || process.env;
  const ctx = { corpus, store, env };
  ctx.actions = createActions(ctx);
  const dialogue = createDialogue(ctx);
  // Optional staff bootstrap for hosted previews: a username plus an scrypt
  // hash (never a plain password) supplied as deployment environment values.
  if (env.V360_STAFF_USER && env.V360_STAFF_PASSWORD_HASH && !store.staffUserByName(env.V360_STAFF_USER)) {
    store.createStaffUser(env.V360_STAFF_USER, env.V360_STAFF_PASSWORD_HASH);
  }
  const limiter = rateLimiter();
  const flowRunnable = (id) => !!flowMeta(corpus, id);
  // Feedback people leave after a conversation, kept apart from conversations.
  const feedback = opts.feedback || createFeedbackStore({ env, store, fetch: opts.supabaseFetch || globalThis.fetch });
  const feedbackTool = (flowId) => { const F = flowMeta(corpus, flowId || "referral"); return F && F.group === "assessment" ? "assessment" : (F || { routing: true }).routing !== false ? "assistant" : "form"; };
  ctx.flowRunnable = flowRunnable;
  // Admin storage: GitHub when V360_GITHUB_TOKEN is set, otherwise a local folder.
  const gh = opts.ghStore || createAdminStore(env, { dir: env.V360_ADMIN_STORE_DIR, repoRoot: opts.repoRoot });
  const requests = createRequests(gh);
  const buildLog = createBuildLog({ env, requests, fetchImpl: opts.githubFetch || globalThis.fetch });
  const settings = opts.settings || createSiteSettings({ gh, env });
  // Staff inboxes and Reply-To in effect (admin Settings page, else Vercel).
  // Refreshed at the start of each request; settings.site() is cached.
  let routing = emailRouting(env, null);
  ctx.emailRouting = () => routing;
  async function refreshRouting() {
    try { routing = emailRouting(env, await settings.site()); } catch { /* keep the last known */ }
  }
  ctx.settings = settings;
  const editsOn = String(env.V360_FLOW_EDITS || "on").toLowerCase() !== "off";
  const flows = createFlowRepo({ gh, corpus, requests });
  const testWording = createTestWording({ gh, requests });
  ctx.gh = gh; ctx.requests = requests; ctx.flows = flows;
  const BIG_BODY = 600 * 1024;
  const access = accessRules(env, gh);
  ctx.access = access;
  const linkOrigin = () => (env.V360_PUBLIC_ORIGIN ? String(env.V360_PUBLIC_ORIGIN).replace(/\/+$/, "") : env.V360_SERVERLESS ? "https://vision360.agenticarc.ai" : "http://localhost:" + (env.PORT || 8360));
  // What is live in each row of the admin Workflows page, so behind each item
  // in the site menu. Resource Assistant (/demo/) runs mainFlow. Vision
  // Assessment (/assessment/) opens the full-screen test when it is live,
  // otherwise the assessmentFlow conversation (also at /assessment/interview/).
  const LIVE_TEST = "live-test";
  const inGroup = (id, group) => { const F = flowMeta(corpus, id); return F && F.group === group ? F : null; };
  function liveRows(site) {
    const main = inGroup(site.mainFlow, "assistant") ? site.mainFlow : "referral";
    const flow = inGroup(site.assessmentFlow, "assessment") ? site.assessmentFlow : "vision-assessment";
    return { assistant: { live: main }, assessment: { live: site.features.screenCheck ? LIVE_TEST : flow, flow, test: { title: "Full-screen test", url: "/assessment/", results: "/admin/screen-checks/" } } };
  }
  // Makes a workflow (or the full-screen test) live in its row. row, when
  // given, must match: the Resource Assistant row only runs workflows that
  // suggest services; the V360 TECH form and other forms keep their own links.
  async function setLive(id, { row, by } = {}) {
    let patch, what;
    if (id === LIVE_TEST) {
      if (row && row !== "assessment") throw httpError(400, "The full-screen test belongs to the Vision Assessment.");
      patch = { features: { screenCheck: true } };
      what = "Vision Assessment now opens the full-screen test at /assessment/.";
    } else {
      const F = flowMeta(corpus, String(id || ""));
      if (!F) throw httpError(400, `Only a published workflow can be made live. Published: ${[...corpus.flows.keys()].join(", ")}.`);
      if (row && row !== F.group) throw httpError(400, `"${F.title}" belongs to the ${F.group === "assessment" ? "Vision Assessment" : "Resource Assistant"} row.`);
      if (F.group === "assistant") {
        if (!F.routing) throw httpError(400, `"${F.title}" is a form, so it keeps its own link and QR code. Only a workflow that suggests services can run as the Resource Assistant.`);
        patch = { mainFlow: F.id };
        what = `Resource Assistant now runs "${F.title}".`;
      } else {
        patch = { assessmentFlow: F.id, features: { screenCheck: false } };
        what = `Vision Assessment now opens "${F.title}" (questions and answers).`;
      }
    }
    await settings.updateSite(patch);
    await requests.logChange({ title: "Live workflow changed", summary: what + (by ? ` (set by ${by})` : ""), kind: "app" }).catch(() => {});
    return { patch, what };
  }
  ctx.liveRows = liveRows;

  const mcp = createMcp({
    flows, requests, corpus, overview: async () => { await pullRecent(); return adminOverview(); }, canWrite: () => editsOn && access.writesAllowed,
    site: {
      main: async () => (await settings.site()).mainFlow,
      rows: async () => liveRows(await settings.site()),
      async setMain(id) {
        if (id === LIVE_TEST) throw httpError(400, "Only Ben makes the full-screen test live, from the Workflows page.");
        const { what } = await setLive(id, { by: "Claude" });
        return { live: id, note: what };
      },
      links(id) {
        const o = linkOrigin();
        return { live: flowRunnable(id), url: `${o}/f/${id}`, qr_svg: `${o}/api/qr/${id}.svg`, flyer: `${o}/admin/workflows/flyer/?flow=${id}`, admin: `${o}/admin/workflows/?flow=${id}` };
      },
    },
    conversations: async (f) => { await pullRecent(RETENTION_DAYS ? RETENTION_DAYS + 30 : 36500); return listConversations(f); },
    feedback: async (f) => {
      const day = (d, next) => localDayStart(d, next);
      const { items, total } = await feedback.list({ tool: feedback.TOOLS.includes(f.tool) ? f.tool : null, rating: /^[1-5]$/.test(String(f.rating || "")) ? Number(f.rating) : null, from: day(f.from), to: day(f.to, true), q: f.q ? String(f.q).slice(0, 100) : null, limit: Math.min(Math.max(Number(f.limit) || 50, 1), 200) });
      return { total, stats: await feedback.stats(30), items: items.map((x) => ({ id: x.id, created: x.created_at, tool: x.tool, workflow: x.flow_title, mode: x.mode, rating: x.rating, text: x.text, conversation: x.session_id })), markdown: feedbackMarkdown(items) };
    },
  });
  const aiFetch = opts.aiFetch || globalThis.fetch;
  const ttsFetch = opts.ttsFetch || globalThis.fetch;
  const ttsCount = new Map();
  const sampleCache = new Map();
  const phraseCache = new Map();
  // Characters of natural voice used by each check's results read-out.
  const checkTtsChars = new Map();

  // Sessions are loaded once and saved once per request (see session-repo.mjs);
  // the turn service runs the conversation itself, independent of HTTP.
  // With Supabase configured, conversations are kept there and each server
  // copy works from its SQLite cache (see supabase-sessions.mjs).
  // A person's request for staff contact also emails staff (V360_STAFF_EMAILS).
  const sqliteRepo = createSqliteSessionRepo(store, {
    staffAlert(session, review) {
      const to = ctx.emailRouting().staff;
      if (!to.length || !wantsStaffAlert(review.reason, review.callbackOk)) return null;
      const mail = buildStaffAlert(env, { sessionId: session.id, reviewId: review.id, reason: review.reason, contact: review.contact, flow: session.flow_title || session.flow_id || null });
      return { sessionId: session.id, type: "email_staff", status: "queued", idempotencyKey: "staff-alert:" + review.id, authorizationId: null, revision: session.revision, payload: { to, subject: mail.subject, text: mail.text, html: mail.html, hash: mail.hash, reviewId: review.id } };
    },
  });
  const durable = opts.durable !== undefined ? opts.durable
    : opts.sessionRemote ? createDurableSessions({ store, sqliteRepo, remote: opts.sessionRemote })
    : supabaseConfigured(env) ? createDurableSessions({ store, sqliteRepo, remote: createSupabaseSessions(env, opts.supabaseFetch) }) : null;
  const repo = durable ? durable.repo : sqliteRepo;
  // Screen settings check: results in their own private tables (or memory locally).
  const checks = createCheckStore(env, opts);
  const CHECK_CONTENT = JSON.parse(readFileSyncCheck(pathCheck.join(ROOT_DIR_CHECK, "site", "data", "screen-check.json"), "utf8"));
  store.durableKind = durable ? "supabase" : "local";
  // Conversations changed outside a guarded turn save (emails sent, replay
  // cache, staff status) are copied to the database before each reply.
  const dirty = new Set();
  ctx.markDirty = (id) => { if (id) dirty.add(id); };
  async function flushDirty() {
    if (!durable || !dirty.size) return;
    const ids = [...dirty];
    dirty.clear();
    await durable.flush(ids);
  }
  // Checking whether published changes went live asks GitHub about open pull
  // requests; once a minute per server copy is plenty.
  let reconciledAt = 0;
  async function reconcileSoon() {
    if (Date.now() - reconciledAt < 60000) return;
    reconciledAt = Date.now();
    await flows.reconcile(env.VERCEL_GIT_COMMIT_SHA).catch(() => 0);
  }
  async function pullRecent(days = 30) {
    if (durable) await durable.pullRecent(new Date(Date.now() - days * 864e5).toISOString());
  }
  // Online forms: approved recipes, filled in a Vercel Sandbox browser.
  const recipes = createFormRecipes({ gh, corpus, origin: () => linkOrigin() });
  ctx.formRunner = createFormRunner({ env, recipes, client: opts.formRunnerClient || null });
  const outreachDir = createOutreachDirectory({ gh, settings, corpus, env, transportName: () => ctx.actions.transportName(), recipes, formsOn: () => ctx.formRunner.configured });
  ctx.outreach = outreachDir;
  // The admin AI switch (Admin > API), cached like the voice switch.
  const aiSetting = async () => { try { return (await settings.site()).ai.mode; } catch { return null; } };
  const aiEnv = async () => withAiSetting(env, await aiSetting());
  const turns = createTurnService({ corpus, store, repo, dialogue, actions: ctx.actions, env, outreach: outreachDir, aiFetch, aiSetting });

  // All AI beta (admin only): see server/lib/ai-beta.mjs.
  // The plan email from a voice conversation: saved as a conversation (so it
  // shows in Conversations and the Email log) and sent through the same
  // consent-checked queue as the Resource Assistant's email.
  async function sendAiPlan({ answers, results, name, address, source }) {
    if (!validEmail(address)) return { ok: false, reason: "That doesn't look like an email address. Ask for it again." };
    const allowed = ctx.actions.recipientAllowed(address);
    if (!allowed.ok) return { ok: false, reason: allowed.reason };
    const state = newDialogueState();
    state.phase = "results";
    state.names.caller = name || null;
    state.aiVoice = { source };
    const id = store.createSession({ tokenHash: tokenHash(newToken()), corpusVersion: corpus.version, state, flow: { id: "referral", title: "All AI voice", version: null } });
    const s = await repo.load(id);
    s.revision = 1;
    s.notice_ack_at = new Date().toISOString();
    s.channels = [{ mode: "voice", at: s.notice_ack_at }];
    for (const a of answers) s.work.putAnswer({ questionId: a.questionId, value: a.value, kind: a.kind, revision: 1, confirmedRevision: 1, source: "ai_voice", detail: a.heard || null });
    const recommendationId = s.work.saveRecommendation(1, corpus.version, results);
    const plan = buildPlan(corpus, { ...results, recommendationId }, { name, live: ctx.actions.emailMode() === "live" });
    const q = s.work.enqueueEmail(s, { recipient: address, plan, recommendationId, method: "explicit_yes_voice_ai" });
    s.work.audit("caller", "session_started", { mode: "voice", via: "all_ai_" + source });
    await repo.save(s);
    ctx.markDirty(id);
    await processQueueSoon();
    const act = store.actionsForSession(id).find((x) => x.id === q.action.id) || q.action;
    if (act.status === "failed" || act.status === "cancelled") return { ok: false, reason: "The email couldn't be sent. Lions Services staff can see it and will follow up. Everything is still on the screen." };
    const mock = ctx.actions.transportName() === "outbox" ? " This test setup isn't connected to real email, so it went to a test outbox." : "";
    return { ok: true, status: act.status, sessionId: id, said: `Sent. The suggestions are on their way to ${address}.${mock}` };
  }
  const aiBetaRoutes = createAiBetaRoutes({ corpus, env, fetchImpl: opts.elevenFetch || globalThis.fetch, h: { requireStaff: (r) => requireStaff(r), staffUser: (r) => staffUser(r), secret: async () => (await settings.auth()).secret, cookie: (r, n) => parseCookies(r.headers.cookie)[n], requireSameSite: (r) => requireSameSite(r), readJson: (r, m) => readJson(r, m), send: (...a) => send(...a), httpError, limiter, sendPlan: (o) => sendAiPlan(o) } });
  const outreachRoutes = createOutreachRoutes({ store, settings, outreach: outreachDir, recipes, formRunner: ctx.formRunner, actions: ctx.actions, requests, env, h: { requireStaff: (r) => requireStaff(r), requireSameSite: (r) => requireSameSite(r), checkOrigin: (r) => checkOrigin(r), readJson: (r, m) => readJson(r, m), send: (...a) => send(...a), httpError, limiter, maskEmail: (t) => maskEmail(t), loadSession: (r, id) => loadSession(r, id), markDirty: (id) => ctx.markDirty(id), dialogueSnapshot: (s) => dialogue.snapshot(s) } });

  const locks = new Map();

  // One turn at a time per session, so a late request can't overwrite a newer one.
  async function withLock(id, fn) {
    const prev = locks.get(id) || Promise.resolve();
    let release;
    const next = new Promise((r) => (release = r));
    locks.set(id, prev.then(() => next));
    await prev;
    try { return await fn(); } finally { release(); if (locks.get(id) === next) locks.delete(id); }
  }

  async function send(res, status, body, headers = {}) {
    await flushDirty();
    const data = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
    res.end(data);
  }

  async function readJson(req, max = MAX_BODY) {
    if (req.body && typeof req.body === "object") return req.body; // platforms that pre-parse
    let size = 0;
    const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > max) throw httpError(413, "Request too large");
      chunks.push(c);
    }
    if (!chunks.length) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { throw httpError(400, "Invalid JSON"); }
  }

  // Exact bytes (for signatures). Reads the stream; never touches req.body,
  // which on Vercel is a lazy parser that would consume it.
  async function readRaw(req, max) {
    let size = 0;
    const chunks = [];
    for await (const c of req) { size += c.length; if (size > max) throw httpError(413, "Request too large"); chunks.push(c); }
    return Buffer.concat(chunks).toString("utf8");
  }

  // Same-origin only for anything that changes state.
  function checkOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return; // non-browser clients (tests, curl) send none
    const host = req.headers["x-forwarded-host"] || req.headers.host;
    let ok = false;
    try { ok = new URL(origin).host === host; } catch {}
    const extra = String(env.V360_ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (!ok && !extra.includes(origin)) throw httpError(403, "Origin not allowed");
  }

  // Admin changes must come from this site's own pages: a missing Origin is
  // refused too, so scripts can't write without going through the connector.
  function requireSameSite(req) {
    if (!req.headers.origin) throw httpError(403, "Changes here must come from the admin pages.");
    checkOrigin(req);
  }

  // Anything that commits to the public repo (publish, revert) needs the key.
  function requirePublishKey(req) {
    if (!access.publishAllowed) throw httpError(503, access.note);
    if (!access.keyRequired) return;
    const given = req.headers["x-v360-key"] || "";
    if (!given || !tokenMatches(given, tokenHash(env.V360_MCP_KEY))) {
      const e = httpError(401, "Publishing needs the publish key (the same key as the Claude connector).");
      e.code = "publish_key";
      throw e;
    }
  }

  function isSecure(req) {
    return req.headers["x-forwarded-proto"] === "https" || !!(req.socket && req.socket.encrypted);
  }

  async function loadSession(req, id) {
    const s = await repo.load(id);
    const auth = String(req.headers.authorization || "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!s || !tokenMatches(token, s.token_hash)) throw httpError(404, "Session not found");
    if (new Date(s.expires_at) < new Date()) throw httpError(410, "Session expired");
    return s;
  }

  // ---------------------------------------------------- screen settings check
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const checkCtx = (c) => ({ words: CHECK_CONTENT.words, phrases: CHECK_CONTENT.phrases || null, soundsLike: CHECK_CONTENT.sounds_like || {}, seed: c.id, device: c.device || {}, start: check.startSettings(c) });
  function cleanDevice(d) {
    d = d || {};
    const type = ["phone", "tablet", "computer"].includes(d.type) ? d.type : "computer";
    const os = ["ios", "android", "mac", "windows", "chromeos", "other"].includes(d.os) ? d.os : "other";
    const num = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(20000, Math.round(Number(v)))) : null);
    return { type, os, touchOnly: type !== "computer" || !!d.touchOnly, skipPointer: !!d.skipPointer, screenW: num(d.screenW), screenH: num(d.screenH), viewW: num(d.viewW) || null, dpr: Number.isFinite(Number(d.dpr)) ? Math.min(8, Math.max(0.5, Number(d.dpr))) : null };
  }
  // ---------------------------------------------- the other assessment
  // After the Resource Assistant, the assistant offers the Vision Assessment,
  // and after the Vision Assessment it offers the Resource Assistant, unless
  // this person already did the other one. "This person" means conversations
  // linked by the hand-off itself (the earlier conversation's own id and
  // token, carried in the tab), never a flag kept on the device: Lions
  // Services computers are shared, and the next person must still be asked.
  function kindOfFlow(id) {
    const F = flowMeta(corpus, id || "referral");
    if (!F) return null;
    return F.routing ? "assistant" : F.group === "assessment" ? "assessment" : null;
  }
  const withKind = (chain, kind) => [...new Set([...(Array.isArray(chain) ? chain : []), kind].filter((k) => k === "assistant" || k === "assessment"))];
  async function chainOfSession(id) {
    const s = id && UUID.test(String(id)) ? await repo.load(String(id)).catch(() => null) : null;
    return s ? withKind(s.state && s.state.chain, kindOfFlow(s.flow_id)) : [];
  }
  // What the earlier conversation (or full-screen test) says was already done.
  // Wrong or missing tokens link nothing.
  async function linkedChain(from) {
    if (!from || typeof from !== "object") return [];
    const token = String(from.token || "");
    if (from.sessionId && UUID.test(String(from.sessionId))) {
      const s = await repo.load(String(from.sessionId)).catch(() => null);
      if (!s || !tokenMatches(token, s.token_hash)) return [];
      return withKind(s.state && s.state.chain, kindOfFlow(s.flow_id));
    }
    if (from.checkId && UUID.test(String(from.checkId))) {
      const c = await checks.getCheck(String(from.checkId)).catch(() => null);
      if (!c || !tokenMatches(token, c.token_hash)) return [];
      return withKind(await chainOfSession(c.assessment_session_id), "assessment");
    }
    return [];
  }
  function otherToOffer(kind, chain) {
    const other = kind === "assistant" ? "assessment" : kind === "assessment" ? "assistant" : null;
    return other && !chain.includes(other) ? other : null;
  }

  async function loadCheck(req, id) {
    const c = await checks.getCheck(id);
    const auth = String(req.headers.authorization || "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!c || !tokenMatches(token, c.token_hash)) throw httpError(404, "Check not found");
    return c;
  }
  // What the person sees about their own check: results only, never other checks.
  async function checkSummary(c) {
    const st = await checks.steps(c.id);
    const plan = check.plan(c.device);
    return {
      id: c.id, code: c.code, status: c.status, state: check.checkState(c), stopped_at: c.stopped_at || null, device: c.device, goal: c.goal || null, settings: c.settings || {}, retake: !!c.previous_check_id,
      // Offer the Resource Assistant at the end, unless this test was started
      // from a conversation that already was (or led from) the Resource Assistant.
      offer_assistant: otherToOffer("assessment", await chainOfSession(c.assessment_session_id)) === "assistant",
      plan,
      steps: plan.map((setting) => {
        const s = st.find((x) => x.setting === setting);
        const done = s && s.recommended_value != null;
        return { setting, done: !!done, recommended_value: done ? s.recommended_value : null, measured_limit: done ? s.measured_limit : null, summary: done ? check.describe(setting, s) : null, flags: done ? s.flags || [] : [] };
      }),
    };
  }
  async function handleCheck(req, res, p, method, ip) {
    if (p === "/api/check/start" && method === "POST") {
      if (!limiter(ip + ":check-start", 10)) throw httpError(429, "Too many new checks at once — please wait a minute.");
      const body = await readJson(req);
      const device = cleanDevice(body.device);
      let assessment_session_id = null, previous_check_id = null, code = null;
      // Started from the Vision Assessment's button: link it, but only with
      // that conversation's own token.
      if (body.from && body.from.sessionId) {
        const s = UUID.test(String(body.from.sessionId)) ? await repo.load(String(body.from.sessionId)) : null;
        if (s && tokenMatches(String(body.from.token || ""), s.token_hash)) assessment_session_id = s.id;
      }
      if (body.code) {
        if (!limiter(ip + ":check-code", 5)) throw httpError(429, "Too many codes tried — please wait a minute.");
        const want = check.normalizeCode(body.code);
        const prev = want ? await checks.latestByCode(want) : null;
        if (!prev) throw httpError(404, "We couldn't find that code. Check the three parts (a word, a number and a word), or start a new check.");
        previous_check_id = prev.id; code = prev.code;
      }
      // A new person gets a code nobody else has.
      if (!code) {
        for (let i = 0; i < 25 && !code; i++) { const c0 = check.newCode(); if (!(await checks.latestByCode(c0))) code = c0; }
        if (!code) throw httpError(503, "Couldn't start a new check right now. Please try again.");
      }
      const token = newToken();
      const c = await checks.createCheck({ id: randomUUID(), code, token_hash: tokenHash(token), device, assessment_session_id, previous_check_id });
      store.audit("system", null, "screen_check_started", { retake: !!previous_check_id, linked: !!assessment_session_id });
      const plan = check.plan(device);
      return send(res, 200, { id: c.id, token, code: c.code, retake: !!previous_check_id, linked: !!assessment_session_id, plan, device });
    }
    const m = p.match(/^\/api\/check\/([^/]+)(?:\/(step|trial|details|finish|end|back|skip|setting|tts))?$/);
    if (!m || !UUID.test(m[1])) throw httpError(404, "Not found");
    const c = await loadCheck(req, m[1]);
    const sub = m[2] || "";
    if (sub === "" && method === "GET") return send(res, 200, { check: await checkSummary(c) });
    if (method !== "POST") throw httpError(405, "Method not allowed");
    const body = await readJson(req);
    // The results page reads itself aloud in the same natural voice as the
    // test (Dec 21: it switched to the device's voice). Only for a finished
    // check, with its own token, one line at a time, and only lines made of
    // the results page's words (resultsVocabulary) and this person's results.
    if (sub === "tts") {
      if (!ttsEnabled(env, await voiceSwitch())) throw httpError(404, "Natural voice is not set up");
      if (c.status === "started") throw httpError(409, "The results aren't ready yet.");
      if (!limiter(ip + ":check-tts", 120)) throw httpError(429, "Too many requests — please wait a moment.");
      const text = String(body.text || "").trim();
      if (!text || text.length > 400) throw httpError(400, "That line can't be read aloud.");
      const own = new Set(wordsOf(JSON.stringify(await checkSummary(c))));
      const vocab = resultsVocabulary();
      if (!wordsOf(text).every((w) => vocab.has(w) || own.has(w))) throw httpError(400, "That line can't be read aloud.");
      const used = (checkTtsChars.get(c.id) || 0) + text.length;
      if (used > 20000) throw httpError(429, "That's all the reading aloud for this check.");
      if (checkTtsChars.size > 2000) checkTtsChars.clear();
      checkTtsChars.set(c.id, used);
      const rate = [0.7, 0.85, 1, 1.2, 1.4].includes(Number(body.rate)) ? Number(body.rate) : 1;
      const key = (body.timed === true ? "timed|" : "") + rate + "|" + text;
      if (!phraseCache.has(key)) {
        if (phraseCache.size > 400) phraseCache.clear();
        phraseCache.set(key, body.timed === true ? await synthesizeTimed(env, ttsFetch, { text, rate }) : await synthesize(env, ttsFetch, { text, rate }));
        store.audit("system", null, "tts", { chars: text.length, timed: body.timed === true, results: true });
      }
      if (body.timed === true) return send(res, 200, phraseCache.get(key));
      const audio = phraseCache.get(key);
      res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "Content-Length": audio.length });
      return res.end(audio);
    }
    if (sub === "step" || sub === "trial") {
      const setting = String(body.setting || "");
      if (!check.plan(c.device).includes(setting)) throw httpError(400, "That test isn't part of this check.");
      if (c.status !== "started") throw httpError(409, "This check is finished.");
      const allSteps = await checks.steps(c.id);
      const existing = allSteps.find((x) => x.setting === setting);
      const ctx = { ...checkCtx(c), noPrint: allSteps.some((x) => x.setting === "magnification" && x.recommended_value === "cant_read_print") };
      // Skipped by the person: done, with nothing measured.
      if (existing && existing.recommended_value === "skipped") {
        if (sub === "trial") throw httpError(409, "That test was skipped.");
        return send(res, 200, { setting, done: true, prompt: null, result: { recommended_value: "skipped", apply: {}, flags: existing.flags || [], summary: check.describe(setting, existing) } });
      }
      let trials = existing && Array.isArray(existing.trials) ? existing.trials : [];
      let out = check.next(setting, trials, ctx);
      // Done without asking anything (not for this person): kept as done.
      if (sub === "step" && out.done && !existing) await checks.putStep(c.id, setting, { trials: [], tries: 0, measured_limit: null, recommended_value: out.result.recommended_value, unit: out.result.unit, duration_ms: 0, flags: out.result.flags });
      if (sub === "trial") {
        if (out.done) throw httpError(409, "That test is already done.");
        trials = [...trials, check.cleanTrial(setting, body.trial, out.prompt)];
        out = check.next(setting, trials, ctx);
        const step = { trials, tries: trials.length };
        if (out.done) Object.assign(step, { measured_limit: out.result.measured_limit, recommended_value: out.result.recommended_value, unit: out.result.unit, duration_ms: out.result.duration_ms, flags: out.result.flags });
        await checks.putStep(c.id, setting, step);
        if (out.done) await checks.updateCheck(c.id, { settings: { ...(c.settings || {}), ...out.result.apply } });
      }
      // The word to read is only ever sent for the trial being shown.
      return send(res, 200, { setting, done: out.done, prompt: out.done ? null : out.prompt, result: out.done ? { ...out.result, summary: check.describe(setting, out.result) } : null });
    }
    // A finished or ended check is final: staff may already have reviewed it.
    if (c.status !== "started") throw httpError(409, c.status === "ended" ? "This check was ended." : "This check is finished.");
    const plan = check.plan(c.device);
    const inPlan = (s) => { if (!plan.includes(s)) throw httpError(400, "That test isn't part of this check."); return s; };
    if (sub === "end") {
      // Ended early: everything done so far is kept for staff.
      const steps = await checks.steps(c.id);
      const doneSet = new Set(steps.filter((s) => s.recommended_value != null).map((s) => s.setting));
      const at = plan.includes(String(body.at || "")) ? String(body.at) : plan.find((s) => !doneSet.has(s)) || null;
      await checks.updateCheck(c.id, { status: "ended", ended_at: new Date().toISOString(), stopped_at: at });
      store.audit("system", null, "screen_check_ended", { stopped_at: at, done: doneSet.size });
      return send(res, 200, { check: await checkSummary(await checks.getCheck(c.id)) });
    }
    if (sub === "back") {
      // Go back: that test starts again from its first trial.
      await checks.clearStep(c.id, inPlan(String(body.setting || "")));
      return send(res, 200, { check: await checkSummary(await checks.getCheck(c.id)) });
    }
    if (sub === "skip") {
      const setting = inPlan(String(body.setting || ""));
      const existing = (await checks.steps(c.id)).find((x) => x.setting === setting);
      if (existing && existing.recommended_value != null) throw httpError(409, "That test is already done.");
      const trials = existing && Array.isArray(existing.trials) ? existing.trials : [];
      const step = await checks.putStep(c.id, setting, { trials, tries: trials.length, recommended_value: "skipped", measured_limit: null, unit: null, flags: ["skipped_by_person"] });
      return send(res, 200, { setting, done: true, prompt: null, result: { recommended_value: "skipped", apply: {}, flags: step.flags || ["skipped_by_person"], summary: check.describe(setting, step) } });
    }
    if (sub === "setting") {
      // Changed from the menu or by voice outside a test: kept for staff.
      const key = String(body.setting || "");
      const allowed = check.LIVE_SETTINGS[key];
      if (!allowed) throw httpError(400, "Unknown setting.");
      const value = String(body.value == null ? "" : body.value);
      if (!allowed.includes(value)) throw httpError(400, "That isn't one of the choices.");
      const list = Array.isArray(c.setting_changes) ? c.setting_changes : [];
      if (list.length >= 200) return send(res, 200, { ok: true, kept: false });
      const step = plan.includes(String(body.step || "")) ? String(body.step) : null;
      await checks.updateCheck(c.id, { setting_changes: [...list, { setting: key, value, via: body.via === "voice" ? "voice" : "menu", step, at: new Date().toISOString() }] });
      return send(res, 200, { ok: true, kept: true });
    }
    if (sub === "details") {
      const patch = {};
      if (body.goal !== undefined) patch.goal = String(body.goal || "").trim().slice(0, 500) || null;
      if (body.device !== undefined) patch.device = cleanDevice(body.device);
      if (body.start !== undefined) {
        // The display screen before the first test. All in one request, so no
        // choice is lost; asking again replaces the earlier answer.
        const rest = (Array.isArray(c.setting_changes) ? c.setting_changes : []).filter((x) => x.via !== "start");
        const at = new Date().toISOString();
        patch.setting_changes = [...rest, ...Object.entries(check.cleanStart(body.start)).map(([setting, value]) => ({ setting, value, via: "start", step: null, at }))];
      }
      if (!Object.keys(patch).length) throw httpError(400, "Nothing to change.");
      await checks.updateCheck(c.id, patch);
      return send(res, 200, { check: await checkSummary(await checks.getCheck(c.id)) });
    }
    if (sub === "finish") {
      const consent = body.consent === true;
      const ct = body.contact || {};
      const contact = consent ? {
        first_name: String(ct.first_name || "").trim().slice(0, 80) || null,
        phone: String(ct.phone || "").replace(/[^0-9+()\- ]/g, "").trim().slice(0, 30) || null,
        email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(ct.email || "").trim()) ? String(ct.email).trim().slice(0, 200) : null,
      } : null;
      const ages = ["under_18", "18_34", "35_54", "55_64", "65_74", "75_plus"];
      const patch = {
        status: "finished", finished_at: new Date().toISOString(),
        consent_contact: consent && !!(contact && (contact.phone || contact.email)),
        contact: consent && contact && (contact.phone || contact.email) ? contact : null,
        wants_call: consent && body.wants_call === true,
        age_range: ages.includes(body.age_range) ? body.age_range : null,
        zip: /^[0-9]{5}$/.test(String(body.zip || "")) ? String(body.zip) : null,
      };
      if (body.goal !== undefined) patch.goal = String(body.goal || "").trim().slice(0, 500) || null;
      await checks.updateCheck(c.id, patch);
      store.audit("system", null, "screen_check_finished", { contact: patch.consent_contact, wants_call: patch.wants_call });
      return send(res, 200, { check: await checkSummary(await checks.getCheck(c.id)) });
    }
    throw httpError(404, "Not found");
  }

  // Legacy named staff accounts (V360_STAFF_USER) still sign in with their own
  // key; the admin password (site-settings.mjs) signs its own cookies.
  const signer = sessionSecret(env);
  async function staffUser(req) {
    const tok = parseCookies(req.headers.cookie)[STAFF_COOKIE];
    if (!tok) return null;
    const a = await settings.auth();
    if (a.secret && verifySession(a.secret, tok) === ADMIN_USER) return { username: ADMIN_USER };
    const signed = signer ? verifySession(signer, tok) : null;
    if (signed) return store.staffUserByName(signed);
    const sess = store.staffSession(tokenHash(tok));
    return sess ? store.staffUserById(sess.user_id) : null;
  }

  // The admin always needs the admin password on the hosted site.
  // V360_ADMIN_SIGNIN=off opens it only on a local machine (tests, demos).
  const adminOpen = String(env.V360_ADMIN_SIGNIN || "on").toLowerCase() === "off" && !env.V360_SERVERLESS;
  const OPEN_ADMIN = { username: "admin-open" };

  async function requireStaff(req) {
    const u = (await staffUser(req)) || (adminOpen ? OPEN_ADMIN : null);
    if (!u) { const e = httpError(401, "Sign in to the admin first."); e.code = "signin"; throw e; }
    return u;
  }

  // In open mode, show only enough of an address to tell emails apart.
  function maskEmail(to) {
    if (!to || !adminOpen) return to;
    const [user, domain] = String(to).split("@");
    return (user ? user[0] : "") + "•••@" + (domain || "");
  }

  // The admin dashboard's numbers (also served to the MCP get_dashboard tool).
  async function voiceSwitch() {
    try { return (await settings.site()).voice.elevenlabs; } catch { return false; }
  }

  // This calendar month's screen checks: how many, how long people took, and
  // how long staff spent reviewing (the "time saved" numbers).
  async function screenCheckMonth(site, rows) {
    const now = new Date();
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
    const all = rows || await checks.listChecks({ limit: 1000 });
    const month = all.filter((c) => c.created_at >= start);
    const finished = month.filter((c) => c.status === "finished" && c.finished_at);
    const mins = finished.map((c) => Math.max(0, (new Date(c.finished_at) - new Date(c.created_at)) / 60000));
    const reviews = await checks.reviewsSince(start);
    const reviewMs = reviews.reduce((n, r) => n + (Number(r.review_ms) || 0), 0);
    const reviewed = new Set(reviews.map((r) => r.check_id)).size;
    return {
      on: !!(site.features && site.features.screenCheck), monthStart: start,
      started: month.length, finished: finished.length,
      avgMinutes: mins.length ? Math.round(mins.reduce((a, b) => a + b, 0) / mins.length) : null,
      reviewed, reviewMinutes: Math.round(reviewMs / 60000), avgReviewMinutes: reviewed ? Math.round(reviewMs / 60000 / reviewed) : null,
      needsReview: all.filter((c) => c.status === "finished" && c.staff_status === "needs_review").length,
      wantsCall: all.filter((c) => c.wants_call && c.staff_status !== "closed").length,
    };
  }

  // Which tool a workflow belongs to: "assistant" (Resource Assistant),
  // "assessment" (Vision Assessment), or null (a deleted workflow).
  const TOOLS = ["assistant", "assessment"];
  function toolOfFlow(id) {
    const F = flowMeta(corpus, id);
    return F && TOOLS.includes(F.group) ? F.group : null;
  }
  const flowsOfTool = (tool) => [...corpus.flows.values()].filter((F) => F.group === tool).map((F) => F.id);
  // The dashboard's numbers for each tool alone. Full-screen tests are their
  // own records (not conversations), so they are counted beside the
  // question-version conversations, never inside them.
  async function toolUsage(since, rows) {
    const flowOf = new Map(store.listSessions(100000).map((s) => [s.id, s.flow_id]));
    const toolOfSession = (id) => (flowOf.has(id) ? toolOfFlow(flowOf.get(id)) : null);
    const only = (u) => ({ conversations: u.conversations, byMode: u.byMode, byDay: u.byDay, completed: u.completed, summariesConfirmed: u.summariesConfirmed, staffRequests: u.staffRequests });
    const byTool = {};
    for (const t of TOOLS) byTool[t] = only(store.adminUsage(since, flowsOfTool(t)));
    const tests = (rows || await checks.listChecks({ limit: 1000 }).catch(() => [])).filter((c) => c.created_at >= since);
    const testDays = {};
    for (const c of tests) { const d = localDay(c.created_at); testDays[d] = (testDays[d] || 0) + 1; }
    byTool.assessment.fullScreenTests = { started: tests.length, finished: tests.filter((c) => c.status === "finished").length, byDay: testDays };
    return { byTool, toolOfSession };
  }

  // People taking an assessment right now: a conversation started or answered
  // in the last LIVE_MINUTES and not finished, plus screen checks still under
  // way. Grouped by tool (the workflow's row).
  const LIVE_MINUTES = 10;
  async function liveNow() {
    const since = new Date(Date.now() - LIVE_MINUTES * 60000).toISOString();
    const byTool = { assistant: 0, assessment: 0, form: 0, screenCheck: 0 };
    for (const r of store.liveSessions(since)) {
      const F = flowMeta(corpus, r.flow_id || "referral");
      byTool[F && F.group === "assessment" ? "assessment" : F && F.routing === false ? "form" : "assistant"] += 1;
    }
    const recentStart = new Date(Date.now() - 2 * LIVE_MINUTES * 60000).toISOString();
    const checksNow = await checks.listChecks({ limit: 50 }).catch(() => []);
    byTool.screenCheck = checksNow.filter((c) => c.status === "started" && !c.ended_at && !c.stopped_at && ((c.updated_at || "") >= since || (c.created_at || "") >= recentStart)).length;
    return { minutes: LIVE_MINUTES, count: byTool.assistant + byTool.assessment + byTool.form + byTool.screenCheck, byTool };
  }

  // Emails for the admin: each with its failure in plain words.
  function emailList(since, toolOfSession) {
    return store.adminEmails(since).map((e) => ({
      ...e,
      reason: e.status === "failed" || e.status === "bounced" ? emailFailReason(e) : null,
      needsHandling: emailNeedsHandling(e),
      to: e.to && e.to.split(", ").map(maskEmail).join(", "),
      tool: toolOfSession ? toolOfSession(e.session_id) : null,
    }));
  }

  // The Call backs list. Email failures are left out: the Email log handles
  // those, so one failure is never counted twice.
  function followUpList() {
    const fromForms = store.namesFromAnswers();
    const items = store.followUps().map((r) => {
      const kind = reviewKind(r);
      const c = r.contact || {};
      const F = flowMeta(corpus, r.flow_id || "referral");
      return {
        id: r.id, sessionId: r.session_id, kind, status: r.status || "pending", reason: r.reason,
        name: c.callerName || r.names.caller || fromForms.get(r.session_id) || null,
        forName: c.subjectName || r.names.subject || null,
        method: c.method === "phone" || c.method === "email" ? c.method : null,
        contact: c.method === "email" ? maskEmail(c.value) : c.method === "phone" ? c.value : null,
        tool: F && F.group === "assessment" ? "Vision Assessment" : F && F.routing === false ? (r.flow_title || F.title || "Form") : "Resource Assistant",
        createdAt: r.created_at, updatedAt: r.updated_at, by: r.owner || null, note: r.note || null, attempts: r.attempts || 0,
        detail: r.detail ? { orgName: r.detail.orgName || null, formUrl: r.detail.formUrl || null } : null,
      };
    }).filter((x) => x.kind !== "email");
    const open = (k) => items.filter((x) => x.kind === k && x.status !== "closed" && x.status !== "removed");
    const oldest = open("callback").map((x) => x.createdAt).sort()[0] || null;
    return { items, counts: { callbacksWaiting: open("callback").length, tasksOpen: open("task").length, oldestCallback: oldest } };
  }

  // "Needs you": only things a person has to act on, each cleared by acting.
  function needsYou(emails) {
    const f = followUpList().counts;
    return {
      callbacks: f.callbacksWaiting, oldestCallback: f.oldestCallback, tasks: f.tasksOpen,
      failedEmails: emails.filter((e) => e.needsHandling).length,
    };
  }

  async function adminOverview() {
    const days = 30;
    const site = await settings.site().catch(() => ({ mainFlow: "referral", voice: { elevenlabs: false } }));
    const since = new Date(Date.now() - days * 864e5).toISOString();
    const usage = store.adminUsage(since);
    const ai = aiEnabled(env);
    // The screen checks are read once and shared by the parts below.
    const checkRows = await checks.listChecks({ limit: 1000 }).catch(() => null);
    const tools = await toolUsage(since, checkRows);
    const perCall = Number(env.V360_COST_PER_AI_CALL_USD);
    const tts = ttsInfo(env, site.voice.elevenlabs).provider;
    // The natural voice's price: set directly, or worked out from the plan.
    const plan = voicePlan(env, usage);
    const perKSet = env.V360_COST_PER_1K_TTS_CHARS !== undefined && env.V360_COST_PER_1K_TTS_CHARS !== "";
    const perK = perKSet ? Number(env.V360_COST_PER_1K_TTS_CHARS) : plan.per1kUsd;
    const aiEnvNow = withAiSetting(env, site.ai && site.ai.mode);
    // API spend: Claude (Haiku) and ElevenLabs, all time and last 30 days.
    // AI dollars are measured per reply; voice dollars are the value of the
    // ElevenLabs credits used (the plan itself is a flat monthly price).
    const spendOf = (u) => {
      const aiUsd = aiCosts(aiEnvNow, u, perCall).estimateUsd;
      const ttsUsd = !u.ttsChars ? 0 : (Number.isFinite(perK) ? +(u.ttsChars / 1000 * perK).toFixed(4) : null);
      return { aiUsd, aiCalls: u.aiCalls || 0, ttsUsd, ttsChars: u.ttsChars || 0, totalUsd: aiUsd == null || ttsUsd == null ? null : +(aiUsd + ttsUsd).toFixed(4) };
    };
    const allTime = store.adminUsage("1970-01-01T00:00:00.000Z");
    const emails = emailList(since, tools.toolOfSession);
    return {
          generatedAt: new Date().toISOString(), days, since,
          commit: env.VERCEL_GIT_COMMIT_SHA || "local",
          storage: env.V360_STORAGE || "local", retentionDays: RETENTION_DAYS,
          mainFlow: site.mainFlow,
          signInRequired: !adminOpen,
          usage,
          // The same numbers for each tool alone: Resource Assistant and
          // Vision Assessment (question version and full-screen test).
          byTool: tools.byTool,
          live: await liveNow().catch(() => null),
          spend: { allTime: spendOf(allTime), last30: spendOf(usage), since: store.firstSessionAt(), voicePlanUsd: plan.plan.usd, voicePlanName: plan.plan.name },
          feedback: await feedback.stats(days).catch(() => null),
          costs: {
            ai: { ...aiCosts(withAiSetting(env, site.ai && site.ai.mode), usage, perCall), switchMode: site.ai ? site.ai.mode : null, envMode: env.V360_AI_UNDERSTANDING || "off", keySet: aiCredentialSet(env) },
            tts: {
              provider: tts, keySet: ttsKeySet(env), switchOn: site.voice.elevenlabs,
              voiceId: env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE_ID, model: env.ELEVENLABS_MODEL || DEFAULT_TTS_MODEL,
              chars: usage.ttsChars, per1kUsd: Number.isFinite(perK) ? perK : null, plan,
              estimateUsd: !usage.ttsChars ? 0 : (Number.isFinite(perK) ? +(usage.ttsChars / 1000 * perK).toFixed(4) : null),
            },
            email: { transport: ctx.actions.transportName(), estimateUsd: ctx.actions.transportName() === "outbox" ? 0 : null },
          },
          emails,
          needs: needsYou(emails),
          screenChecks: await screenCheckMonth(site, checkRows).catch(() => null),
          settings: {
            corpusVersion: corpus.version, organizations: corpus.organizations.length, policyVersion: POLICY_VERSION,
            emailTransport: ctx.actions.transportName(), tts, aiUnderstanding: ai,
            storage: { ...(gh.kind === "github" ? { kind: "github", repo: gh.repo } : { kind: "local" }), data: gh.dataKind || gh.kind, sessions: store.durableKind },
            editsOn, mcpKeyRequired: !!env.V360_MCP_KEY, publishing: access.publishing, publishingNote: access.note,
          },
    };
  }

  // A named workflow must be published and pass its checks, or the link is
  // refused: a broken link must never collect details into the wrong form.
  // No name means the main workflow (falling back to referral).
  async function flowForStart(id, { row } = {}) {
    if (row === "assessment" && (id === undefined || id === null || id === "")) {
      const rows = liveRows(await settings.site().catch(() => ({ mainFlow: "referral", assessmentFlow: "vision-assessment", features: { screenCheck: false } })));
      return flowMeta(corpus, rows.assessment.flow) || flowMeta(corpus, "vision-assessment") || flowMeta(corpus, "referral");
    }
    if (id !== undefined && id !== null && id !== "") {
      const name = String(id);
      const F = /^[a-z0-9-]{1,40}$/.test(name) ? flowMeta(corpus, name) : null;
      if (!F) { const e = httpError(404, "This form isn't available."); e.code = "unknown_flow"; throw e; }
      return F;
    }
    const main = (await settings.site().catch(() => ({ mainFlow: "referral" }))).mainFlow;
    return flowMeta(corpus, main) || flowMeta(corpus, "referral");
  }

  function publicOrigin(req) {
    if (env.V360_PUBLIC_ORIGIN) return String(env.V360_PUBLIC_ORIGIN).replace(/\/+$/, "");
    if (env.V360_SERVERLESS) return "https://vision360.agenticarc.ai";
    const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost:8360";
    return (isSecure(req) ? "https://" : "http://") + host;
  }
  ctx.publicOrigin = publicOrigin;

  // Who a conversation or screen check belongs to, for staff pages: the name
  // they gave (or typed into a form) and an email they gave, if any.
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  function personOfSession(id, formNames) {
    const s = store.getSession(id);
    if (!s) return null;
    const st = s.state || {};
    const names = st.names || {};
    const name = names.caller || names.subject || (formNames && formNames.get(id)) || null;
    let email = (st.email && st.email.address) || (st.staff && st.staff.contact && st.staff.contact.method === "email" ? st.staff.contact.value : null) || null;
    if (!email) {
      const a = store.getAnswers(id).find((x) => x.kind === "answer" && typeof x.value === "string" && EMAIL_RE.test(x.value.trim()));
      if (a) email = a.value.trim();
    }
    return { name: name ? String(name).slice(0, 80) : null, email: email ? String(email).slice(0, 200) : null };
  }
  async function personOfCheck(c) {
    if (c && c.consent_contact && c.contact) return { name: c.contact.first_name || null, email: c.contact.email || null };
    if (c && c.assessment_session_id) return personOfSession(c.assessment_session_id);
    return null;
  }

  // Conversations for the admin list (and the connector), newest first, with filters.
  function listConversations(f = {}) {
    const open = new Map(store.allOpenReviews().map((r) => [r.session_id, r.n]));
    // Each conversation's person: the name they gave the assistant, or the
    // name typed into a form-style workflow.
    const formNames = store.namesFromAnswers ? store.namesFromAnswers() : new Map();
    const all = store.listSessions().map((s) => ({ ...s, name: s.name || formNames.get(s.id) || null, flow_title: s.flow_title || (flowMeta(corpus, s.flow_id) || {}).title || s.flow_id, tool: toolOfFlow(s.flow_id), openReviews: open.get(s.id) || 0, flowLive: flowRunnable(s.flow_id) }));
    // Every workflow that has conversations, including deleted ones (by the title they had).
    const flowsSeen = new Map([...corpus.flows.values()].map((F) => [F.id, { id: F.id, title: F.title, live: true, tool: toolOfFlow(F.id) }]));
    for (const s of all) if (!flowsSeen.has(s.flow_id)) flowsSeen.set(s.flow_id, { id: s.flow_id, title: s.flow_title || s.flow_id, live: false, tool: null });
    const tool = TOOLS.includes(f.tool) ? f.tool : null;
    // Every filter but the tool, so each tool's count can be shown beside the toggle.
    const others = all.filter((s) =>
      (!f.flow || f.flow === "all" || s.flow_id === f.flow) &&
      (!f.status || f.status === "all" || s.staff_status === f.status) &&
      (!f.stage || f.stage === "all" || (f.stage === "ended" ? s.status === "ended" || s.phase === "closed" : s.phase === f.stage)) &&
      (!f.attention || (f.attention === "yes" ? s.openReviews > 0 : s.openReviews === 0)) &&
      (!f.from || localDay(s.created_at) >= f.from) &&
      (!f.to || localDay(s.created_at) <= f.to) &&
      (!f.q || s.id.startsWith(String(f.q).trim().toLowerCase()) || (s.name && s.name.toLowerCase().includes(String(f.q).trim().toLowerCase()))));
    const rows = tool ? others.filter((s) => s.tool === tool) : others;
    const toolCounts = { all: others.length, assistant: others.filter((s) => s.tool === "assistant").length, assessment: others.filter((s) => s.tool === "assessment").length };
    const limit = Math.min(200, Math.max(1, Number(f.limit) || 50)), offset = Math.max(0, Number(f.offset) || 0);
    const page = rows.slice(offset, offset + limit).map((s) => ({ ...s, actions: store.actionsForSession(s.id).map((a) => ({ type: a.type, status: a.status })) }));
    return { sessions: page, total: rows.length, totalAll: all.length, toolCounts, offset, limit, flows: [...flowsSeen.values()] };
  }

  function turnResponse(session, turn) {
    return { turn, state: dialogue.snapshot(session) };
  }

  async function processQueueSoon() {
    // Run due actions now; the dev server also polls on an interval.
    try { await ctx.actions.drain(5); } catch (e) { console.error("worker error", e.message); }
  }

  // OAuth sign-in for the connector (see oauth.mjs): approve with the admin password.
  const oauth = createOAuth({
    getSecret: async () => (await settings.auth()).secret,
    checkPassword: async (pw) => { const a = await settings.auth(); return !!a.passwordHash && verifyPassword(pw, a.passwordHash); },
    isSignedIn: async (req) => !!(await staffUser(req)),
    origin: publicOrigin,
    limiter,
  });

  async function handle(req, res) {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname.replace(/\/+$/, "");
    const method = req.method;
    try {
      await refreshRouting();
      const ip = String(req.headers["x-forwarded-for"] || (req.socket && req.socket.remoteAddress) || "local").split(",")[0].trim();
      // OAuth endpoints first: apps call /oauth/token and /oauth/register from
      // their own servers or other origins, so they skip the same-site check.
      if (await oauth.handle(req, res, url, ip)) return;
      // Admin pages and their files: only for someone signed in.
      if (p === "/admin" || p.startsWith("/admin/")) {
        if (!limiter(ip + ":pages", 600)) throw httpError(429, "Too many requests — please wait a moment.");
        return serveAdmin(req, res, url, adminOpen || !!(await staffUser(req)));
      }
      const signInRoute = /^\/api\/(staff\/login|admin\/(login|setup|password))$/.test(p);
      // Signed-in staff browsing the admin make many small reads (each page
      // fills its sidebar badges); they get a bigger allowance of their own.
      const staffRead = method === "GET" && !signInRoute && (adminOpen || parseCookies(req.headers.cookie)[STAFF_COOKIE]) && !!(await staffUser(req).catch(() => null) || adminOpen);
      if (!limiter(staffRead ? ip + ":staff" : ip, signInRoute ? 10 : staffRead ? 600 : 120)) throw httpError(429, "Too many requests — please wait a moment.");
      if (method !== "GET") checkOrigin(req);

      if (p === "/api/health" && method === "GET") {
        return send(res, 200, {
          ok: true, commit: env.VERCEL_GIT_COMMIT_SHA || "local", corpusVersion: corpus.version, hashes: corpus.hashes, organizations: corpus.organizations.length,
          policyVersion: POLICY_VERSION, emailTransport: ctx.actions.transportName(), retentionDays: RETENTION_DAYS,
          storage: env.V360_STORAGE || "local",
          stores: { content: gh.kind, adminData: gh.dataKind || gh.kind, sessions: store.durableKind || "local" },
          ...(supabaseKeyProblem(env) ? { storeProblem: supabaseKeyProblem(env) } : {}),
          publishing: access.publishing,
          tts: { provider: ttsInfo(env, await voiceSwitch()).provider },
          aiUnderstanding: await aiEnv().then((e) => aiEnabled(e) ? { on: true, mode: aiMode(e), provider: aiProvider(e), model: aiModel(e) } : { on: false }),
        });
      }

      // Fixed sample sentence for the voice picker (never arbitrary text).
      // The assistant's fixed lines (welcome, display replies), voiced only
      // when the line is listed in site/voice-phrases.js. Cached per server copy.
      if (p === "/api/tts-phrase" && method === "POST") {
        if (!ttsEnabled(env, await voiceSwitch())) throw httpError(404, "Natural voice is not set up");
        const body = await readJson(req);
        const text = String(body.text || "");
        if (!voicePhrases().allowed.has(text)) throw httpError(404, "That line isn't one the assistant says");
        const rate = [0.7, 0.85, 1, 1.2, 1.4].includes(Number(body.rate)) ? Number(body.rate) : 1;
        // With word timings, for the word highlighter: JSON { audio, words }.
        if (body.timed === true) {
          const tkey = "timed|" + rate + "|" + text;
          if (!phraseCache.has(tkey)) {
            if (phraseCache.size > 400) phraseCache.clear();
            phraseCache.set(tkey, await synthesizeTimed(env, ttsFetch, { text, rate }));
            store.audit("system", null, "tts", { chars: text.length, timed: true });
          }
          return send(res, 200, phraseCache.get(tkey));
        }
        const key = rate + "|" + text;
        if (!phraseCache.has(key)) {
          if (phraseCache.size > 400) phraseCache.clear();
          phraseCache.set(key, await synthesize(env, ttsFetch, { text, rate }));
          store.audit("system", null, "tts", { chars: text.length });
        }
        const audio = phraseCache.get(key);
        res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "Content-Length": audio.length });
        return res.end(audio);
      }
      if (p === "/api/tts-sample" && method === "GET") {
        if (!ttsEnabled(env, await voiceSwitch())) throw httpError(404, "Natural voice is not set up");
        const rate = Number(url.searchParams.get("rate")) || 1;
        const key = String(rate);
        if (!sampleCache.has(key)) sampleCache.set(key, await synthesize(env, ttsFetch, { text: "Hi, I'm the Vision 360 assistant. Tell me a little about what's going on, and I'll help you find the right services.", rate }));
        const audio = sampleCache.get(key);
        res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "Content-Length": audio.length });
        return res.end(audio);
      }

      // ---------------- conversation -------------------------------------
      if (p === "/api/session" && method === "POST") {
        const body = await readJson(req);
        if (body.noticeAccepted !== true) throw httpError(400, "The demo notice must be accepted first.");
        const F = await flowForStart(body.flow, { row: body.for === "assessment" ? "assessment" : undefined });
        const token = newToken();
        const chain = await linkedChain(body.from);
        const link = { chain, offer: otherToOffer(kindOfFlow(F.id), chain) };
        const { session, turn } = await turns.start({ mode: body.mode, tokenHash: tokenHash(token), flow: { id: F.id, title: F.title, version: F.version }, display: body.display, link });
        ctx.markDirty(session.id);
        return send(res, 201, { sessionId: session.id, token, flow: { id: F.id, title: F.title }, ...turnResponse(session, turn) });
      }
      // Which workflow a public page runs: /f/<id>, or the main one for the home page.
      if (p === "/api/assistant" && method === "GET") {
        const F = await flowForStart(url.searchParams.get("flow") || undefined, { row: url.searchParams.get("for") === "assessment" ? "assessment" : undefined });
        const main = (await settings.site()).mainFlow;
        return send(res, 200, { flow: { id: F.id, title: F.title, description: F.description, intro: F.flow.intro || null, privacy: F.flow.privacy_notice || null, routing: F.routing, main: F.id === main } });
      }
      // QR code for a workflow's public link (/f/<id>), for posters and flyers.
      let qm = p.match(/^\/api\/qr\/([a-z0-9-]{1,40})\.svg$/);
      if (qm && method === "GET") {
        const F = flowMeta(corpus, qm[1]);
        if (!F) throw httpError(404, "No published workflow called " + qm[1]);
        const svg = qrSvg(`${publicOrigin(req)}/f/${F.id}`, { title: F.title });
        res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Disposition": `inline; filename="vision360-${F.id}-qr.svg"` });
        return res.end(svg);
      }
      if (p === "/api/site" && method === "GET") {
        const site = await settings.site();
        const main = site.mainFlow;
        const origin = publicOrigin(req);
        const rows = liveRows(site);
        return send(res, 200, { mainFlow: flowRunnable(main) ? main : "referral", assessmentFlow: rows.assessment.flow, live: { assistant: rows.assistant.live, assessment: rows.assessment.live }, features: site.features, flows: [...corpus.flows.values()].map((F) => ({ id: F.id, title: F.title, group: F.group, main: F.id === main, url: `${origin}/f/${F.id}` })) });
      }

      // The full-screen Vision Assessment test (Screen Settings Check): off
      // until it is made live on the Workflows page. Before that, signed-in
      // staff can try it ("Try it", which sends X-V360-Preview). The browser
      // shows the tests; every answer comes here and the server decides
      // what's next (server/lib/screen-check.mjs).
      if (p === "/api/check" || p.startsWith("/api/check/")) {
        // Also open to the voice version (/assessment/?ai=1) for an admin or
        // someone who has the /talk/ password, before it's live for everyone.
        const aiTester = req.headers["x-v360-ai"] === "1" && (!!(await staffUser(req).catch(() => null)) || adminOpen || talkTokenOk(env, await settings.auth().then((a) => a.secret).catch(() => null), parseCookies(req.headers.cookie)[TALK_COOKIE]));
        if (!(await settings.site()).features.screenCheck && !aiTester && !(req.headers["x-v360-preview"] === "1" && (await staffUser(req) || adminOpen))) throw httpError(404, "Not available.");
        return await handleCheck(req, res, p, method, ip);
      }

      // Feedback at the end of a conversation: needs that conversation's own
      // token, works after it has ended, and is stored apart from it.
      let fm = p.match(/^\/api\/session\/([0-9a-f-]{36})\/feedback(\/skip)?$/);
      if (fm && method === "POST") {
        if (!limiter(ip + ":feedback", 20)) throw httpError(429, "Too many requests — please wait a moment.");
        const s = await loadSession(req, fm[1]);
        const base = { session_id: s.id, flow_id: s.flow_id || "referral", flow_title: s.flow_title || (flowMeta(corpus, s.flow_id || "referral") || {}).title || null, tool: feedbackTool(s.flow_id) };
        if (fm[2]) {
          const out = await feedback.upsert({ ...base, skipped: true });
          store.audit("system", s.id, "feedback_skipped", null);
          return send(res, 200, { ok: true, skipped: true, id: out && out.id });
        }
        const clean = cleanFeedback(await readJson(req, 32 * 1024));
        const out = await feedback.upsert({ ...base, ...clean, skipped: false });
        store.audit("system", s.id, "feedback", { chars: clean.text ? clean.text.length : 0, rating: clean.rating || null });
        return send(res, 200, { ok: true, id: out && out.id });
      }
      if (p === "/api/admin/feedback" && method === "GET") {
        await requireStaff(req);
        const f = Object.fromEntries(url.searchParams);
        const tool = feedback.TOOLS.includes(f.tool) ? f.tool : null;
        const day = (d, next) => localDayStart(d, next);
        const md = f.format === "md";
        const query = { tool, from: day(f.from), to: day(f.to, true), rating: /^[1-5]$/.test(f.rating || "") ? Number(f.rating) : null, q: f.q ? String(f.q).slice(0, 100) : null,
          limit: md ? 1000 : Math.min(Math.max(Number(f.limit) || 50, 1), 200), offset: md ? 0 : Math.max(Number(f.offset) || 0, 0) };
        const { items, total } = await feedback.list(query);
        await pullRecent(36500).catch(() => {});
        const known = new Set(store.listSessions(100000).map((x) => x.id));
        const formNames = store.namesFromAnswers ? store.namesFromAnswers() : new Map();
        const rows = [];
        for (const x of items) {
          let who = known.has(x.session_id) ? personOfSession(x.session_id, formNames) : null;
          if (!who && /^[0-9a-f-]{36}$/.test(x.session_id || "")) who = await personOfCheck(await checks.getCheck(x.session_id).catch(() => null));
          rows.push({ ...x, conversation_exists: known.has(x.session_id), person_name: (who && who.name) || null, person_email: (who && who.email) || null });
        }
        if (md) {
          const filters = [tool && TOOL_NAMES[tool], query.rating && `rating ${query.rating}`, f.from && `from ${f.from}`, f.to && `to ${f.to}`, query.q && `“${query.q}”`].filter(Boolean).join(", ");
          await flushDirty();
          res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
          return res.end(feedbackMarkdown(rows, { filters }));
        }
        return send(res, 200, { items: rows.map((x) => ({ ...x, markdown: feedbackItemMarkdown(x) })), total, stats: await feedback.stats(30) });
      }
      if (p === "/api/admin/feedback/delete" && method === "POST") {
        const u = await requireStaff(req);
        requireSameSite(req);
        if (!limiter(ip + ":write", 30)) throw httpError(429, "Too many changes at once — please wait a minute.");
        const body = await readJson(req, 64 * 1024);
        if (body.confirm !== "DELETE") throw httpError(400, "Type DELETE to confirm.");
        const ids = [...new Set(Array.isArray(body.ids) ? body.ids.map(String) : [])];
        if (!ids.length) throw httpError(400, "Choose at least one item.");
        if (ids.length > 200) throw httpError(400, "Delete at most 200 items at a time.");
        if (ids.some((id) => !/^[0-9a-f-]{36}$/.test(id))) throw httpError(400, "Invalid feedback id.");
        const n = await feedback.remove(ids);
        store.audit("staff:" + u.username, null, "feedback_deleted", { count: n });
        return send(res, 200, { ok: true, deleted: n });
      }

      let m = p.match(/^\/api\/session\/([0-9a-f-]{36})(?:\/(turn|state|event|end|tts))?$/);
      if (m) {
        const id = m[1], sub = m[2] || "state";
        // Voicing a reply changes nothing, so it must not mark the
        // conversation for copying: that copy could be older than a turn saved
        // since by another server copy.
        if (method !== "GET" && sub !== "tts") ctx.markDirty(id);
        if (sub === "state" && method === "GET") {
          const s = await loadSession(req, id);
          return send(res, 200, { state: dialogue.snapshot(s) });
        }
        if (method !== "POST") throw httpError(405, "Method not allowed");
        const body = await readJson(req);
        return await withLock(id, async () => {
          const s = await loadSession(req, id);
          if (sub === "turn") {
            const clientTurnId = String(body.clientTurnId || "").slice(0, 64);
            if (clientTurnId) {
              const cached = store.cachedTurn(id, clientTurnId);
              if (cached) return send(res, 200, { ...cached, replayed: true });
            }
            const { reply, session } = await turns.turn(s, body);
            const out = turnResponse(session, reply);
            if (clientTurnId) store.cacheTurn(id, clientTurnId, out);
            return send(res, 200, out);
          }
          if (sub === "event") return send(res, 200, await turns.event(s, body));
          if (sub === "tts") {
            // Voice ONLY the assistant's own latest reply for this session.
            if (!ttsEnabled(env, await voiceSwitch())) throw httpError(404, "Natural voice is not set up");
            const last = s.state.lastAssistant;
            if (!last || String(body.turnId || "") !== last.turnId) throw httpError(409, "That reply is no longer current");
            const n = (ttsCount.get(id) || 0) + 1;
            ttsCount.set(id, n);
            if (n > 300) throw httpError(429, "Voice limit reached for this session");
            const text = last.speech || last.text;
            const audio = await synthesize(env, ttsFetch, { text, rate: body.rate });
            store.audit("system", id, "tts", { chars: Math.min(String(text).length, 2500) });
            res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "Content-Length": audio.length });
            return res.end(audio);
          }
          if (sub === "end") return send(res, 200, await turns.end(s));
          throw httpError(404, "Not found");
        });
      }

      // ---------------- admin sign-in ---------------------------------------
      if (p === "/api/admin/me" && method === "GET") {
        const a = await settings.auth();
        const u = await staffUser(req);
        return send(res, 200, { signedIn: !!u || adminOpen, open: adminOpen && !u, setupNeeded: !a.source, canSetUp: !a.source && !env.V360_SERVERLESS && settings.privateData });
      }
      if (p === "/api/admin/login" && method === "POST") {
        requireSameSite(req);
        const body = await readJson(req);
        const a = await settings.auth();
        if (!a.source) throw httpError(503, "No admin password is set up on this site yet.");
        if (!verifyPassword(String(body.password || ""), a.passwordHash)) {
          store.audit("admin", null, "login_failed", null);
          throw httpError(401, "That password isn't right.");
        }
        store.audit("admin", null, "login", null);
        return send(res, 200, { ok: true }, { "Set-Cookie": staffCookie(signSession(a.secret, ADMIN_USER), isSecure(req)) });
      }
      if (p === "/api/admin/logout" && method === "POST") {
        return send(res, 200, { ok: true }, { "Set-Cookie": clearStaffCookie(isSecure(req)) });
      }
      // First password on a local machine only; the hosted site is set up by the owner.
      if (p === "/api/admin/setup" && method === "POST") {
        requireSameSite(req);
        const a = await settings.auth();
        if (a.source || env.V360_SERVERLESS) throw httpError(403, "An admin password is already set up. Change it in Settings.");
        const body = await readJson(req);
        await settings.setPassword(body.password);
        const b = await settings.auth();
        store.audit("admin", null, "password_set", null);
        return send(res, 200, { ok: true }, { "Set-Cookie": staffCookie(signSession(b.secret, ADMIN_USER), isSecure(req)) });
      }
      if (p === "/api/admin/password" && method === "POST") {
        await requireStaff(req);
        requireSameSite(req);
        const body = await readJson(req);
        const a = await settings.auth();
        if (a.source && !verifyPassword(String(body.current || ""), a.passwordHash)) throw httpError(401, "The current password isn't right.");
        if (String(body.password || "") !== String(body.confirm || "")) throw httpError(400, "The two new passwords don't match.");
        const out = await settings.setPassword(body.password);
        const b = await settings.auth();
        store.audit("admin", null, "password_changed", null);
        await requests.logChange({ title: "Admin password changed", summary: "The admin password was changed. Everyone else was signed out.", kind: "app" }).catch(() => {});
        return send(res, 200, { ok: true, changedAt: out.changedAt }, { "Set-Cookie": staffCookie(signSession(b.secret, ADMIN_USER), isSecure(req)) });
      }
      // Change requests › Build dashboard: live build log. Admins only.
      if (p === "/api/admin/build-log" && method === "GET") {
        await requireStaff(req);
        if (url.searchParams.get("fresh") === "1" && limiter(ip + ":build-log", 6)) buildLog.clearCache();
        return send(res, 200, await buildLog.get());
      }
      if (p.startsWith("/api/admin/ai-beta/") || p.startsWith("/api/talk/")) return await aiBetaRoutes(req, res, p, method);
      if (p.startsWith("/api/admin/outreach") || p.startsWith("/api/outreach/") || /^\/api\/session\/[^/]+\/outreach\/run$/.test(p)) return await outreachRoutes(req, res, p, method, ip);
      // ---------------- site settings (main workflow, voice switch) ----------
      if (p === "/api/admin/settings" && (method === "GET" || method === "PUT")) {
        const u = await requireStaff(req);
        if (method === "GET") return send(res, 200, { settings: await settings.site(), live: liveRows(await settings.site()), voiceKeySet: ttsKeySet(env), email: { ...emailRouting(env, await settings.site()), transport: ctx.actions.transportName(), mode: ctx.actions.emailMode(), canSave: settings.privateData } });
        requireSameSite(req);
        if (!limiter(ip + ":write", 30)) throw httpError(429, "Too many changes at once — please wait a minute.");
        const body = await readJson(req);
        // What is live in each Workflows row: mainFlow (Resource Assistant)
        // or assessment (a Vision Assessment workflow, or "live-test").
        // features.screenCheck still works: on = the test, off = the conversation.
        const liveId = body.mainFlow !== undefined ? String(body.mainFlow) : body.assessment !== undefined ? String(body.assessment)
          : body.features && body.features.screenCheck !== undefined ? (body.features.screenCheck === true ? LIVE_TEST : liveRows(await settings.site()).assessment.flow) : null;
        if (liveId !== null) {
          const row = body.mainFlow !== undefined ? "assistant" : "assessment";
          const out = await setLive(liveId, { row });
          store.audit("staff:" + u.username, null, "settings_changed", out.patch);
          return send(res, 200, { settings: await settings.site(), live: liveRows(await settings.site()), note: out.what });
        }
        const patch = {};
        if (body.email) {
          // Staff inboxes (comma or new line separated) and Reply-To; empty
          // means "use the Vercel settings".
          const list = String(body.email.staff || "").split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
          const bad = list.filter((e) => !EMAIL_RE.test(e));
          const replyTo = String(body.email.replyTo || "").trim();
          if (bad.length) throw httpError(400, "These don't look like email addresses: " + bad.join(", "));
          if (replyTo && !EMAIL_RE.test(replyTo)) throw httpError(400, "The reply address doesn't look like an email address.");
          if (list.length > 10) throw httpError(400, "Up to 10 staff addresses.");
          patch.email = { staff: list, replyTo: replyTo || null };
          await settings.updateSite(patch);
          await refreshRouting();
          store.audit("staff:" + u.username, null, "settings_changed", { email: { staff: list.length, replyTo: !!replyTo } });
          await requests.logChange({ title: "Email routing changed", summary: `Staff emails and alerts now go to ${list.length ? list.length + " address" + (list.length > 1 ? "es" : "") : "the Vercel default"}; replies go to ${replyTo ? "the saved address" : "the Vercel default"}.`, kind: "app" }).catch(() => {});
          return send(res, 200, { settings: await settings.site(), live: liveRows(await settings.site()), email: { ...routing, transport: ctx.actions.transportName(), mode: ctx.actions.emailMode(), canSave: settings.privateData } });
        }
        if (body.ai && body.ai.mode !== undefined) {
          const mode = body.ai.mode === null || body.ai.mode === "default" ? null : String(body.ai.mode);
          if (mode !== null && !["off", "shadow", "on"].includes(mode)) throw httpError(400, "AI help can be off, shadow or on.");
          if ((mode === "on" || mode === "shadow") && !aiCredentialSet(env)) throw httpError(400, "Add ANTHROPIC_API_KEY in Vercel first, then switch AI help on.");
          await settings.updateSite({ ai: { mode } });
          store.audit("staff:" + u.username, null, "settings_changed", { ai: { mode } });
          const label = { off: "off", shadow: "to shadow mode (logged, not used)", on: "on" }[mode] || "back to the Vercel setting";
          await requests.logChange({ title: "AI answer help changed", summary: `AI answer help (Claude Haiku) switched ${label}.`, kind: "app" }).catch(() => {});
          return send(res, 200, { settings: await settings.site(), live: liveRows(await settings.site()) });
        }
        if (body.voice && body.voice.elevenlabs !== undefined) {
          if (body.voice.elevenlabs && !ttsKeySet(env)) throw httpError(400, "Add ELEVENLABS_API_KEY in Vercel first, then switch natural voice on.");
          patch.voice = { elevenlabs: !!body.voice.elevenlabs };
        }
        if (!Object.keys(patch).length) throw httpError(400, "Nothing to change.");
        await settings.updateSite(patch);
        store.audit("staff:" + u.username, null, "settings_changed", patch);
        await requests.logChange({ title: "Voice setting changed", summary: `Natural voice (ElevenLabs) switched ${patch.voice.elevenlabs ? "on" : "off"}.`, kind: "app" }).catch(() => {});
        return send(res, 200, { settings: await settings.site(), live: liveRows(await settings.site()) });
      }
      // ---------------- staff -------------------------------------------
      if (p === "/api/staff/login" && method === "POST") {
        const body = await readJson(req);
        const user = store.staffUserByName(String(body.username || "").trim().toLowerCase());
        if (!user || !verifyPassword(String(body.password || ""), user.password_hash)) {
          store.audit("staff", null, "login_failed", { username: String(body.username || "").slice(0, 40) });
          throw httpError(401, "Wrong username or password.");
        }
        // Signed cookie when a server secret exists (works on every server
        // copy); otherwise a session row in this copy's database.
        let tok;
        if (signer) tok = signSession(signer, user.username);
        else { tok = newToken(); store.createStaffSession(tokenHash(tok), user.id); }
        store.audit("staff:" + user.username, null, "login", null);
        return send(res, 200, { ok: true, username: user.username }, { "Set-Cookie": staffCookie(tok, isSecure(req)) });
      }
      if (p === "/api/staff/logout" && method === "POST") {
        const tok = parseCookies(req.headers.cookie)[STAFF_COOKIE];
        if (tok) store.deleteStaffSession(tokenHash(tok));
        return send(res, 200, { ok: true }, { "Set-Cookie": clearStaffCookie(isSecure(req)) });
      }
      if (p === "/api/staff/me" && method === "GET") {
        const u = await staffUser(req);
        if (u) return send(res, 200, { username: u.username, signInRequired: !adminOpen });
        return adminOpen ? send(res, 200, { username: OPEN_ADMIN.username, open: true, signInRequired: false }) : send(res, 401, { error: "Not signed in" });
      }
      // ---------------- requests and change log ------------------------
      if (p === "/api/requests" || p.startsWith("/api/requests/") || p === "/api/changelog") {
        const staff = await requireStaff(req);
        if (method !== "GET") {
          requireSameSite(req);
          if (!editsOn) throw httpError(403, "Editing is turned off on this site (V360_FLOW_EDITS=off).");
          if (!limiter(ip + ":write", 30)) throw httpError(429, "Too many changes at once — please wait a minute.");
        }
        if (p === "/api/changelog" && method === "GET") {
          await reconcileSoon();
          return send(res, 200, { entries: await requests.changelog() });
        }
        if (p === "/api/requests" && method === "GET") {
          const page = url.searchParams.get("page");
          const rows = await requests.list({ page: page || undefined });
          return send(res, 200, { requests: page ? rows.slice(0, 5) : rows });
        }
        if (p === "/api/requests" && method === "POST") {
          // Who asked: the name typed in the request box, else a personal staff
          // sign-in (the shared admin password names no one).
          const b = await readJson(req);
          const own = staff && staff.username && ![ADMIN_USER, OPEN_ADMIN.username].includes(staff.username) ? staff.username : null;
          return send(res, 201, { request: await requests.create({ ...b, requested_by: b.requested_by || own }) });
        }
        const rm = p.match(/^\/api\/requests\/([0-9a-f-]{36})(?:\/(comment|status|cancel))?$/);
        if (rm) {
          if (method === "DELETE" && !rm[2]) return send(res, 200, await requests.remove(rm[1]));
          if (method === "POST" && rm[2] === "comment") return send(res, 200, { request: await requests.comment(rm[1], { author: "team", body: (await readJson(req)).body }) });
          if (method === "POST" && rm[2] === "status") return send(res, 200, { request: await requests.setStatus(rm[1], await readJson(req)) });
          if (method === "POST" && rm[2] === "cancel") return send(res, 200, { request: await requests.cancel(rm[1]) });
        }
        throw httpError(404, "Not found");
      }
      // ---------------- MCP (Claude / ChatGPT connector) ------------------
      if (p === "/api/mcp") {
        if (method === "DELETE") { res.writeHead(200, { "Cache-Control": "no-store" }); return res.end(); }
        if (method !== "POST") return send(res, 405, { error: "This MCP endpoint takes POST (Streamable HTTP, JSON responses)." }, { Allow: "POST, DELETE" });
        // An OAuth access token from "Connect" in Claude (see oauth.mjs) is enough.
        const bearerToken = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
        const viaOAuth = bearerToken ? await oauth.verifyAccess(bearerToken, req) : null;
        if (env.V360_MCP_KEY && !viaOAuth) {
          // Header for clients that can send one (Claude Code); ?key= in the
          // connector URL for Claude.ai and ChatGPT custom connectors.
          // Accept the key from ANY of these places: a client may add its own
          // Authorization header, which must not hide a correct ?key=.
          const sources = {
            header: req.headers["x-v360-key"] || "",
            bearer: String(req.headers.authorization || "").replace(/^Bearer\s+/i, ""),
            query: url.searchParams.get("key") || "",
          };
          const want = tokenHash(env.V360_MCP_KEY);
          const ok = Object.values(sources).some((v) => v && tokenMatches(v, want));
          if (!ok) {
            // Never log the values; only which places had something, so a
            // refused request can be traced to the client that sent it.
            try { console.log("mcp refused", JSON.stringify({ present: Object.keys(sources).filter((k) => sources[k]), agent: String(req.headers["user-agent"] || "").slice(0, 80), session: !!req.headers["mcp-session-id"] })); } catch (e) {}
            // With OAuth set up (an admin password exists), answer 401 and say
            // where to sign in, so Claude's Connect / Reconnect works. Without
            // it, 403: a bare 401 would send Claude looking for a sign-in that
            // doesn't exist and leave the connector stuck on "Reconnect".
            if (await oauth.available()) return send(res, 401, { error: "Sign in to connect: use Connect in your app, or add ?key= to the connector URL." }, { "WWW-Authenticate": oauth.challenge(req) });
            throw httpError(403, "This connector's key is missing or wrong. Check the key at the end of the connector URL (?key=...) in your Claude connector settings.");
          }
        }
        if (!limiter(ip + ":mcp", 120)) throw httpError(429, "Too many requests — please wait a moment.");
        const out = await mcp.handle(await readJson(req, BIG_BODY));
        // Stateless server; a session id is still handed out for clients that expect one.
        const sid = req.headers["mcp-session-id"] || (Array.isArray(out.body) ? null : out.body && out.body.result && out.body.result.serverInfo ? randomUUID() : null);
        const extra = sid ? { "Mcp-Session-Id": sid } : {};
        if (out.status === 202) { res.writeHead(202, { "Cache-Control": "no-store", ...extra }); return res.end(); }
        return send(res, 200, out.body, extra);
      }
      // ---------------- workflows ---------------------------------------
      if (p === "/api/flows" || p.startsWith("/api/flows/")) {
        await requireStaff(req);
        if (method !== "GET") {
          requireSameSite(req);
          if (!editsOn) throw httpError(403, "Editing is turned off on this site (V360_FLOW_EDITS=off).");
          if (!access.writesAllowed) throw httpError(503, access.note);
          if (!limiter(ip + ":write", 30)) throw httpError(429, "Too many changes at once — please wait a minute.");
        }
        if (p === "/api/flows" && method === "GET") {
          const main = (await settings.site()).mainFlow;
          const rows = liveRows(await settings.site());
          const origin = publicOrigin(req);
          const onSite = (f) => f.id === (f.group === "assessment" ? rows.assessment.live : rows.assistant.live);
          const canGoLive = (f) => flowRunnable(f.id) && (f.group === "assessment" || f.routing);
          const list = (await flows.list()).map((f) => ({ ...f, main: f.id === main, onSite: onSite(f), canGoLive: canGoLive(f), live: flowRunnable(f.id), url: flowRunnable(f.id) ? `${origin}/f/${f.id}` : null, qr: flowRunnable(f.id) ? `/api/qr/${f.id}.svg` : null }));
          return send(res, 200, { flows: list, mainFlow: main, rows, storage: gh.kind, editsOn, publishing: access.publishing, keyRequired: access.keyRequired });
        }
        if (p === "/api/flows" && method === "POST") {
          const u = await requireStaff(req);
          const b = await readJson(req);
          return send(res, 201, await flows.create({ id: b.id, title: b.title, description: b.description, copyFrom: b.copyFrom || null, author: b.author || u.username, group: b.group || undefined }));
        }
        const fm = p.match(/^\/api\/flows\/([a-z0-9-]{1,40})(?:\/(draft|check|try|publish|revert|versions)(?:\/([0-9a-z-]{7,40}))?)?$/);
        if (fm) {
          const [, id, action, arg] = fm;
          if (!action && method === "GET") return send(res, 200, await flows.get(id));
          if (!action && method === "DELETE") {
            const b = await readJson(req);
            if (b.confirm !== "DELETE") throw httpError(400, "Type DELETE to confirm.");
            const m = (await flows.registry()).find((x) => x.id === id);
            if (m && m.status !== "draft") requirePublishKey(req);
            const rows = liveRows(await settings.site());
            const out = await flows.remove(id, { name: b.name, mainFlow: (await settings.site()).mainFlow, live: [rows.assistant.live, rows.assessment.flow] });
            return send(res, 200, { ...out, live: out.state === "removed" ? "Removed." : liveMessage(out) });
          }
          if (action === "versions" && arg && method === "GET") return send(res, 200, { flow: await flows.versionAt(id, arg) });
          if (action === "draft" && method === "PUT") return send(res, 200, await flows.saveDraft(id, await readJson(req, BIG_BODY)));
          if (action === "draft" && method === "DELETE") return send(res, 200, await flows.discardDraft(id));
          if (action === "check" && method === "POST") { const b = await readJson(req, BIG_BODY); return send(res, 200, await flows.check(id, b.flow)); }
          // "Try an answer" in the editor: how the live rules read a phrase
          // for one question (the draft's own wording and phrasings).
          if (action === "try" && method === "POST") {
            const b = await readJson(req);
            const qq = b && b.question;
            if (!qq || !Array.isArray(qq.options) || typeof b.text !== "string") throw httpError(400, "Send a question and what someone said.");
            const it = interpretAnswer(String(b.text).slice(0, 300), qq, { geography: corpus.geography });
            const label = (v) => { const o = qq.options.find((x) => x.value === v); return o ? o.label_screen || o.value : String(v); };
            const vals = it.kind === "answer" ? [].concat(it.value) : it.kind === "ambiguous" ? (it.options || []) : [];
            return send(res, 200, { kind: it.kind, understood: it.kind === "answer", values: vals, labels: vals.map(label), note: it.detail || null });
          }
          if (action === "publish" || action === "revert") {
            if (method !== "POST") throw httpError(405, "Method not allowed");
            requirePublishKey(req);
            if (!limiter(ip + ":publish", 6)) throw httpError(429, "Too many publishes — please wait a minute.");
            const b = await readJson(req);
            const out = action === "publish" ? await flows.publish(id, b) : await flows.revert(id, b);
            return send(res, 200, { ...out, live: liveMessage(out) });
          }
        }
        throw httpError(404, "Not found");
      }
      if (p === "/api/admin/overview" && method === "GET") {
        await requireStaff(req);
        // All time, for the API spend totals. Only changed conversations are
        // fetched again, so this is quick once a server copy is warm.
        await pullRecent(36500);
        return send(res, 200, await adminOverview());
      }
      // Sidebar badges for every admin page, in one call (was four to six).
      if (p === "/api/admin/nav" && method === "GET") {
        await requireStaff(req);
        const [reqs, log, checkRows, fb] = await Promise.all([
          requests.list().catch(() => []),
          reconcileSoon().then(() => requests.changelog({ limit: 50 })).catch(() => []),
          checks.listChecks({ limit: 1000 }).catch(() => []),
          feedback.list({ limit: 200, offset: 0 }).then((x) => x.items).catch(() => []),
        ]);
        await pullRecent(RETENTION_DAYS ? RETENTION_DAYS + 30 : 365).catch(() => {});
        const f = followUpList().counts;
        const states = checkRows.map((c) => ({ state: check.checkState(c), staff: c.staff_status }));
        return send(res, 200, {
          requestsOpen: reqs.filter((r) => r.status === "open" || r.status === "in_progress" || r.status === "needs_ben").length,
          checksNeedsReview: states.filter((r) => (r.state === "finished" || r.state === "ended") && r.staff === "needs_review").length,
          followups: f.callbacksWaiting + f.tasksOpen,
          feedbackAt: fb.map((x) => x.created_at),
          changelogAt: log.map((e) => e.at),
        });
      }
      // Email log: its own small call (it used to load the whole dashboard).
      if (p === "/api/admin/emails" && method === "GET") {
        await requireStaff(req);
        await pullRecent(30);
        const since = new Date(Date.now() - 30 * 864e5).toISOString();
        return send(res, 200, { emails: emailList(since, null), signInRequired: !adminOpen });
      }
      // Call backs: people who asked Lions Services to contact them, plus
      // other jobs the tool flagged for staff. Staff mark each one done.
      if (p === "/api/admin/followups" && method === "GET") {
        await requireStaff(req);
        await pullRecent(RETENTION_DAYS ? RETENTION_DAYS + 30 : 365);
        return send(res, 200, followUpList());
      }
      m = p.match(/^\/api\/admin\/followups\/([0-9a-f-]{36})$/);
      if (m && method === "POST") {
        const u = await requireStaff(req);
        requireSameSite(req);
        const body = await readJson(req);
        if (!REVIEW_STATUSES.includes(body.status)) throw httpError(400, "Pick done, couldn't reach, waiting or remove.");
        const r = store.getStaffReview(m[1]);
        if (!r) throw httpError(404, "Not found");
        const by = String(body.by || "").trim().slice(0, 60) || u.username;
        const sid = store.setReviewStatus(m[1], { status: body.status, owner: by, note: body.note == null ? null : String(body.note) });
        ctx.markDirty(sid);
        store.audit("staff:" + u.username, sid, "followup_" + body.status, { reviewId: m[1], by });
        return send(res, 200, { ok: true, item: followUpList().items.find((x) => x.id === m[1]) || null });
      }
      if (p === "/api/staff/sessions" && method === "GET") {
        await requireStaff(req);
        await pullRecent(RETENTION_DAYS ? RETENTION_DAYS + 30 : 36500);
        return send(res, 200, listConversations(Object.fromEntries(url.searchParams)));
      }
      // Permanently delete conversations. The admin types DELETE to confirm;
      // the server checks it too.
      if (p === "/api/admin/conversations/delete" && method === "POST") {
        const u = await requireStaff(req);
        requireSameSite(req);
        if (!limiter(ip + ":write", 30)) throw httpError(429, "Too many changes at once — please wait a minute.");
        const body = await readJson(req, 64 * 1024);
        if (body.confirm !== "DELETE") throw httpError(400, "Type DELETE to confirm.");
        const ids = [...new Set(Array.isArray(body.ids) ? body.ids.map(String) : [])];
        if (!ids.length) throw httpError(400, "Choose at least one conversation.");
        if (ids.length > 200) throw httpError(400, "Delete at most 200 conversations at a time.");
        if (ids.some((id) => !/^[0-9a-f-]{36}$/.test(id))) throw httpError(400, "Invalid conversation id.");
        const remote = durable ? await durable.remove(ids) : 0;
        const local = store.deleteSessions(ids);
        for (const id of ids) dirty.delete(id);
        const by = String(body.by || "").trim().slice(0, 60) || null;
        store.audit("staff:" + u.username, null, "conversations_deleted", { count: Math.max(local, remote), by });
        await requests.logChange({ title: "Conversations deleted", summary: `${Math.max(local, remote)} conversation(s) were permanently deleted.`, kind: "content" }).catch(() => {});
        return send(res, 200, { ok: true, deleted: Math.max(local, remote) });
      }
      // ---------------- screen settings check: staff side -------------
      if (p === "/api/admin/checks" && method === "GET") {
        await requireStaff(req);
        const want = url.searchParams.get("filter") || "all";
        // Latest review of each check, so the list can say who reviewed it and when.
        const lastReview = new Map();
        for (const rv of await checks.reviewsSince("1970-01-01T00:00:00.000Z").catch(() => [])) {
          const had = lastReview.get(rv.check_id);
          if (!had || rv.created_at > had.at) lastReview.set(rv.check_id, { by: rv.reviewer || null, at: rv.created_at });
        }
        const rows = (await checks.listChecks({ limit: 1000 })).map((c) => {
          const who = c.consent_contact && c.contact ? { name: c.contact.first_name || null } : (c.assessment_session_id ? personOfSession(c.assessment_session_id) : null);
          const st = c.steps || [];
          const minutes = c.finished_at ? Math.max(0, Math.round((new Date(c.finished_at) - new Date(c.created_at)) / 60000)) : null;
          return {
            id: c.id, code: c.code, name: (who && who.name) || null, created_at: c.created_at, finished_at: c.finished_at, status: c.status, state: check.checkState(c), stopped_at: c.stopped_at || null, staff_status: c.staff_status,
            changes: Array.isArray(c.setting_changes) ? c.setting_changes.length : 0,
            device: check.deviceWords(c.device), goal: c.goal ? String(c.goal).slice(0, 120) : null, wants_call: !!c.wants_call, contact: !!c.consent_contact,
            retake: !!c.previous_check_id, linked: !!c.assessment_session_id, attention: check.needsAttention(st), minutes,
            last_review: lastReview.get(c.id) || null,
            settings: Object.fromEntries(st.filter((x) => x.recommended_value != null).map((x) => [x.setting, x.recommended_value])),
          };
        });
        const keep = {
          all: () => true,
          needs_review: (r) => (r.state === "finished" || r.state === "ended") && r.staff_status === "needs_review",
          unfinished: (r) => r.status !== "finished",
          ended: (r) => r.state === "ended",
          left: (r) => r.state === "left",
          low: (r) => r.attention,
          call: (r) => r.wants_call,
          retakes: (r) => r.retake,
          linked: (r) => r.linked,
        }[want] || (() => true);
        const out = rows.filter(keep);
        const finished = rows.filter((r) => r.minutes != null);
        return send(res, 200, { checks: out, total: rows.length, counts: { needs_review: rows.filter((r) => (r.state === "finished" || r.state === "ended") && r.staff_status === "needs_review").length, ended: rows.filter((r) => r.state === "ended").length, left: rows.filter((r) => r.state === "left").length, unfinished: rows.filter((r) => r.status !== "finished").length, call: rows.filter((r) => r.wants_call).length }, avgMinutes: finished.length ? Math.round(finished.reduce((n, r) => n + r.minutes, 0) / finished.length) : null });
      }
      // The full-screen test laid out step by step (Workflows > See the steps). Read-only.
      if (p === "/api/admin/test-flow" && method === "GET") {
        await requireStaff(req);
        return send(res, 200, testFlow(CHECK_CONTENT));
      }
      // The full-screen test's wording (spoken lines and reading phrases): read,
      // check, and publish through the same pull-request path as workflows.
      if (p === "/api/admin/test-wording" && method === "GET") {
        await requireStaff(req);
        return send(res, 200, await testWording.get());
      }
      if (p === "/api/admin/test-wording/check" && method === "POST") {
        await requireStaff(req);
        requireSameSite(req);
        const { problems, changed } = await testWording.check(await readJson(req, BIG_BODY));
        return send(res, 200, { ok: !problems.length, problems, changed });
      }
      if (p === "/api/admin/test-wording/publish" && method === "POST") {
        await requireStaff(req);
        requireSameSite(req);
        requirePublishKey(req);
        if (!limiter(ip + ":publish", 6)) throw httpError(429, "Too many publishes — please wait a minute.");
        const b = await readJson(req, BIG_BODY);
        const out = await testWording.publish(b, { name: b.name, note: b.note });
        return send(res, 200, { ...out, live: liveMessage(out) });
      }
      // Just the numbers for the sidebar badge, polled from every admin page.
      if (p === "/api/admin/checks/counts" && method === "GET") {
        await requireStaff(req);
        const rows = await checks.listChecks({ limit: 1000 });
        const states = rows.map((c) => ({ state: check.checkState(c), staff: c.staff_status, call: !!c.wants_call }));
        return send(res, 200, { needs_review: states.filter((r) => (r.state === "finished" || r.state === "ended") && r.staff === "needs_review").length, call: states.filter((r) => r.call && r.staff === "needs_review").length });
      }
      if (p === "/api/admin/checks/delete" && method === "POST") {
        const u = await requireStaff(req);
        requireSameSite(req);
        if (!limiter(ip + ":write", 30)) throw httpError(429, "Too many changes at once — please wait a minute.");
        const body = await readJson(req, 64 * 1024);
        if (body.confirm !== "DELETE") throw httpError(400, "Type DELETE to confirm.");
        const ids = [...new Set(Array.isArray(body.ids) ? body.ids.map(String) : [])];
        if (!ids.length) throw httpError(400, "Choose at least one check.");
        if (ids.length > 200) throw httpError(400, "Delete at most 200 checks at a time.");
        if (ids.some((id) => !UUID.test(id))) throw httpError(400, "Invalid check id.");
        const n = await checks.remove(ids);
        store.audit("staff:" + u.username, null, "screen_checks_deleted", { count: n });
        await requests.logChange({ title: "Screen checks deleted", summary: `${n} screen settings check(s) were permanently deleted.`, kind: "content" }).catch(() => {});
        return send(res, 200, { ok: true, deleted: n });
      }
      m = p.match(/^\/api\/admin\/checks\/([^/]+)(?:\/(review))?$/);
      if (m && !UUID.test(m[1])) throw httpError(404, "Check not found");
      if (m) {
        const u = await requireStaff(req);
        const c = await checks.getCheck(m[1]);
        if (!c) throw httpError(404, "Check not found");
        if (!m[2] && method === "GET") {
          const [steps, reviews, sameCode] = await Promise.all([checks.steps(c.id), checks.reviews(c.id), checks.byCode(c.code)]);
          // This person's other checks: those joined to this one by retakes
          // (previous_check_id), not just any check that shares the code.
          const byId = new Map(sameCode.map((x) => [x.id, x]));
          const linked = new Set([c.id]);
          for (let grew = true; grew;) {
            grew = false;
            for (const x of sameCode) {
              if (linked.has(x.id)) { if (x.previous_check_id && byId.has(x.previous_check_id) && !linked.has(x.previous_check_id)) { linked.add(x.previous_check_id); grew = true; } }
              else if (x.previous_check_id && linked.has(x.previous_check_id)) { linked.add(x.id); grew = true; }
            }
          }
          const history = sameCode.filter((x) => linked.has(x.id));
          const others = await Promise.all(history.filter((h) => h.id !== c.id).map(async (h) => ({ id: h.id, created_at: h.created_at, status: h.status, steps: (await checks.steps(h.id)).map((s) => ({ setting: s.setting, recommended_value: s.recommended_value, measured_limit: s.measured_limit, summary: check.describe(s.setting, s) })) })));
          const { token_hash, ...safe } = c;
          return send(res, 200, {
            check: { ...safe, device_words: check.deviceWords(c.device), state: check.checkState(c), state_words: check.STATE_WORDS[check.checkState(c)], change_words: (Array.isArray(c.setting_changes) ? c.setting_changes : []).map(check.settingChangeWords), not_reached: c.status === "finished" ? [] : check.plan(c.device).filter((s) => !steps.some((x) => x.setting === s && x.recommended_value != null)).map(check.prettySetting) },
            steps: check.SETTINGS.map((setting) => steps.find((s) => s.setting === setting)).filter(Boolean).map((s) => ({ ...s, name: check.prettySetting(s.setting), summary: check.describe(s.setting, s), flag_words: check.flagWords(s.flags) })),
            reviews, history: others, attention: check.needsAttention(steps),
            case_note: check.caseNote(c, steps, reviews[0] || null),
          });
        }
        if (m[2] === "review" && method === "POST") {
          requireSameSite(req);
          if (!limiter(ip + ":write", 30)) throw httpError(429, "Too many changes at once — please wait a minute.");
          const body = await readJson(req, 64 * 1024);
          const steps = await checks.steps(c.id);
          const decisions = {};
          for (const s of steps) {
            const d = body.decisions && body.decisions[s.setting];
            if (!d) continue;
            if (!check.DECISIONS.includes(d.decision)) throw httpError(400, `Choose accept, edit or reject for ${check.prettySetting(s.setting)}.`);
            if (d.decision === "edit" && !String(d.value || "").trim()) throw httpError(400, `Say what ${check.prettySetting(s.setting)} should be changed to.`);
            decisions[s.setting] = { decision: d.decision, value: d.decision === "edit" ? String(d.value).trim().slice(0, 200) : null };
          }
          const review = {
            reviewer: u.username, decisions,
            notes: String(body.notes || "").trim().slice(0, 4000) || null,
            next_steps: String(body.next_steps || "").trim().slice(0, 2000) || null,
            review_ms: Math.max(0, Math.min(24 * 3600 * 1000, Number(body.review_ms) || 0)) || null,
            created_at: new Date().toISOString(),
          };
          review.case_note = check.caseNote(c, steps, review);
          const saved = await checks.addReview(c.id, review);
          const status = ["needs_review", "reviewed", "closed"].includes(body.staff_status) ? body.staff_status : "reviewed";
          await checks.updateCheck(c.id, { staff_status: status });
          store.audit("staff:" + u.username, null, "screen_check_reviewed", { decisions: Object.keys(decisions).length });
          return send(res, 200, { review: saved, case_note: review.case_note, staff_status: status });
        }
        throw httpError(405, "Method not allowed");
      }
      m = p.match(/^\/api\/staff\/sessions\/([0-9a-f-]{36})(?:\/(status))?$/);
      if (m) {
        const u = await requireStaff(req);
        const s = await repo.load(m[1]);
        if (!s) throw httpError(404, "Not found");
        if (m[2] === "status" && method === "POST") {
          requireSameSite(req);
          ctx.markDirty(s.id);
          const body = await readJson(req);
          const allowed = ["pending", "reviewed", "needs_follow_up"];
          if (!allowed.includes(body.staffStatus)) throw httpError(400, "Invalid status");
          // Only the staff column changes; the conversation itself is untouched.
          store.setStaffStatus(s.id, body.staffStatus);
          store.audit("staff:" + u.username, s.id, "staff_status", { staffStatus: body.staffStatus });
          return send(res, 200, { ok: true });
        }
        if (method !== "GET") throw httpError(405, "Method not allowed");
        store.audit("staff:" + u.username, s.id, "viewed", null);
        const snap = dialogue.snapshot(s);
        return send(res, 200, {
          session: { id: s.id, created_at: s.created_at, updated_at: s.updated_at, status: s.status, staff_status: s.staff_status, revision: s.revision, channels: s.channels, corpus_version: s.corpus_version, expires_at: s.expires_at },
          flow: { id: s.flow_id || "referral", title: s.flow_title || (flowMeta(corpus, s.flow_id || "referral") || {}).title || s.flow_id, version: s.flow_version || null, live: flowRunnable(s.flow_id || "referral") },
          snapshot: { ...snap, lastAssistant: undefined },
          recommendations: store.recommendations(s.id).map((r) => ({ id: r.id, revision: r.revision, corpusVersion: r.corpus_version, commit: r.result.commit || null, stale: !!r.stale, createdAt: r.created_at, matches: r.result.matches.map((x) => ({ rank: x.rank, id: x.id, name: x.name, points: x.points, reasons: x.reasons })), handoffs: r.result.handoffs.map((h) => h.headline), unresolved: r.result.unresolved })),
          actions: store.actionsForSession(s.id),
          reviews: store.staffReviews(s.id),
          answerEvents: store.answerEvents(s.id),
          audit: store.auditFor(s.id).map((a) => ({ at: a.at, actor: a.actor, event: a.event })),
        });
      }
      // A failed email staff dealt with another way: it leaves "Needs you".
      m = p.match(/^\/api\/staff\/actions\/([0-9a-f-]{36})\/handled$/);
      if (m && method === "POST") {
        const u = await requireStaff(req);
        requireSameSite(req);
        const act = store.getAction(m[1]);
        if (!act) throw httpError(404, "Not found");
        const body = await readJson(req).catch(() => ({}));
        const by = String((body && body.by) || "").trim().slice(0, 60) || u.username;
        store.setActionHandled(m[1], by);
        ctx.markDirty(act.session_id);
        store.audit("staff:" + u.username, act.session_id, "action_handled", { actionId: m[1], by });
        return send(res, 200, { ok: true });
      }
      m = p.match(/^\/api\/staff\/actions\/([0-9a-f-]{36})\/retry$/);
      if (m && method === "POST") {
        const u = await requireStaff(req);
        requireSameSite(req);
        const act = store.getAction(m[1]);
        if (act) ctx.markDirty(act.session_id);
        // Optional: a corrected address (a spoken address is often misheard).
        // Only for the person's own plan; organization emails come from the directory.
        const body = await readJson(req).catch(() => ({}));
        const to = body && body.to ? String(body.to).trim() : "";
        if (to) {
          if (!act || act.type !== "email_plan") throw httpError(400, "Only the plan sent to the person can go to a new address.");
          if (!validEmail(to)) throw httpError(400, "That doesn't look like an email address.");
          if (!ctx.actions.recipientAllowed(to).ok) throw httpError(400, "Real email is limited to test addresses right now, so that address would be refused too.");
          store.setActionRecipient(m[1], to);
        }
        const ok = ctx.actions.retry(m[1]);
        store.audit("staff:" + u.username, act ? act.session_id : null, "action_retry", { actionId: m[1], ok, newAddress: !!to });
        if (ok) await processQueueSoon();
        return send(res, ok ? 200 : 409, { ok });
      }

      // ---------------- email delivery reports (Resend webhook) -------------
      if (p === "/api/webhooks/email" && method === "POST") {
        if (!env.RESEND_WEBHOOK_SECRET) throw httpError(503, "Email delivery reports aren't set up (RESEND_WEBHOOK_SECRET).");
        const raw = await readRaw(req, 64 * 1024);
        if (!verifyWebhook(env.RESEND_WEBHOOK_SECRET, req.headers, raw)) throw httpError(401, "Bad signature");
        let evt = null;
        try { evt = JSON.parse(raw); } catch { throw httpError(400, "Invalid JSON"); }
        const d = deliveryEvent(evt);
        if (!d) return send(res, 200, { ok: true, ignored: true });
        if (durable) await durable.pullByReceipt(d.receipt);
        const sessionId = ctx.actions.recordDelivery(d.receipt, d.outcome, d.detail);
        ctx.markDirty(sessionId);
        return send(res, 200, { ok: true, matched: !!sessionId });
      }

      // ---------------- scheduled work (Vercel Cron) ----------------------
      // Sends due emails (retries from any server copy) and removes expired
      // conversations. With CRON_SECRET set, only Vercel's scheduler may call it.
      if (p === "/api/cron/tick" && method === "GET") {
        if (env.CRON_SECRET && String(req.headers.authorization || "") !== "Bearer " + env.CRON_SECRET) throw httpError(401, "Not allowed");
        const due = durable ? await durable.pullDue() : 0;
        const sent = await ctx.actions.drain(10);
        const purgedLocal = store.purgeExpired();
        const purgedDb = durable ? await durable.purge() : 0;
        return send(res, 200, { ok: true, due, processed: sent.length, purged: { local: purgedLocal, database: purgedDb } });
      }

      throw httpError(404, "Not found");
    } catch (e) {
      const status = e.status || 500;
      if (status === 500) console.error(e);
      return send(res, status, { error: status === 500 ? "Something went wrong on the server. Nothing was sent or submitted." : e.message, ...(e.code ? { code: e.code } : {}), ...(e.details ? { details: e.details } : {}) });
    }
  }

  return { handle, ctx, store, dialogue, corpus };
}

export function liveMessage(out) {
  if (out.state === "proposed") return `Sent for checks as pull request #${out.pr}. It goes live by itself in about 3–5 minutes once the checks pass; the change log shows when it's live.`;
  return "Saved on this machine only (GitHub isn't connected).";
}

// Who may change what, decided once at start-up from the environment.
//   - GitHub connected (published versions go to the public repo): publishing
//     and every connector/editor write need V360_MCP_KEY. Without the key,
//     writes are refused, so adding the token first can't open the repo.
//   - Hosted without GitHub: publishing is off (it would only change one
//     server copy); drafts and requests still save.
//   - Local dev and tests: open, unless a key is set.
export function accessRules(env, gh) {
  const key = !!env.V360_MCP_KEY;
  const github = gh.kind === "github";
  const hosted = !!env.V360_SERVERLESS;
  if (github && !key) return { publishing: "off", keyRequired: true, writesAllowed: false, publishAllowed: false, note: "Publishing is off: GitHub is connected but the connector key (V360_MCP_KEY) isn't set." };
  if (github) return { publishing: "on", keyRequired: true, writesAllowed: true, publishAllowed: true, note: "Publishing opens a pull request that goes live once the checks pass." };
  if (hosted) return { publishing: "off", keyRequired: key, writesAllowed: true, publishAllowed: false, note: "Publishing is off: GitHub isn't connected on this site, so a publish would only change one server copy." };
  return { publishing: "local", keyRequired: key, writesAllowed: true, publishAllowed: true, note: "Published versions are kept on this machine only." };
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function rateLimiter() {
  const hits = new Map();
  return (key, perMinute) => {
    const now = Date.now();
    const k = key + ":" + perMinute;
    const arr = (hits.get(k) || []).filter((t) => now - t < 60000);
    arr.push(now);
    hits.set(k, arr);
    return arr.length <= perMinute;
  };
}

// AI answer help on the costs page. Dollars are measured from each reply's
// token counts when the model has a known price; otherwise an optional flat
// V360_COST_PER_AI_CALL_USD prices the calls that had no measured cost.
function aiCosts(env, usage, perCall) {
  const mode = aiMode(env);
  const calls = usage.aiCalls || 0;
  const unpriced = usage.aiUnpricedCalls || 0;
  const measured = usage.aiCostUsd || 0;
  const flat = Number.isFinite(perCall) ? perCall : null;
  const estimateUsd = !calls ? 0 : (!unpriced ? +measured.toFixed(4) : (flat == null ? null : +(measured + unpriced * flat).toFixed(4)));
  return {
    on: mode !== "off", mode, provider: mode === "off" ? null : aiProvider(env), model: mode === "off" ? null : aiModel(env),
    calls, shadowCalls: usage.aiShadowCalls || 0, tokensIn: usage.aiTokensIn || 0, tokensOut: usage.aiTokensOut || 0,
    measuredUsd: +measured.toFixed(6), unpricedCalls: unpriced, perCallUsd: flat, estimateUsd,
    perConversationUsd: usage.conversations && estimateUsd != null ? +(estimateUsd / usage.conversations).toFixed(6) : null,
    avgMs: usage.aiAvgMs ?? null, failures: usage.aiFailures || 0, timeouts: usage.aiTimeouts || 0,
    switches: { opening: env.V360_AI_OPENING === "on", email: env.V360_AI_EMAIL !== "off", questions: String(env.V360_AI_QUESTIONS || "") },
  };
}
