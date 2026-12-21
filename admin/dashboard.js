/* Dashboard: 30-day numbers, "needs you" chips and recent changes. */
(function () {
  "use strict";
  var A = window.V360Admin, el = A.el, $ = function (id) { return document.getElementById(id); };

  var last = null;
  // The toggle: every tool together, or the Resource Assistant or the
  // Vision Assessment alone. The choice stays in the address (?tool=).
  // Bound once; the minute refresh redraws with the newest numbers.
  var shownO = null;
  var tool = new URLSearchParams(location.search).get("tool");
  if (tool !== "assistant" && tool !== "assessment") tool = "all";
  Array.prototype.forEach.call(document.querySelectorAll("#tool-toggle button"), function (b) {
    b.addEventListener("click", function () {
      tool = b.getAttribute("data-tool");
      var q = new URLSearchParams(location.search);
      if (tool === "all") q.delete("tool"); else q.set("tool", tool);
      history.replaceState(null, "", location.pathname + (q.toString() ? "?" + q.toString() : ""));
      if (shownO) drawTool(shownO, tool);
    });
  });
  // Each panel draws as soon as its own data arrives; the slow GitHub reads
  // (change requests, change log) no longer hold up the numbers.
  last = [null, { requests: [] }, { entries: null }];
  A.api("GET", "/api/admin/overview").then(function (o) { last[0] = o; redraw(); })
    .catch(function (e) { $("updated").textContent = "Couldn't load: " + e.message; $("needs").textContent = "Couldn't load: " + e.message + ". Try reloading the page."; $("stats").textContent = ""; });
  A.api("GET", "/api/requests").then(function (j) { last[1] = j; redraw(); }).catch(function () {});
  A.api("GET", "/api/changelog").then(function (j) { last[2] = j; drawRecent(j.entries); }).catch(function () { drawRecent([]); });
  function redraw() { if (last[0]) render(last[0], last[1].requests, last[2].entries); }
  // The "taking an assessment now" number goes stale fast: refresh it every
  // minute while the tab is visible.
  setInterval(function () {
    if (document.hidden || !last[0]) return;
    A.api("GET", "/api/admin/overview").then(function (o) { last[0] = o; redraw(); }).catch(function () {});
  }, 60000);

  function money(x) { return x == null ? "Needs a price" : x === 0 ? "$0.00" : x < 0.01 ? "$" + x.toFixed(4) : "$" + x.toFixed(2); }
  function liveLabel(l) {
    var b = l.byTool || {}, parts = [];
    if (b.assistant) parts.push(b.assistant + " Resource Assistant");
    if (b.assessment) parts.push(b.assessment + " Vision Assessment");
    if (b.screenCheck) parts.push(b.screenCheck + " screen check" + (b.screenCheck === 1 ? "" : "s"));
    if (b.form) parts.push(b.form + " other form" + (b.form === 1 ? "" : "s"));
    return "taking an assessment now (active in the last " + l.minutes + " min)" + (parts.length ? ": " + parts.join(", ") : "");
  }

  function render(o, reqs, log) {
    $("updated").textContent = "Updated " + A.when(o.generatedAt);
    $("open-note").hidden = o.signInRequired;
    var n = o.needs || { callbacks: 0, tasks: 0, failedEmails: 0 };
    var needsBen = reqs.filter(function (r) { return r.status === "needs_ben"; }).length;
    var sc = o.screenChecks;
    // Only things a person has to act on. Each one clears when someone acts
    // (marks the call done, fixes or handles the email), not when it's viewed.
    var items = [];
    if (n.callbacks) items.push(["/admin/callbacks/", plural(n.callbacks, "person is", "people are") + " waiting for a call back", n.oldestCallback ? "Oldest asked " + A.ago(n.oldestCallback).replace(" ago", "") + " ago" : "", "warn", "Call"]);
    if (n.failedEmails) items.push(["/admin/emails/#needs", plural(n.failedEmails, "email", "emails") + " didn't send", "Fix the address and resend, or mark it handled", "err", "Fix"]);
    if (n.tasks) items.push(["/admin/callbacks/", plural(n.tasks, "job", "jobs") + " the tool couldn't finish", "For example an online form it couldn't fill in", "warn", "Open"]);
    if (sc && sc.needsReview) items.push(["/admin/screen-checks/?show=needs_review", plural(sc.needsReview, "vision test result", "vision test results") + " to review", "", "warn", "Review"]);
    if (sc && sc.wantsCall) items.push(["/admin/screen-checks/?show=call", plural(sc.wantsCall, "person", "people") + " asked for a call after the vision test", "", "warn", "Call"]);
    if (needsBen) items.push(["/admin/requests/", plural(needsBen, "change request needs", "change requests need") + " your answer", "", "", "Answer"]);
    var needs = $("needs"); needs.textContent = "";
    if (!items.length) needs.appendChild(el("p", { class: "hint", text: "Nothing needs you right now." }));
    else {
      var ul = el("ul", { class: "needs-list" });
      items.forEach(function (c) {
        ul.appendChild(el("li", null, [el("a", { href: c[0], class: c[3] }, [el("span", null, [el("span", { text: c[1] }), c[2] ? el("span", { class: "why", text: " · " + c[2] }) : null]), el("span", { class: "tag", "aria-hidden": "true", text: c[4] + " →" })])]));
      });
      needs.appendChild(ul);
    }

    shownO = o;
    drawTool(o, tool);

    // Screen settings check, this calendar month: time taken and staff time.
    if (sc && (sc.on || sc.started)) {
      var sbox = $("check-stats");
      sbox.hidden = false;
      var g = sbox.querySelector(".grid"); g.textContent = "";
      [[sc.finished, "screen checks finished"], [sc.avgMinutes == null ? "—" : sc.avgMinutes + " min", "average time to finish"], [sc.reviewed, "reviewed by staff"], [sc.avgReviewMinutes == null ? "—" : sc.avgReviewMinutes + " min", "average staff review time"], [sc.reviewMinutes + " min", "staff review time in all"]]
        .forEach(function (s) { g.appendChild(el("div", { class: "stat" }, [el("div", { class: "num", text: String(s[0]) }), el("div", { class: "lbl", text: s[1] })])); });
    }

    $("storage-note").textContent = o.storage === "ephemeral" ? "The demo server keeps conversations in temporary storage, so these counts reset whenever it restarts or a new version is published." : (o.retentionDays ? "Conversations are kept for " + o.retentionDays + " days." : "Conversations are kept until an admin deletes them.");

    if (log) drawRecent(log);
  }

  function drawRecent(log) {
    var recent = $("recent"); recent.textContent = "";
    if (!log.length) recent.appendChild(el("li", { class: "muted", text: "No changes logged yet." }));
    log.slice(0, 4).forEach(function (e) {
      recent.appendChild(el("li", { class: e.kind }, [el("div", { style: "font-weight:700", text: e.title }), el("div", { class: "hint", text: A.ago(e.at) + (e.summary ? " · " + e.summary : "") })]));
    });
  }

  var TOOL_NAME = { assistant: "Resource Assistant", assessment: "Vision Assessment" };
  function isSent(e) { return e.type === "email_plan" && (e.status === "mock_written" || e.status === "provider_accepted" || e.status === "delivered"); }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }

  // Tiles and the per-day table for one choice of the toggle.
  function drawTool(o, tool) {
    Array.prototype.forEach.call(document.querySelectorAll("#tool-toggle button"), function (b) { b.setAttribute("aria-pressed", String(b.getAttribute("data-tool") === tool)); });
    var bt = o.byTool || null;
    var ra = bt ? bt.assistant : null, va = bt ? bt.assessment : null;
    var fst = va && va.fullScreenTests ? va.fullScreenTests : { started: 0, finished: 0, byDay: {} };
    var u = tool === "all" || !bt ? o.usage : bt[tool];
    var emails = o.emails.filter(function (e) { return tool === "all" || e.tool === tool; });
    var sent = emails.filter(isSent).length;

    // Both tools side by side, whatever is selected.
    var split = $("tool-split");
    split.textContent = bt ? "Last 30 days: Resource Assistant " + plural(ra.conversations, "conversation", "conversations") + "; Vision Assessment " + plural(va.conversations, "question-version conversation", "question-version conversations") + " and " + plural(fst.started, "full-screen test", "full-screen tests") + "." : "";

    var stats;
    if (tool === "assessment") {
      stats = [[va.conversations + fst.started, "Vision Assessments started"], [va.conversations, "question version (conversations)"], [fst.started, "full-screen tests started"], [fst.finished, "full-screen tests finished"], [va.completed, "question version finished"], [sent, "plan emails sent"], [va.staffRequests, "asked for staff follow-up"]];
    } else {
      stats = [[u.conversations, tool === "assistant" ? "Resource Assistant conversations" : "conversations started"], [u.byMode.voice, "by voice"], [u.byMode.text, "by typing"], [u.summariesConfirmed, "confirmed their summary"], [u.completed, "reached suggestions"], [sent, "plan emails sent"], [u.staffRequests, "asked for staff follow-up"]];
      if (tool === "all" && bt) stats.splice(1, 0, [fst.started, "full-screen tests started"]);
    }
    var box = $("stats"); box.textContent = "";
    // Live now and API spend are site-wide; the live tile names each tool.
    if (o.live) box.appendChild(el("div", { class: "stat live" + (o.live.count ? " on" : "") }, [el("div", { class: "num", text: String(o.live.count) }), el("div", { class: "lbl", text: liveLabel(o.live) })]));
    if (o.spend && tool === "all") box.appendChild(el("a", { class: "stat stat-link", href: "/admin/costs/" }, [el("div", { class: "num", text: money(o.spend.allTime.totalUsd) }), el("div", { class: "lbl", text: "API spend, all time (Haiku and ElevenLabs) →" })]));
    stats.forEach(function (s) { box.appendChild(el("div", { class: "stat" }, [el("div", { class: "num", text: String(s[0]) }), el("div", { class: "lbl", text: s[1] })])); });

    // Per day: one column per tool when showing all, else just that tool.
    var cols;
    if (!bt) cols = [["Conversations", o.usage.byDay]];
    else if (tool === "assistant") cols = [["Resource Assistant", ra.byDay]];
    else if (tool === "assessment") cols = [["Question version", va.byDay], ["Full-screen test", fst.byDay]];
    else cols = [["Resource Assistant", ra.byDay], ["Vision Assessment", sumDays([va.byDay, fst.byDay])], ["All", sumDays([o.usage.byDay, fst.byDay])]];
    var totals = cols[cols.length - 1][1];
    if (tool === "assessment") totals = sumDays([va.byDay, fst.byDay]);
    var head = $("per-day").tHead.rows[0]; head.textContent = "";
    head.appendChild(el("th", { scope: "col", text: "Day" }));
    cols.forEach(function (c) { head.appendChild(el("th", { scope: "col", class: "n", text: c[0] })); });
    head.appendChild(el("th", { scope: "col" }, [el("span", { class: "sr-only", text: "Bar" })]));
    var days = Object.keys(sumDays(cols.map(function (c) { return c[1]; }))).sort().reverse();
    var max = Math.max.apply(null, [1].concat(days.map(function (d) { return totals[d] || 0; })));
    var tb = $("per-day").tBodies[0]; tb.textContent = "";
    if (!days.length) tb.appendChild(el("tr", null, [el("td", { colspan: String(cols.length + 2), class: "muted", text: tool === "all" ? "Nothing in the last 30 days." : "No " + TOOL_NAME[tool] + " use in the last 30 days." })]));
    days.forEach(function (d) {
      var cells = [el("td", { text: new Date(d + "T12:00:00Z").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) })];
      cols.forEach(function (c) { cells.push(el("td", { class: "n", text: String(c[1][d] || 0) })); });
      cells.push(el("td", { "aria-hidden": "true" }, [el("span", { class: "bar", style: "width:" + Math.round(((totals[d] || 0) / max) * 12) + "rem" })]));
      tb.appendChild(el("tr", null, cells));
    });
  }
  function sumDays(list) {
    var out = {};
    list.forEach(function (m) { Object.keys(m || {}).forEach(function (d) { out[d] = (out[d] || 0) + m[d]; }); });
    return out;
  }
})();
