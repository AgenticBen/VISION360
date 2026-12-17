// Tests for the optional AI understanding layer, using a fake gateway.
// No real AI calls are made.
import test from "node:test";
import assert from "node:assert/strict";
import { startSession, talker, call } from "./helpers.mjs";

function fakeGateway(reply, log = []) {
  return async (url, init) => {
    log.push({ url, body: JSON.parse(init.body) });
    if (reply instanceof Error) throw reply;
    const content = typeof reply === "function" ? reply(JSON.parse(init.body)) : reply;
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(content) } }] }) };
  };
}

const GATEWAY_ENV = { V360_AI_UNDERSTANDING: "on", AI_GATEWAY_API_KEY: "test-key", V360_AI_QUESTIONS: "*", V360_AI_OPENING: "on" };

async function appWith(reply, log, env = GATEWAY_ENV, fetchImpl = null) {
  const { createApp } = await import("../server/lib/api.mjs");
  const { openStore } = await import("../server/lib/store.mjs");
  return createApp({ store: openStore(":memory:"), env: { ...env, V360_OUTBOX_DIR: (process.env.TMPDIR || "/tmp") + "/v360-outbox" }, aiFetch: fetchImpl || fakeGateway(reply, log) });
}

test("AI is off by default: no gateway calls", async () => {
  const log = [];
  const { createApp } = await import("../server/lib/api.mjs");
  const { openStore } = await import("../server/lib/store.mjs");
  const app = await createApp({ store: openStore(":memory:"), env: {}, aiFetch: fakeGateway({}, log) });
  const s = await startSession(app);
  const say = talker(app, s);
  await say("my nephew helps me but honestly it's complicated");
  assert.equal(log.length, 0);
  const h = await call(app, "GET", "/api/health");
  assert.equal(h.json.aiUnderstanding.on, false);
});

test("AI maps a free-form answer the rules can't parse, and it is only proposed", async () => {
  const log = [];
  const app = await appWith((body) => {
    const u = JSON.parse(body.messages[1].content);
    if (u.current_question && u.current_question.id === "actor") return { kind: "answer", value: "family_friend", confidence: "high", others: [{ questionId: "county", value: "mecklenburg" }] };
    return { kind: "unclear" };
  }, log);
  const s = await startSession(app);
  const say = talker(app, s);
  await say("just ask me questions");
  const r = await say("well it's really about my nephew's grandmother who lives over by the university");
  const actor = r.state.answers.find((a) => a.questionId === "actor");
  assert.equal(actor.value, "family_friend");
  assert.equal(actor.status, "proposed");
  assert.match(actor.source, /AI/);
  assert.ok(!r.state.answers.some((a) => a.questionId === "county"), "answers to other questions are never taken from AI");
  assert.equal(r.state.results, null, "no suggestions without the recap");
  assert.ok(log.length >= 1);
  assert.equal(log[0].body.model, "google/gemini-2.5-flash");
});

