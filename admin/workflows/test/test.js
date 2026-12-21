/* Full-screen test: the steps. Read-only. Lays out the Vision Assessment's
   full-screen test in order from GET /api/admin/test-flow, which builds it
   from the same scoring code and wording file the live test runs. */
(function () {
  "use strict";
  var A = window.V360Admin, el = A.el;
  var root = document.getElementById("flow");
  var PARTS = { before: "Before the tests", test: "The tests", after: "After the tests" };
  var KIND = { everyday: "Everyday", numbers: "Numbers", labels: "Labels and signs", places: "Names and places", any: "Other" };

  function list(items) { return el("ul", null, items.map(function (t) { return el("li", { text: t }); })); }

  function editCard(f) {
    return el("section", { class: "card", "aria-labelledby": "edit-h" }, [
      el("h2", { id: "edit-h", text: "What can be changed, and where" }),
      el("dl", { class: "tf-edit" }, [
        el("dt", { text: "Wording: every spoken line and the reading phrases" }),
        el("dd", null, [document.createTextNode("Kept in "), el("code", { text: f.files.wording }), document.createTextNode(". Safe to change without touching how the test works, but it isn't editable here yet: ask Claude, or edit the file on GitHub. Each line below shows its name in small grey text so you can point to it.")]),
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

  function linesTable(lines) {
    var shown = lines.filter(function (l) { return l.text; });
    if (!shown.length) return null;
    return el("table", { class: "tf-lines" }, [
      el("caption", { class: "sr-only", text: "What the voice says" }),
      el("tbody", null, shown.map(function (l) {
        return el("tr", null, [el("th", { scope: "row" }, [document.createTextNode(l.when), el("code", { text: l.key })]), el("td", { text: "“" + l.text + "”" })]);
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
        el("div", { class: "tf-devices" }, Object.keys(byKind).map(function (k) {
          return el("div", null, [el("strong", { text: KIND[k] || k }), list(byKind[k])]);
        }))
      ]),
      el("section", { class: "card", id: "anytime", "aria-labelledby": "any-h" }, [
        el("h2", { id: "any-h", text: "What people can say at any time" }),
        el("table", { class: "tf-lines" }, [el("tbody", null, f.commands.map(function (c) { return el("tr", null, [el("th", { scope: "row", text: c[0] }), el("td", { text: c[1] })]); }))]),
        el("details", null, [
          el("summary", { text: "The voice's replies to those (" + f.anytime.length + ")" }),
          el("table", { class: "tf-lines" }, [el("tbody", null, f.anytime.map(function (l) { return el("tr", null, [el("th", { scope: "row" }, [el("code", { text: l.key })]), el("td", { text: "“" + l.text + "”" })]); }))])
        ])
      ])
    ];
  }

  function render(f) {
    root.textContent = "";
    var jump = el("nav", { class: "card", "aria-label": "Jump to a step" }, [
      el("ul", { class: "tf-jump" }, f.stages.map(function (s, i) { return el("li", null, [el("a", { href: "#stage-" + s.id, text: (i + 1) + ". " + s.name })]); }).concat([
        el("li", null, [el("a", { href: "#phrases", text: "Phrases" })]),
        el("li", null, [el("a", { href: "#anytime", text: "Say any time" })])
      ]))
    ]);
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
    extras(f).forEach(function (n) { root.appendChild(n); });
  }

  A.api("GET", "/api/admin/test-flow").then(render).catch(function (e) {
    root.textContent = "";
    root.appendChild(el("p", { class: "note", role: "alert", text: "Couldn't load the steps: " + (e && e.message || "error") + ". Reload the page to try again." }));
  });
})();
