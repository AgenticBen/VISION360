/* Email log: every email the tool queued (plans, staff alerts, organization
   referrals), with kind and status filters and retry for failed ones. */
(function () {
  "use strict";
  var A = window.V360Admin, el = A.el;
  var all = [], filter = "all", kind = "all";
  (location.hash || "").slice(1).split("&").forEach(function (p) {
    if (/^(all|sent|failed|waiting|needs)$/.test(p)) filter = p;
    if (/^kind=(plan|staff|org)$/.test(p)) kind = p.slice(5);
  });
  var GROUP = { mock_written: "sent", provider_accepted: "sent", delivered: "sent", bounced: "failed", failed: "failed" };
  var CHIP = { mock_written: ["Mock written", "ok"], provider_accepted: ["Accepted by email service", "ok"], delivered: ["Delivered", "ok"], bounced: ["Bounced", "bad"], failed: ["Failed", "bad"], queued: ["Queued", "sky"], retrying: ["Retrying", "amber"], cancelled: ["Cancelled", "strike"] };
  var KIND = { email_plan: ["plan", "Plan to person"], email_staff: ["staff", "Staff alert"], org_referral_email: ["org", "Referral to organization"] };
  function load() {
    A.loadingRow(document.querySelector("#email-table tbody"), 7, "Loading emails…");
    document.getElementById("count").textContent = "";
    A.api("GET", "/api/admin/emails").then(function (o) { all = o.emails; render(); }).catch(function (e) {
      var tb = document.querySelector("#email-table tbody"); tb.textContent = "";
      tb.appendChild(el("tr", null, [el("td", { colspan: "7", text: "Couldn't load emails: " + e.message })]));
    });
  }
  function syncHash() {
    var parts = []; if (filter !== "all") parts.push(filter); if (kind !== "all") parts.push("kind=" + kind);
    history.replaceState(null, "", parts.length ? "#" + parts.join("&") : location.pathname);
  }
  function render() {
    [].forEach.call(document.querySelectorAll("#filter button"), function (b) { b.setAttribute("aria-pressed", String(b.dataset.f === filter)); });
    [].forEach.call(document.querySelectorAll("#kind button"), function (b) { b.setAttribute("aria-pressed", String(b.dataset.k === kind)); });
    var tb = document.querySelector("#email-table tbody"); tb.textContent = "";
    var rows = all.filter(function (e) {
      var g = GROUP[e.status] || (e.status === "cancelled" ? "cancelled" : "waiting");
      var k = (KIND[e.type] || ["other"])[0];
      return (filter === "all" || g === filter || (filter === "needs" && e.needsHandling)) && (kind === "all" || k === kind);
    });
    document.getElementById("count").textContent = rows.length + (rows.length === 1 ? " email" : " emails");
    if (!rows.length) tb.appendChild(el("tr", null, [el("td", { colspan: "7", class: "muted", text: "No emails here." })]));
    rows.forEach(function (e) {
      var c = CHIP[e.status] || [e.status, ""];
      var k = KIND[e.type] || ["other", e.type];
      var actions = el("td", null, [el("a", { class: "btn sm", href: "/admin/conversations/#" + e.session_id, text: "Conversation" })]);
      if (e.resendId) actions.appendChild(el("a", { class: "btn sm", style: "margin-left:6px", href: "https://resend.com/emails/" + encodeURIComponent(e.resendId), target: "_blank", rel: "noopener noreferrer", text: "In Resend", "aria-label": "Open this email in Resend (opens a new tab)" }));
      if (e.needsHandling) actions.appendChild(el("button", { type: "button", class: "btn sm", style: "margin-left:6px", text: "Mark handled", title: "You dealt with it another way, for example by phone", onclick: function () { handled(e); } }));
      tb.appendChild(el("tr", null, [
        el("td", null, [el("div", { text: A.when(e.created_at) }), e.sentAt && e.sentAt !== e.created_at ? el("div", { class: "hint", text: "Sent " + A.when(e.sentAt) }) : null]),
        el("td", null, [el("div", { text: k[1] }), e.orgName ? el("div", { class: "hint", text: e.orgName }) : null]),
        el("td", { text: e.to || "—" }), el("td", { text: e.subject || "—" }),
        el("td", null, statusCell(e, c)),
        el("td", { class: "n", text: String(e.attempts) }), actions
      ]));
    });
  }
  var NAME_KEY = "v360-staff-name";
  function staffName() { try { return localStorage.getItem(NAME_KEY) || ""; } catch (x) { return ""; } }
  function say(t) { var s = document.getElementById("count"); s.textContent = t; }
  // What went wrong in plain words, the raw message under it, and for a plan
  // to the person a box to fix a misheard address and send again.
  function statusCell(e, c) {
    var kids = [el("span", { class: "chip " + c[1], text: c[0] })];
    if (e.handled_at) kids.push(el("span", { class: "chip", style: "margin-left:6px", text: "Handled" + (e.handled_by ? " by " + e.handled_by : "") }));
    if (e.reason) kids.push(el("div", { class: "reason", text: e.reason }));
    if (e.error) kids.push(el("details", { class: "hint" }, [el("summary", { text: "What the email service said" }), el("div", { text: e.error })]));
    if (e.needsHandling) {
      var id = "fix-" + e.id;
      var inp = el("input", { id: id, class: "inp", type: "email", autocomplete: "off", placeholder: "Correct email address" });
      var send = el("button", { type: "button", class: "btn sm primary", text: e.type === "email_plan" ? "Fix and resend" : "Send again", onclick: function () {
        var to = e.type === "email_plan" ? inp.value.trim() : "";
        send.disabled = true;
        A.api("POST", "/api/staff/actions/" + e.id + "/retry", to ? { to: to } : {}).then(function () { say("Sending again" + (to ? " to " + to : "") + "…"); load(); })
          .catch(function (x) { send.disabled = false; say("Couldn't send: " + x.message); });
      } });
      kids.push(el("div", { class: "email-fix" }, e.type === "email_plan" ? [el("label", { class: "sr-only", for: id, text: "Correct email address" }), inp, send] : [send]));
    }
    return kids;
  }
  function handled(e) {
    A.api("POST", "/api/staff/actions/" + e.id + "/handled", { by: staffName() }).then(function () { say("Marked handled. It's off the dashboard's Needs you list."); load(); })
      .catch(function (x) { say("Couldn't save: " + x.message); });
  }
  document.getElementById("filter").addEventListener("click", function (ev) { var b = ev.target.closest("button"); if (!b) return; filter = b.dataset.f; syncHash(); render(); });
  document.getElementById("kind").addEventListener("click", function (ev) { var b = ev.target.closest("button"); if (!b) return; kind = b.dataset.k; syncHash(); render(); });
  load();
})();
