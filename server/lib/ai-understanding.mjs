import { localDay } from "./local-time.mjs";
// Optional AI help for understanding free-form answers.
//
// Mode (V360_AI_UNDERSTANDING):
//   off     (default) no AI calls at all.
//   shadow  AI is called and its reading is logged for staff, but never used.
//   on      AI readings are used, under the rules below.
// A credential is also needed: ANTHROPIC_API_KEY (Claude, the default), or,
// with V360_AI_PROVIDER=gateway, a Vercel AI Gateway credential.
//
// What the model is allowed to do: pick answer CODES that already exist in
// the workflow for the one question we pass in, or say it is unsure. The
// Claude call is held to a JSON schema whose codes are that question's
// options, and every code is checked again here; anything else is discarded.
// It never writes what the person hears. A medium-confidence reading is read
// back for a yes first, and the recap still needs a clear yes before anything
// is sent. If the call fails or is slow, the rule-based parser's result stands.
//
// No Anthropic SDK on purpose: the site deploys with no dependencies (see
// docs/outreach.md), so this calls the Messages API over HTTPS like the other
// providers here (Supabase, Resend).

const GATEWAY_URL = "https://ai-gateway.vercel.sh/v1/chat/completions";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2026-10-21";
export const CLAUDE_MODEL = "claude-haiku-5-5";
// Gemini 2.5 Flash works on the free AI Gateway tier; Anthropic models there need paid credits.
export const GATEWAY_MODEL = "google/gemini-2.5-flash";

// US dollars per million tokens (input, output). Anthropic list prices,
// checked Dec 2026. Unknown models report tokens but no cost.
export const PRICES_PER_MTOK = Object.freeze({
  "claude-haiku-5-5": { input: 0.10, output: 0.50 },
  "claude-haiku-4-5": { input: 1.00, output: 5.00 },
  "claude-sonnet-5-5": { input: 2.00, output: 10.00 },
});

export function aiProvider(env) {
  if (env.V360_AI_PROVIDER === "gateway") return "gateway";
  if (env.V360_AI_PROVIDER === "anthropic") return "anthropic";
  return env.ANTHROPIC_API_KEY ? "anthropic" : "gateway";
}

function hasCredential(env) {
  return aiProvider(env) === "anthropic" ? !!env.ANTHROPIC_API_KEY : !!(env.AI_GATEWAY_API_KEY || env.VERCEL_OIDC_TOKEN);
}

// "off" | "shadow" | "on"
export function aiMode(env) {
  const m = env.V360_AI_UNDERSTANDING;
  if ((m === "on" || m === "shadow") && hasCredential(env)) return m;
  return "off";
}

// The admin switch (Admin > Estimated costs) wins over the Vercel setting.
export function withAiSetting(env, mode) {
  return ["off", "shadow", "on"].includes(mode) ? { ...env, V360_AI_UNDERSTANDING: mode } : env;
}

export function aiCredentialSet(env) {
  return hasCredential(env);
}

export function aiEnabled(env) {
  return aiMode(env) !== "off";
}

export function aiModel(env) {
  return env.V360_AI_MODEL || (aiProvider(env) === "anthropic" ? CLAUDE_MODEL : GATEWAY_MODEL);
}


export function costUsd(model, inputTokens, outputTokens) {
  const p = PRICES_PER_MTOK[model];
  if (!p || !Number.isFinite(inputTokens) || !Number.isFinite(outputTokens)) return null;
  return +((inputTokens * p.input + outputTokens * p.output) / 1e6).toFixed(8);
}

// Questions AI may help with. Never free-text answers (name, email, phone,
// address, date, consent), never yes/no, never age or county (the rules
// already parse those, and a wrong guess there changes routing). Within the
// rest, a question can opt out with `ai_assist: false`. V360_AI_QUESTIONS
// (comma separated ids) narrows it to just those; unset or "*" means every
// eligible question.
const NEVER_AI = new Set(["age_band", "county"]);
export function aiAllowedFor(question, env) {
  if (!question || !["single", "multi"].includes(question.type)) return false;
  if (NEVER_AI.has(question.id) || question.ai_assist === false) return false;
  if (question.ai_assist === true) return true;
  const list = String(env.V360_AI_QUESTIONS || "").split(",").map((s) => s.trim()).filter(Boolean);
  return !list.length || list.includes("*") || list.includes(question.id);
}

function questionSpec(q) {
  return {
    id: q.id,
    question: q.prompt_voice || q.prompt_screen,
    type: q.type,
    options: (q.options || []).map((o) => ({ code: o.value, means: o.label_screen || o.label_voice })),
  };
}

