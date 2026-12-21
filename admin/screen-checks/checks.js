/* Admin › Screen checks: the follow-up list, one result with accept / edit /
   reject for each recommendation, the case note to paste into Unitus, earlier
   checks by the same person, and delete (type DELETE). Every control is a
   real button, select or field, so it works with a screen reader. */
(function () {
  "use strict";
  var A = window.V360Admin, el = A.el, api = A.api;
  var $ = function (id) { return document.getElementById(id); };
  var NAMES = { speech_rate: "Speaking speed", magnification: "Text size", pictures: "Pictures", contrast: "Colors", cursor: "Pointer", bold: "Text weight" };
  var THEMES = { high: "High contrast", dark: "Light on dark", blue: "White on dark blue", standard: "Dark on white" };
  var selected = new Set(), current = null, openedAt = 0;

  var STATE = { in_progress: "Still going", left: "Left without ending", ended: "Ended early", finished: "Finished" };
  function progressWords(r) { return STATE[r.state] || r.state; }
  // Review state, in words and a colored chip. Checks the person hasn't
  // finished have nothing to review yet.
  function reviewState(state, staff) {
    if (state === "in_progress" || state === "left") return { key: "waiting", words: "Nothing to review yet", chip: "" };
    if (staff === "reviewed") return { key: "reviewed", words: "Reviewed", chip: "ok", icon: "✓" };
    if (staff === "closed") return { key: "closed", words: "Closed", chip: "", icon: "✓" };
    return { key: "needs", words: "Needs review", chip: "amber", icon: "●" };
  }
  function reviewChip(st) { return el("span", { class: "chip " + st.chip + (st.key === "needs" ? " chip-strong" : "") }, [st.icon ? el("span", { "aria-hidden": "true", text: st.icon }) : null, st.words]); }
  function waited(iso) { var a = A.ago(iso); return /ago$/.test(a) ? a.replace(/ ago$/, "") : a === "just now" ? "a moment" : "since " + a; }

  // The banner above the list: how many are waiting, or "all caught up".
  function banner(n, oldest, show) {
    var b = $("review-banner"); b.textContent = ""; b.hidden = false;
    if (n) {
      b.className = "review-banner needs";
      b.appendChild(el("span", { class: "rb-icon", "aria-hidden": "true", text: "!" }));
      b.appendChild(el("div", { class: "rb-text" }, [
        el("strong", { text: n === 1 ? "1 vision test needs review" : n + " vision tests need review" }),
        el("span", { text: oldest ? "The oldest has been waiting " + waited(oldest) + "." : "Open each one, check the recommendations, then save the review." })
      ]));
      b.appendChild(show === "needs_review"
        ? el("button", { type: "button", class: "btn", text: "Show all results", onclick: function () { setShow("all"); } })
        : el("button", { type: "button", class: "btn primary", text: n === 1 ? "Show it" : "Show only these", onclick: function () { setShow("needs_review"); } }));
    } else {
      b.className = "review-banner done";
      b.appendChild(el("span", { class: "rb-icon", "aria-hidden": "true", text: "✓" }));
      b.appendChild(el("div", { class: "rb-text" }, [el("strong", { text: "All caught up" }), el("span", { text: "Every finished vision test has been reviewed." })]));
    }
  }
  function setShow(v) { $("f-show").value = v; history.replaceState(null, "", "?show=" + v); loadList(); }

  // ---------------------------------------------------------------- list
  function loadList() {
    $("detail").hidden = true; $("list").hidden = false;
    var show = $("f-show").value;
    A.loadingRow($("rows"), 8, "Loading results…");
    api("GET", "/api/admin/checks?filter=" + encodeURIComponent(show)).then(function (j) {
      var tb = $("rows"); tb.textContent = "";
      selected.clear(); syncBulk();
      var oldest = null;
      j.checks.forEach(function (r) {
        var st = reviewState(r.state, r.staff_status);
        if (st.key === "needs" && (!oldest || r.created_at < oldest)) oldest = r.created_at;
        var who = r.name || "Name not given";
        var ck = el("input", { type: "checkbox", "aria-label": "Select the result from " + who + ", started " + A.when(r.created_at) });
        ck.addEventListener("change", function () { if (ck.checked) selected.add(r.id); else selected.delete(r.id); syncBulk(); });
        var tags = [];
        if (r.attention) tags.push(el("span", { class: "chip bad", text: "Needs attention" }));
        if (r.wants_call) tags.push(el("span", { class: "chip sky", text: "Asked for a call" }));
        if (r.retake) tags.push(el("span", { class: "chip", text: "Retake" }));
        if (r.linked) tags.push(el("span", { class: "chip", text: "With Vision Assessment" }));
        var reviewCell = [reviewChip(st)];
        if (r.last_review && st.key !== "needs") reviewCell.push(el("div", { class: "hint", text: (r.last_review.by ? "by " + r.last_review.by + ", " : "") + A.ago(r.last_review.at) }));
        tb.appendChild(el("tr", { class: st.key === "needs" ? "row-needs" : null }, [
          el("td", { class: "ck" }, [ck]),
          el("td", null, [el("div", { class: "who-cell", text: who }), el("div", { class: "hint", text: A.when(r.created_at) + " · " + r.device })]),
          el("td", null, reviewCell),
          el("td", { text: progressWords(r) }),
          el("td", { text: /^\d+$/.test(r.settings.magnification || "") ? r.settings.magnification + "%" : r.settings.magnification === "cant_read_print" ? "Can't read print" : "—" }),
          el("td", { text: r.settings.contrast ? THEMES[r.settings.contrast] || r.settings.contrast : "—" }),
          el("td", null, tags.length ? [el("div", { class: "tag-row" }, tags)] : [el("span", { class: "hint", text: "—" })]),
          el("td", null, [el("button", { type: "button", class: "btn" + (st.key === "needs" ? " primary" : ""), text: st.key === "needs" ? "Review" : "Open", "aria-label": (st.key === "needs" ? "Review" : "Open") + " the result from " + who + ", started " + A.when(r.created_at), onclick: function () { openCheck(r.id); } })]),
        ]));
      });
      if (!j.checks.length) tb.appendChild(el("tr", null, [el("td", { colspan: "8", class: "hint", text: j.total ? (show === "needs_review" ? "Nothing waiting for review." : "No results match this filter.") : "No screen checks yet." })]));
      $("totals").textContent = j.total + " test" + (j.total === 1 ? "" : "s") + " in all · " + j.counts.needs_review + " to review · " + j.counts.unfinished + " not finished (" + (j.counts.ended || 0) + " ended early, " + (j.counts.left || 0) + " left without ending) · " + j.counts.call + " asked for a call" + (j.avgMinutes != null ? " · about " + j.avgMinutes + " min to finish on average" : "");
      banner(j.counts.needs_review, show === "all" || show === "needs_review" ? oldest : null, show);
      A.setBadge("/admin/screen-checks/", j.counts.needs_review);
      if (A.refreshCheckBadge) A.refreshCheckBadge();
    }).catch(function (e) { $("totals").textContent = "⚠ " + e.message; });
  }
  function syncBulk() {
    $("del-selected").disabled = !selected.size;
    $("del-selected").textContent = selected.size ? "Delete selected (" + selected.size + ")" : "Delete selected";
    $("count").textContent = selected.size ? selected.size + " selected" : "";
  }
  $("f-show").addEventListener("change", function () { history.replaceState(null, "", "?show=" + this.value); loadList(); });
  $("sel-all").addEventListener("change", function () {
    var on = this.checked;
    [].forEach.call($("rows").querySelectorAll("input[type=checkbox]"), function (c) { c.checked = on; c.dispatchEvent(new Event("change")); });
  });

  // ---------------------------------------------------------------- one check
  function openCheck(id) {
    current = id; openedAt = Date.now();
    history.replaceState(null, "", location.pathname + location.search + "#" + id);
    $("list").hidden = true; $("detail").hidden = false; $("review-banner").hidden = true;
    $("detail-h").textContent = "Screen check";
    $("detail-body").textContent = "";
    $("detail-body").appendChild(A.loading("Loading this result…", true));
    api("GET", "/api/admin/checks/" + id).then(render).catch(function (e) { alert(e.message); });
  }
  // The colored box at the top of one request: reviewed or not, and by whom.
  function stateBox(c, review) {
    var st = reviewState(c.state, c.staff_status);
    var box = el("div", { class: "review-state " + st.key, id: "review-state" });
    var title, text;
    if (st.key === "needs") { title = "Not reviewed yet"; text = "Look at each recommendation below, choose Accept, Change or Reject, then press Save review."; }
    else if (st.key === "waiting") { title = "Not finished yet"; text = c.state === "left" ? "The person left before finishing. You can still review what they did." : "The person is still taking the check."; }
    else { title = (st.key === "closed" ? "Closed" : "Reviewed") + (review ? " by " + review.reviewer + " on " + A.when(review.created_at) : ""); text = "You can change the review and save it again at any time."; }
    box.appendChild(el("span", { class: "rb-icon", "aria-hidden": "true", text: st.key === "needs" ? "!" : st.key === "waiting" ? "…" : "✓" }));
    box.appendChild(el("div", { class: "rb-text" }, [el("strong", { text: title }), el("span", { text: text })]));
    return box;
  }
  function factCard(title, pairs) {
    var dl = el("dl", { class: "kv" });
    pairs.forEach(function (p) { if (p[1]) { dl.appendChild(el("dt", { text: p[0] })); dl.appendChild(el("dd", null, [p[1]])); } });
    return dl.children.length ? el("div", { class: "fact-card" }, [el("h3", { text: title }), dl]) : null;
  }
  function plural(n, word) { return n + " " + word + (n === 1 ? "" : "s"); }

  function render(j) {
    var c = j.check;
    $("list").hidden = true; $("detail").hidden = false; $("review-banner").hidden = true;
    var name = c.consent_contact && c.contact && c.contact.first_name ? c.contact.first_name : null;
    $("detail-h").textContent = (name ? "Vision test: " + name : "Vision test (name not given)") + (c.previous_check_id ? " · retake" : "");
    var body = $("detail-body"); body.textContent = "";
    body.appendChild(el("p", { class: "detail-sub", text: "Screen settings check started " + A.when(c.created_at) + (c.state === "finished" ? ", finished " + A.when(c.finished_at) : "") + "." }));
    body.appendChild(stateBox(c, j.reviews[0] || null));
    if (j.attention) body.appendChild(el("p", { class: "attention-box" }, [el("strong", { text: "⚠ Needs attention. " }), "Very large text or a magnifier, or the person struggled. See the notes on each setting below."]));

    var progress = c.state === "finished" ? "Finished" : c.state === "ended" ? "Ended early " + A.when(c.ended_at) : c.state_words || "Not finished";
    var contact = c.consent_contact && c.contact ? [c.contact.phone, c.contact.email].filter(Boolean).join(" · ") : null;
    var cards = [
      factCard("The person", [
        ["Name", name || "Not given"],
        ["Contact", contact || "None given"],
        ["Asked for a call", c.wants_call ? "Yes" : null],
        ["Age range", c.age_range ? c.age_range.replace("_plus", " or older").replace("_", "–") : null],
        ["ZIP", c.zip],
        ["Vision Assessment", c.assessment_session_id ? el("a", { href: "/admin/conversations/#" + c.assessment_session_id, text: "Open their conversation" }) : null],
      ]),
      factCard("Their goal and device", [
        ["Goal", c.goal || "Not given"],
        ["Device", c.device_words],
      ]),
      factCard("How the check went", [
        ["Progress", progress],
        ["Didn't reach", c.not_reached && c.not_reached.length ? c.not_reached.join(", ") : null],
        ["Changed on their own", c.change_words && c.change_words.length ? el("ul", null, c.change_words.map(function (w) { return el("li", { text: w }); })) : null],
        ["Code", c.code],
      ]),
    ].filter(Boolean);
    body.appendChild(el("div", { class: "fact-grid" }, cards));

    // Review form: one card per setting.
    var last = j.reviews[0] || null;
    var form = el("form", { id: "review-form", novalidate: true });
    form.appendChild(el("h3", { class: "section-h", text: "Recommendations (" + j.steps.length + ")" }));
    form.appendChild(el("p", { class: "hint", text: "What the check suggests for each setting. Accept it, change it, or reject it." }));
    j.steps.forEach(function (s, i) {
      var prev = last && last.decisions && last.decisions[s.setting];
      var fs = el("fieldset", { class: "review-set" }, [el("legend", null, [el("span", { class: "step-no", text: (i + 1) + "" }), s.name])]);
      fs.appendChild(el("p", { class: "rec-summary", text: s.summary }));
      if (s.flag_words && s.flag_words.length) fs.appendChild(el("p", { class: "noticed" }, [el("strong", { text: "Noticed: " }), s.flag_words.join("; ")]));
      fs.appendChild(el("p", { class: "hint", text: s.recommended_value == null ? "Not finished" : "Took " + plural(s.tries, "answer") + (s.duration_ms ? " and about " + plural(Math.max(1, Math.round(s.duration_ms / 1000)), "second") : "") }));
      var nm = "d-" + s.setting;
      var edit = el("input", { class: "inp", type: "text", id: nm + "-v", "aria-label": "Change " + s.name + " to", placeholder: "What should it be instead?", value: prev && prev.value ? prev.value : "" });
      var row = el("div", { class: "choice-row", role: "radiogroup", "aria-label": "Decision for " + s.name });
      [["accept", "Accept", "✓"], ["edit", "Change", "✎"], ["reject", "Reject", "✕"]].forEach(function (o) {
        var r = el("input", { type: "radio", name: nm, value: o[0], id: nm + "-" + o[0] });
        if (prev ? prev.decision === o[0] : o[0] === "accept" && s.recommended_value != null) r.checked = true;
        r.addEventListener("change", function () { edit.hidden = r.value !== "edit" || !r.checked; if (!edit.hidden) edit.focus(); });
        row.appendChild(el("label", { for: r.id, class: "choice choice-" + o[0] }, [r, el("span", { "aria-hidden": "true", class: "choice-icon", text: o[2] }), " " + o[1]]));
      });
      edit.hidden = !(prev && prev.decision === "edit");
      fs.appendChild(row); fs.appendChild(edit);
      form.appendChild(fs);
    });
    var wrap = el("div", { class: "save-box" });
    wrap.appendChild(el("h3", { class: "section-h", text: "Finish the review" }));
    wrap.appendChild(el("label", { class: "fl", for: "r-next", text: "Next steps" }));
    wrap.appendChild(el("textarea", { class: "inp", id: "r-next", rows: "3", placeholder: "For example: bring to Lion's Den for ZoomText at 2x on a 24-inch monitor" }, [last && last.next_steps ? last.next_steps : ""]));
    wrap.appendChild(el("label", { class: "fl", for: "r-notes", text: "Notes" }));
    wrap.appendChild(el("textarea", { class: "inp", id: "r-notes", rows: "3" }, [last && last.notes ? last.notes : ""]));
    wrap.appendChild(el("label", { class: "fl", for: "r-status", text: "Status after saving" }));
    var stSel = el("select", { class: "inp", id: "r-status", style: "max-width:320px" }, [["reviewed", "Reviewed"], ["closed", "Closed (nothing more to do)"], ["needs_review", "Still needs review"]].map(function (o) { return el("option", { value: o[0], text: o[1] }); }));
    if (c.staff_status === "closed") stSel.value = "closed";
    wrap.appendChild(stSel);
    var msg = el("p", { class: "hint", role: "status", id: "r-msg" });
    wrap.appendChild(el("p", { style: "margin-top:12px" }, [el("button", { type: "submit", class: "btn primary", text: "Save review" }), " ", msg]));
    form.appendChild(wrap);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var decisions = {};
      j.steps.forEach(function (s) {
        var r = form.querySelector('input[name="d-' + s.setting + '"]:checked');
        if (r) decisions[s.setting] = { decision: r.value, value: r.value === "edit" ? $("d-" + s.setting + "-v").value : null };
      });
      api("POST", "/api/admin/checks/" + c.id + "/review", { decisions: decisions, notes: $("r-notes").value, next_steps: $("r-next").value, staff_status: stSel.value, review_ms: Date.now() - openedAt })
        .then(function (r) {
          msg.className = "ok-text"; msg.textContent = "✓ Saved."; note.value = r.case_note; openedAt = Date.now(); /* a second save counts only the time since this one */
          c.staff_status = r.staff_status;
          var old = $("review-state"); if (old) old.replaceWith(stateBox(c, r.review));
          if (A.refreshCheckBadge) A.refreshCheckBadge();
        })
        .catch(function (err) { msg.className = "danger-text"; msg.textContent = "⚠ " + err.message; });
    });
    body.appendChild(form);

    // Case note
    body.appendChild(el("h3", { class: "section-h", text: "Case note" }));
    body.appendChild(el("p", { class: "hint", text: "Plain text to paste into Unitus or another case system. It updates when you save the review." }));
    var note = el("textarea", { class: "inp case-note", id: "case-note", rows: "12", readonly: true, "aria-label": "Case note" }, [j.case_note]);
    var copyMsg = el("span", { class: "hint", role: "status" });
    body.appendChild(note);
    body.appendChild(el("p", null, [el("button", { type: "button", class: "btn", text: "Copy case note", onclick: function () {
      (navigator.clipboard ? navigator.clipboard.writeText(note.value) : Promise.reject()).then(function () { copyMsg.textContent = " ✓ Copied."; }).catch(function () { note.select(); copyMsg.textContent = " Selected — press Ctrl+C or ⌘C to copy."; });
    } }), copyMsg]));

    // Earlier checks by the same person (same code): what changed.
    if (j.history.length) {
      body.appendChild(el("h3", { class: "section-h", text: "Other checks by this person" }));
      var mine = {}; j.steps.forEach(function (s) { mine[s.setting] = s.recommended_value; });
      var t = el("table", { class: "t" }, [el("caption", { class: "sr-only", text: "Earlier and later checks by the same person" }), el("thead", null, [el("tr", null, [el("th", { scope: "col", text: "Date" })].concat(Object.keys(NAMES).map(function (k) { return el("th", { scope: "col", text: NAMES[k] }); })))])]);
      var tb = el("tbody");
      j.history.forEach(function (h) {
        var vals = {}; h.steps.forEach(function (s) { vals[s.setting] = s.recommended_value; });
        tb.appendChild(el("tr", null, [el("td", { text: A.when(h.created_at) })].concat(Object.keys(NAMES).map(function (k) {
          var v = vals[k] == null ? "—" : vals[k];
          var changed = vals[k] != null && mine[k] != null && vals[k] !== mine[k];
          return el("td", { text: v + (changed ? " (now " + mine[k] + ")" : "") });
        }))));
      });
      t.appendChild(tb);
      body.appendChild(el("div", { class: "table-wrap" }, [t]));
    }

    // Past reviews
    if (j.reviews.length) {
      body.appendChild(el("h3", { class: "section-h", text: "Review history" }));
      body.appendChild(el("ul", null, j.reviews.map(function (r) { return el("li", { text: "Reviewed by " + r.reviewer + " on " + A.when(r.created_at) + (r.review_ms ? ", took about " + plural(Math.max(1, Math.round(r.review_ms / 60000)), "minute") : "") }); })));
    }
    $("detail-h").focus();
  }
  $("back").addEventListener("click", function () { current = null; history.replaceState(null, "", location.pathname + location.search); loadList(); });

  // ---------------------------------------------------------------- delete
  var pending = [];
  function askDelete(ids) {
    pending = ids.slice();
    var n = pending.length;
    $("del-title").textContent = n === 1 ? "Delete this screen check?" : "Delete " + n + " screen checks?";
    $("del-warning").textContent = "You are about to permanently delete " + (n === 1 ? "1 screen check" : n + " screen checks") + " with every answer, result, review and contact detail in " + (n === 1 ? "it" : "them") + ".";
    $("del-input").value = ""; $("del-go").disabled = true; $("del-error").hidden = true;
    var d = $("del-dialog"); if (d.showModal) d.showModal(); else d.setAttribute("open", "");
    $("del-input").focus();
  }
  function closeDelete() { var d = $("del-dialog"); if (d.close) d.close(); else d.removeAttribute("open"); }
  $("del-input").addEventListener("input", function () { $("del-go").disabled = this.value !== "DELETE"; });
  $("del-cancel").addEventListener("click", closeDelete);
  $("del-form").addEventListener("submit", function (e) {
    e.preventDefault();
    if ($("del-input").value !== "DELETE") return;
    $("del-go").disabled = true;
    api("POST", "/api/admin/checks/delete", { ids: pending, confirm: "DELETE" }).then(function (j) {
      closeDelete(); current = null;
      history.replaceState(null, "", location.pathname + location.search);
      loadList();
      setTimeout(function () { $("count").textContent = "✓ Deleted " + j.deleted + " check" + (j.deleted === 1 ? "" : "s") + "."; }, 400);
    }).catch(function (err) { $("del-error").textContent = "⚠ " + err.message; $("del-error").hidden = false; $("del-go").disabled = false; });
  });
  $("del-selected").addEventListener("click", function () { if (selected.size) askDelete(Array.from(selected)); });
  $("del-one").addEventListener("click", function () { if (current) askDelete([current]); });

  // ---------------------------------------------------------------- start
  var q = new URLSearchParams(location.search).get("show");
  if (q && [].some.call($("f-show").options, function (o) { return o.value === q; })) $("f-show").value = q;
  api("GET", "/api/admin/settings").then(function (r) { $("off-note").hidden = !!(r.settings.features && r.settings.features.screenCheck); }).catch(function () {});
  var deep = /^#([0-9a-f-]{36})$/.exec(location.hash);
  if (deep) openCheck(deep[1]); else loadList();
})();
