// Grounded results: every name, reason, contact, cost and step below is copied
// from a directory record or from the assessment's own "because" text. The
// existing engine (site/quiz-engine.js) does the ranking AND decides how many
// of the top-ranked records to show (its "conversation" policy: strong matches
// only, so weak ones are not padded in). Nothing here re-weights or filters.
import { canonicalUrl } from "./corpus.mjs";
import { aboutPerson, joinList } from "./phrasing.mjs";

const NOT_PUBLISHED = /not published|verification call required|unknown/i;

function shortText(s, n = 220) {
  s = String(s || "").trim();
  return s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…" : s;
}

function publicContacts(org) {
  const c = org.contacts || {};
  return {
    website: c.website || null,
    general_phone: c.general_phone || null,
    general_email: c.general_email || null,
    address: c.address || null,
    intake_form_url: c.intake_form_url || null,
    named_staff: (c.named_staff || []).filter((s) => s.public_safe === true).map((s) => ({ name: s.name, title: s.title, email: s.email || null, phone: s.phone || null })),
  };
}

// The first step to show: a step that only asks something the person has
// already answered (its skip_when matches the answer) is passed over, so a
// card never says "Ask first whether the person served" after they said no.
function firstStepFor(steps, answers) {
  const has = (w) => (answers || []).some((a) => a.questionId === w.question && a.kind === "answer" && [].concat(a.value).includes(w.value));
  const step = steps.find((s) => !(s.skipWhen && has(s.skipWhen)));
  return step ? step.action : null;
}

export function recordView(corpus, org, answers = []) {
  const steps = (org.access_path || []).slice().sort((a, b) => a.order - b.order).map((s) => ({
    order: s.order,
    actor: s.actor,
    action: s.action,
    detail: s.detail,
    duration: s.duration,
    blocking: !!s.blocking,
    requires: s.requires || [],
    skipWhen: s.skip_when || null,
    branches: (s.branches || []).map((b) => ({
      condition: b.condition,
      note: b.note,
      goto: b.goto_org_id && corpus.byId.get(b.goto_org_id) ? { id: b.goto_org_id, name: corpus.byId.get(b.goto_org_id).name, url: canonicalUrl(b.goto_org_id) } : null,
    })),
  }));
  const uncertainty = [];
  if (org.needs_research) uncertainty.push("Some details in this listing still need to be verified with the organization.");
  if (NOT_PUBLISHED.test(org.cost || "")) uncertainty.push("Cost isn't published — ask when you contact them.");
  if (NOT_PUBLISHED.test(org.typical_wait || "")) uncertainty.push("Waiting time isn't published.");
  return {
    id: org.id,
    name: org.name,
    aliases: org.also_known_as || [],
    parent: org.parent_org_id && corpus.byId.get(org.parent_org_id) ? { id: org.parent_org_id, name: corpus.byId.get(org.parent_org_id).name } : null,
    oneLine: org.one_line,
    services: (org.services || []).map((s) => ({ label: s.label, plain: s.plain_language })),
    whoQualifies: org.who_qualifies || [],
    documentation: org.documentation_required || [],
    cost: org.cost || null,
    typicalWait: org.typical_wait || null,
    thirdPartyReferral: org.accepts_third_party_referral || null,
    serviceArea: org.service_area ? { counties: org.service_area.counties || [], note: org.service_area.note || null, tier: corpus.geoRank.tier(org) } : null,
    accessPath: steps,
    firstStep: firstStepFor(steps, answers),
    contacts: publicContacts(org),
    lastVerified: org.last_verified || null,
    confidence: org.confidence || null,
    needsResearch: !!org.needs_research,
    openQuestionCount: (org.open_questions || []).length,
    uncertainty,
    url: canonicalUrl(org.id),
  };
}