const SYSTEM = [
  "You help an accessible referral assistant understand what a person said.",
  "You ONLY map their words to the answer codes provided, following the goal given with the question. The goal can narrow your job but never widen it. Never invent a code, never give advice, never add facts.",
  "If they clearly do not know, return kind \"unknown\" (use a not_sure / never_or_unknown code only if one is offered).",
  "If they decline to answer, return \"declined\". If they ask to skip, return \"skipped\".",
  "If two codes are both plausible, or a date can't be placed relative to today, return \"ambiguous\" with the candidate codes.",
  "If you can't tell, return \"unclear\". Prefer unclear over guessing.",
  "The words come from speech recognition and can be mis-heard. If they read like mis-heard speech rather than an answer, return \"unclear\".",
  "Confidence: \"high\" only when the words directly name or clearly paraphrase the option(s); \"medium\" when it is a reasonable reading that should be checked with the person; \"low\" otherwise.",
  "Reply with JSON only, no prose.",
].join(" ");

const KINDS = ["answer", "unknown", "declined", "skipped", "ambiguous", "unclear"];
const CONFIDENCE = ["high", "medium", "low"];

function codesSchema(codes) {
  return { type: "array", items: { type: "string", enum: codes } };
}

function interpretSchema(question) {
  const codes = (question.options || []).map((o) => String(o.value));
  return {
    type: "object",
    properties: {
      kind: { type: "string", enum: KINDS },
      value: codesSchema(codes),
      candidates: codesSchema(codes),
      confidence: { type: "string", enum: CONFIDENCE },
    },
    required: ["kind", "value", "candidates", "confidence"],
    additionalProperties: false,
  };
}

