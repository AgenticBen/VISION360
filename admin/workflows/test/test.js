/* Full-screen test: the steps. Read-only. Lays out the Vision Assessment's
   full-screen test in order from GET /api/admin/test-flow, which builds it
   from the same scoring code and wording file the live test runs. */
(function () {
  "use strict";
  var A = window.V360Admin, el = A.el;
  var root = document.getElementById("flow");
  var PARTS = { before: "Before the tests", test: "The tests", after: "After the tests" };
  var flow = null, wording = null, editing = false, edits = {}, phrases = null;
  var KIND = { everyday: "Everyday", numbers: "Numbers", labels: "Labels and signs", places: "Names and places", any: "Other" };

  function list(items) { return el("ul", null, items.map(function (t) { return el("li", { text: t }); })); }

  function editCard(f) {
    return el("section", { class: "card", "aria-labelledby": "edit-h" }, [
      el("h2", { id: "edit-h", text: "What can be changed, and where" }),
      el("dl", { class: "tf-edit" }, [
        el("dt", { text: "Wording: every spoken line and the reading phrases" }),
        el("dd", null, [document.createTextNode("Kept in "), el("code", { text: f.files.wording }), document.createTextNode(". Safe to change without touching how the test works. Press Edit wording above to change it here; publishing goes live after the automatic checks, like a workflow.")]),
        el("dt", { text: "Order of the tests, sizes, and how each test decides" }),
        el("dd", null, [document.createTextNode("Code, in "), el("code", { text: f.files.rules }), document.createTextNode(". Changing these changes results, so they go through a code change and its tests.")]),
        el("dt", { text: "Screen titles and buttons" }),
        el("dd", null, [document.createTextNode("Code, in "), el("code", { text: f.files.screens }), document.createTextNode(".")])
      ]),
      el("p", { class: "hint", text: "Wording version " + (f.version == null ? "unknown" : f.version) + (f.status ? " · " + f.status + " (not yet signed off by Lions Services)" : "") })
    ]);
  }

  function deviceCard(f) {
    return el("section", { class: "card", "aria-labelledby": "dev-h" }, [
      el("h2", { id: "dev-h", text: "Which tests each person gets" }),
      el("div", { class: "tf-devices" }, f.devices.map(function (d) {
        return el("div", null, [el("strong", { text: d.label }), el("ol", null, d.tests.map(function (t) { return el("li", { text: t }); }))]);
      }))
    ]);
  }

  // A spoken line: quoted text, or a text box while editing.
  function lineCell(key, text) {
    if (!editing) return el("td", { text: "“" + text + "”" });
    var v = Object.prototype.hasOwnProperty.call(edits, key) ? edits[key] : (wording.say[key] != null ? wording.say[key] : text);
    var ta = el("textarea", { class: "inp tf-ta", id: "line-" + key, "data-key": key, rows: String(Math.min(6, Math.max(2, Math.ceil(v.length / 70)))), "aria-label": "Spoken line " + key });
    ta.value = v;
    ta.addEventListener("input", function () { if (ta.value === wording.say[key]) delete edits[key]; else edits[key] = ta.value; ta.classList.toggle("changed", ta.value !== wording.say[key]); syncBar(); });
    if (v !== wording.say[key]) ta.classList.add("changed");
    return el("td", null, [ta, el("p", { class: "danger-text tf-err", id: "err-" + key, role: "alert", hidden: true })]);
  }

  function linesTable(lines) {
    var shown = lines.filter(function (l) { return l.text; });
    if (!shown.length) return null;
    return el("table", { class: "tf-lines" }, [
      el("caption", { class: "sr-only", text: "What the voice says" }),
      el("tbody", null, shown.map(function (l) {
        return el("tr", null, [el("th", { scope: "row" }, [document.createTextNode(l.when), el("code", { text: l.key })]), lineCell(l.key, l.text)]);
      }))
    ]);
  }

  function sizes(s) {
    if (!s.sizes) return null;
    var kids = [el("h4", { text: "Sizes, smallest to biggest" }),
      el("p", { class: "tf-sizes", "aria-label": "Sizes in pixels" }, s.sizes.map(function (px) {
        return el("span", { class: "chip" + (px === s.start ? " sky" : ""), text: px + "px" + (px === s.start ? " (starts here)" : "") });
      }))];
    (s.examples || []).forEach(function (ex) {
      kids.push(el("div", { class: "tf-run" }, [
        el("p", null, [el("strong", { text: "Example: " + ex.label + ". " }), el("span", { class: "hint", text: ex.shown.length + " tries" })]),
        el("p", { class: "tf-sizes" }, ex.shown.map(function (t) {
          return el("span", { class: "chip " + (t.right ? "ok" : "bad"), text: t.px + "px " + (t.right ? "✓ right" : "✗ missed") });
        })),
        el("p", { class: "hint", text: "Result: " + ex.result })
      ]));
    });
    if (s.id === "magnification") {
      kids.push(el("details", null, [
        el("summary", { text: "Show each size at its real size" }),
        el("div", { class: "tf-real" }, s.sizes.slice().reverse().map(function (px) {
          return el("p", null, [el("span", { class: "hint", text: px + "px " }), el("span", { style: "font-size:" + px + "px", text: "pay the bill" })]);
        }))
      ]));
    }
    return el("div", null, kids);
  }

  function stage(s, n) {
    var kids = [
      el("h3", { id: "step-" + s.id }, [el("span", { class: "tf-n", text: String(n) }), document.createTextNode(s.name), el("span", { class: "chip", text: s.who })]),
      el("p", { class: "muted", style: "margin:0" }, [el("strong", { text: "On screen: " }), document.createTextNode(s.screens.map(function (t) { return "“" + t + "”"; }).join(", then "))]),
      s.buttons && s.buttons.length ? el("p", { class: "muted", style: "margin:4px 0 0" }, [el("strong", { text: "Choices: " }), document.createTextNode(s.buttons.join(" · "))]) : null,
      el("h4", { text: "The voice says" }),
      linesTable(s.lines) || el("p", { class: "hint", text: "Nothing spoken." }),
      s.how && s.how.length ? el("h4", { text: s.part === "test" ? "How it decides" : "What happens" }) : null,
      s.how && s.how.length ? list(s.how) : null,
      s.pairs ? el("h4", { text: "Pairs shown (left, right)" }) : null,
      s.pairs ? list(s.pairs.map(function (p) { return p[0] + "  vs  " + p[1]; })) : null,
      sizes(s)
    ];
    return el("li", { class: "card tf-step", id: "stage-" + s.id }, kids);
  }

  function extras(f) {
    var byKind = {};
    f.phrases.forEach(function (p) { (byKind[p.kind] = byKind[p.kind] || []).push(p.text); });
    return [
      el("section", { class: "card", id: "phrases", "aria-labelledby": "ph-h" }, [
        el("h2", { id: "ph-h", text: "Reading phrases (" + f.phrases.length + ")" }),
        el("p", { class: "hint", text: "The reading test takes turns between these kinds, in a different order for each person. Pictures: " + f.pictures.join(", ") + "." }),
        editing ? phraseEditor() : el("div", { class: "tf-devices" }, Object.keys(byKind).map(function (k) {
          return el("div", null, [el("strong", { text: KIND[k] || k }), list(byKind[k])]);
        }))
      ]),
      el("section", { class: "card", id: "anytime", "aria-labelledby": "any-h" }, [
        el("h2", { id: "any-h", text: "What people can say at any time" }),
        el("table", { class: "tf-lines" }, [el("tbody", null, f.commands.map(function (c) { return el("tr", null, [el("th", { scope: "row", text: c[0] }), el("td", { text: c[1] })]); }))]),
        el("details", editing ? { open: true } : null, [
          el("summary", { text: "The voice's replies to those (" + f.anytime.length + ")" }),
          el("table", { class: "tf-lines" }, [el("tbody", null, f.anytime.map(function (l) { return el("tr", null, [el("th", { scope: "row" }, [el("code", { text: l.key })]), lineCell(l.key, l.text)]); }))])
        ])
      ])
    ];
  }

  // Phrases while editing: one box per phrase, grouped by kind.
  function phraseEditor() {
    var box = el("div", { class: "tf-devices" });
    function draw() {
      box.textContent = "";
      (wording.kinds || Object.keys(KIND)).forEach(function (k) {
        var col = el("div", null, [el("strong", { id: "kind-" + k, text: KIND[k] || k })]);
        var ul = el("ul", { class: "tf-phr", "aria-labelledby": "kind-" + k });
        phrases.forEach(function (p, i) {
          if (p.kind !== k) return;
          var inp = el("input", { class: "inp", type: "text", maxlength: "40", value: p.text, "aria-label": (KIND[k] || k) + " phrase" });
          inp.value = p.text;
          inp.addEventListener("input", function () { p.text = inp.value; syncBar(); });
          var rm = el("button", { type: "button", class: "btn", text: "Remove", "aria-label": "Remove " + (p.text || "this phrase") });
          rm.addEventListener("click", function () { phrases.splice(i, 1); draw(); syncBar(); });
          ul.appendChild(el("li", null, [inp, rm]));
        });
        var add = el("button", { type: "button", class: "btn", text: "+ Add a phrase" });
        add.addEventListener("click", function () { phrases.push({ text: "", kind: k }); draw(); syncBar(); var all = ul.parentNode.querySelectorAll("input"); if (all.length) all[all.length - 1].focus(); });
        col.appendChild(ul); col.appendChild(add);
        box.appendChild(col);
      });
    }
    draw();
    return el("div", null, [el("p", { class: "hint", text: "Keep each phrase to 2 to 4 short words. Numbers phrases need digits (like $12 or 3:30). A phrase can't sound like a command such as \"bigger\" or \"go back\"." }), box]);
  }

  function phrasesChanged() {
    var now = phrases.filter(function (p) { return p.text.trim(); }).map(function (p) { return { text: p.text.trim(), kind: p.kind }; });
    return JSON.stringify(now) !== JSON.stringify(wording.phrases);
  }
  function changes() { return Object.keys(edits).length + (phrasesChanged() ? 1 : 0); }
  function body() { var b = { say: edits }; if (phrasesChanged()) b.phrases = phrases.filter(function (p) { return p.text.trim(); }); return b; }

  function syncBar() {
    var n = changes();
    var c = document.getElementById("tf-count"); if (c) c.textContent = n ? n + (n === 1 ? " change" : " changes") + " not published" : "No changes yet";
    var pb = document.getElementById("tf-publish"); if (pb) pb.disabled = !n;
  }

  function showProblems(list) {
    [].forEach.call(document.querySelectorAll(".tf-err"), function (n) { n.hidden = true; n.textContent = ""; });
    var out = document.getElementById("tf-problems");
    out.textContent = "";
    if (!list || !list.length) { out.hidden = true; return; }
    out.hidden = false;
    out.appendChild(el("strong", { text: "Fix these first:" }));
    out.appendChild(el("ul", null, list.map(function (p) {
      var e = document.getElementById("err-" + p.where);
      if (e) { e.hidden = false; e.textContent = p.message; }
      return el("li", null, [e ? el("a", { href: "#line-" + p.where, text: p.where }) : el("span", { text: p.where === "phrases" || /^phrases\./.test(p.where) ? "Phrases" : p.where }), document.createTextNode(": " + p.message)]);
    })));
    out.focus();
  }

  function editBar() {
    var name = el("input", { class: "inp", id: "tf-name", type: "text", maxlength: "60", autocomplete: "name" });
    var note = el("input", { class: "inp", id: "tf-note", type: "text", maxlength: "300" });
    var pub = el("button", { type: "button", class: "btn primary", id: "tf-publish", text: "Publish wording", disabled: true });
    var chk = el("button", { type: "button", class: "btn", text: "Check" });
    var cancel = el("button", { type: "button", class: "btn", text: "Stop editing" });
    var status = el("p", { class: "hint", id: "tf-status", role: "status" });
    chk.addEventListener("click", function () {
      A.api("POST", "/api/admin/test-wording/check", body()).then(function (r) { showProblems(r.problems); status.textContent = r.problems.length ? "" : (r.changed.length ? "✓ Looks good. Ready to publish." : "Nothing changed yet."); }).catch(function (e) { status.textContent = e.message; });
    });
    pub.addEventListener("click", function () {
      if (!window.confirm("Publish this wording?\n\nIt goes to the live Vision Assessment once the automatic checks pass, usually in 3 to 5 minutes. You can change it back the same way.")) return;
      pub.disabled = true; status.textContent = "Publishing…";
      var b = body(); b.name = name.value; b.note = note.value;
      A.api("POST", "/api/admin/test-wording/publish", b).then(function (r) {
        edits = {}; editing = false; wording = null;
        render(flow);
        var n = document.getElementById("tf-done"); n.hidden = false;
        n.textContent = "✓ Wording v" + r.version + " published. " + (r.live || "") + " This page shows the new wording once it's live.";
        n.focus();
      }).catch(function (e) { pub.disabled = false; status.textContent = ""; if (e.body && e.body.details) showProblems(e.body.details); else status.textContent = e.message; });
    });
    cancel.addEventListener("click", function () {
      if (changes() && !window.confirm("Drop your unpublished changes?")) return;
      edits = {}; editing = false; render(flow);
    });
    return el("section", { class: "card tf-bar", "aria-label": "Publish wording" }, [
      el("p", { style: "margin:0" }, [el("strong", { id: "tf-count", text: "No changes yet" })]),
      el("div", { class: "tf-bar-row" }, [
        el("div", null, [el("label", { class: "fl", for: "tf-name", text: "Your name" }), name]),
        el("div", { style: "flex:1" }, [el("label", { class: "fl", for: "tf-note", text: "What changed and why (optional)" }), note]),
        chk, pub, cancel
      ]),
      el("div", { class: "note", id: "tf-problems", tabindex: "-1", hidden: true }),
      status
    ]);
  }

  function startEditing() {
    A.api("GET", "/api/admin/test-wording").then(function (w) {
      wording = w; editing = true; edits = {};
      phrases = (w.phrases || []).map(function (p) { return { text: p.text, kind: p.kind }; });
      render(flow);
      var first = document.querySelector(".tf-ta"); if (first) first.focus();
    }).catch(function (e) { alert(e.message); });
  }

  function render(f) {
    root.textContent = "";
    var jump = el("nav", { class: "card", "aria-label": "Jump to a step" }, [
      el("ul", { class: "tf-jump" }, f.stages.map(function (s, i) { return el("li", null, [el("a", { href: "#stage-" + s.id, text: (i + 1) + ". " + s.name })]); }).concat([
        el("li", null, [el("a", { href: "#phrases", text: "Phrases" })]),
        el("li", null, [el("a", { href: "#anytime", text: "Say any time" })])
      ]))
    ]);
    root.appendChild(el("p", { class: "note sky", id: "tf-done", tabindex: "-1", role: "status", hidden: true }));
    if (editing) {
      root.appendChild(el("p", { class: "note", text: "Editing the wording. Change any spoken line or reading phrase, then Publish at the bottom of the screen. Order, sizes and scoring stay as they are." }));
    } else {
      var eb = el("button", { type: "button", class: "btn primary", "data-tour": "edit-wording", text: "Edit wording" });
      eb.addEventListener("click", startEditing);
      root.appendChild(el("div", { class: "flow-actions", style: "margin-bottom:14px" }, [eb, el("span", { class: "hint", text: "Change what the voice says and the reading phrases. Publishing goes live after the automatic checks." })]));
    }
    root.appendChild(jump);
    root.appendChild(editCard(f));
    root.appendChild(deviceCard(f));
    var n = 0;
    ["before", "test", "after"].forEach(function (part) {
      var these = f.stages.filter(function (s) { return s.part === part; });
      if (!these.length) return;
      root.appendChild(el("h2", { class: "tf-part", text: PARTS[part] }));
      root.appendChild(el("ol", { class: "tf-steps", start: String(n + 1) }, these.map(function (s) { n++; return stage(s, n); })));
    });
    extras(f).forEach(function (x) { root.appendChild(x); });
    if (editing) { root.appendChild(editBar()); syncBar(); }
  }

  A.api("GET", "/api/admin/test-flow").then(function (f) { flow = f; render(f); }).catch(function (e) {
    root.textContent = "";
    root.appendChild(el("p", { class: "note", role: "alert", text: "Couldn't load the steps: " + (e && e.message || "error") + ". Reload the page to try again." }));
  });
})();