// w (phrasing.who): who the reasons are about, so "the person" becomes "you"
// or their name. Left out, the workflow's own wording is kept.
export function buildResults(corpus, engineState, answers, w = null) {
  const say = (t) => aboutPerson(t, w);
  const E = corpus.engine;
  const ranked = E.score(engineState, corpus.organizations, corpus.geoRank);
  const { top: chosen, floor } = E.selectResults(ranked, "conversation", corpus.assessment.settings);

  const topPoints = chosen[0] ? chosen[0].points : 0;
  const matches = chosen.map((r, i) => {
    const view = recordView(corpus, r.org, answers);
    const seen = new Set();
    const reasons = r.reasons.filter((x) => x.weight > 0).sort((a, b) => b.weight - a.weight).filter((x) => !seen.has(x.text) && seen.add(x.text)).map((x) => say(x.text))
      // "You said getting around safely matters." adds nothing next to the same
      // sentence followed by more detail.
      .filter((t, i, all) => !all.some((o, j) => j !== i && o.length > t.length && o.startsWith(t)));
    const cautions = r.reasons.filter((x) => x.weight < 0).map((x) => say(x.text));
    return { rank: i + 1, points: r.points, strength: E.matchStrength(r.points, topPoints, i + 1), reasons, cautions, ...view };
  });

  const handoffs = E.handoffs(engineState).map((h) => ({
    id: h.id,
    headline: h.headline,
    body: h.body,
    missingRecordNote: h.missing_record_note || null,
    referTo: (h.refer_to || []).filter((id) => corpus.byId.has(id)).map((id) => recordView(corpus, corpus.byId.get(id), answers)),
  }));

  // Built-in settings guides for the phones and computers the person uses
  // (option.settings_guide in the workflow data, from the makers' own sites).
  const settingsGuides = [];
  for (const a of answers) {
    if (a.kind !== "answer") continue;
    const q = (corpus.assessment.questions || []).find((x) => x.id === a.questionId);
    for (const v of [].concat(a.value)) {
      const o = q && (q.options || []).find((x) => x.value === v);
      if (o && o.settings_guide && o.settings_guide.url && !settingsGuides.some((g) => g.url === o.settings_guide.url)) {
        settingsGuides.push({ device: o.label_voice || o.label_screen, title: o.settings_guide.title, url: o.settings_guide.url });
      }
    }
  }

  const unresolved = answers.filter((a) => a.kind !== "answer").map((a) => ({ questionId: a.questionId, kind: a.kind }));

  return {
    generatedAt: new Date().toISOString(),
    totalRanked: ranked.length,
    shownBecause: `Showing the ${matches.length} ${matches.length === 1 ? "service that fits" : "services that fit"} best. Every other service is still in the full directory.`,
    matches,
    handoffs,
    settingsGuides,
    unresolved,
    directoryUrl: "https://vision360.agenticarc.ai/directory/",
  };
}

// What the assistant says aloud: every suggestion, best match first, each
// with its name and the main reason it fits. Details stay on the screen.
export function resultsSpeech(results, opts = {}) {
  const m = results.matches;
  const parts = [opts.name ? `Thanks, ${opts.name}.` : "Thanks for confirming."];
  if (!m.length) {
    parts.push("I couldn't find a strong match in the directory for those answers, and I don't want to guess. A staff member at Lions Services can help with that.");
  } else if (m.length === 1) {
    parts.push(`Based on what you've told me, the best place to start is ${m[0].name}. ${m[0].reasons[0] || m[0].oneLine}`);
  } else {
    parts.push(`Based on what you've told me, I have ${m.length} suggestions. Here they are, best match first.`);
    m.forEach((x, i) => parts.push(`Number ${i + 1}: ${x.name}. ${x.reasons[0] || x.oneLine}`));
    parts.push(`They're all on the screen too, with how to get started and how to reach them. You can ask me about any of them, like "tell me about number ${Math.min(2, m.length)}."`);
  }
  const guides = results.settingsGuides || [];
  if (guides.length) parts.push(`I've also added the maker's guide to the vision settings on ${joinList(guides.map((g) => g.device))}, so you can make the screen easier to see or have it read aloud.`);
  if (results.handoffs.length) parts.push("You also mentioned something this directory doesn't cover, so I've added where to turn for that and flagged it for the staff.");
  if (results.unresolved.length) parts.push("A few answers weren't certain, so some suggestions might change once those are clearer.");
  parts.push(opts.closing || "Would you like me to email you this plan?");
  const text = parts.join(" ");
  return { text, speech: text };
}