// One model call. Returns { json, usage } where usage is
// { provider, model, inputTokens, outputTokens, costUsd, ms }. Throws on
// HTTP errors and timeouts; returns json null when the reply can't be used
// (refusal, cut off, not JSON). Never retries: a voice turn can't wait.
async function requestModel(env, fetchImpl, { system, user, schema, maxTokens = 300, timeoutMs = null }) {
  const provider = aiProvider(env);
  const model = aiModel(env);
  const timeout = timeoutMs || Number(env.V360_AI_TIMEOUT_MS || 2500);
  const t0 = Date.now();
  let json = null;
  let inputTokens = null;
  let outputTokens = null;
  if (provider === "anthropic") {
    const body = {
      model,
      max_tokens: Number(env.V360_AI_MAX_TOKENS || maxTokens),
      system,
      messages: [{ role: "user", content: typeof user === "string" ? user : JSON.stringify(user) }],
      // A short classification: no thinking, lowest effort, fastest reply.
      thinking: { type: "disabled" },
      output_config: { effort: "low", ...(schema ? { format: { type: "json_schema", schema } } : {}) },
    };
    const res = await fetchImpl(ANTHROPIC_URL, {
      method: "POST",
      headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) throw new Error("Claude API " + res.status);
    const j = await res.json();
    inputTokens = j && j.usage ? Number(j.usage.input_tokens) || 0 : null;
    outputTokens = j && j.usage ? Number(j.usage.output_tokens) || 0 : null;
    if (j && j.stop_reason !== "refusal" && j.stop_reason !== "max_tokens") {
      const text = (j.content || []).filter((b) => b && b.type === "text").map((b) => b.text).join("");
      json = parseJson(text);
    }
  } else {
    const token = env.AI_GATEWAY_API_KEY || env.VERCEL_OIDC_TOKEN;
    const res = await fetchImpl(GATEWAY_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      // Generous limit: some models spend part of it reasoning before they answer.
      body: JSON.stringify({ model, messages: [{ role: "system", content: system }, { role: "user", content: typeof user === "string" ? user : JSON.stringify(user) }], temperature: 0, max_tokens: Number(env.V360_AI_MAX_TOKENS || 2000) }),
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) throw new Error("AI gateway " + res.status);
    const j = await res.json();
    if (j && j.usage) { inputTokens = Number(j.usage.prompt_tokens) || 0; outputTokens = Number(j.usage.completion_tokens) || 0; }
    const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    json = parseJson(text);
  }
  return { json, usage: { provider, model, inputTokens, outputTokens, costUsd: costUsd(model, inputTokens, outputTokens), ms: Date.now() - t0 } };
}

// Older callers (staff form drafting) only want the JSON. Staff can wait longer.
export async function callModel(env, fetchImpl, messages) {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
  const user = messages.filter((m) => m.role !== "system").map((m) => m.content).join("\n");
  return (await requestModel(env, fetchImpl, { system, user, maxTokens: 2000, timeoutMs: 15000 })).json;
}

function parseJson(text) {
  if (!text) return null;
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

// Keep only codes that exist for that question.
export function validateValue(q, value) {
  const allowed = new Set((q.options || []).map((o) => o.value));
  if (q.type === "multi") {
    const arr = [].concat(value || []).map(String).filter((v) => allowed.has(v));
    return arr.length ? [...new Set(arr)] : null;
  }
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === "string" && allowed.has(v) ? v : null;
}

function validateOthers(others, questions) {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const out = [];
  for (const o of [].concat(others || [])) {
    const q = o && byId.get(o.questionId);
    if (!q) continue;
    const v = validateValue(q, o.value);
    if (v !== null && v !== "not_sure" && v !== "never_or_unknown") out.push({ questionId: q.id, value: v });
  }
  return out;
}

// The one job the AI has on a question, in plain words. A workflow can set
// its own (`ai_goal`); otherwise this default is used. Shown in the editor too.
export function aiGoal(question) {
  const own = question && typeof question.ai_goal === "string" ? question.ai_goal.trim() : "";
  if (own) return own;
  return question && question.type === "multi"
    ? "Match what the person said to every choice below that it names. Pick only from these choices, or say unsure."
    : "Match what the person said to one of the choices below. Pick only from these choices, or say unsure.";
}

// Interpret an answer to ONE current question. Returns
// { kind, value, options?, confidence, usage, source } or null when the reply
// was unusable. Only the current question is sent: answers to other
// questions are left to the rules, so nothing is saved without a read-back.
export async function interpretWithAI(env, fetchImpl, { question, utterance, today = new Date() }) {
  const user = {
    today: localDay(today),
    goal: aiGoal(question),
    current_question: questionSpec(question),
    person_said: String(utterance).slice(0, 600),
    reply_format: { kind: KINDS.join("|"), value: "array of codes (one for a single-choice question)", candidates: "codes when ambiguous, else []", confidence: CONFIDENCE.join("|") },
  };
  const { json: r, usage } = await requestModel(env, fetchImpl, { system: SYSTEM, user, schema: interpretSchema(question) });
  if (!r || typeof r !== "object") return { kind: "unclear", value: null, confidence: "low", usage, source: "ai", unusable: true };
  const kind = KINDS.includes(r.kind) ? r.kind : "unclear";
  const confidence = CONFIDENCE.includes(r.confidence) ? r.confidence : "low";
  const out = { kind, value: null, confidence, usage, source: "ai" };
  if (kind === "answer") {
    out.value = validateValue(question, r.value);
    if (out.value === null) out.kind = "unclear";
    else if (out.value === "not_sure" || out.value === "never_or_unknown") out.kind = "unknown";
  } else if (kind === "unknown") {
    const v = validateValue(question, r.value);
    out.value = v === "not_sure" || v === "never_or_unknown" ? v : null;
  } else if (kind === "ambiguous") {
    const c = [].concat(r.candidates && r.candidates.length ? r.candidates : r.value || []).map(String).filter((v) => validateValue(question, v) !== null);
    if (c.length >= 2) out.options = [...new Set(c)];
    else out.kind = "unclear";
  }
  return out;
}

// Opening sentence: pull out any answers it clearly gives, across questions.
// Off unless V360_AI_OPENING=on. Returns { answers, usage }.
export async function extractWithAI(env, fetchImpl, { questions, utterance, today = new Date() }) {
  const user = {
    today: localDay(today),
    questions: questions.map(questionSpec),
    person_said: String(utterance).slice(0, 800),
    instruction: "List only answers the person clearly gave. Leave out anything uncertain.",
    reply_format: { answers: [{ questionId: "id", value: "code or codes" }] },
  };
  const schema = {
    type: "object",
    properties: { answers: { type: "array", items: { type: "object", properties: { questionId: { type: "string", enum: questions.map((q) => q.id) }, value: { type: "array", items: { type: "string" } } }, required: ["questionId", "value"], additionalProperties: false } } },
    required: ["answers"],
    additionalProperties: false,
  };
  const { json: r, usage } = await requestModel(env, fetchImpl, { system: SYSTEM, user, schema: questions.length ? schema : null, maxTokens: 600 });
  return { answers: r ? validateOthers(r.answers, questions) : [], usage };
}

// Pull an email address out of a messy spoken reply. The result must look
// like an address; it is always read back to the person for a yes.
// On whenever AI help is on, unless V360_AI_EMAIL=off. Returns { email, usage }.
export async function extractEmailWithAI(env, fetchImpl, { utterance }) {
  const user = {
    person_said: String(utterance).slice(0, 300),
    instruction: "The person was asked for their email address, possibly by voice (\"at\" = @, \"dot\" = .). Return only the address they gave, or null if there isn't a complete one. Do not guess missing parts.",
    reply_format: { email: "address or null" },
  };
  const schema = { type: "object", properties: { email: { anyOf: [{ type: "string" }, { type: "null" }] } }, required: ["email"], additionalProperties: false };
  const { json: r, usage } = await requestModel(env, fetchImpl, { system: "You extract an email address from speech-to-text. Reply with JSON only.", user, schema });
  const e = r && typeof r.email === "string" ? r.email.trim().toLowerCase() : null;
  return { email: e && /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(e) ? e : null, usage };
}

// What gets written to the audit log for one call: never the words.
export function usageDetail(usage) {
  if (!usage) return {};
  return { provider: usage.provider, model: usage.model, ms: usage.ms, inTok: usage.inputTokens, outTok: usage.outputTokens, costUsd: usage.costUsd };
}