test("AI cannot introduce a code that doesn't exist", async () => {
  const app = await appWith({ kind: "answer", value: "rich_and_famous", confidence: "high", others: [{ questionId: "made_up", value: "x" }, { questionId: "county", value: "the_moon" }] });
  const s = await startSession(app);
  const say = talker(app, s);
  await say("just ask me questions");
  const r = await say("hmm, well, it's a long story");
  assert.ok(!r.state.answers.some((a) => a.questionId === "actor"), "invalid code discarded");
  assert.ok(!r.state.answers.some((a) => a.questionId === "county"));
  assert.match(r.turn.text, /didn't (quite )?catch/);
});

test("AI failure falls back to the rules", async () => {
  const app = await appWith(new Error("gateway down"));
  const s = await startSession(app);
  const say = talker(app, s);
  await say("just ask me questions");
  const r = await say("hmm, well, it's a long story");
  assert.match(r.turn.text, /didn't (quite )?catch/);
  const r2 = await say("myself");
  assert.equal(r2.state.answers.find((a) => a.questionId === "actor").value, "self");
});

test("AI is not consulted when the rules already understood, and ambiguity still asks", async () => {
  const log = [];
  const app = await appWith((body) => {
    const u = JSON.parse(body.messages[1].content);
    if (u.current_question && u.current_question.id === "eye_exam_recency") return { kind: "ambiguous", candidates: ["within_year", "more_than_year"], confidence: "medium" };
    return { kind: "unclear" };
  }, log);
  const s = await startSession(app);
  const say = talker(app, s);
  for (const l of ["just ask me questions", "myself", "Charlotte", "reading", "60", "no", "yes"]) await say(l);
  const before = log.length;
  const r = await say("I went when my granddaughter was born, I think");
  assert.ok(log.length > before, "AI consulted for an answer the rules couldn't parse");
  assert.match(r.turn.text, /Just to check/);
  assert.ok(!r.state.answers.some((a) => a.questionId === "eye_exam_recency"));
});

test("AI opening extraction is merged and still confirmed in the recap", async () => {
  const app = await appWith((body) => {
    const u = JSON.parse(body.messages[1].content);
    if (u.questions) return { answers: [{ questionId: "veteran", value: "yes" }, { questionId: "goals", value: ["technology"] }] };
    return { kind: "unclear" };
  });
  const s = await startSession(app);
  const say = talker(app, s);
  const r = await say("Did twenty years in the Army, now my eyes are going and I can't read my phone");
  const vet = r.state.answers.find((a) => a.questionId === "veteran");
  assert.equal(vet.value, "yes");
  assert.equal(vet.status, "proposed");
});

// ------------------------------------------------------------ Claude (Haiku)

const CLAUDE_ENV = { V360_AI_UNDERSTANDING: "on", ANTHROPIC_API_KEY: "test-anthropic-key", V360_AI_QUESTIONS: "*" };

function fakeClaude(reply, log = []) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    log.push({ url, headers: init.headers, body });
    if (reply instanceof Error) throw reply;
    const content = typeof reply === "function" ? reply(body) : reply;
    if (content && content.__raw) return { ok: true, json: async () => content.__raw };
    return { ok: true, json: async () => ({ content: [{ type: "text", text: JSON.stringify(content) }], stop_reason: "end_turn", usage: { input_tokens: 400, output_tokens: 30 } }) };
  };
}

async function claudeApp(reply, log, env = CLAUDE_ENV) {
  return appWith(null, null, env, fakeClaude(reply, log));
}

const ACTOR_SAYS = "well it's really about my nephew's grandmother who lives over by the university";

test("Claude: one schema-bound Haiku call for the current question only, no thinking, low effort", async () => {
  const log = [];
  const app = await claudeApp({ kind: "answer", value: ["family_friend"], candidates: [], confidence: "high" }, log);
  const s = await startSession(app);
  const say = talker(app, s);
  await say("just ask me questions");
  const r = await say(ACTOR_SAYS);
  assert.equal(r.state.answers.find((a) => a.questionId === "actor").value, "family_friend");
  assert.equal(log.length, 1);
  const { url, headers, body } = log[0];
  assert.equal(url, "https://api.anthropic.com/v1/messages");
  assert.equal(headers["x-api-key"], "test-anthropic-key");
  assert.equal(headers["anthropic-version"], "2026-10-21");
  assert.equal(body.model, "claude-haiku-5-5");
  assert.deepEqual(body.thinking, { type: "disabled" });
  assert.equal(body.output_config.effort, "low");
  assert.ok(!("temperature" in body), "no sampling parameters");
  const schema = body.output_config.format.schema;
  assert.equal(body.output_config.format.type, "json_schema");
  assert.ok(schema.properties.value.items.enum.includes("family_friend"));
  assert.ok(!schema.properties.value.items.enum.includes("mecklenburg"), "only this question's codes");
  const u = JSON.parse(body.messages[0].content);
  assert.equal(u.current_question.id, "actor");
  assert.ok(!("other_questions_not_yet_answered" in u), "other questions are not sent");
});

