// Dialogue manager shared by voice and typed chat.
//
// The browser sends what the person said or typed; this module decides what
// happens and what the assistant says. Voice and text use exactly the same
// path, so there is one set of business rules. Policies enforced here (not in
// a prompt):
//   - one question at a time, from site/data/assessment.json, in its order
//   - proposed answers are kept separate from confirmed ones
//   - unknown, declined, skipped and not-asked are never treated as "no"
//   - personalised matching only after an explicit recap confirmation that
//     names the CURRENT answer revision; a stale "yes" is rejected
//   - any change after confirmation invalidates results and cancels
//     not-yet-started actions
// Wording lives in phrasing.mjs: names, "you" vs their name, open questions,
// natural acknowledgements. It never changes questions, options or routing.
import { createHash } from "node:crypto";
import {
  interpretAnswer, extractMany, detectGlobal, yesNo, strictConfirm, findCorrectionTarget, mentionedTopics,
  looksLikeCorrection, parseEmail, parseName, spellEmail, normalize,
  isTyped, formatTyped, interpretTyped, spellPhone, parsePhone, spokenDigits, withoutLeadingNo, goBackIntent, listStepsIntent, stepNumber,
} from "./understand.mjs";
import { corpusView, flowMeta } from "./corpus.mjs";
import { buildResults, resultsSpeech } from "./results.mjs";
import { buildPlan } from "./plan.mjs";
import { normalizeDisplay, emailStyle } from "./email-style.mjs";
import { createOutreachDialogue } from "./dialogue-outreach.mjs";
import { who, askOpen, askWithChoices, sectionIntro, ack, recapLine, screenLabel, greetingText, joinList, noConcernTopic, sayFor } from "./phrasing.mjs";

export const POLICY_VERSION = "dialogue-2026-11-04.1";

const KIND_TEXT = { unknown: "not sure", declined: "preferred not to say", skipped: "skipped" };

// Recap labels come from the workflow data (question.recap_label), so a
// question added in the editor is recapped by its own label, never its id.
function recapLabel(corpus, id) {
  const qq = corpus.assessment.questions.find((x) => x.id === id);
  return (qq && (qq.recap_label || qq.prompt_screen)) || "That answer";
}

// Form-style workflows (routing: false) collect details for staff instead of
// suggesting services; email and phone answers are read back before saving.
const READ_BACK = new Set(["email", "phone"]);
// Misses on one question before it is marked "not sure" and the conversation moves on.
const GIVE_UP_AFTER = 3;

// The other assessment, offered once at the end (see api.mjs linkedChain):
// after the Resource Assistant, the Vision Assessment, and the other way round.
// state.offerOther is set when the conversation starts and is null when this
// person already did the other one in a linked conversation.
export const OTHER_ASSESSMENT = {
  assessment: {
    url: "/assessment/",
    ask: "Before you go, would you like to do the Vision Assessment next? It checks how your vision affects everyday things, like reading and colors, so the Lions Services team knows how best to help. It isn't a medical eye exam. Yes or no?",
    go: "Okay. I'll open the Vision Assessment for you now.",
  },
  assistant: {
    url: "/demo/",
    ask: "Before you go, would you like to talk with the Resource Assistant next? It asks a few questions and suggests services that could help. Yes or no?",
    go: "Okay. I'll open the Resource Assistant for you now.",
  },
};

// Asked when someone names an insurance company, if the workflow has no
// plan_names_voice of its own.
const PLAN_KIND_ASK = "Thanks. Is that plan through work or one {S} bought, or is it a Medicare or Medicaid plan?";

// ------------------------------------------------------------------ helpers
export function newDialogueState() {
  return {
    phase: "name",
    names: { caller: null, subject: null },
    subjectNameAsked: false,
    currentQuestion: null,
    pending: null,
    skippedBlocks: [],
    offeredBlocks: [],
    unclearCount: {},
    recapRevision: null,
    confirmedRevision: null,
    email: null,
    staff: null,
    wrapStep: null,
    ackN: 0,
    lastAssistant: null,
    turnSeq: 0,
  };
}

function q(corpus, id) {
  return corpus.questionById.get(id);
}

export function optionLabel(question, value, screen = false) {
  const one = (v) => {
    const o = (question.options || []).find((x) => x.value === v);
    if (!o) return String(v);
    return screen ? (o.label_screen || o.label_voice) : (o.label_voice || o.label_screen);
  };
  if (Array.isArray(value)) return joinList(value.map(one));
  return one(value);
}

function answerText(corpus, a, screen = false) {
  const question = q(corpus, a.questionId);
  if (a.kind === "answer" && isTyped(question)) return formatTyped(question, a.value, a.detail);
  if (a.kind === "answer" && a.detail && ["age_band", "county"].includes(a.questionId)) return a.detail;
  if (a.questionId === "insurance" && a.detail) return a.kind === "answer" ? `${optionLabel(question, a.value, screen)} (${a.detail})` : `${a.detail}, type not sure`;
  if (a.kind === "answer") return optionLabel(question, a.value, screen);
  // "I don't know" shows as "not sure" everywhere, matching what the assistant said,
  // even when the closest option reads differently ("Never, or cannot remember").
  if (a.kind === "unknown") return KIND_TEXT.unknown;
  return KIND_TEXT[a.kind] || a.kind;
}

// Build a quiz-engine state from stored answers. Unknown/declined/skipped are
// recorded as "asked, nothing chosen" (null) so they are never re-asked and
// never count as an option — except a real "not sure" option, which the
// directory's own rules use (for example the benefits-counselling hand-off).
export function engineState(corpus, answers, skippedBlocks) {
  const E = corpus.engine;
  const st = E.create(corpus.assessment);
  for (const a of answers) {
    if (a.kind === "answer" || (a.kind === "unknown" && a.value)) st.answers[a.questionId] = a.value;
    else st.answers[a.questionId] = null;
    st.order.push(a.questionId);
  }
  for (const b of skippedBlocks || []) st.skippedBlocks[b] = true;
  return st;
}

function questionPayload(question, w) {
  if (!question) return null;
  const prompt = askOpen(question, w);
  return {
    id: question.id,
    prompt,
    prompt_screen: prompt,
    help: question.help,
    type: question.type,
    required: question.required === true,
    skippable: question.required !== true && question.skippable !== false,
    sensitive: !!question.sensitive,
    options: (question.options || []).map((o) => ({ value: o.value, label: o.label_screen || o.label_voice }))
      .concat(question.type === "consent" && !(question.options || []).some((o) => o.value === "no") ? [{ value: "no", label: "No" }] : []),
    ...(isTyped(question) && question.type !== "consent" ? { input: TYPED_INPUT[question.type] } : {}),
  };
}

// How the page should show a free-text answer box for each type.
const TYPED_INPUT = {
  text: { inputmode: "text", autocomplete: "name", maxlength: 200 },
  long_text: { inputmode: "text", autocomplete: "off", maxlength: 1000, multiline: true },
  email: { inputmode: "email", autocomplete: "email", maxlength: 200 },
  phone: { inputmode: "tel", autocomplete: "tel", maxlength: 40 },
  address: { inputmode: "text", autocomplete: "street-address", maxlength: 300 },
  date: { inputmode: "text", autocomplete: "bday", maxlength: 40, placeholder: "For example March 4, 1950" },
};

