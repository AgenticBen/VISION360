// Email settings read from the environment, and the staff alert email.
//
//   V360_EMAIL_MODE      allowlist (default): with a real provider, email only
//                        goes to V360_EMAIL_ALLOWLIST. live: the person's own
//                        plan email may go to any address they confirmed.
//                        Emails to organizations stay gated by V360_OUTREACH_LIVE.
//   V360_EMAIL_REPLY_TO  where replies to the person's plan email go (a Lions
//                        Services staff inbox), so replies never reach the sender.
//   V360_STAFF_EMAILS    comma list of staff inboxes. They get a blind copy of
//                        each plan email and an alert when someone asks staff
//                        to contact them.
//   V360_PUBLIC_URL      the site's address, for the link in staff alerts
//                        (default https://vision360.agenticarc.ai).
import { createHash } from "node:crypto";

export function emailMode(env) {
  return String(env.V360_EMAIL_MODE || "").trim().toLowerCase() === "live" ? "live" : "allowlist";
}

export function staffEmails(env) {
  return String(env.V360_STAFF_EMAILS || "").split(",").map((s) => s.trim()).filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
}

// What's in effect: addresses saved on the admin Settings page win over the
// Vercel settings. site is settings.site() (or null when it can't be read).
export function emailRouting(env, site) {
  const saved = site && site.email ? site.email : {};
  const staff = saved.staff && saved.staff.length ? saved.staff.slice() : staffEmails(env);
  return { staff, replyTo: saved.replyTo || replyToAddress(env), source: { staff: saved.staff && saved.staff.length ? "admin" : staff.length ? "vercel" : "none", replyTo: saved.replyTo ? "admin" : replyToAddress(env) ? "vercel" : "none" } };
}

export function replyToAddress(env) {
  const r = String(env.V360_EMAIL_REPLY_TO || "").trim();
  return r || null;
}

function publicUrl(env) {
  return String(env.V360_PUBLIC_URL || "https://vision360.agenticarc.ai").replace(/\/+$/, "");
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// A staff review that a person asked for (or a form that left contact details)
// alerts staff. Automatic reviews (failed sends, matching problems) don't.
export function wantsStaffAlert(reason, callbackOk) {
  const r = String(reason || "");
  if (r.startsWith("Automatic")) return false;
  return !!callbackOk || r.startsWith("Requested by the person");
}

// The alert: who to contact and how, and a link to the conversation. It holds
// no answers (health, money, housing); staff read those in the admin.
export function buildStaffAlert(env, { sessionId, reviewId, reason, contact, flow }) {
  const c = contact || {};
  const name = c.callerName || c.subjectName || "Someone";
  const how = c.method === "phone" ? `Phone: ${c.value}` : c.method === "email" ? `Email: ${c.value}` : "No contact details: they asked staff to read their notes only";
  const link = `${publicUrl(env)}/admin/conversations/?id=${encodeURIComponent(sessionId)}`;
  const subject = `Vision 360: ${name} asked Lions Services to follow up`;
  const lines = [
    `${name} asked for help from Lions Services staff.`,
    "",
    `Why: ${reason}`,
    how,
    ...(c.callerName && c.subjectName && c.subjectName !== c.callerName ? [`Asking for: ${c.subjectName}`] : []),
    `OK to contact them: ${c.method && c.method !== "none" ? "yes" : "no"}`,
    ...(flow ? [`Workflow: ${flow}`] : []),
    "",
    `Open the conversation: ${link}`,
    "",
    "Sent automatically by Vision 360 CONNECT. Answers are only in the admin, not in this email.",
  ];
  const text = lines.join("\n");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:16px;background:#ffffff;color:#16191d;font-family:Arial,Helvetica,sans-serif;font-size:17px;line-height:1.5">
<p><strong>${esc(name)}</strong> asked for help from Lions Services staff.</p>
<ul><li>Why: ${esc(reason)}</li><li>${esc(how)}</li>${c.callerName && c.subjectName && c.subjectName !== c.callerName ? `<li>Asking for: ${esc(c.subjectName)}</li>` : ""}<li>OK to contact them: ${c.method && c.method !== "none" ? "yes" : "no"}</li>${flow ? `<li>Workflow: ${esc(flow)}</li>` : ""}</ul>
<p><a href="${esc(link)}">Open the conversation</a></p>
<p style="color:#4a4f57">Sent automatically by Vision 360 CONNECT. Answers are only in the admin, not in this email.</p>
</body></html>`;
  const hash = createHash("sha256").update([subject, text, html].join("\n")).digest("hex");
  return { subject, text, html, hash, reviewId };
}