test("Claude: a medium-confidence reading is read back and needs a yes", async () => {
  const app = await claudeApp({ kind: "answer", value: ["family_friend"], candidates: [], confidence: "medium" });
  const s = await startSession(app);
  const say = talker(app, s);
  await say("just ask me questions");
  const r = await say(ACTOR_SAYS);
  assert.match(r.turn.text, /I think you mean .*Is that right\?/);
  assert.ok(!r.state.answers.some((a) => a.questionId === "actor"), "nothing saved before the yes");
  const r2 = await say("yes");
  const actor = r2.state.answers.find((a) => a.questionId === "actor");
  assert.equal(actor.value, "family_friend");
  assert.match(actor.source, /confirmed/);
});

test("Claude: a no to the read-back asks again with the choices", async () => {
  const app = await claudeApp({ kind: "answer", value: ["family_friend"], candidates: [], confidence: "medium" });
  const s = await startSession(app);
  const say = talker(app, s);
  await say("just ask me questions");
  await say(ACTOR_SAYS);
  const r = await say("no");
  assert.match(r.turn.text, /try again/);
  assert.ok(!r.state.answers.some((a) => a.questionId === "actor"));
  const r2 = await say("myself");
  assert.equal(r2.state.answers.find((a) => a.questionId === "actor").value, "self");
});

