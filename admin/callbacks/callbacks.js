/* Call backs: people who asked to be contacted, with tap-to-call links and
   Done / Couldn't reach buttons. Also other jobs the tool flagged for staff. */
(function () {
  "use strict";
  var A = window.V360Admin, el = A.el, $ = function (id) { return document.getElementById(id); };
  var items = [], show = "open";
  var NAME_KEY = "v360-staff-name";
  var by = $("by");
  try { by.value = localStorage.getItem(NAME_KEY) || ""; } catch (e) {}
  by.addEventListener("change", function () { try { localStorage.setItem(NAME_KEY, by.value.trim()); } catch (e) {} });

  $("show").addEventListener("click", function (ev) {
    var b = ev.target.closest("button"); if (!b) return;
    show = b.getAttribute("data-s"); render();
  });

  function load() {
    A.api("GET", "/api/admin/followups").then(function (j) { items = j.items; render(); })
      .catch(function (e) { $("callbacks").textContent = ""; $("callbacks").appendChild(el("li", { class: "muted", text: "Couldn't load call backs: " + e.message + ". Try reloading the page." })); });
  }

  // How long someone has been waiting, in words, with a colour once it's long.
  function waited(iso) {
    var h = (Date.now() - new Date(iso).getTime()) / 36e5;
    var txt = h < 1 ? "under an hour" : h < 24 ? Math.round(h) + (Math.round(h) === 1 ? " hour" : " hours") : Math.round(h / 24) + (Math.round(h / 24) === 1 ? " day" : " days");
    return { text: "Waiting " + txt, cls: h >= 24 * 5 ? "bad" : h >= 24 * 2 ? "amber" : "sky" };
  }

  function cap(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
  function contactLink(x) {
    if (!x.contact) return el("span", { class: "muted", text: "No phone or email given" });
    if (x.method === "phone") return el("a", { class: "btn primary cb-contact", href: "tel:" + x.contact.replace(/[^\d+]/g, ""), text: "Call " + x.contact });
    if (x.contact.indexOf("•") >= 0) return el("span", { class: "cb-contact-text", text: "Email " + x.contact });
    return el("a", { class: "btn primary cb-contact", href: "mailto:" + x.contact, text: "Email " + x.contact });
  }

  function setStatus(x, status, note) {
    $("cb-status").textContent = "Saving…";
    A.api("POST", "/api/admin/followups/" + x.id, { status: status, by: by.value.trim(), note: note }).then(function (j) {
      if (j.item) items = items.map(function (y) { return y.id === x.id ? j.item : y; });
      $("cb-status").textContent = (x.name || "Item") + (status === "closed" ? " marked done." : status === "tried" ? ": attempt recorded." : " moved back to waiting.");
      render();
      if (window.V360Admin.refreshFollowupBadge) window.V360Admin.refreshFollowupBadge();
    }).catch(function (e) { $("cb-status").textContent = "Couldn't save: " + e.message; });
  }

  function row(x) {
    var w = waited(x.createdAt);
    var who = (x.name || "Name not given") + (x.forName && x.forName !== x.name ? " (for " + x.forName + ")" : "");
    var head = el("div", { class: "cb-top" }, [
      el("h3", { class: "cb-name", text: x.kind === "task" ? (x.detail && x.detail.orgName ? x.detail.orgName + ": " : "") + (x.name ? "for " + x.name : "Flagged by the tool") : who }),
      x.kind === "note" ? null : x.status === "closed" ? el("span", { class: "chip ok", text: "Done" + (x.by ? " by " + x.by : "") }) : el("span", { class: "chip " + w.cls, text: w.text }),
      x.attempts ? el("span", { class: "chip", text: "Tried " + x.attempts + (x.attempts === 1 ? " time" : " times") }) : null
    ]);
    var meta = el("p", { class: "hint", text: x.tool + " · asked " + A.when(x.createdAt) + (x.status === "closed" && x.updatedAt ? " · done " + A.when(x.updatedAt) : "") });
    var why = x.kind === "task" ? el("p", { class: "cb-why", text: cap(x.reason.replace(/^Automatic: /, "").replace(/ — /g, ": ")) }) : null;
    var note = x.note ? el("p", { class: "cb-note", text: "Note: " + x.note }) : null;
    var acts = el("div", { class: "cb-actions" });
    if (x.kind === "callback") acts.appendChild(contactLink(x));
    if (x.detail && x.detail.formUrl) acts.appendChild(el("a", { class: "btn", href: x.detail.formUrl, target: "_blank", rel: "noopener noreferrer", text: "Open the online form" }));
    acts.appendChild(el("a", { class: "btn", href: "/admin/conversations/#" + x.sessionId, text: "See what they said" }));
    if (x.kind !== "note") {
      if (x.status !== "closed") {
        acts.appendChild(el("button", { type: "button", class: "btn primary", text: x.kind === "callback" ? "Called, all done" : "Done", onclick: function () { setStatus(x, "closed", noteBox.value.trim() || null); } }));
        if (x.kind === "callback") acts.appendChild(el("button", { type: "button", class: "btn", text: "Couldn't reach", onclick: function () { setStatus(x, "tried", noteBox.value.trim() || null); } }));
      } else {
        acts.appendChild(el("button", { type: "button", class: "btn", text: "Move back to waiting", onclick: function () { setStatus(x, "pending", null); } }));
      }
    }
    var noteId = "note-" + x.id;
    var noteBox = el("input", { id: noteId, class: "inp", maxlength: "500", placeholder: "Optional note, for example left a voicemail" });
    var noteRow = x.kind !== "note" && x.status !== "closed" ? el("div", { class: "cb-note-row" }, [el("label", { class: "sr-only", for: noteId, text: "Note for " + who }), noteBox]) : null;
    return el("li", { class: "cb-item" + (x.status === "closed" ? " done" : "") }, [head, meta, why, note, noteRow, acts]);
  }

  function render() {
    [].forEach.call(document.querySelectorAll("#show button"), function (b) { b.setAttribute("aria-pressed", String(b.getAttribute("data-s") === show)); });
    var cbs = items.filter(function (x) { return x.kind === "callback"; });
    var waiting = cbs.filter(function (x) { return x.status !== "closed"; });
    var c = $("cb-count"); c.hidden = !waiting.length; c.textContent = waiting.length + " waiting";
    var list = cbs.filter(function (x) { return show === "all" || (show === "open" ? x.status !== "closed" : x.status === "closed"); })
      .sort(function (a, b) { return show === "open" ? (a.createdAt < b.createdAt ? -1 : 1) : (a.createdAt < b.createdAt ? 1 : -1); });
    var ul = $("callbacks"); ul.textContent = "";
    if (!list.length) ul.appendChild(el("li", { class: "muted", text: show === "open" ? "Nobody is waiting for a call back." : "Nothing here yet." }));
    list.forEach(function (x) { ul.appendChild(row(x)); });

    var tasks = items.filter(function (x) { return x.kind === "task" && (show === "all" || (show === "open" ? x.status !== "closed" : x.status === "closed")); });
    $("tasks-card").hidden = !tasks.length;
    var tl = $("tasks"); tl.textContent = ""; tasks.forEach(function (x) { tl.appendChild(row(x)); });

    var notes = items.filter(function (x) { return x.kind === "note"; });
    $("notes-card").hidden = !notes.length || show === "closed";
    var nl = $("notes"); nl.textContent = ""; notes.slice(0, 20).forEach(function (x) { nl.appendChild(row(x)); });
  }

  load();
})();
