// Staff follow-ups: what each staff_reviews row is, and failed emails in
// plain words. Used by the admin "Call backs" page and the dashboard's
// "Needs you" list.
//
// A staff_reviews row is one of four kinds:
//   callback  a person asked Lions Services to contact them (and gave a way)
//   note      a person passed notes on but asked not to be contacted
//   email     an email failed or bounced; the Email log is where it's handled,
//             so it isn't counted a second time here
//   task      anything else the tool flagged for staff (an online form it
//             couldn't fill, a need the directory doesn't cover, and so on)

// removed: staff took it off the list (for example a test entry). The
// conversation is kept; only "Delete this person's data" erases it.
export const REVIEW_STATUSES = ["pending", "tried", "closed", "removed"];

export function reviewKind(r) {
  const reason = String((r && r.reason) || "");
  if (/^Requested/i.test(reason) || /^Form submitted/i.test(reason)) {
    return r.callback_ok && !/do not contact/i.test(reason) ? "callback" : "note";
  }
  if (/email|bounced|marked as spam/i.test(reason)) return "email";
  return "task";
}

// SQL condition for "a person asked to be contacted" (the dashboard number).
export const CALLBACK_SQL = "((reason LIKE 'Requested%' OR reason LIKE 'Form submitted%') AND callback_ok = 1 AND reason NOT LIKE '%do not contact%' AND COALESCE(status, '') <> 'removed')";

// What went wrong with an email, in words staff can act on. The raw message
// from the email service stays available beside it.
export function emailFailReason(e) {
  const err = String((e && e.error) || "").toLowerCase();
  const to = String((e && e.to) || "");
  const looksBad = to && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(to.split(",")[0].trim());
  if (e && e.status === "bounced") {
    if (/spam|complain/.test(err)) return "The person's email service marked it as spam.";
    return "The address doesn't exist or the mailbox refused it. If the person said it out loud, the assistant may have misheard it.";
  }
  if (looksBad || /invalid.*(to|email|address)|valid email|422|validation/.test(err)) {
    return "The address doesn't look like a real email address. If the person said it out loud, the assistant may have misheard it.";
  }
  if (/allow ?list|not allowed|testing emails|only send testing|own email address/.test(err)) return "Real email is limited to test addresses right now, so this address was refused.";
  if (/domain.*(verif|not found)|verify.*domain/.test(err)) return "The sending domain isn't verified with the email service yet.";
  if (/rate|too many|429/.test(err)) return "The email service was busy. Sending again usually works.";
  if (/api key|unauthori|401|403/.test(err)) return "The email service didn't accept the site's key. Ben needs to check the email settings.";
  if (/timeout|network|fetch failed|econn/.test(err)) return "The email service couldn't be reached. Sending again usually works.";
  return err ? "The email service refused it." : "It didn't send, and the email service gave no reason.";
}

// A failed or bounced email that nobody has handled yet.
export function emailNeedsHandling(e) {
  return (e.status === "failed" || e.status === "bounced") && !e.handled_at;
}

export function validEmail(s) {
  return /^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i.test(String(s || "").trim()) && String(s).length <= 254;
}