test("Claude: low confidence counts as not understood", async () => {
  const app = await claudeApp({ kind: "answer", value: ["family_friend"], candidates: [], confidence: "low" });
  const s = await startSession(app);
  const say = talker(app, s);
  await say("just ask me questions");
  const r = await say(ACTOR_SAYS);
  assert.match(r.turn.text, /didn't (quite )?catch/);
  assert.ok(!r.state.answers.some((a) => a.questionId === "actor"));
});

test("Claude: a refusal or cut-off reply falls back to the rules", async () => {
  const app = await claudeApp({ __raw: { content: [], stop_reason: "refusal", usage: { input_tokens: 400, output_tokens: 0 } } });
  const s = await startSession(app);
  const say = talker(app, s);
  await say("just ask me questions");
  const r = await say(ACTOR_SAYS);
  assert.match(r.turn.text, /didn't (quite )?catch/);
});

test("Claude: shadow mode calls and logs, but never uses the reading", async () => {
  const log = [];
  const app = await claudeApp({ kind: "answer", value: ["family_friend"], candidates: [], confidence: "high" }, log, { ...CLAUDE_ENV, V360_AI_UNDERSTANDING: "shadow" });
  const s = await startSession(app);
  const say = talker(app, s);
  await say("just ask me questions");
  const r = await say(ACTOR_SAYS);
  assert.equal(log.length, 1, "the call is made");
  assert.match(r.turn.text, /didn't (quite )?catch/, "the person hears the normal re-ask");
  assert.ok(!r.state.answers.some((a) => a.questionId === "actor"));
  const usage = app.store.adminUsage("2000-01-01T00:00:00Z");
  assert.equal(usage.aiShadowCalls, 1);
});

test("Claude: questions that haven't opted in, and the opening, make no AI calls", async () => {
  const log = [];
  const app = await claudeApp({ kind: "answer", value: ["family_friend"], candidates: [], confidence: "high" }, log, { V360_AI_UNDERSTANDING: "on", ANTHROPIC_API_KEY: "k", V360_AI_QUESTIONS: "goals" });
  const s = await startSession(app);
  const say = talker(app, s);
  await say("Did twenty years in the Army, now my eyes are going and I can't read my phone");
  await say(ACTOR_SAYS);
  assert.equal(log.length, 0);
});

test("Claude: measured tokens and dollars show on the costs page", async () => {
  const app = await claudeApp({ kind: "answer", value: ["family_friend"], candidates: [], confidence: "high" });
  const s = await startSession(app);
  const say = talker(app, s);
  await say("just ask me questions");
  await say(ACTOR_SAYS);
  const usage = app.store.adminUsage("2000-01-01T00:00:00Z");
  assert.equal(usage.aiCalls, 1);
  assert.equal(usage.aiTokensIn, 400);
  assert.equal(usage.aiTokensOut, 30);
  // 400 x $0.10 + 30 x $0.50 per million
  assert.equal(usage.aiCostUsd, 0.000055);
});

test("price table: Haiku 5.5 per-call cost", async () => {
  const { costUsd } = await import("../server/lib/ai-understanding.mjs");
  assert.equal(costUsd("claude-haiku-5-5", 1_000_000, 0), 0.1);
  assert.equal(costUsd("claude-haiku-5-5", 0, 1_000_000), 0.5);
  assert.equal(costUsd("some-unknown-model", 10, 10), null);
});

test("Claude: the Vision Assessment uses the same help, opted in per question, and says the choice back", async () => {
  const log = [];
  const app = await appWith(null, null, { V360_AI_UNDERSTANDING: "on", ANTHROPIC_API_KEY: "k", V360_AI_QUESTIONS: "reading_print" }, fakeClaude((body) => {
    log.push(JSON.parse(body.messages[0].content).current_question.id);
    return { kind: "answer", value: ["a_lot"], candidates: [], confidence: "high" };
  }));
  const r = await call(app, "POST", "/api/session", { noticeAccepted: true, mode: "text", flow: "vision-assessment" });
  const say = talker(app, { id: r.json.sessionId, token: r.json.token });
  await say("myself");
  const t = await say("honestly it's pretty rough, I need my magnifier for every letter");
  assert.deepEqual(log, ["reading_print"]);
  assert.equal(t.state.answers.find((a) => a.questionId === "reading_print").value, "a_lot");
  assert.match(t.turn.text, /I've noted "a lot"/i);
});

test("Claude: works out a spoken email address by default when AI is on, and it is spelled back for a yes", async () => {
  const log = [];
  const app = await appWith(null, null, { V360_AI_UNDERSTANDING: "on", ANTHROPIC_API_KEY: "k" }, fakeClaude((body) => {
    const u = JSON.parse(body.messages[0].content);
    log.push(u);
    return { email: "john.smith@gmail.com" };
  }));
  const r = await call(app, "POST", "/api/session", { noticeAccepted: true, mode: "text", flow: "v360-interest" });
  const say = talker(app, { id: r.json.sessionId, token: r.json.token });
  await say("Jane Doe");
  await say("704 555 1234");
  await say("yes");
  const t = await say("it's john smith with a dot in the middle at gmail");
  assert.equal(log.length, 1, "one Haiku call for the email");
  assert.ok(log[0].person_said.includes("gmail"));
  assert.match(t.turn.text, /john\.smith@gmail\.com/);
  assert.match(t.turn.text, /Is that right\?/);
});

test("Claude: V360_AI_EMAIL=off keeps email reading on the rules", async () => {
  const log = [];
  const app = await appWith(null, null, { V360_AI_UNDERSTANDING: "on", ANTHROPIC_API_KEY: "k", V360_AI_EMAIL: "off" }, fakeClaude(() => { log.push(1); return { email: "x@y.com" }; }));
  const r = await call(app, "POST", "/api/session", { noticeAccepted: true, mode: "text", flow: "v360-interest" });
  const say = talker(app, { id: r.json.sessionId, token: r.json.token });
  for (const l of ["Jane Doe", "704 555 1234", "yes"]) await say(l);
  await say("it's john smith with a dot in the middle at gmail");
  assert.equal(log.length, 0);
});

test("admin switch: Off / Shadow / On on Estimated costs wins over the Vercel setting, and needs the key", async () => {
  const { createApp } = await import("../server/lib/api.mjs");
  const { openStore } = await import("../server/lib/store.mjs");
  const tmp = process.env.TMPDIR || "/tmp";
  const log = [];
  const mk = (env) => createApp({ store: openStore(":memory:"), env: { V360_ADMIN_SIGNIN: "off", V360_ADMIN_STORE_DIR: `${tmp}/v360-ai-${process.pid}-${Date.now()}-${Math.random()}`, V360_OUTBOX_DIR: tmp + "/v360-outbox", ...env }, aiFetch: fakeClaude({ kind: "answer", value: ["family_friend"], candidates: [], confidence: "high" }, log) });

  const nokey = await mk({});
  const refused = await call(nokey, "PUT", "/api/admin/settings", { ai: { mode: "on" } });
  assert.equal(refused.status, 400, "can't switch on without ANTHROPIC_API_KEY");

  const app = await mk({ ANTHROPIC_API_KEY: "k" });
  let o = await call(app, "GET", "/api/admin/overview");
  assert.equal(o.json.costs.ai.on, false, "off until switched on");
  assert.equal(o.json.costs.ai.keySet, true);
  const sw = await call(app, "PUT", "/api/admin/settings", { ai: { mode: "on" } });
  assert.equal(sw.status, 200);
  o = await call(app, "GET", "/api/admin/overview");
  assert.equal(o.json.costs.ai.mode, "on");
  assert.equal(o.json.costs.ai.switchMode, "on");
  const s = await startSession(app);
  const say = talker(app, s);
  await say("just ask me questions");
  const r = await say(ACTOR_SAYS);
  assert.equal(log.length, 1, "Haiku used once switched on");
  assert.equal(r.state.answers.find((a) => a.questionId === "actor").value, "family_friend");
  await call(app, "PUT", "/api/admin/settings", { ai: { mode: "off" } });
  const h = await call(app, "GET", "/api/health");
  assert.equal(h.json.aiUnderstanding.on, false);
  assert.ok(!JSON.stringify(o.json).includes('"k"'), "key never exposed");
});

test("AI goal: each question's one job goes in the prompt (its own goal, or the plain default)", async () => {
  const { interpretWithAI, aiGoal } = await import("../server/lib/ai-understanding.mjs");
  const bodies = [];
  const fetchImpl = fakeClaude((b) => { bodies.push(JSON.parse(b.messages[0].content)); return { kind: "unclear", value: [], candidates: [], confidence: "low" }; });
  const env = { ANTHROPIC_API_KEY: "k" };
  const q = { id: "reading_print", type: "single", prompt_screen: "How hard is it to read print?", options: [{ value: "none", label_screen: "No difficulty" }, { value: "a_lot", label_screen: "A lot" }] };
  await interpretWithAI(env, fetchImpl, { question: q, utterance: "hmm" });
  assert.match(bodies[0].goal, /one of the choices below/);
  await interpretWithAI(env, fetchImpl, { question: { ...q, ai_goal: "Only pick a lot when they need help every time." }, utterance: "hmm" });
  assert.equal(bodies[1].goal, "Only pick a lot when they need help every time.");
  assert.match(aiGoal({ type: "multi" }), /every choice/);
});

test("AI help flags in a workflow are checked: on/off only, goal at most 300 characters", async () => {
  const { checkFlow } = await import("../server/lib/flow-check.mjs");
  const { readFileSync } = await import("node:fs");
  const flow = JSON.parse(readFileSync(new URL("../site/data/flows/vision-assessment.json", import.meta.url)));
  const ok = structuredClone(flow);
  ok.questions[1].ai_goal = "Match the answer to one of the four levels.";
  ok.questions[1].ai_assist = false;
  const bad = structuredClone(flow);
  bad.questions[1].ai_assist = "yes";
  bad.questions[1].ai_goal = "x".repeat(301);
  const orgs = JSON.parse(readFileSync(new URL("../site/data/organizations.json", import.meta.url)));
  const good = checkFlow(ok, { organizations: orgs, routing: false });
  const r = checkFlow(bad, { organizations: orgs, routing: false });
  assert.ok(!good.errors.some((e) => /AI/.test(e.message || e)), "valid AI fields pass");
  assert.ok(r.errors.some((e) => /AI help must be on or off/.test(e.message || e)));
  assert.ok(r.errors.some((e) => /AI goal is too long/.test(e.message || e)));
});
