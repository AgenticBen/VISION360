// AI reads every spoken email address first (when AI help is on); the rules
// keep the read-back, the yes/no and the correction loop.
import test from "node:test";
import assert from "node:assert/strict";
import { call, startSession, talker } from "./helpers.mjs";

const PERSONA = {
  opening: "I have low vision and want help magnifying things on my phone",
  answers: { actor: "myself", county: "Mecklenburg", goals: "technology", age_band: "I'm 67", hearing_loss: "no", eye_doctor: "yes", eye_exam_recency: "within the last year", insurance: "Medicare", veteran: "no" },
  section: "skip this section",
};

function fakeClaude(reply, log) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    const said = JSON.parse(body.messages[0].content).person_said;
    log.push(said);
    if (reply instanceof Error) throw reply;
    const email = typeof reply === "function" ? reply(said) : reply;
    return { ok: true, json: async () => ({ content: [{ type: "text", text: JSON.stringify({ email }) }], stop_reason: "end_turn", usage: { input_tokens: 300, output_tokens: 10 } }) };
  };
}

async function appWith(fetchImpl, env = {}) {
  const { createApp } = await import("../server/lib/api.mjs");
  const { openStore } = await import("../server/lib/store.mjs");
  const tmp = process.env.TMPDIR || "/tmp";
  return createApp({ store: openStore(":memory:"), env: { V360_OUTBOX_DIR: tmp + "/v360-outbox", V360_ADMIN_STORE_DIR: `${tmp}/v360-ai-email-${process.pid}-${Date.now()}-${Math.random()}`, V360_ADMIN_SIGNIN: "off", V360_AI_UNDERSTANDING: "on", V360_AI_QUESTIONS: "no_such_question", ANTHROPIC_API_KEY: "k", ...env }, aiFetch: fetchImpl });
}

async function toEmailStep(app) {
  const s = await startSession(app);
  const say = talker(app, s);
  let r = await say(PERSONA.opening);
  for (let i = 0; i < 40 && r.state.phase === "intake"; i++) {
    if (r.turn.expect === "block_offer") { r = await say(PERSONA.section); continue; }
    r = await say(PERSONA.answers[r.state.currentQuestion.id]);
  }
  assert.equal(r.state.phase, "recap", r.turn.text);
  r = await say("yes", { revision: r.state.revision });
  assert.equal(r.state.phase, "results", r.turn.text);
  r = await say("email me the plan");
  assert.equal(r.state.phase, "email_address", r.turn.text);
  return say;
}

test("AI reads the address first, even when the rules would find (part of) one", async () => {
  const log = [];
  const app = await appWith(fakeClaude("bendudley@gmail.com", log));
  const say = await toEmailStep(app);
  const r = await say("ben dudley at gmail dot com");
  assert.equal(log.length, 1);
  assert.equal(r.state.phase, "email_confirm_address");
  assert.equal(r.state.email.address, "bendudley@gmail.com", "rules alone would say dudley@gmail.com");
  assert.match(r.turn.speech, /b e n d u d l e y, at, gmail dot com/);
  assert.match(r.turn.text, /Is that right\?/);
});

test("a spoken correction during the read-back is read by the AI too, then read back again", async () => {
  const log = [];
  const app = await appWith(fakeClaude((said) => (/smith/.test(said) ? "john_smith42@yahoo.com" : "john@yahoo.com"), log));
  const say = await toEmailStep(app);
  let r = await say("john at yahoo dot com");
  assert.equal(r.state.email.address, "john@yahoo.com");
  r = await say("no it's john underscore smith 42 at yahoo dot com");
  assert.equal(r.state.phase, "email_confirm_address");
  assert.equal(r.state.email.address, "john_smith42@yahoo.com");
  assert.match(r.turn.text, /Is that right\?/);
  r = await say("yes");
  assert.equal(r.state.phase, "email_consent", "the yes is handled by the rules");
  assert.equal(log.length, 2, "no AI call for a plain yes");
});

test("a plain no during the read-back asks for the address again (rules)", async () => {
  const log = [];
  const app = await appWith(fakeClaude("sam@example.com", log));
  const say = await toEmailStep(app);
  await say("sam at example dot com");
  const r = await say("no");
  assert.equal(r.state.phase, "email_address");
  assert.match(r.turn.text, /try again/i);
});

test("if the AI fails, the rules read the address", async () => {
  const log = [];
  const app = await appWith(fakeClaude(new Error("down"), log));
  const say = await toEmailStep(app);
  const r = await say("sam at example dot com");
  assert.equal(r.state.email.address, "sam@example.com");
});

test("with AI off, nothing is sent to the AI and the rules read the address", async () => {
  const log = [];
  const app = await appWith(fakeClaude("x@y.com", log), { V360_AI_UNDERSTANDING: "off" });
  const say = await toEmailStep(app);
  const r = await say("sam at example dot com");
  assert.equal(log.length, 0);
  assert.equal(r.state.email.address, "sam@example.com");
});
