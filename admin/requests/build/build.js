/* Admin › Change requests › Build dashboard. Reads the private build status
   from /api/admin/build-status (signed-in admins only) and draws it: what
   needs you, progress, each phase's tasks, key facts and the work log.
   "Load a status file" replaces it with a status.json or status.js from the
   MVP build packet. Every value is set as text, never as HTML. */
(function () {
  "use strict";
  var A = window.V360Admin, el = A.el;
  var LABEL = { done: "done", partial: "partial", in_progress: "in progress", pending: "pending", blocked: "blocked", mocked: "mocked", deferred: "deferred" };
  var dash = document.getElementById("dash"), live = document.getElementById("live"), upload = document.getElementById("upload");
  var lastStamp = null;

  // Text with `code` spans and bare https links, built as DOM nodes.
  function rich(text) {
    var frag = document.createDocumentFragment();
    String(text || "").split(/(`[^`]+`)/).forEach(function (part) {
      if (/^`[^`]+`$/.test(part)) { frag.appendChild(el("code", { text: part.slice(1, -1) })); return; }
      part.split(/(https?:\/\/[^\s<)]+)/).forEach(function (bit) {
        if (/^https:\/\//.test(bit)) frag.appendChild(el("a", { href: bit, target: "_blank", rel: "noopener", text: bit }));
        else if (bit) frag.appendChild(document.createTextNode(bit));
      });
    });
    return frag;
  }
  function withRich(tag, attrs, text) { var n = el(tag, attrs); n.appendChild(rich(text)); return n; }
  function when(iso) { return iso ? A.when(iso) : ""; }
  function chip(status) { return el("span", { class: "bd-chip " + (LABEL[status] ? status : "pending"), text: LABEL[status] || status }); }

  function need(n) {
    var h = el("h3", {}, [el("span", { class: "bd-chip " + (n.blocking ? "blocked" : "partial"), text: n.blocking ? "Blocking" : "Not blocking" }), " "]);
    h.appendChild(rich(n.title));
    var box = el("div", { class: "bd-need" + (n.blocking ? "" : " soft") }, [h]);
    if (n.why) box.appendChild(withRich("p", { class: "why" }, n.why));
    if (n.steps && n.steps.length) box.appendChild(el("ol", {}, n.steps.map(function (s) { return withRich("li", {}, s); })));
    if (n.blocks) { var b = el("p", { class: "why" }, [el("strong", { text: "What waits on this: " })]); b.appendChild(rich(n.blocks)); box.appendChild(b); }
    if (n.then) { var t = el("div", { class: "then" }, [el("strong", { text: "When done, tell Claude: " })]); t.appendChild(rich(n.then)); box.appendChild(t); }
    return box;
  }

  function stat(num, label, extra) {
    return el("div", { class: "stat" }, [el("div", { class: "num", text: String(num) }), el("div", { class: "lbl", text: label }), extra || null]);
  }

  function render(s) {
    dash.textContent = "";
    var open = (s.interventions || []).filter(function (n) { return n.state !== "resolved"; });
    var blocking = open.filter(function (n) { return n.blocking; }), soft = open.filter(function (n) { return !n.blocking; });
    if (blocking.length) {
      var a = el("section", { class: "bd-alert", "aria-labelledby": "bd-alert-h" }, [
        el("h2", { id: "bd-alert-h", text: "Stop: " + blocking.length + (blocking.length > 1 ? " items need" : " item needs") + " you before work can continue" }),
        el("p", { text: "Follow the steps, then tell Claude in the chat." })
      ]);
      blocking.forEach(function (n) { a.appendChild(need(n)); });
      if (soft.length) { a.appendChild(el("h3", { text: "Also waiting on you (not blocking)" })); soft.forEach(function (n) { a.appendChild(need(n)); }); }
      dash.appendChild(a);
    } else if (soft.length) {
      var w = el("section", { class: "bd-alert soft", "aria-labelledby": "bd-alert-h" }, [el("h2", { id: "bd-alert-h", text: "Waiting on you (not blocking)" })]);
      soft.forEach(function (n) { w.appendChild(need(n)); });
      dash.appendChild(w);
    } else {
      dash.appendChild(el("p", { class: "bd-clear", text: "Nothing in the build tracker needs you right now." }));
    }

    if (s.current) { var now = el("p", { class: "bd-now" }, [el("strong", { text: "Latest: " })]); now.appendChild(rich(s.current)); dash.appendChild(now); }

    var c = { done: 0, partial: 0, in_progress: 0, pending: 0, blocked: 0, mocked: 0, deferred: 0 }, total = 0;
    (s.phases || []).forEach(function (p) { (p.tasks || []).forEach(function (t) { c[t.status] = (c[t.status] || 0) + 1; total++; }); });
    var pct = total ? Math.round(((c.done + c.partial * 0.5 + c.mocked * 0.5) / total) * 100) : 0;
    var colors = { done: "#0f5d1a", partial: "#b45309", mocked: "#5b3fa0", in_progress: "#10509c", blocked: "#b42318" };
    var bar = el("div", { class: "bd-bar", "aria-hidden": "true" });
    ["done", "partial", "mocked", "in_progress", "blocked"].forEach(function (k) {
      if (c[k]) { var sp = el("span"); sp.style.width = (c[k] / total * 100) + "%"; sp.style.background = colors[k]; bar.appendChild(sp); }
    });
    dash.appendChild(el("div", { class: "grid stats bd-stats" }, [
      stat(pct + "%", "overall progress (" + total + " tasks)", bar),
      stat(c.done, "done"),
      stat(c.in_progress + c.partial + c.mocked, "in progress, partial or mocked"),
      stat(c.blocked + blocking.length, "blocked tasks and blocking asks"),
      stat(c.pending + c.deferred, "not started or deferred")
    ]));

    (s.phases || []).forEach(function (p, i) {
      var hid = "bd-phase-" + i;
      var tbody = el("tbody", {}, (p.tasks || []).map(function (t) {
        var note = el("td", {}, [withRich("span", {}, t.note), t.updated ? el("div", { class: "upd", text: "updated " + when(t.updated) }) : null]);
        return el("tr", {}, [el("td", { class: "st" }, [chip(t.status)]), el("td", {}, [withRich("strong", {}, t.title)]), note]);
      }));
      dash.appendChild(el("section", { class: "card bd-panel", "aria-labelledby": hid }, [
        el("h2", { id: hid, text: p.title }),
        p.source ? el("p", { class: "src", text: "Source: " + p.source }) : null,
        el("div", { class: "table-wrap" }, [el("table", { class: "t" }, [
          el("thead", {}, [el("tr", {}, [el("th", { scope: "col", text: "Status" }), el("th", { scope: "col", text: "Task" }), el("th", { scope: "col", text: "Assessment" })])]),
          tbody
        ])])
      ]));
    });

    if ((s.facts || []).length) {
      var dl = el("dl", { class: "kv" });
      s.facts.forEach(function (f) { dl.appendChild(el("dt", { text: f.label })); dl.appendChild(withRich("dd", {}, f.value)); });
      dash.appendChild(el("section", { class: "card bd-panel", "aria-labelledby": "bd-facts-h" }, [el("h2", { id: "bd-facts-h", text: "Key facts and links" }), dl]));
    }

    if ((s.log || []).length) {
      var ol = el("ol", { class: "bd-log", tabindex: "0", "aria-label": "Work log, newest first" });
      s.log.forEach(function (l) {
        var li = el("li", { class: l.level || "info" }, [el("time", { datetime: l.at, text: when(l.at) })]);
        li.appendChild(withRich("span", {}, l.text));
        ol.appendChild(li);
      });
      dash.appendChild(el("section", { class: "card bd-panel", "aria-labelledby": "bd-log-h" }, [el("h2", { id: "bd-log-h", text: "Work log" }), el("p", { class: "src", text: "Newest first." }), ol]));
    }

    var legend = el("p", { class: "bd-legend" }, ["Status key: "]);
    Object.keys(LABEL).forEach(function (k) { legend.appendChild(chip(k)); });
    legend.appendChild(el("br"));
    legend.appendChild(document.createTextNode("\u201cMocked\u201d means it works with a stand-in (for example a local test outbox) and is not counted as real end-to-end success."));
    dash.appendChild(legend);
  }

  function empty(privateData) {
    dash.textContent = "";
    dash.appendChild(el("div", { class: "empty" }, [
      el("p", { text: privateData ? "No build status has been loaded yet." : "Private storage (Supabase) isn't connected here, so the build dashboard can't be shown or saved." }),
      privateData ? el("p", { text: "Use \u201cLoad a status file\u201d and pick dashboard/status.json from the MVP build packet folder." }) : null
    ]));
  }

  function load(quiet) {
    return A.api("GET", "/api/admin/build-status").then(function (j) {
      if (!j.status) { empty(j.privateData); live.textContent = ""; return; }
      var stamp = (j.savedAt || "") + "|" + (j.status.updated || "");
      if (stamp !== lastStamp) { lastStamp = stamp; render(j.status); }
      live.textContent = "Data dated " + (j.status.updated ? when(j.status.updated) : "unknown") + (j.savedAt ? " · loaded here " + A.ago(j.savedAt) : "") + " · checked " + new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }).catch(function (e) {
      if (!quiet) { dash.textContent = ""; dash.appendChild(el("p", { class: "danger-text", role: "alert", text: "Couldn't load the build dashboard: " + e.message })); }
    });
  }

  upload.addEventListener("change", function () {
    var f = upload.files && upload.files[0];
    if (!f) return;
    live.textContent = "Saving " + f.name + "…";
    f.text().then(function (text) {
      return A.api("PUT", "/api/admin/build-status", { text: text });
    }).then(function () {
      lastStamp = null;
      return load().then(function () { live.textContent = "Saved " + f.name + ". " + live.textContent; });
    }).catch(function (e) {
      live.textContent = "Couldn't save " + f.name + ": " + e.message;
    }).finally(function () { upload.value = ""; });
  });

  load();
  // Re-read every minute while the tab is open, and when it comes back.
  setInterval(function () { if (!document.hidden) load(true); }, 60000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) load(true); });
})();