// ------------------------------------------------------------------ engine
export function createDialogue(ctx) {
  const base = ctx.corpus;
  // Each conversation runs the workflow it started with (session.flow_id).
  // C(session) is that workflow's view of the corpus; referral is the corpus itself.
  function C(session) {
    const v = corpusView(base, (session && session.flow_id) || "referral");
    if (!v) { const e = new Error("This form is no longer available."); e.status = 410; throw e; }
    return v;
  }
  const F = (session) => flowMeta(base, (session && session.flow_id) || "referral");
  const isForm = (session) => { const f = F(session); return !!f && !f.routing; };
  // Optional AI readings for the current turn, passed in explicitly by the
  // turn service (never stored on the session). Empty when AI is off.
  let turnAi = {};
  let turnText = ""; // this turn's words, for follow-ups answered in the same breath
  // Which organizations can be contacted for the person this turn (and whether
  // for real or via the demo test inbox), passed in by the turn service.
  let turnOutreach = { enabled: false };
  const outreach = createOutreachDialogue({ reply, currentResults, staffQuestion, whoFor });

  // After the email question: offer to contact organizations if any can be
  // reached, otherwise go on to the staff question. Returns what to ask.
  function nextAfterEmail(session) {
    if (outreach.offerable(session, turnOutreach)) { session.state.wrapStep = "outreach"; return outreach.offerText(); }
    session.state.wrapStep = "staff";
    return staffQuestion(session);
  }

  function answersOf(session) {
    const corpus = C(session);
    const order = corpus.assessment.questions.map((x) => x.id);
    return session.work.getAnswers().sort((a, b) => order.indexOf(a.questionId) - order.indexOf(b.questionId));
  }

  function whoFor(session) {
    return who(answersOf(session), session.state.names);
  }

  function bumpRevision(session) {
    session.revision += 1;
    // Any change after a confirmation invalidates the confirmation, the results
    // built from it, and any action not yet started.
    if (session.state.confirmedRevision !== null || session.state.recapRevision !== null) {
      const staleRecs = session.work.markRecommendationsStale();
      const cancelled = session.work.cancelStaleActions(session.revision);
      // Anything already handed over can't be unsent: flag it for staff to reconcile.
      const sent = session.work.actionsForSession().filter((a) => ["provider_accepted", "delivered", "bounced", "mock_written", "running"].includes(a.status) && a.revision < session.revision);
      if (sent.length && !session.work.staffReviews().some((r) => r.reason.startsWith("Automatic: answers changed after"))) {
        session.work.createStaffReview("Automatic: answers changed after an email plan was already sent — please reconcile", null, false);
        session.state.sentBeforeChange = true;
      }
      if (staleRecs || cancelled) session.work.audit("system", "invalidated", { staleRecommendations: staleRecs, cancelledActions: cancelled, revision: session.revision });
    }
    session.state.confirmedRevision = null;
    session.state.recapRevision = null;
  }

  function setAnswer(session, questionId, kind, value, source, detail = null) {
    bumpRevision(session);
    session.work.putAnswer({ questionId, kind, value: value ?? null, revision: session.revision, source, detail });
    session.work.answerEvent(questionId, "proposed", value ?? null, kind, session.revision);
    pruneNotApplicable(session);
  }

  // Changing "veteran" to no means the VA follow-ups no longer apply. Remove
  // them (recorded as an event) rather than letting them keep scoring.
  function pruneNotApplicable(session) {
    const corpus = C(session);
    let changed = true;
    while (changed) {
      changed = false;
      const answers = answersOf(session);
      const st = engineState(corpus, answers, session.state.skippedBlocks);
      for (const a of answers) {
        if (!corpus.engine.shouldAsk(st, q(corpus, a.questionId))) {
          session.work.deleteAnswer(a.questionId);
          session.work.answerEvent(a.questionId, "removed_not_applicable", null, null, session.revision);
          changed = true;
          break;
        }
      }
    }
  }

  function nextQuestion(session) {
    const corpus = C(session);
    const st = engineState(corpus, answersOf(session), session.state.skippedBlocks);
    return corpus.engine.nextQuestion(st);
  }

  function progress(session) {
    const corpus = C(session);
    const st = engineState(corpus, answersOf(session), session.state.skippedBlocks);
    return corpus.engine.progress(st);
  }

  // ---------------------------------------------------------------- output
  function reply(session, parts, extra = {}) {
    const text = parts.filter(Boolean).join(" ");
    session.state.turnSeq += 1;
    const turnId = `${session.id.slice(0, 8)}-${session.state.turnSeq}`;
    const speech = extra.speech || text;
    session.state.lastAssistant = { turnId, text, speech };
    return { turnId, text, speech, ...extra };
  }

  // A conversation whose workflow has since been deleted: show what was saved.
  function ghostSnapshot(session) {
    const human = (id) => String(id).replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
    const answers = session.work.getAnswers().map((a) => ({
      questionId: a.questionId, label: human(a.questionId), kind: a.kind, value: a.value, detail: a.detail || null,
      display: a.kind === "answer" ? (a.detail || [].concat(a.value).join(", ")) : (KIND_TEXT[a.kind] || a.kind),
      status: a.confirmedRevision !== null && a.confirmedRevision !== undefined && a.confirmedRevision === session.state.confirmedRevision ? "confirmed" : "proposed",
      source: a.source,
    }));
    return { sessionId: session.id, revision: session.revision, phase: session.state.phase, names: session.state.names, confirmedRevision: session.state.confirmedRevision, currentQuestion: null, pending: null, answers, progress: null, results: null, actions: session.work.actionsForSession().map(publicAction), staffRequested: session.work.staffReviews().some((r) => r.reason.startsWith("Requested")), email: null, corpusVersion: session.corpus_version, policyVersion: POLICY_VERSION, lastAssistant: session.state.lastAssistant, flowGone: true };
  }

  function snapshot(session) {
    if (!corpusView(base, session.flow_id || "referral")) return ghostSnapshot(session);
    const corpus = C(session);
    const w = whoFor(session);
    const answers = answersOf(session).map((a) => ({
      questionId: a.questionId,
      label: screenLabel(q(corpus, a.questionId), w, recapLabel(corpus, a.questionId)),
      kind: a.kind,
      value: a.value,
      detail: a.detail || null,
      display: answerText(corpus, a, true),
      status: a.confirmedRevision !== null && a.confirmedRevision !== undefined && a.confirmedRevision === session.state.confirmedRevision ? "confirmed" : "proposed",
      source: a.source,
    }));
    const rec = session.work.currentRecommendation();
    return {
      sessionId: session.id,
      revision: session.revision,
      phase: session.state.phase,
      names: session.state.names,
      confirmedRevision: session.state.confirmedRevision,
      currentQuestion: session.state.phase === "intake" && session.state.currentQuestion ? questionPayload(q(corpus, session.state.currentQuestion), w) : null,
      pending: session.state.pending ? { type: session.state.pending.type, options: session.state.pending.options || null } : null,
      answers,
      progress: progress(session),
      results: rec && rec.revision === session.revision ? rec.result : null,
      actions: session.work.actionsForSession().map(publicAction),
      staffRequested: session.work.staffReviews().some((r) => r.reason.startsWith("Requested")),
      email: session.state.email ? { address: session.state.email.address || null, step: session.state.email.step } : null,
      outreach: outreach.snapshot(session),
      corpusVersion: session.corpus_version,
      policyVersion: POLICY_VERSION,
      lastAssistant: session.state.lastAssistant,
    };
  }

  function recapPayload(session) {
    const corpus = C(session);
    const w = whoFor(session);
    const items = answersOf(session).map((a) => ({
      questionId: a.questionId,
      label: screenLabel(q(corpus, a.questionId), w, recapLabel(corpus, a.questionId)),
      display: answerText(corpus, a, true),
      kind: a.kind,
    }));
    return { revision: session.revision, items };
  }

  function lineFor(session, a) {
    const corpus = C(session);
    return recapLine(q(corpus, a.questionId), a, whoFor(session), recapLabel(corpus, a.questionId));
  }

  function recapSpeech(session) {
    const corpus = C(session);
    const lines = [];
    const fine = [];
    for (const a of answersOf(session)) {
      const topic = noConcernTopic(a, q(corpus, a.questionId));
      if (topic) fine.push(topic); else lines.push(lineFor(session, a));
    }
    if (fine.length) lines.push(`no concerns about ${joinList(fine, "or")}`);
    return joinList(lines, "and");
  }

  // ---------------------------------------------------------------- phases
  function askNext(session, lead = []) {
    const corpus = C(session);
    const st = session.state;
    const w = whoFor(session);
    // Helping someone else: learn their first name once, so we can use it.
    if (!w.self && !st.subjectNameAsked && !st.names.subject) {
      st.subjectNameAsked = true;
      st.phase = "intake";
      st.pending = { type: "subject_name" };
      return reply(session, [...lead, "What's their first name? It helps me and the staff keep things straight. You can skip that if you'd like."], { expect: "name" });
    }
    const nq = nextQuestion(session);
    if (!nq) return startRecap(session, lead);
    st.phase = "intake";
    st.currentQuestion = nq.id;
    st.pending = null;
    const block = corpus.engine.blockOf(engineState(corpus, answersOf(session), st.skippedBlocks), nq.id);
    const parts = [...lead];
    if (block && !st.offeredBlocks.includes(block.id)) {
      st.offeredBlocks.push(block.id);
      const intro = sectionIntro(block, w);
      if (block.skippable_as_block) {
        st.pending = { type: "block_offer", blockId: block.id };
        parts.push(intro || "The next questions are optional. Would you like to go through them, or skip them?");
        return reply(session, parts, { expect: "block_offer", question: null, block: { id: block.id, title: block.title } });
      }
      if (intro) parts.push(intro);
    }
    parts.push(askOpen(nq, w));
    return reply(session, parts, { expect: "answer", question: questionPayload(nq, w) });
  }

  function startRecap(session, lead = []) {
    const corpus = C(session);
    const st = session.state;
    st.phase = "recap";
    st.currentQuestion = null;
    st.pending = null;
    st.recapAwaitingChange = false;
    st.recapRevision = session.revision;
    const recap = recapPayload(session);
    const name = st.names.caller;
    const text = [...lead, isForm(session) ? "Before I send this to the Lions Services team, let me make sure I have it right." : `Okay${name ? ", " + name : ""}, before I suggest anything, let me make sure I have this right.`, `${recapSpeech(session).replace(/^./, (c) => c.toUpperCase())}.`, "Does that all sound right? If anything's off, just tell me what to change."];
    return reply(session, text, { expect: "confirm_recap", recap });
  }

  function confirmRecap(session) {
    if (isForm(session)) return submitForm(session);
    const corpus = C(session);
    const st = session.state;
    st.confirmedRevision = session.revision;
    session.work.confirmAllAnswers(session.revision);
    session.work.answerEvent(null, "recap_confirmed", null, null, session.revision);
    session.work.audit("caller", "recap_confirmed", { revision: session.revision });
    let results;
    try {
      results = buildResults(corpus, engineState(corpus, answersOf(session), st.skippedBlocks), answersOf(session), whoFor(session));
    } catch (e) {
      session.work.createStaffReview("Automatic: matching failed — " + String(e.message).slice(0, 120), null, false);
      st.phase = "results";
      st.wrapStep = "staff";
      return reply(session, ["Thank you. Something went wrong on my side while finding services, so I can't give you suggestions right now, and I won't guess.", "I've flagged this for a Lions Services staff member to review.", staffQuestion(session)], { expect: "yes_no" });
    }
    results.revision = session.revision;
    results.corpusVersion = corpus.version;
    results.policyVersion = POLICY_VERSION;
    // Which deployed code produced this result (set by Vercel; "local" otherwise).
    results.commit = (ctx.env || process.env).VERCEL_GIT_COMMIT_SHA || "local";
    const recId = session.work.saveRecommendation(session.revision, corpus.version, results);
    results.recommendationId = recId;
    if (results.handoffs.length && !session.work.staffReviews().some((r) => r.reason.startsWith("Automatic: needs help"))) {
      session.work.createStaffReview("Automatic: needs help this directory does not cover — " + results.handoffs.map((h) => h.id).join(", "), null, false);
    }
    st.phase = "results";
    st.wrapStep = "email";
    const speech = resultsSpeech(results, { name: st.names.caller, closing: "Would you like me to email you this plan?" });
    return reply(session, [speech.text], { expect: "results", results, speech: speech.speech });
  }

  // A form-style workflow ends here: the answers go to the Lions Services team
  // as a follow-up (marked "do not contact" if the person said no to contact).
  function submitForm(session) {
    const corpus = C(session);
    const f = F(session);
    const st = session.state;
    st.confirmedRevision = session.revision;
    session.work.confirmAllAnswers(session.revision);
    session.work.answerEvent(null, "recap_confirmed", null, null, session.revision);
    session.work.audit("caller", "recap_confirmed", { revision: session.revision });
    const answers = answersOf(session);
    const firstOf = (type) => {
      for (const x of corpus.assessment.questions) {
        if (x.type !== type) continue;
        const a = answers.find((y) => y.questionId === x.id && y.kind === "answer");
        if (a) return a.value;
      }
      return null;
    };
    const consentQ = corpus.assessment.questions.find((x) => x.type === "consent");
    const consentA = consentQ ? answers.find((a) => a.questionId === consentQ.id) : null;
    const noContact = !!consentQ && !(consentA && consentA.value === "yes");
    const phone = firstOf("phone"), email = firstOf("email"), name = firstOf("text");
    const people = { callerName: name || st.names.caller || null };
    // No permission to contact: the phone number and email they gave are not
    // kept (they were asked before the consent question).
    if (noContact) for (const x of corpus.assessment.questions) if ((x.type === "phone" || x.type === "email") && answers.some((y) => y.questionId === x.id)) session.work.deleteAnswer(x.id);
    if (noContact) session.work.createStaffReview(`Form submitted: ${f.title} — do not contact`, people, false);
    else session.work.createStaffReview(`Form submitted: ${f.title}`, phone ? { method: "phone", value: phone, ...people } : email ? { method: "email", value: email, ...people } : people, !!(phone || email));
    session.work.audit("caller", "form_submitted", { flow: f.id, revision: session.revision });
    const done = (f.flow.on_complete && f.flow.on_complete.message) || "Thank you — a Lions Services team member will follow up.";
    // "Thank you — that's everything." already thanks them once.
    const msg = (noContact ? "I've saved your answers without your phone number or email, and since you'd rather not be contacted, nobody from Lions Services will reach out about this." : done).replace(/^Thank you[.,!—\s-]*/i, "").replace(/^./, (c) => c.toUpperCase());
    const other = otherToOffer(session);
    if (other) {
      // The form is saved and sent; one last question before the goodbye.
      st.otherAsked = true;
      st.phase = "offer_other";
      st.wrapStep = "other";
      return reply(session, ["Thank you — that's everything.", msg, OTHER_ASSESSMENT[other].ask], { expect: "yes_no", recap: recapPayload(session), submitted: true });
    }
    st.phase = "closed";
    st.wrapStep = "done";
    session.status = "ended";
    session.work.audit("caller", "session_completed", null);
    return reply(session, ["Thank you — that's everything.", msg, "Take care!"], { expect: "ended", recap: recapPayload(session), submitted: true });
  }

  // -------------------------------------------------------------- wrap-up
  function staffQuestion(session) {
    const w = whoFor(session);
    return w.self || !w.name
      ? "Would you like someone from Lions Services to reach out and help with next steps?"
      : `Would you like someone from Lions Services to reach out to you about next steps for ${w.name}?`;
  }

  function anythingElse() {
    return "Is there anything else I can help with today?";
  }

  // Which assessment to offer now, if any (asked once per conversation).
  function otherToOffer(session) {
    const o = session.state.offerOther;
    return o && OTHER_ASSESSMENT[o] && !session.state.otherAsked ? o : null;
  }

  // The natural end of the Resource Assistant ("anything else?" "no"): offer
  // the Vision Assessment first, if this person hasn't done it.
  function closeOrOffer(session) {
    const other = otherToOffer(session);
    if (!other) return closeSession(session);
    session.state.otherAsked = true;
    session.state.wrapStep = "other";
    return reply(session, ["Okay.", OTHER_ASSESSMENT[other].ask], { expect: "yes_no" });
  }

  // The answer to the offer after a submitted form (phase "offer_other").
  function handleOfferOther(session, text, input) {
    const st = session.state;
    const g = detectGlobal(text);
    if (g.repeat && st.lastAssistant) return { ...st.lastAssistant, repeated: true };
    const yn = input.action === "finish" ? "no" : yesNo(text);
    const n = normalize(text);
    const done = g.end || /that's all|that is all|i'm done|im done|all done|nothing else|no thanks|no thank you|finished/.test(n);
    if (yn === "yes") return endFormAfterOffer(session, st.offerOther);
    if (yn === "no" || done) return endFormAfterOffer(session, null);
    st.offerTries = (st.offerTries || 0) + 1;
    if (st.offerTries >= 2) return endFormAfterOffer(session, null);
    return reply(session, ["Sorry, I didn't quite catch that.", OTHER_ASSESSMENT[st.offerOther] ? OTHER_ASSESSMENT[st.offerOther].ask : ""], { expect: "yes_no" });
  }

  function endFormAfterOffer(session, next) {
    const st = session.state;
    st.phase = "closed";
    st.wrapStep = "done";
    session.status = "ended";
    session.work.audit("caller", next ? "other_assessment_accepted" : "other_assessment_declined", { offered: st.offerOther });
    session.work.audit("caller", "session_completed", null);
    if (next) return reply(session, [OTHER_ASSESSMENT[next].go], { expect: "ended", next: { kind: next, url: OTHER_ASSESSMENT[next].url } });
    return reply(session, ["Okay. Thanks for talking with me. Take care!"], { expect: "ended" });
  }

  function closeSession(session, lead = [], { next = null } = {}) {
    const st = session.state;
    if (st.phase === "offer_other") return endFormAfterOffer(session, null);
    const name = st.names.caller;
    const bits = [];
    if (session.work.actionsForSession().some((a) => a.type === "email_plan" && !["cancelled", "failed"].includes(a.status))) bits.push("your plan is on its way by email");
    const asked = outreach.closeBit(session);
    if (asked) bits.push(asked);
    if (session.work.staffReviews().some((r) => r.reason.startsWith("Requested"))) bits.push("your request is with the Lions Services team");
    st.phase = "closed";
    st.wrapStep = "done";
    session.status = "ended";
    session.work.audit("caller", "session_completed", null);
    if (isForm(session)) return reply(session, [...lead, "Okay. I've kept what you told me so far, but the form wasn't finished, so it hasn't been sent to the team.", bits.length ? `Also, ${joinList(bits)}.` : "", "Thanks for talking with me. Take care!"], { expect: "ended" });
    if (st.offerOther && st.otherAsked) session.work.audit("caller", next ? "other_assessment_accepted" : "other_assessment_declined", { offered: st.offerOther });
    if (next) return reply(session, [...lead, `You're all set${name ? ", " + name : ""}.`, bits.length ? `${joinList(bits).replace(/^./, (c) => c.toUpperCase())}.` : "", OTHER_ASSESSMENT[next].go], { expect: "ended", next: { kind: next, url: OTHER_ASSESSMENT[next].url } });
    return reply(session, [...lead, `You're all set${name ? ", " + name : ""}.`, `Your suggestions will stay on the screen${bits.length ? ", and " + joinList(bits) : ""}.`, "Thanks so much for talking with me. Take care!"], { expect: "ended" });
  }

  // -------------------------------------------------------------- corrections
  // noteSame: when the change matches what is already there, say so (unchanged)
  // instead of claiming something was changed.
  function tryCorrection(session, text, { requireCue, noteSame = false }) {
    const corpus = C(session);
    if (requireCue && !looksLikeCorrection(text)) return null;
    const askable = answersOf(session).map((a) => a.questionId);
    const target = findCorrectionTarget(text, corpus.assessment, askable, { geography: corpus.geography });
    if (!target) return null;
    if (target.ambiguousTargets) {
      session.state.pending = { type: "which_correction", candidates: target.ambiguousTargets, resumePhase: session.state.phase };
      const names = target.ambiguousTargets.map((id) => recapLabel(corpus, id).toLowerCase());
      return reply(session, [`Which one do you want to change: ${joinList(names, "or")}?`], { expect: "free" });
    }
    const question = q(corpus, target.questionId);
    const interp = target.interpretation;
    const settled = (i) => i.kind === "answer" || i.kind === "unknown" || i.kind === "declined";
    if (settled(interp)) {
      let changed = false;
      const apply = (qid, it) => {
        const qq = q(corpus, qid);
        // "She also needs help with reading": add to a pick-several answer
        // instead of replacing what was there.
        const before = answersOf(session).find((a) => a.questionId === qid);
        let value = it.value ?? null;
        // The help they want is added to as well ("I need help with cooking"),
        // unless they say to swap it, so nothing they asked for is lost.
        const adding = /\b(also|too|as well|add|plus)\b/i.test(text) || (qid === "goals" && !/\b(instead|only|just|not|change|rather)\b/i.test(text));
        if (qq.type === "multi" && it.kind === "answer" && before && before.kind === "answer" && adding) {
          value = [...new Set([...[].concat(before.value || []), ...[].concat(value || [])])];
        }
        const same = before && before.kind === it.kind && JSON.stringify([].concat(before.value ?? []).slice().sort()) === JSON.stringify([].concat(value ?? []).slice().sort()) && (before.detail || null) === (it.detail || null);
        if (noteSame && same) return lineFor(session, before);
        changed = true;
        setAnswer(session, qid, it.kind, value, "correction", it.detail || null);
        session.work.answerEvent(qid, "corrected", value, it.kind, session.revision);
        const now = answersOf(session).find((a) => a.questionId === qid);
        return now ? lineFor(session, now) : "noted";
      };
      const lines = [apply(target.questionId, interp)];
      // "She doesn't have hearing loss, and she also needs help reading her
      // mail": a second change that names its own topic is made too, not dropped.
      const done = [target.questionId];
      for (let i = 0; i < 2; i++) {
        const more = findCorrectionTarget(text, corpus.assessment, askable.filter((id) => !done.includes(id)), { geography: corpus.geography });
        if (!more || more.ambiguousTargets || more.strength !== 3 || !settled(more.interpretation)) break;
        done.push(more.questionId);
        lines.push(apply(more.questionId, more.interpretation));
      }
      if (!changed) return { unchanged: true, line: joinList(lines) };
      return { applied: true, questionId: target.questionId, ack: `Okay, I've changed that — ${lines.join("; ")}.` };
    }
    // We know which question, not the new value: ask it again.
    session.state.pending = { type: "reask_for_correction", questionId: target.questionId, resumePhase: session.state.phase };
    return reply(session, ["Sure, let's fix that.", askOpen(question, whoFor(session))], { expect: "answer", question: questionPayload(question, whoFor(session)) });
  }

  // ------------------------------------------------------------ going back
  // "Go back" at any point: ask which step (or read out a numbered list of
  // the steps done so far), ask that question again, then carry on from
  // where they were. The steps are the first name and every answer, in the
  // order the questions are asked.
  function stepsOf(session) {
    const corpus = C(session);
    const w = whoFor(session);
    const steps = [];
    if (session.state.names && session.state.names.caller) steps.push({ id: "__name", label: "Your first name", display: session.state.names.caller });
    for (const a of answersOf(session)) steps.push({ id: a.questionId, label: screenLabel(q(corpus, a.questionId), w, recapLabel(corpus, a.questionId)), display: answerText(corpus, a, true) });
    return steps.map((x, i) => ({ n: i + 1, ...x }));
  }
  function canGoBack(session) { return ["intake", "recap", "results"].includes(session.state.phase); }
  function stepsSpeech(steps) { return steps.map((x) => `${x.n}: ${x.label.replace(/[.:?]+$/, "")} — ${x.display}.`).join(" "); }
  function askWhichStep(session, lead = [], withList = false) {
    const steps = stepsOf(session);
    const parts = [...lead];
    if (withList) parts.push(`Here are the steps so far. ${stepsSpeech(steps)}`, "Which one would you like to go back to? Say its number or its name, or say carry on.");
    else parts.push("Which step would you like to go back to? You can name it, like where you live, or say the last one. Or say list, and I'll read out the steps we've done.");
    return reply(session, parts, { expect: "go_back", steps });
  }
  // Which step they mean: a number, "the last one", the name, a step's label,
  // or the topic of an earlier answer ("where I live"). null if unclear.
  function resolveStep(session, text, { last = false } = {}) {
    const corpus = C(session);
    const steps = stepsOf(session);
    if (last) {
      const answers = session.work.getAnswers();
      if (!answers.length) return steps.find((x) => x.id === "__name") || null;
      const latest = answers.slice().sort((a, b) => (b.revision || 0) - (a.revision || 0))[0];
      return steps.find((x) => x.id === latest.questionId) || null;
    }
    const num = stepNumber(text);
    if (num) return steps.find((x) => x.n === num) || { missing: num, count: steps.length };
    const n = normalize(text);
    if (/ (my |your |the )?(first )?name /.test(n) && steps[0] && steps[0].id === "__name") return steps[0];
    const byLabel = steps.find((x) => x.id !== "__name" && n.includes(" " + normalize(x.label).trim() + " "));
    if (byLabel) return byLabel;
    const askable = answersOf(session).map((a) => a.questionId);
    const t = findCorrectionTarget(text, corpus.assessment, askable, { geography: corpus.geography });
    if (t && t.ambiguousTargets) return { ambiguous: t.ambiguousTargets };
    if (t) { const hit = steps.find((x) => x.id === t.questionId); return hit ? { ...hit, interpretation: t.interpretation } : null; }
    return null;
  }
  function finishGoBack(session, resumePhase, ackText) {
    if (resumePhase === "intake") { session.state.phase = "intake"; return askNext(session, [ackText, "Now, back to where we left off."]); }
    return afterCorrection(session, ackText);
  }
  function goBackTo(session, step, resumePhase) {
    const corpus = C(session);
    const st = session.state;
    const w = whoFor(session);
    st.phase = resumePhase;
    if (step.id === "__name") {
      st.pending = { type: "reask_name", resumePhase };
      return reply(session, [`Sure, let's go back to your name. Right now I have ${st.names.caller}.`, "What should I call you?"], { expect: "name" });
    }
    const question = q(corpus, step.id);
    const interp = step.interpretation;
    // They gave the new answer too ("go back to my county, it's Gaston").
    if (interp && ["answer", "unknown", "declined"].includes(interp.kind) && !READ_BACK.has(question.type) && !(question.required === true && interp.kind !== "answer")) {
      st.pending = null;
      setAnswer(session, question.id, interp.kind, interp.value ?? null, "correction", interp.detail || null);
      session.work.answerEvent(question.id, "corrected", interp.value ?? null, interp.kind, session.revision);
      const now = answersOf(session).find((a) => a.questionId === question.id);
      return finishGoBack(session, resumePhase, `Okay, I've changed that — ${now ? lineFor(session, now) : "noted"}.`);
    }
    st.pending = { type: "reask_for_correction", questionId: question.id, resumePhase, backTo: true };
    const now = answersOf(session).find((a) => a.questionId === question.id);
    return reply(session, ["Okay, let's go back to that.", now ? `Right now I have that ${lineFor(session, now)}.` : "", askOpen(question, w)], { expect: "answer", question: questionPayload(question, w) });
  }
  // A go-back said in one breath ("undo", "previous question", "go back to
  // my county") is confirmed first, so a misheard word in an answer can't
  // jump the conversation back. Choosing a step from the list is already clear.
  function confirmGoBack(session, step, resumePhase) {
    const corpus = C(session);
    const name = step.id === "__name" ? "your name" : recapLabel(corpus, step.id).toLowerCase();
    session.state.pending = { type: "go_back_confirm", step, resumePhase };
    return reply(session, [`Go back to ${name}? Say yes or no.`], { expect: "yes_no" });
  }
  function handleGoBackPending(session, text) {
    const corpus = C(session);
    const st = session.state;
    const pend = st.pending;
    const n = normalize(text);
    if (listStepsIntent(text)) return askWhichStep(session, [], true);
    if (/ (never ?mind|carry on|continue|keep going|forget it|cancel|go on) /.test(n) || yesNo(text) === "no") {
      st.pending = null;
      return resumeAfterAside(session, ["Okay, carrying on."]);
    }
    const gb = goBackIntent(text);
    const last = !!(gb && gb.last) || / (the )?(last|previous|most recent) (one|question|step|answer) |^ (the )?last one $/.test(n);
    const step = resolveStep(session, gb && gb.target ? gb.target : text, { last });
    if (step && step.ambiguous) {
      const names = step.ambiguous.map((id) => recapLabel(corpus, id).toLowerCase());
      return reply(session, [`Do you mean ${joinList(names, "or")}?`], { expect: "go_back", steps: stepsOf(session) });
    }
    if (step && step.id) { st.pending = null; return goBackTo(session, step, pend.resumePhase); }
    pend.tries = (pend.tries || 0) + 1;
    if (step && step.missing) return askWhichStep(session, [`There isn't a step ${step.missing}; we've done ${step.count} so far.`], true);
    return askWhichStep(session, ["Sorry, I couldn't tell which step you mean."], pend.tries >= 2);
  }

  // ------------------------------------------------------------------ turn
  // input: {text, choice?: {questionId, value}, action?, revision?, mode}
  function handle(session, input) {
    turnAi = (input && input.interpretations) || {};
    turnOutreach = (input && input.outreach) || { enabled: false };
    turnText = (input && typeof input.text === "string" && !input.choice) ? input.text : "";
    try { return handleTurn(session, input); } finally { turnAi = {}; turnOutreach = { enabled: false }; turnText = ""; }
  }

  function handleTurn(session, input) {
    const corpus = C(session);
    const text = String(input.text || "").slice(0, 1000);
    const st = session.state;
    if (!st.names) st.names = { caller: null, subject: null };
    // The text size and colors the person chose on screen, used to style emails.
    if (input.display) st.display = normalizeDisplay(input.display);
    const g = detectGlobal(text);
    // While a free-text question is open ("anything else we should know?"),
    // words like "start over" or "a real person" inside a longer answer are
    // part of the answer. They only count when they're most of the reply.
    const openQ = st.phase === "intake" && !st.pending && st.currentQuestion ? q(corpus, st.currentQuestion) : null;
    if (openQ && isTyped(openQ) && normalize(text).trim().split(" ").length > 4) { delete g.end; delete g.startOver; delete g.staff; delete g.repeat; delete g.skipSection; }

    // The form is already sent; only the yes or no to the other assessment is left.
    if (st.phase === "offer_other") return handleOfferOther(session, text, input);

    // Explicit structured actions from buttons -------------------------------
    if (input.action === "confirm_recap") {
      if (st.phase !== "recap") return reply(session, ["There's no summary waiting for confirmation right now."], { expect: "free" });
      if (Number(input.revision) !== session.revision || st.recapRevision !== session.revision) {
        session.work.audit("system", "stale_confirmation_rejected", { offered: input.revision, current: session.revision });
        return startRecap(session, ["Something changed since that summary, so I can't use that confirmation."]);
      }
      return confirmRecap(session);
    }
    if (input.action === "edit_answer" && input.questionId) {
      const question = q(corpus, input.questionId);
      if (!question || !answersOf(session).some((a) => a.questionId === input.questionId)) return reply(session, ["I can't find that answer to change."], { expect: "free" });
      st.pending = { type: "reask_for_correction", questionId: question.id, resumePhase: st.phase === "intake" ? "intake" : "recap", backTo: true };
      return reply(session, ["Sure, let's change that.", askOpen(question, whoFor(session))], { expect: "answer", question: questionPayload(question, whoFor(session)) });
    }
    if (input.action === "edit_name") {
      if (!canGoBack(session) || !st.names.caller) return reply(session, ["There's no name to change right now."], { expect: "free" });
      return goBackTo(session, { id: "__name" }, st.phase);
    }
    if (input.action === "request_email") return beginEmail(session);
    if (input.action === "request_staff") return beginStaff(session);
    if (input.action === "finish") return closeSession(session);
    if (input.action === "skip") return handleAnswerText(session, "skip", null);
    if (input.action === "unknown") return handleAnswerText(session, "I don't know", null);
    if (input.action === "decline") return handleAnswerText(session, "I'd rather not say", null);

    if (!text.trim() && !input.choice) return reply(session, ["Take your time."], { expect: "same", silent: true });

    // Global intents ---------------------------------------------------------
    if (g.repeat && st.lastAssistant) {
      return { ...st.lastAssistant, repeated: true };
    }
    if (g.end && !g.staff) return closeSession(session);
    if (g.startOver) {
      st.pending = { type: "confirm_restart", resumePhase: st.phase };
      return reply(session, ["Do you want to clear everything and start over? Say yes to start over, or no to carry on."], { expect: "yes_no" });
    }
    if (g.staff && !["staff_contact", "staff_confirm", "name"].includes(st.phase)) return beginStaff(session);

    // Going back to an earlier step ----------------------------------------
    if (st.pending && st.pending.type === "go_back_confirm") {
      const pend = st.pending;
      const yn = yesNo(text);
      if (yn === "yes") { st.pending = null; return goBackTo(session, pend.step, pend.resumePhase); }
      st.pending = null;
      if (yn === "no" || / (never ?mind|carry on|continue|keep going|cancel) /.test(normalize(text))) return resumeAfterAside(session, ["Okay, carrying on."]);
      // Neither: it was most likely an answer to the open question, so treat it as one.
    }
    if (st.pending && st.pending.type === "go_back") return handleGoBackPending(session, text);
    const gb = goBackIntent(text);
    const wantsList = listStepsIntent(text);
    if ((gb || wantsList) && canGoBack(session)) {
      const steps = stepsOf(session);
      const resumePhase = st.phase;
      if (!steps.length) {
        if (wantsList || (gb && !gb.target)) return resumeAfterAside(session, ["We haven't answered any questions yet, so there's nothing to go back to."]);
      } else if (gb && (gb.target || gb.last)) {
        const step = resolveStep(session, gb.target || "", { last: gb.last });
        // With the new answer too ("go back to my county, it's Gaston") the
        // intent is plain; otherwise ask first.
        if (step && step.id) return step.interpretation && ["answer", "unknown", "declined"].includes(step.interpretation.kind) ? goBackTo(session, step, resumePhase) : confirmGoBack(session, step, resumePhase);
        // "go back to work" isn't a step: it's an answer, handled below.
        if (!gb.target || (step && (step.ambiguous || step.missing))) {
          st.pending = { type: "go_back", resumePhase };
          return askWhichStep(session, step && step.missing ? [`There isn't a step ${step.missing}; we've done ${step.count} so far.`] : [], !!(step && step.missing));
        }
      } else {
        st.pending = { type: "go_back", resumePhase };
        return askWhichStep(session, wantsList ? [] : ["Sure."], wantsList);
      }
    }

    // First name ------------------------------------------------------------
    if (st.phase === "name") return handleName(session, text);

    // Pending sub-dialogues -----------------------------------------------
    if (st.pending && st.pending.type === "subject_name") {
      st.pending = null;
      const nm = g.declined || g.skip ? null : parseName(text);
      if (nm) st.names.subject = nm;
      const leadText = nm ? `Thanks — I'll call them ${nm}.` : (g.declined || g.skip ? "No problem." : "That's okay, we'll carry on.");
      return askNext(session, [leadText]);
    }
    if (st.pending && st.pending.type === "reask_name") {
      const resume = st.pending.resumePhase;
      st.pending = null;
      const nm = g.declined || g.skip ? null : parseName(text);
      if (nm) st.names.caller = nm;
      else if (g.declined || g.skip) st.names.caller = null;
      st.phase = resume;
      return resumeAfterAside(session, [nm ? `Thanks, ${nm}.` : "Okay.", "Now, back to where we left off."]);
    }
    if (st.pending && st.pending.type === "confirm_restart") {
      const yn = yesNo(text);
      const resume = st.pending.resumePhase;
      st.pending = null;
      if (yn === "yes") {
        bumpRevision(session);
        session.work.deleteAllAnswers();
        session.work.answerEvent(null, "restarted", null, null, session.revision);
        const keep = { turnSeq: st.turnSeq, lastAssistant: st.lastAssistant, names: { caller: st.names.caller, subject: null } };
        session.state = Object.assign(newDialogueState(), keep);
        session.state.phase = "intake";
        return askNext(session, ["Okay, starting over."]);
      }
      st.phase = resume;
      return resumeAfterAside(session, ["Okay, carrying on."]);
    }
    if (st.pending && st.pending.type === "which_correction") {
      const cand = st.pending.candidates.find((id) => normalize(text).includes(normalize(recapLabel(corpus, id)).trim()) || normalize(text).includes(" " + id.replace(/_/g, " ") + " "));
      if (cand) {
        const question = q(corpus, cand);
        st.pending = { type: "reask_for_correction", questionId: cand, resumePhase: st.pending.resumePhase };
        return reply(session, [askOpen(question, whoFor(session))], { expect: "answer", question: questionPayload(question, whoFor(session)) });
      }
    }
    if (st.pending && st.pending.type === "reask_for_correction") {
      // Went back, then decided it was right: keep it and carry on.
      if (st.pending.backTo && / (never ?mind|keep it|keep that|leave it|leave that|no change|don't change it|it was right|that's (right|fine|correct)|it's (right|fine|correct)|carry on|keep going) /.test(normalize(text))) {
        const resume = st.pending.resumePhase;
        st.pending = null;
        st.phase = resume;
        return resumeAfterAside(session, ["Okay, I'll keep that as it is.", "Now, back to where we left off."]);
      }
      const question = q(corpus, st.pending.questionId);
      const offered = st.pending.clarifyOptions ? { options: st.pending.clarifyOptions, year: st.pending.year || null } : null;
      let interp = input.choice && input.choice.questionId === question.id ? choiceInterp(question, input.choice.value) : settlePlan(interpretAnswer(text, question, { geography: corpus.geography, aiEmail: turnAi.email, attempts: (st.unclearCount[question.id] || 0), clarify: offered }), st.pending.company);
      if (offered) interp = settleRepeat(question, interp);
      if (interp.kind === "ambiguous") return clarify(session, question, interp, st.pending);
      // Don't ask for the new answer for ever: after three misses, keep what
      // was there and go back to where they were.
      if (["unclear", "invalid"].includes(interp.kind)) {
        st.pending.misses = (st.pending.misses || 0) + 1;
        const kept = answersOf(session).find((a) => a.questionId === question.id);
        if (st.pending.misses >= GIVE_UP_AFTER && kept) {
          st.phase = st.pending.resumePhase;
          st.pending = null;
          return resumeAfterAside(session, [`I'm still not sure I understood, so I'll keep it as it was: ${lineFor(session, kept)}.`]);
        }
      }
      if (interp.kind === "invalid") return reply(session, [interp.reason, askOpen(question, whoFor(session))], { expect: "answer", question: questionPayload(question, whoFor(session)) });
      if (question.required === true && ["skipped", "declined", "unknown"].includes(interp.kind)) return reply(session, ["I need this one for the form.", askOpen(question, whoFor(session))], { expect: "answer", question: questionPayload(question, whoFor(session)) });
      if (interp.kind === "answer" && READ_BACK.has(question.type)) return readBack(session, question, interp, { correction: true, resumePhase: st.pending.resumePhase });
      if (interp.kind === "unclear") return reply(session, ["Sorry, I didn't quite catch that.", askWithChoices(question, whoFor(session))], { expect: "answer", question: questionPayload(question, whoFor(session)) });
      const resume = st.pending.resumePhase;
      const backTo = !!st.pending.backTo;
      st.pending = null;
      setAnswer(session, question.id, interp.kind, interp.value ?? null, "correction", interp.detail || null);
      session.work.answerEvent(question.id, "corrected", interp.value ?? null, interp.kind, session.revision);
      const after = answersOf(session).find((a) => a.questionId === question.id);
      const ackText = `Okay, I've changed that — ${after ? lineFor(session, after) : "noted"}.`;
      if (resume === "intake") return askNext(session, backTo ? [ackText, "Now, back to where we left off."] : [ackText]);
      return afterCorrection(session, ackText);
    }

    if (st.pending && st.pending.type === "confirm_typed") return handleConfirmTyped(session, text, input);

    // Phase handlers ---------------------------------------------------------
    switch (st.phase) {
      case "opening": return handleOpening(session, text);
      case "intake": return handleIntake(session, text, input);
      case "recap": return handleRecap(session, text, input);
      case "results": return handleResults(session, text);
      case "email_address":
      case "email_confirm_address":
      case "email_consent": return handleEmail(session, text);
      case "staff_contact":
      case "staff_confirm": return handleStaff(session, text);
      case "outreach": return outreach.handle(session, text, turnOutreach);
      case "closed": return reply(session, ["This session has ended. Start a new one to begin again."], { expect: "ended" });
      default: return askNext(session);
    }
  }

  function handleName(session, text) {
    const st = session.state;
    const g = detectGlobal(text);
    const name = g.declined || g.skip ? null : parseName(text);
    const words = normalize(text).trim().split(" ").filter(Boolean).length;
    if (!name && !g.declined && !g.skip && words <= 4) {
      st.nameTries = (st.nameTries || 0) + 1;
      if (st.nameTries < 2) return reply(session, ["Sorry, I didn't catch your name. What should I call you? You can also say skip."], { expect: "name" });
    }
    st.names.caller = name;
    st.phase = "opening";
    // They jumped straight into describing things: treat that as the opening.
    if (!name && words > 4) return handleOpening(session, text, ["Thanks for telling me."]);
    const hello = name ? `Nice to meet you, ${name}!` : "No problem.";
    // What the assistant does, before the first question (testers found
    // "tell me what's going on" too vague, Dec 21).
    return reply(session, [hello, "Here's how this works. I'll ask a few short questions about the vision loss and what help is needed. Then I'll suggest local services that fit, and how to reach them. Just talk to me the way you'd talk to a person.", "To start, is this for you or for someone else? And what kind of help are you looking for?"], { expect: "free" });
  }

  function resumeAfterAside(session, lead) {
    const st = session.state;
    if (st.phase === "intake") return askNext(session, lead);
    if (st.phase === "recap") return startRecap(session, lead);
    if (st.phase === "results") return reply(session, [...lead, wrapQuestion(session)], { expect: "results" });
    return askNext(session, lead);
  }

  function wrapQuestion(session) {
    const st = session.state;
    if (st.wrapStep === "email") return "Would you like me to email you this plan?";
    if (st.wrapStep === "outreach") return outreach.offerText();
    if (st.wrapStep === "staff") return staffQuestion(session);
    if (st.wrapStep === "anything") return anythingElse();
    if (st.wrapStep === "other" && OTHER_ASSESSMENT[st.offerOther]) return OTHER_ASSESSMENT[st.offerOther].ask;
    return "You can ask me about any of the suggestions, or say you're all done.";
  }

  function afterCorrection(session, ackText) {
    // After confirmation, a change means the old suggestions no longer apply.
    const hadResults = ["results", "email_address", "email_confirm_address", "email_consent", "staff_contact", "staff_confirm"].includes(session.state.phase);
    const lead = [ackText];
    if (hadResults) lead.push("That changes things, so I've set aside the earlier suggestions and cancelled anything that hadn't started.");
    if (session.state.sentBeforeChange) { lead.push("The earlier email had already gone out, so I can't take it back — I've flagged it for a staff member to sort out."); session.state.sentBeforeChange = false; }
    // New follow-up questions may now apply (e.g. veteran changed to yes).
    if (nextQuestion(session)) {
      session.state.phase = "intake";
      return askNext(session, [...lead, "That opens up a follow-up question."]);
    }
    return startRecap(session, lead);
  }

  function handleOpening(session, text, leadIn = []) {
    const corpus = C(session);
    const st = session.state;
    const n = normalize(text);
    const justAsk = /just ask|ask me|questions|not sure where to start|don't know where to start/.test(n);
    const lead = [...leadIn];
    if (!justAsk) {
      const found = extractMany(text, corpus.assessment, { geography: corpus.geography });
      // Optional AI extraction fills questions the rules didn't catch.
      for (const a of (turnAi.extract || [])) if (!found.some((f) => f.questionId === a.questionId)) found.push({ ...a, phrase: "ai", ai: true });
      // The opening asks two things: who it's for and what help. A short reply
      // like "for me", "Myself" or "I need help reading" answers them, even
      // though those words are too common to count anywhere else in a
      // sentence. (Testers on Dec 21 typed "Myself" and were asked again.)
      for (const id of ["actor", "goals"]) {
        const oq = q(corpus, id);
        if (!oq || found.some((f) => f.questionId === id)) continue;
        const it = interpretAnswer(text, oq, { geography: corpus.geography });
        if (it.kind === "answer" && it.value != null && !(Array.isArray(it.value) && !it.value.length)) found.push({ questionId: id, value: it.value, phrase: "opening reply", detail: it.detail || null });
      }
      for (const f of found) {
        const est = engineState(corpus, answersOf(session), st.skippedBlocks);
        if (!corpus.engine.shouldAsk(est, q(corpus, f.questionId))) continue;
        setAnswer(session, f.questionId, "answer", f.value, f.ai ? "opening (AI-understood)" : "opening", f.detail || null);
      }
      const got = answersOf(session);
      if (got.length) {
        lead.push(`Thanks${st.names.caller ? ", " + st.names.caller : ""}. So far I've got that ${joinList(got.map((a) => lineFor(session, a)))}.`);
        lead.push("I'll double-check everything with you at the end.");
      } else if (!leadIn.length) {
        lead.push("Thanks for sharing that. I'll ask a few quick questions to find the right services.");
      }
    } else {
      lead.push("Sure thing.");
    }
    st.phase = "intake";
    return askNext(session, lead);
  }

  // The reply to "is that plan through work, or Medicare or Medicaid?". The
  // company stays with the answer. When the kind still isn't clear, keep the
  // company, mark the kind "not sure" and move on: no list, no third try.
  function settlePlan(interp, company) {
    if (!company) return interp;
    if (interp.kind === "answer") return ["private", "medicare", "medicaid"].includes(interp.value) ? { ...interp, detail: interp.detail || company } : interp;
    if (interp.kind === "unclear" || interp.kind === "unknown" || interp.planName) return { kind: "unknown", value: "not_sure", detail: interp.detail || interp.company || company };
    return interp;
  }

  function settleRepeat(question, interp) {
    if (interp.kind !== "ambiguous") return interp;
    if (question.id === "eye_exam_recency") return { kind: "answer", value: "more_than_year" };
    if (interp.options.length === 2 && interp.options.includes("often") && interp.options.includes("sometimes")) return { kind: "answer", value: "sometimes" };
    return interp;
  }

  function clarify(session, question, interp, keepPending) {
    const corpus = C(session);
    const names = interp.options.map((v) => optionLabel(question, v));
    const reason = interp.reason ? `Just to check: ${interp.reason}.` : "Just to check.";
    const w = whoFor(session);
    session.state.pending = keepPending && keepPending.type === "reask_for_correction"
      ? { ...keepPending, clarifyOptions: interp.options, year: interp.year || null, company: interp.company || null }
      : { type: "clarify", questionId: question.id, options: interp.options, year: interp.year || null, company: interp.company || null };
    const qp = questionPayload(question, w);
    // Eye exam dates are worked out from today's date; only an answer right
    // on the one-year line gets this plain either-or.
    const yearLine = question.id === "eye_exam_recency" && interp.options.includes("within_year") && interp.options.includes("more_than_year") ? "Was that in the last 12 months, or longer ago?" : null;
    if (interp.planName) {
      const line = sayFor(question.plan_names_voice || PLAN_KIND_ASK, w);
      return reply(session, [interp.company ? line.replace(/^Thanks\./, `Okay, ${interp.company}.`) : line], { expect: "answer", question: { ...qp, options: qp.options.filter((o) => interp.options.includes(o.value) || o.value === "not_sure") } });
    }
    if (interp.legal) {
      return reply(session, ["Okay. Is it about a military discharge, a disability service or accommodation that was turned down, or something else?"], { expect: "answer", question: qp });
    }
    return reply(session, [reason, yearLine || `Which is closer: ${joinList(names, "or")}?`], {
      expect: "answer",
      question: { ...qp, options: qp.options.filter((o) => interp.options.includes(o.value)).concat(qp.options.filter((o) => ["not_sure", "never_or_unknown"].includes(o.value) && !interp.options.includes(o.value))) },
    });
  }

  function handleIntake(session, text, input) {
    const corpus = C(session);
    const st = session.state;
    // Section offer ("go through them, or skip them?")
    if (st.pending && st.pending.type === "block_offer") {
      const n = normalize(text);
      const blockId = st.pending.blockId;
      st.pending = null;
      if (detectGlobal(text).skipSection || detectGlobal(text).skip || / skip /.test(n) || yesNo(text) === "no") {
        bumpRevision(session);
        st.skippedBlocks.push(blockId);
        session.work.answerEvent(null, "section_skipped:" + blockId, null, "skipped", session.revision);
        return askNext(session, ["No problem, we'll skip those."]);
      }
      const nq = nextQuestion(session);
      st.currentQuestion = nq ? nq.id : null;
      // If they started answering straight away ("we're behind on rent"),
      // treat it as an answer — but a plain "yes, go ahead" only accepts the
      // section and must never be recorded as an answer.
      if (nq) {
        const w = whoFor(session);
        const interp = interpretAnswer(text, nq, { geography: corpus.geography });
        if (input && input.action === "answer_section") return reply(session, ["Okay. You can say skip on any of these.", askOpen(nq, w)], { expect: "answer", question: questionPayload(nq, w) });
        if (interp.kind === "answer" && yesNo(text) !== "yes") return handleAnswerText(session, text, input);
        return reply(session, ["Okay. You can say skip on any of these.", askOpen(nq, w)], { expect: "answer", question: questionPayload(nq, w) });
      }
      return askNext(session);
    }
    if (detectGlobal(text).skipSection) {
      const block = corpus.engine.blockOf(engineState(corpus, answersOf(session), st.skippedBlocks), st.currentQuestion);
      if (block && block.skippable_as_block) {
        bumpRevision(session);
        st.skippedBlocks.push(block.id);
        // Drop anything already answered in that section.
        for (const id of block.questions) if (answersOf(session).some((a) => a.questionId === id)) session.work.deleteAnswer(id);
        session.work.answerEvent(null, "section_skipped:" + block.id, null, "skipped", session.revision);
        return askNext(session, ["Okay, we'll skip the rest of those."]);
      }
      return reply(session, ["This section can't be skipped as a whole, but you can skip any single question by saying skip."], { expect: "answer", question: questionPayload(q(corpus, st.currentQuestion), whoFor(session)) });
    }
    return handleAnswerText(session, text, input);
  }

  function handleAnswerText(session, text, input) {
    const corpus = C(session);
    const st = session.state;
    const question = q(corpus, st.currentQuestion || (nextQuestion(session) || {}).id);
    if (!question) return startRecap(session);
    st.currentQuestion = question.id;
    const w = whoFor(session);
    const g = detectGlobal(text);
    const typed = isTyped(question);
    const shortReply = normalize(text).trim().split(" ").length <= 4;

    if (g.help && (!typed || shortReply)) {
      return reply(session, [question.help || "It helps me find the right services.", askOpen(question, w)], { expect: "answer", question: questionPayload(question, w) });
    }

    // A medium-confidence AI reading, waiting for a yes.
    if (st.pending && st.pending.type === "confirm_ai") {
      const p = st.pending;
      st.pending = null;
      if (p.questionId === question.id && !(input && input.choice)) {
        if (strictConfirm(text)) return acceptAnswer(session, question, { kind: "answer", value: p.value }, "intake (AI-understood, confirmed)");
        if (yesNo(text) === "no" && normalize(text).trim().split(" ").length <= 4) {
          return reply(session, ["Okay, let's try again.", askWithChoices(question, w, true)], { expect: "answer", question: questionPayload(question, w) });
        }
      }
      // Anything else is a new answer: read it as usual.
    }

    // A button press for a question that is no longer current is stale.
    if (input && input.choice) {
      if (input.choice.questionId !== question.id) {
        return reply(session, ["That answer was for an earlier question, so I didn't use it.", askOpen(question, w)], { expect: "answer", question: questionPayload(question, w) });
      }
      const vals = [].concat(input.choice.value);
      const valid = vals.every((v) => (question.options || []).some((o) => o.value === v) || (question.type === "consent" && v === "no"));
      if (!valid) return reply(session, ["That isn't one of the choices for this question.", askOpen(question, w)], { expect: "answer", question: questionPayload(question, w) });
      return acceptAnswer(session, question, choiceInterp(question, input.choice.value));
    }

    // Correction of an EARLIER answer while answering this one ("actually I live in Gaston").
    if (!typed && looksLikeCorrection(text)) {
      const askable = answersOf(session).map((a) => a.questionId).filter((id) => id !== question.id);
      const target = findCorrectionTarget(text, corpus.assessment, askable, { geography: corpus.geography });
      const own = interpretAnswer(text, question, { geography: corpus.geography });
      if (target && !target.ambiguousTargets && target.interpretation.kind === "answer" && !(own.kind === "answer")) {
        const r = tryCorrection(session, text, { requireCue: false });
        if (r && r.applied) return askNext(session, [r.ack]);
        if (r) return r;
      }
    }

    const clarifying = st.pending && st.pending.type === "clarify" && st.pending.questionId === question.id ? st.pending : null;
    let interp = interpretAnswer(text, question, { geography: corpus.geography, aiEmail: turnAi.email, attempts: (st.unclearCount[question.id] || 0), clarify: clarifying });
    if (clarifying) interp = settlePlan(interp, clarifying.company);
    if (interp.kind === "invalid") {
      st.unclearCount[question.id] = (st.unclearCount[question.id] || 0) + 1;
      const tail = question.required === true ? "" : " You can also say skip.";
      return reply(session, [interp.reason + tail, askOpen(question, w)], { expect: "answer", question: questionPayload(question, w) });
    }
    if (question.required === true && ["skipped", "declined", "unknown"].includes(interp.kind)) {
      return reply(session, ["I need this one for the form. If you'd rather talk it through with someone, say talk to a person.", askOpen(question, w)], { expect: "answer", question: questionPayload(question, w) });
    }
    if (interp.kind === "answer" && READ_BACK.has(question.type)) return readBack(session, question, interp, {});
    // Within a clarification, restrict to the options we offered when possible.
    if (st.pending && st.pending.type === "clarify" && st.pending.questionId === question.id) {
      if (interp.kind === "ambiguous") {
        const narrowed = interp.options.filter((o) => st.pending.options.includes(o));
        if (narrowed.length === 1) interp = { kind: "answer", value: narrowed[0] };
      }
    }
    // The same "which is it?" twice gets the same answer twice ("it's been a
    // year"), so take the likelier side, say it back, and move on.
    if (clarifying) interp = settleRepeat(question, interp);
    const ai = turnAi.interp;
    if (interp.kind === "unclear" && ai && ai.questionId === question.id && ai.kind !== "unclear") {
      // Only the current question, and only what the rules couldn't read.
      if (ai.kind === "ambiguous") return clarify(session, question, { kind: "ambiguous", options: ai.options, reason: "I want to be sure I understood" });
      if (ai.confidence === "high") return acceptAnswer(session, question, { kind: ai.kind, value: ai.value }, "intake (AI-understood)");
      if (ai.confidence === "medium" && ai.kind === "answer") {
        st.pending = { type: "confirm_ai", questionId: question.id, value: ai.value };
        return reply(session, [`I think you mean "${optionLabel(question, ai.value)}". Is that right?`], { expect: "answer", question: questionPayload(question, w) });
      }
      // Low confidence: treat it as not understood (below).
    }
    switch (interp.kind) {
      case "answer":
      case "unknown":
      case "declined":
      case "skipped":
        return acceptAnswer(session, question, interp);
      case "ambiguous":
        return clarify(session, question, interp);
      default: {
        // Not an answer to this question, but maybe a clear answer to a later
        // one ("she has an eye doctor"). Note it as proposed and re-ask.
        const extra = noteOtherAnswers(session, text, question.id);
        if (extra.length) {
          return reply(session, [`Thanks — I've noted that ${joinList(extra)}.`, askOpen(question, w)], { expect: "answer", question: questionPayload(question, w) });
        }
        st.unclearCount[question.id] = (st.unclearCount[question.id] || 0) + 1;
        // Kept so staff can see which wordings weren't understood.
        session.work.answerEvent(question.id, "unclear", String(text || "").slice(0, 200), "unclear", session.revision);
        // Don't ask the same thing for ever: after three misses on a question
        // that isn't required, mark it "not sure" and move on. It is still in
        // the summary, where it can be changed.
        if (st.unclearCount[question.id] >= GIVE_UP_AFTER && question.required !== true) {
          const notSure = (question.options || []).find((o) => ["not_sure", "never_or_unknown"].includes(o.value));
          return acceptAnswer(session, question, { kind: "unknown", value: notSure ? notSure.value : null }, "intake (not understood, moved on)", [], ["I'm still not sure I understood that one, so I'll mark it as not sure for now. You can change it at the end."]);
        }
        if (clarifying) st.pending = { ...clarifying, listed: true }; // the full numbered list is read out now
        const tail = st.unclearCount[question.id] >= 2 ? " You can also say skip, or that you're not sure." : "";
        return reply(session, ["Sorry, I didn't quite catch that.", askWithChoices(question, w, true) + tail], { expect: "answer", question: questionPayload(question, w) });
      }
    }
  }

  function noteOtherAnswers(session, text, currentId) {
    const corpus = C(session);
    if (isForm(session)) return [];
    const already = new Set(answersOf(session).map((a) => a.questionId));
    const noted = [];
    for (const f of extractMany(text, corpus.assessment, { geography: corpus.geography })) {
      if (f.questionId === currentId || already.has(f.questionId)) continue;
      const est = engineState(corpus, answersOf(session), session.state.skippedBlocks);
      if (!corpus.engine.shouldAsk(est, q(corpus, f.questionId))) continue;
      setAnswer(session, f.questionId, "answer", f.value, "volunteered", f.detail || null);
      const a = answersOf(session).find((x) => x.questionId === f.questionId);
      if (a) noted.push(lineFor(session, a));
    }
    return noted;
  }

  function acceptAnswer(session, question, interp, source = "intake", alsoNoted = [], lead = []) {
    const corpus = C(session);
    const st = session.state;
    st.pending = null;
    setAnswer(session, question.id, interp.kind, interp.value ?? null, source, interp.detail || null);
    // The same words may already answer this question's own follow-up ("an
    // iPhone" answers both "which devices?" and "which kinds?"), so don't ask
    // it. The same goes for a follow-up next to it: "an iPhone and a Dell".
    if (interp.kind === "answer" && turnText && !isForm(session)) {
      const followUps = new Set((corpus.assessment.questions || []).filter((x) => x.id !== question.id && x.ask_if && x.ask_if.q && (x.ask_if.q === question.id || (question.ask_if && x.ask_if.q === question.ask_if.q))).map((x) => x.id));
      if (followUps.size) {
        const already = new Set(answersOf(session).map((a) => a.questionId));
        for (const f of extractMany(turnText, corpus.assessment, { geography: corpus.geography })) {
          if (!followUps.has(f.questionId) || already.has(f.questionId)) continue;
          const est = engineState(corpus, answersOf(session), st.skippedBlocks);
          if (corpus.engine.shouldAsk(est, q(corpus, f.questionId))) setAnswer(session, f.questionId, "answer", f.value, "volunteered", f.detail || null);
        }
      }
    }
    let text = ack(question, interp.kind, interp.value, interp.detail || null, whoFor(session), st.ackN++);
    if (question.id === "insurance" && interp.kind === "unknown" && interp.detail) text = `Okay, I've put down ${interp.detail}. We can leave the type of plan as not sure.`;
    // An AI reading is always said back by name, so a wrong one is heard and can be fixed.
    if (source === "intake (AI-understood)" && interp.kind === "answer") text = `Okay, I've noted "${optionLabel(question, interp.value)}".`;
    if (alsoNoted.length) text += ` I've also noted that ${joinList(alsoNoted)}.`;
    return askNext(session, lead.length ? lead : [text]);
  }

  // A button press for a question: consent's "No" isn't a listed option.
  function choiceInterp(question, value) {
    const vals = [].concat(value);
    if (question.type === "consent") return { kind: "answer", value: vals[0] === "yes" ? "yes" : "no", detail: vals[0] === "yes" ? "Yes" : "No" };
    const v = question.type === "multi" ? vals : vals[0];
    const kind = ["not_sure", "never_or_unknown"].includes(vals[0]) && vals.length === 1 ? "unknown" : "answer";
    return { kind, value: v };
  }

  // Email addresses and phone numbers are read back before they're saved.
  function readBack(session, question, interp, { correction = false, resumePhase = null }) {
    const st = session.state;
    const spoken = question.type === "phone" ? spellPhone(interp.value) : spellEmail(interp.value);
    st.pending = { type: "confirm_typed", questionId: question.id, value: interp.value, correction, resumePhase };
    return reply(session, [`I have ${interp.value}.`, "Is that right?"], { expect: "yes_no", speech: `I have ${spoken}. Is that right?` });
  }

  function handleConfirmTyped(session, text, input) {
    const corpus = C(session);
    const st = session.state;
    const p = st.pending;
    const question = q(corpus, p.questionId);
    const w = whoFor(session);
    const again = text ? interpretTyped(text, question, { aiEmail: turnAi.email }) : { kind: "none" };
    if (again.kind === "answer" && again.value !== p.value) return readBack(session, question, again, p);
    const yes = input.action === "confirm_typed" || strictConfirm(text) || (again.kind === "answer" && again.value === p.value);
    if (yes) {
      st.pending = null;
      if (p.correction) {
        setAnswer(session, question.id, "answer", p.value, "correction", p.value);
        session.work.answerEvent(question.id, "corrected", p.value, "answer", session.revision);
        const ackText = `Okay, I've changed that to ${p.value}.`;
        if (p.resumePhase === "intake") return askNext(session, [ackText]);
        return afterCorrection(session, ackText);
      }
      return acceptAnswer(session, question, { kind: "answer", value: p.value, detail: p.value });
    }
    if (yesNo(text) === "no") {
      st.pending = p.correction ? { type: "reask_for_correction", questionId: question.id, resumePhase: p.resumePhase } : null;
      return reply(session, ["Okay, let's try that again.", askOpen(question, w)], { expect: "answer", question: questionPayload(question, w) });
    }
    return reply(session, [`Is ${p.value} exactly right? Say yes, or tell me the right one.`], { expect: "yes_no" });
  }

  function handleRecap(session, text, input) {
    const corpus = C(session);
    const st = session.state;
    if (!isForm(session) && detectGlobal(text).email) return beginEmail(session);
    // A reply that talks about one of the answers ("I do have an eye doctor")
    // is a correction even if it contains a yes-word. Never treat it as "yes".
    const namesAnswer = mentionedTopics(text, answersOf(session).map((a) => a.questionId), corpus.assessment).length > 0;
    if (strictConfirm(text) && !namesAnswer) {
      // We just asked "what should I change?", so a bare yes doesn't answer
      // that. Read the summary back and ask again rather than confirming.
      if (st.recapAwaitingChange) return startRecap(session, ["Thanks."]);
      // A typed/spoken yes must be for the summary currently on screen.
      const offered = input.revision === undefined || input.revision === null ? session.revision : Number(input.revision);
      if (offered !== session.revision || st.recapRevision !== session.revision) {
        session.work.audit("system", "stale_confirmation_rejected", { offered, current: session.revision });
        return startRecap(session, ["Something changed since that summary, so I need you to check it again."]);
      }
      return confirmRecap(session);
    }
    const corr = tryCorrection(session, withoutLeadingNo(text), { requireCue: false, noteSame: true });
    if (corr && corr.applied) return afterCorrection(session, corr.ack);
    if (corr && corr.unchanged) {
      st.recapAwaitingChange = false;
      return reply(session, [`I already have that ${corr.line}.`, "Is the rest right? Say yes, or tell me what to change."], { expect: "confirm_recap", recap: recapPayload(session) });
    }
    if (corr) return corr;
    const yn = yesNo(text);
    // Already asked "what should I change?" and still can't tell: read the
    // answers out by number, so one number or name picks the one to fix.
    if (st.recapAwaitingChange) {
      st.recapAwaitingChange = false;
      st.pending = { type: "go_back", resumePhase: "recap" };
      return reply(session, ["Let's find it together.", `Here's what I have. ${stepsSpeech(stepsOf(session))}`, "Which one should I change? Say its number or its name, or say carry on if it's all right."], { expect: "go_back", steps: stepsOf(session) });
    }
    if (yn === "no" || yn === "mixed") {
      st.recapAwaitingChange = true;
      return reply(session, ["No problem. What should I change? Just say it the way it should be, like \"I live in Gaston\" or \"I'm 76\". Or name the part that's wrong, like insurance."], { expect: "free", recap: recapPayload(session) });
    }
    if (isForm(session)) return reply(session, ["I just need a clear yes before I send this. Does the summary sound right? Say yes, or use the Change buttons to fix anything."], { expect: "confirm_recap", recap: recapPayload(session) });
    return reply(session, ["I just need a clear yes before I suggest anything. Does the summary sound right? Say yes, or tell me what to change."], { expect: "confirm_recap", recap: recapPayload(session) });
  }

  function currentResults(session) {
    const rec = session.work.currentRecommendation();
    return rec && rec.revision === session.revision ? { ...rec.result, recommendationId: rec.id } : null;
  }

  function handleResults(session, text) {
    const st = session.state;
    const g = detectGlobal(text);
    const results = currentResults(session);
    if (looksLikeCorrection(text)) {
      const corr = tryCorrection(session, text, { requireCue: false });
      if (corr && corr.applied) return afterCorrection(session, corr.ack);
      if (corr) return corr;
    }
    if (!results) return startRecap(session, ["Your answers changed, so I need to check them with you again."]);
    if (g.email) return beginEmail(session);
    const stop = outreach.stopRequest(session, text);
    if (stop) return stop;
    if (g.noEmail && st.wrapStep !== "outreach") {
      return reply(session, ["That's fine — you don't need email. Everything is on the screen.", nextAfterEmail(session)], { expect: "results" });
    }
    // "Tell me about number 2" / by name
    const n = normalize(text);
    const num = (n.match(/ (?:number|option|suggestion) (\d+|one|two|three|four|five|six|seven|eight|nine|ten) /) || [])[1];
    const words = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    let pick = num ? (/\d/.test(num) ? Number(num) : words[num]) : null;
    if (!pick) {
      const idx = results.matches.findIndex((m) => n.includes(normalize(m.name).trim()) || (m.aliases || []).some((a) => a.length > 4 && n.includes(normalize(a).trim())));
      if (idx !== -1) pick = idx + 1;
    }
    if (pick && results.matches[pick - 1]) {
      const m = results.matches[pick - 1];
      const step = m.firstStep ? `To get started: ${m.firstStep}.` : "";
      // Say one number to call, never a fax; the rest are on the screen.
      const phones = String(m.contacts.general_phone || "").split(";").map((x) => x.trim()).filter((x) => x && !/\bfax\b/i.test(x));
      const contact = phones.length ? `Their phone number is ${phones[0]}.${phones.length > 1 ? " Their other numbers are on the screen." : ""}` : m.contacts.website ? "Their website link is on the screen." : "";
      const cost = m.cost ? `Cost: ${m.cost.replace(/[.\s]+$/, "")}.` : "";
      return reply(session, [`Number ${pick} is ${m.name}. ${m.oneLine}`, m.reasons[0] ? m.reasons[0] : "", step, contact, cost, m.uncertainty.length ? m.uncertainty[0] : "", wrapQuestion(session)], { expect: "results", focusResult: m.id });
    }
    const yn = yesNo(text);
    const done = /that's all|that is all|i'm done|im done|all done|nothing else|i'm good|im good|that's it|no thanks|no thank you|we're done|finished/.test(n);
    // "Yes, I live in Gaston" while the email question is open: that changes an
    // answer, so the old suggestions must not carry on as if nothing happened.
    if (yn !== "no" && !done && !strictConfirm(text)) {
      const corr = tryCorrection(session, text, { requireCue: false });
      if (corr && corr.applied) return afterCorrection(session, corr.ack);
      if (corr) return corr;
    }
    switch (st.wrapStep) {
      case "email":
        if (yn === "yes") return beginEmail(session);
        if (yn === "no" || done) return reply(session, ["No problem — everything stays on the screen.", nextAfterEmail(session)], { expect: "results" });
        break;
      case "outreach":
        if (yn === "yes") return outreach.begin(session, turnOutreach);
        if (yn === "no" || done) { st.wrapStep = "staff"; st.outreach = { done: true, revision: session.revision, sent: (st.outreach && st.outreach.sent) || [] }; return reply(session, ["Okay.", staffQuestion(session)], { expect: "results" }); }
        break;
      case "staff":
        if (yn === "yes") return beginStaff(session);
        if (yn === "no" || done) { st.wrapStep = "anything"; return reply(session, ["Okay.", anythingElse()], { expect: "results" }); }
        break;
      case "anything":
        if (yn === "no" || done) return closeOrOffer(session);
        if (yn === "yes") { st.wrapStep = "open"; return reply(session, ["Sure — what else can I help with? You can ask about any of the suggestions, or change one of your answers."], { expect: "results" }); }
        break;
      case "other":
        if (yn === "yes") return closeSession(session, [], { next: st.offerOther });
        if (yn === "no" || done) return closeSession(session);
        break;
      default:
        if (done || yn === "no") return closeOrOffer(session);
    }
    return reply(session, ["Sorry, I didn't quite catch that.", wrapQuestion(session)], { expect: st.wrapStep === "other" ? "yes_no" : "results" });
  }

  // ---------------------------------------------------------------- email
  // Real email for everyone (V360_EMAIL_MODE=live) drops the "demo" warnings.
  function liveEmail() {
    return !!(ctx.actions && ctx.actions.emailMode && ctx.actions.emailMode() === "live");
  }

  function beginEmail(session) {
    const results = currentResults(session);
    if (!results) {
      if (session.state.phase === "recap") return reply(session, ["I can email the plan once you've confirmed the summary and seen the suggestions."], { expect: "confirm_recap", recap: recapPayload(session) });
      return reply(session, ["I can email the plan once we've finished the questions and you've confirmed the summary."], { expect: "same" });
    }
    session.state.phase = "email_address";
    session.state.email = { step: "address" };
    return reply(session, [`Sure. What's your email address? Please spell it out one letter at a time, like "s a m at g m a i l dot com." You can also type it in the box below.${liveEmail() ? "" : " Since this is a demo, please use a test address."}`], { expect: "email" });
  }

  function leaveEmail(session, lead) {
    const st = session.state;
    st.phase = "results"; st.email = null;
    return reply(session, [...lead, nextAfterEmail(session)], { expect: "results" });
  }

  function handleEmail(session, text) {
    const corpus = C(session);
    const st = session.state;
    const results = currentResults(session);
    if (!results) return startRecap(session, ["Your answers changed, so the plan needs re-checking first."]);
    const yn = yesNo(text);
    if (normalize(text).includes(" cancel ") || detectGlobal(text).noEmail) return leaveEmail(session, ["Okay, I won't send anything."]);
    if (st.phase === "email_address") {
      const addr = turnAi.email || parseEmail(text);
      if (!addr) {
        if (yn === "no") return leaveEmail(session, ["Okay, no email."]);
        return reply(session, ["Sorry, I didn't catch the email address. Could you spell it out slowly, one letter at a time, like \"s a m at g m a i l dot com\"? Or type it in the box below."], { expect: "email" });
      }
      st.email = { step: "confirm_address", address: addr };
      st.phase = "email_confirm_address";
      return reply(session, [`I have ${addr}.`, `That's ${spellEmail(addr)}. Is that right?`], { expect: "yes_no", speech: `I have ${spellEmail(addr)}. Is that right?` });
    }
    if (st.phase === "email_confirm_address") {
      const newAddr = turnAi.email || parseEmail(text);
      if (newAddr && newAddr !== st.email.address) {
        st.email.address = newAddr;
        return reply(session, [`Okay, ${newAddr}. That's ${spellEmail(newAddr)}. Is that right?`], { expect: "yes_no", speech: `Okay. ${spellEmail(newAddr)}. Is that right?` });
      }
      if (yn === "no") { st.phase = "email_address"; st.email = { step: "address" }; return reply(session, ["Okay, let's try again. Please spell the email address one letter at a time. Typing it in the box below works too."], { expect: "email" }); }
      // Only a clear yes: "yes but it's dot org" or "yes, wait" is not.
      if (!strictConfirm(text)) return reply(session, [`Is ${st.email.address} exactly right? Say yes, or tell me the correct address.`], { expect: "yes_no" });
      const allowed = ctx.actions.recipientAllowed(st.email.address);
      if (!allowed.ok) return leaveEmail(session, [allowed.reason, "Everything is still on the screen."]);
      // The look is fixed at consent, so changing the screen afterwards
      // doesn't alter what was agreed.
      st.email.display = st.display || null;
      const plan = buildPlan(corpus, results, { name: st.names.caller, display: st.email.display, live: liveEmail() });
      st.email.payloadHash = plan.hash;
      st.email.matchCount = results.matches.length;
      st.email.step = "consent";
      st.email.consentRevision = session.revision;
      st.phase = "email_consent";
      const look = st.email.display ? ` It'll use the same text size and colors you picked on screen (${emailStyle(st.email.display).describe}).` : "";
      const consent = `Here's exactly what I'll do: send one email to ${st.email.address} with your ${results.matches.length} suggested services, best match first. For each one: how well it matches, their phone, email and online form, and what to do first.${look} It won't include your answers about health, money or anything else personal. Shall I send it?`;
      return reply(session, [consent], { expect: "consent", consent: { recipient: st.email.address, matchCount: results.matches.length, payloadHash: plan.hash, revision: session.revision, look: st.email.display ? emailStyle(st.email.display).describe : null } });
    }
    if (st.phase === "email_consent") {
      if (st.email.consentInterrupted) {
        st.email.consentInterrupted = false;
        const consent = `Before I send anything, let me finish that question, since it was cut off. I'll send one email to ${st.email.address} with ${st.email.matchCount} suggested services and their contact details, and nothing personal about you. Shall I send it?`;
        return reply(session, [consent], { expect: "consent", consent: { recipient: st.email.address, matchCount: st.email.matchCount, payloadHash: st.email.payloadHash, revision: session.revision } });
      }
      // "Yes, send it to bob at example dot com": a different address must be
      // read back and confirmed before anything is sent.
      const otherAddr = parseEmail(text);
      if (otherAddr && otherAddr !== st.email.address) {
        st.email = { step: "confirm_address", address: otherAddr };
        st.phase = "email_confirm_address";
        return reply(session, [`Okay, ${otherAddr} instead. That's ${spellEmail(otherAddr)}. Is that right?`], { expect: "yes_no", speech: `Okay. ${spellEmail(otherAddr)}. Is that right?` });
      }
      if (!strictConfirm(text)) {
        if (yn === "no") return leaveEmail(session, ["Okay, I won't send it."]);
        return reply(session, ["I just need a clear yes to send it. Shall I send the email?"], { expect: "consent" });
      }
      if (st.email.consentRevision !== session.revision) return leaveEmail(session, ["Your answers changed after I asked, so I haven't sent anything."]);
      const plan = buildPlan(corpus, results, { name: st.names.caller, display: st.email.display || null, live: liveEmail() });
      if (plan.hash !== st.email.payloadHash) return leaveEmail(session, ["The plan changed after I asked, so I haven't sent anything."]);
      const res = session.work.enqueueEmail(session, { recipient: st.email.address, plan, recommendationId: results.recommendationId, method: "explicit_yes" });
      const addr = st.email.address;
      st.phase = "results";
      st.email = { step: "queued", address: addr, actionId: res.action.id };
      const mockNote = ctx.actions.transportName() === "outbox" ? " Since this demo isn't connected to a real email service yet, it'll go to a test outbox rather than your inbox." : "";
      return reply(session, [res.duplicate ? "That email was already queued, so I haven't sent a second copy." : `Done — I'm sending your plan to ${addr}.${mockNote}`, nextAfterEmail(session)], { expect: "results", actionId: res.action.id });
    }
    return reply(session, ["Let's carry on."], { expect: "results" });
  }

  // ---------------------------------------------------------------- staff
  function beginStaff(session) {
    const st = session.state;
    st.staff = { resumePhase: ["results", "recap", "intake", "opening"].includes(st.phase) ? st.phase : "results" };
    st.phase = "staff_contact";
    const known = st.email && st.email.address;
    const lead = `Okay. Someone from Lions Services can follow up and help with next steps. They'll see your answers${isForm(session) ? "" : " and suggestions"}, so you won't have to start over.`;
    const askHow = known
      ? `Should they email you at ${known}, or would you rather they call? If calling, what's the best number?`
      : "What's the best phone number or email for them to reach you? Or say no contact if you'd just like them to see your notes.";
    return reply(session, [lead, askHow, ...(liveEmail() ? [] : ["Since this is a demo, please use made-up details."])], { expect: "contact" });
  }

  function handleStaff(session, text) {
    const st = session.state;
    const n = normalize(text);
    const g = detectGlobal(text);
    if (st.phase === "staff_contact") {
      const known = st.email && st.email.address;
      const email = turnAi.email || parseEmail(text);
      // Speech recognition may write a number as digits or as words, and a
      // pause can split it over two replies: join a part to the part before.
      const heard = email ? "" : spokenDigits(text);
      const before = st.staff.partialPhone || "";
      const phone = email ? null : parsePhone(text) || (before && heard ? parsePhone(before + heard) : null);
      let contact = null;
      if (email) contact = { method: "email", value: email };
      else if (phone) contact = { method: "phone", value: phone };
      else if (heard.length >= 3) {
        const joined = before + heard;
        st.staff.partialPhone = joined.length < 10 ? joined : null;
        return reply(session, [joined.length < 10 ? `I have ${joined.split("").join(" ")} so far. What's the rest of the number?` : "I heard more than ten digits. Could you say the whole number again, with the area code?"], { expect: "contact" });
      }
      else if (known && (/ email /.test(n) || yesNo(text) === "yes")) contact = { method: "email", value: known };
      else if (/ (call|phone|ring) /.test(n)) return reply(session, ["Sure — what's the best number to call?"], { expect: "contact" });
      else if (/no contact|don't contact|do not contact|just a note|no thanks|^ no $/.test(n) || yesNo(text) === "no" || g.declined) contact = { method: "none" };
      if (!contact) return reply(session, ["Sorry, I didn't get that. What's the best phone number or email? Or say no contact."], { expect: "contact" });
      st.staff.contact = contact;
      st.staff.partialPhone = null;
      st.phase = "staff_confirm";
      const what = contact.method === "none"
        ? "pass your notes to the Lions Services team without any contact details"
        : `ask Lions Services to ${contact.method === "phone" ? "call you at " + spellPhone(contact.value) : "email you at " + spellEmail(contact.value)}`;
      return reply(session, [`So I'll ${what}. Is that right?`], { expect: "yes_no" });
    }
    if (st.phase === "staff_confirm") {
      const yn = yesNo(text);
      // "No, it's 704..." gives the right number (or address) straight away.
      const fixed = turnAi.email || parseEmail(text) || parsePhone(text);
      if (fixed && fixed !== st.staff.contact.value) { st.phase = "staff_contact"; return handleStaff(session, text); }
      if (yn === "no") { st.phase = "staff_contact"; return reply(session, ["Okay. What's the best phone number or email? Or say no contact."], { expect: "contact" }); }
      if (yn !== "yes") return reply(session, ["Just say yes or no."], { expect: "yes_no" });
      const c = st.staff.contact;
      const people = { callerName: st.names.caller || null, subjectName: st.names.subject || null };
      session.work.createStaffReview("Requested by the person during the conversation", c.method === "none" ? people : { ...c, ...people }, c.method !== "none");
      session.work.audit("caller", "staff_review_requested", { contactMethod: c.method });
      const resume = st.staff.resumePhase;
      st.staff = { requested: true };
      st.phase = resume;
      const doneText = [`Done — I've passed your answers${isForm(session) ? "" : " and suggestions"} to the Lions Services team.`, c.method === "none" ? "" : liveEmail() && ctx.actions.staffAlerts() ? "Someone from Lions Services will get in touch with you." : "Since this is a demo, nobody will actually contact you."];
      if (resume === "results") { st.wrapStep = "anything"; return reply(session, [...doneText, anythingElse()], { expect: "results" }); }
      return resumeAfterAside(session, doneText);
    }
    return resumeAfterAside(session, []);
  }

  // Browser event: assistant speech was interrupted before it finished.
  function speechInterrupted(session, turnId) {
    const st = session.state;
    session.work.audit("caller", "speech_interrupted", { turnId });
    // An authorisation question that wasn't fully heard can't be answered yes.
    if (st.phase === "email_consent" && st.lastAssistant && st.lastAssistant.turnId === turnId) {
      st.email.consentInterrupted = true;
      return true;
    }
    return outreach.interrupted(session, turnId);
  }

  function greeting(session) {
    if (isForm(session)) {
      const f = F(session);
      session.state.phase = "intake";
      return askNext(session, [`Hi there! I'm the Vision 360 assistant from Lions Services. I'm an automated helper, and I'll help you fill in the ${f.title}.`, f.flow.intro || "", liveEmail() ? "Lions Services staff will see your answers. You can say skip for any question that isn't required." : "This is a demo, so please use made-up details. You can say skip for any question that isn't required."]);
    }
    session.state.phase = "name";
    return reply(session, greetingText(liveEmail()), { expect: "name" });
  }

  // What the optional AI helper may be asked about right now.
  function aiContext(session) {
    const corpus = C(session);
    const st = session.state;
    const answered = new Set(answersOf(session).map((a) => a.questionId));
    const eng = engineState(corpus, answersOf(session), st.skippedBlocks);
    const open = corpus.assessment.questions.filter((x) => !answered.has(x.id) && corpus.engine.shouldAsk(eng, x));
    return {
      phase: st.phase,
      pending: st.pending ? st.pending.type : null,
      pendingType: st.pending && st.pending.questionId ? ((q(corpus, st.pending.questionId) || {}).type || null) : null,
      currentQuestion: st.phase === "intake" && st.currentQuestion ? q(corpus, st.currentQuestion) : null,
      openQuestions: open,
    };
  }

  return { handle, greeting, snapshot, speechInterrupted, answersOf, recapPayload, aiContext };
}

export function hashPayload(s) {
  return createHash("sha256").update(s).digest("hex");
}

function publicAction(a) {
  return { id: a.id, type: a.type, status: a.status, attempts: a.attempts, provider: a.provider, error: a.error ? String(a.error).slice(0, 200) : null, updatedAt: a.updated_at };
}
