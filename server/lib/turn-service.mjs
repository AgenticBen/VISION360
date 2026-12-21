// Channel-neutral conversation service. The web API calls it today; a phone
// adapter can call the same functions later. It owns the order of one turn:
//
//   load session -> optional AI readings -> dialogue (pure) -> save -> email worker
//
// Nothing here knows about HTTP. Errors carry a `status` the caller can map.
import { aiMode, aiAllowedFor, withAiSetting, interpretWithAI, extractWithAI, extractEmailWithAI, usageDetail } from "./ai-understanding.mjs";
import { interpretAnswer, detectGlobal, looksLikeCorrection, parseEmail } from "./understand.mjs";
import { newDialogueState } from "./dialogue.mjs";
import { normalizeDisplay } from "./email-style.mjs";

function fail(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

export function createTurnService({ corpus, store, repo, dialogue, actions, env: baseEnv, outreach = null, aiFetch = globalThis.fetch, aiSetting = async () => null }) {
  const env = baseEnv;
  // Optional AI help, only where the rules can't tell. Returns explicit
  // readings for the dialogue; failures fall back to the rules silently.
  // In shadow mode the call is made and logged, but nothing is returned.
  async function interpret(session, input) {
    const out = {};
    if (!input.text || input.choice || input.action) return out;
    const env = withAiSetting(baseEnv, await aiSetting().catch(() => null));
    const mode = aiMode(env);
    if (mode === "off" || !input.text || input.choice || input.action) return out;
    const shadow = mode === "shadow";
    const c = dialogue.aiContext(session);
    const g = detectGlobal(input.text);
    if (g.repeat || g.help || g.staff || g.end || g.startOver || g.skipSection) return out;
    try {
      const emailQuestion = c.phase === "intake" && c.currentQuestion && c.currentQuestion.type === "email";
      // When AI help is on, the AI reads EVERY spoken or typed address first,
      // including a correction during the read-back. The rules only step in
      // when the AI finds nothing or fails. The read-back, the yes/no and the
      // correction loop stay on the rules (dialogue.mjs).
      const emailStep = c.phase === "email_address" || c.phase === "email_confirm_address" || c.phase === "staff_contact" || (emailQuestion && c.pending !== "confirm_typed") || (c.pending === "confirm_typed" && c.pendingType === "email");
      if (emailStep && /@| at /i.test(input.text)) {
        if (env.V360_AI_EMAIL === "off") return out;
        const r = await extractEmailWithAI(env, aiFetch, { utterance: input.text });
        const rules = parseEmail(input.text);
        session.work.audit("system", "ai_email", { found: !!r.email, rulesFound: !!rules, agree: !!r.email && r.email === rules, shadow, ...usageDetail(r.usage) });
        if (!shadow) out.email = r.email;
      } else if (c.phase === "opening") {
        if (env.V360_AI_OPENING !== "on") return out;
        const r = await extractWithAI(env, aiFetch, { questions: c.openQuestions, utterance: input.text });
        session.work.audit("system", "ai_extract", { n: r.answers.length, shadow, ...usageDetail(r.usage) });
        if (!shadow) out.extract = r.answers;
      } else if (c.phase === "intake" && c.currentQuestion && !c.pending && !looksLikeCorrection(input.text)) {
        if (!aiAllowedFor(c.currentQuestion, env)) return out;
        const det = interpretAnswer(input.text, c.currentQuestion, { geography: corpus.geography });
        if (det.kind !== "unclear") return out;
        const r = await interpretWithAI(env, aiFetch, { question: c.currentQuestion, utterance: input.text });
        session.work.audit("system", "ai_interpret", {
          questionId: c.currentQuestion.id, kind: r.kind, confidence: r.confidence, value: r.value ?? null, unusable: !!r.unusable, shadow, ...usageDetail(r.usage),
        });
        if (!shadow && !r.unusable) out.interp = { kind: r.kind, value: r.value, options: r.options, confidence: r.confidence, questionId: c.currentQuestion.id };
      }
    } catch (e) {
      session.work.audit("system", "ai_unavailable", { error: String(e.message).slice(0, 80), timeout: e && (e.name === "TimeoutError" || e.name === "AbortError") });
    }
    return out;
  }

  // Serverless has no background loop, so finish the email job before
  // replying there; locally the dev server's worker loop also picks it up.
  async function runWorker(awaitIt) {
    if (env.V360_INLINE_WORKER === "off") return;
    const job = actions.drain(10).catch((e) => console.error("worker error", e.message));
    if (awaitIt) await job;
  }

  async function start({ mode, tokenHash, flow, display, link }) {
    const state = newDialogueState();
    if (display && typeof display === "object") state.display = normalizeDisplay(display);
    // Linked from the person's earlier conversation: what they already did,
    // and which one to offer at the end (null: offer nothing).
    if (link) { state.chain = link.chain || []; state.offerOther = link.offer || null; }
    const id = store.createSession({ tokenHash, corpusVersion: corpus.version, state, flow });
    const s = await repo.load(id);
    s.notice_ack_at = new Date().toISOString();
    s.channels = [{ mode: mode === "voice" ? "voice" : "text", at: s.notice_ack_at }];
    const turn = dialogue.greeting(s);
    s.work.audit("caller", "session_started", { mode, ...(state.chain && state.chain.length ? { linkedFrom: state.chain } : {}) });
    await repo.save(s);
    return { session: s, turn };
  }

  async function turn(s, body) {
    if (s.status === "ended") throw fail(409, "This session has ended.");
    const mode = body.mode === "voice" ? "voice" : "text";
    const last = s.channels[s.channels.length - 1];
    if (!last || last.mode !== mode) s.channels.push({ mode, at: new Date().toISOString() });
    const input = {
      text: typeof body.text === "string" ? body.text : "",
      choice: body.choice && typeof body.choice === "object" ? { questionId: String(body.choice.questionId || ""), value: body.choice.value } : null,
      action: typeof body.action === "string" ? body.action : null,
      questionId: typeof body.questionId === "string" ? body.questionId : null,
      revision: body.revision === undefined ? null : Number(body.revision),
      display: body.display && typeof body.display === "object" ? { textSize: body.display.textSize, theme: body.display.theme } : null,
      mode,
    };
    input.interpretations = await interpret(s, input);
    // Which organizations the assistant may contact for the person (only
    // needed once the suggestions are on screen).
    input.outreach = outreach && ["results", "outreach", "email_address", "email_confirm_address", "email_consent"].includes(s.state.phase)
      ? await outreach.forTurn().catch(() => ({ enabled: false }))
      : { enabled: false };
    const reply = dialogue.handle(s, input);
    // A request for staff contact queues a staff alert email on save, so the
    // worker has to run for it too, not only for the person's own email.
    const staffAlert = s.work.ops.some((o) => o.name === "createStaffReview");
    await repo.save(s);
    if (!reply.actionId && !staffAlert) return { reply, session: s };
    if (env.V360_SERVERLESS) {
      // The emails were handled before replying, so show their real status.
      await runWorker(true);
      return { reply, session: await repo.load(s.id) };
    }
    runWorker(false);
    return { reply, session: s };
  }

  async function event(s, body) {
    if (body.type === "speech_interrupted") {
      const changed = dialogue.speechInterrupted(s, String(body.turnId || ""));
      await repo.save(s);
      return { ok: true, consentMustBeRepeated: changed };
    }
    if (body.type === "mode_switch") {
      const mode = body.mode === "voice" ? "voice" : "text";
      s.channels.push({ mode, at: new Date().toISOString() });
      s.work.audit("caller", "mode_switch", { mode });
      await repo.save(s);
      return { ok: true, state: dialogue.snapshot(s) };
    }
    throw fail(400, "Unknown event");
  }

  async function end(s) {
    s.status = "ended";
    s.state.phase = "closed";
    s.work.audit("caller", "session_ended", null);
    await repo.save(s);
    return { ok: true };
  }

  return { start, turn, event, end, interpret };
}
