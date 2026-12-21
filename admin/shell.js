/* Admin shell: the left sidebar on every admin page, plus small helpers the
   page scripts share (window.V360Admin). Load it first, synchronously, at the
   end of <body>. Pages put their content in <main class="admin-main">. */
(function () {
  "use strict";
  var ICONS = {
    dashboard: '<path d="M3 13h8V3H3zM13 21h8v-8h-8zM3 21h8v-6H3zM13 3v8h8V3z"/>',
    chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
    star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    flow: '<rect x="3" y="3" width="7" height="5" rx="1"/><rect x="14" y="16" width="7" height="5" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><path d="M6.5 8v5a2 2 0 0 0 2 2H14M10 5.5h4"/>',
    data: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
    money: '<path d="M12 2v20M17 6H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
    log: '<path d="M12 8v4l3 2"/><circle cx="12" cy="12" r="9"/>',
    plug: '<path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4"/>',
    back: '<path d="m15 18-6-6 6-6"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    collapse: '<path d="M4 6h16M4 12h10M4 18h16"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
    send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
    phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>'
  };
  var NAV = [
    { title: "Overview", items: [["/admin/", "Dashboard", "dashboard"], ["/admin/ai-beta/", "All AI beta", "spark"]] },
    { title: "People", items: [["/admin/callbacks/", "Call backs", "phone"], ["/admin/conversations/", "Conversations", "chat"], ["/admin/screen-checks/", "Vision test results", "eye"], ["/admin/emails/", "Email log", "mail"], ["/admin/outreach/", "Outreach", "send"], ["/admin/feedback/", "Feedback", "star"]] },
    { title: "Build", items: [["/admin/workflows/", "Workflows", "flow"], ["/admin/requests/", "Change requests", "target"], ["/admin/changelog/", "Change log", "log"]] },
    { title: "Settings", items: [["/admin/costs/", "Costs", "money"], ["/admin/settings/", "Settings & connectors", "plug"], ["/admin/data/", "Raw data", "data"]] }
  ];

  function svg(name) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || "") + "</svg>"; }
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === "text") n.textContent = v;
      else if (k === "html") n.innerHTML = v;
      else if (k === "class") n.className = v;
      else if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    });
    (kids || []).forEach(function (c) { if (c != null && c !== false) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return n;
  }
  /* Publishing and reverting need the publish key (the Claude connector key).
     It's asked for once and kept for this browser tab only. */
  var KEY = "v360-publish-key";
  function publishKey() { try { return sessionStorage.getItem(KEY) || ""; } catch (e) { return ""; } }
  function api(method, path, body, retried) {
    var headers = body ? { "Content-Type": "application/json" } : {};
    var k = publishKey();
    if (k && method !== "GET") headers["x-v360-key"] = k;
    return fetch(path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined, credentials: "same-origin", cache: "no-store" })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.status === 401 && j.code === "publish_key" && !retried) {
          var given = window.prompt((k ? "That key didn't work. " : "") + "Enter the publish key (the same key as the Claude connector):");
          if (given) { try { sessionStorage.setItem(KEY, given.trim()); } catch (e) {} return api(method, path, body, true); }
        }
        if (r.status === 401 && j.code === "signin") { location.href = "/admin/login/?next=" + encodeURIComponent(location.pathname + location.search); }
        if (!r.ok) { var e = new Error(j.error || ("HTTP " + r.status)); e.status = r.status; e.code = j.code; e.body = j; throw e; }
        return j;
      }); });
  }
  function when(iso) { return iso ? new Date(iso).toLocaleString(undefined, { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""; }
  function ago(iso) {
    if (!iso) return "";
    var s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return Math.round(s / 60) + "m ago";
    if (s < 86400) return Math.round(s / 3600) + "h ago";
    if (s < 86400 * 7) return Math.round(s / 86400) + "d ago";
    return new Date(iso).toLocaleDateString(undefined, { timeZone: "America/New_York", month: "short", day: "numeric" });
  }
  /* Two-click confirm (the CRM's "armed" pattern). */
  function confirm2(btn, armedLabel, fn) {
    var label = btn.textContent, timer;
    btn.addEventListener("click", function () {
      if (btn.classList.contains("armed")) { clearTimeout(timer); btn.classList.remove("armed"); btn.textContent = label; fn(); return; }
      btn.classList.add("armed"); btn.textContent = armedLabel;
      timer = setTimeout(function () { btn.classList.remove("armed"); btn.textContent = label; }, 3500);
    });
    return btn;
  }
  function norm(p) { return p.replace(/index\.html$/, ""); }
  /* Deepest matching link wins, so /admin/workflows/edit/ lights up Workflows, not Dashboard. */
  function activeHref() {
    var here = norm(location.pathname); if (here.slice(-1) !== "/") here += "/";
    var best = null;
    NAV.forEach(function (g) { g.items.forEach(function (it) {
      if (here === it[0] || (it[0] !== "/admin/" && here.indexOf(it[0]) === 0)) { if (!best || it[0].length > best.length) best = it[0]; }
    }); });
    return best || (here.indexOf("/admin/") === 0 ? "/admin/" : null);
  }
  function pageLabel() {
    var a = activeHref(), label = "Admin";
    NAV.forEach(function (g) { g.items.forEach(function (it) { if (it[0] === a) label = "Admin › " + it[1]; }); });
    return label;
  }

  var badges = {};
  function buildNav() {
    var active = activeHref();
    var nav = el("nav", { class: "sidebar", id: "admin-nav", "aria-label": "Admin" }, [
      el("a", { class: "sb-brand", href: "/admin/" }, [el("span", { class: "sb-logo" }, [el("img", { src: "/brand/eye.png", alt: "" })]), el("span", { class: "sb-name", html: "VISION 360<small>Lions Services · Admin</small>" })])
    ]);
    NAV.forEach(function (g) {
      var box = el("div", { class: "sb-group" }, [el("div", { class: "sb-group-title", text: g.title })]);
      g.items.forEach(function (it) {
        var a = el("a", { class: "sb-link", href: it[0], title: it[1], "aria-current": it[0] === active ? "page" : null, "data-href": it[0] });
        a.innerHTML = svg(it[2]);
        a.appendChild(el("span", { class: "sb-label", text: it[1] }));
        var b = el("span", { class: "sb-badge", hidden: true });
        a.appendChild(b);
        badges[it[0]] = b;
        box.appendChild(a);
      });
      nav.appendChild(box);
    });
    var collapse = el("button", { type: "button", class: "sb-collapse", title: "Collapse sidebar", html: svg("collapse") + '<span class="sb-label">Collapse</span>' });
    collapse.addEventListener("click", function () {
      document.body.classList.toggle("nav-collapsed");
      try { localStorage.setItem("v360-admin-nav", document.body.classList.contains("nav-collapsed") ? "collapsed" : "open"); } catch (e) {}
    });
    var back = el("a", { class: "sb-link", href: "/", title: "Public site home: pick Vision Assessment or Resource Assistant", html: svg("back") + '<span class="sb-label">Vision 360 home (public)</span>' });
    var out = el("button", { type: "button", class: "sb-collapse", title: "Sign out", html: svg("logout") + '<span class="sb-label">Sign out</span>' });
    out.addEventListener("click", function () {
      fetch("/api/admin/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", credentials: "same-origin" }).finally(function () { location.href = "/admin/login/"; });
    });
    nav.appendChild(el("div", { class: "sb-foot" }, [back, out, collapse]));
    return nav;
  }

  function setBadge(href, n, kind) {
    var b = badges[href]; if (!b) return;
    if (n) { b.textContent = n > 99 ? "99+" : String(n); b.hidden = false; b.className = "sb-badge" + (kind ? " " + kind : ""); }
    else b.hidden = true;
  }

  function mount() {
    try { if (localStorage.getItem("v360-admin-nav") === "collapsed") document.body.classList.add("nav-collapsed"); } catch (e) {}
    try { localStorage.setItem("v360-admin-seen", "1"); } catch (e) {}
    document.body.classList.add("admin");
    var layout = document.querySelector(".admin-layout");
    if (!layout) {
      layout = el("div", { class: "admin-layout" });
      var main = document.querySelector(".admin-main");
      document.body.insertBefore(layout, main);
      layout.appendChild(main);
    }
    var nav = buildNav();
    layout.insertBefore(nav, layout.firstChild);
    var bar = el("div", { class: "mobile-bar" }, [
      el("button", { type: "button", text: "☰ Menu", onclick: function () { document.body.classList.add("nav-open"); scrim.hidden = false; } }),
      el("strong", { text: pageLabel().replace("Admin › ", "") })
    ]);
    var scrim = el("div", { class: "nav-scrim", hidden: true, onclick: function () { document.body.classList.remove("nav-open"); scrim.hidden = true; } });
    document.body.insertBefore(bar, layout);
    // Keyboard users skip the menu (about 16 links) straight to the page.
    var mainEl = document.querySelector(".admin-main");
    if (mainEl) {
      if (!mainEl.id) mainEl.id = "main";
      mainEl.setAttribute("tabindex", "-1");
      document.body.insertBefore(el("a", { class: "skip-link", href: "#" + mainEl.id, text: "Skip to main content" }), document.body.firstChild);
    }
    document.body.appendChild(scrim);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && document.body.classList.contains("nav-open")) scrim.click(); });

    // Badges, all from one call: call backs waiting, open change requests,
    // unseen feedback, vision tests to review, unread change-log entries.
    // Refreshed every minute and when the tab comes back; the review count
    // also goes in the tab's title so it shows while the tab is in the background.
    var baseTitle = document.title.replace(/^\(\d+\+?\) /, "");
    var navBusy = false;
    function refreshNav() {
      if (navBusy) return;
      navBusy = true;
      api("GET", "/api/admin/nav").then(function (j) {
        setBadge("/admin/callbacks/", j.followups);
        setBadge("/admin/requests/", j.requestsOpen);
        var fseen = "", cseen = "";
        try { fseen = localStorage.getItem("v360-feedback-seen") || ""; cseen = localStorage.getItem("v360-changelog-seen") || ""; } catch (e) {}
        setBadge("/admin/feedback/", j.feedbackAt.filter(function (t) { return t > fseen; }).length, "sky");
        setBadge("/admin/changelog/", j.changelogAt.filter(function (t) { return t > cseen; }).length, "sky");
        var n = j.checksNeedsReview || 0;
        setBadge("/admin/screen-checks/", n);
        document.title = (n ? "(" + (n > 99 ? "99+" : n) + ") " : "") + baseTitle;
        reviewNotice(n);
      }).catch(function () {}).then(function () { navBusy = false; });
    }
    // A notice at the top of every other admin page while vision test results wait for
    // review. Dismissing it hides it until a new test result comes in.
    var NOTICE_KEY = "v360-review-notice-dismissed";
    function reviewNotice(n) {
      var main = document.querySelector(".admin-main");
      var box = document.getElementById("review-notice");
      var onRequests = activeHref() === "/admin/screen-checks/";
      var dismissed = 0; try { dismissed = Number(sessionStorage.getItem(NOTICE_KEY)) || 0; } catch (e) {}
      if (n < dismissed) { try { sessionStorage.setItem(NOTICE_KEY, String(n)); } catch (e) {} dismissed = n; }
      if (!n || onRequests || !main || n <= dismissed) { if (box) box.remove(); return; }
      var words = n === 1 ? "1 vision test needs review" : n + " vision tests need review";
      if (box) { box.querySelector("strong").textContent = words; return; }
      box = el("div", { class: "review-notice", id: "review-notice", role: "status" }, [
        el("span", { class: "rb-icon", "aria-hidden": "true", text: "!" }),
        el("strong", { text: words }),
        el("a", { class: "btn primary sm", href: "/admin/screen-checks/?show=needs_review", text: "Review now" }),
        el("button", { type: "button", class: "rn-close", "aria-label": "Hide this notice until a new test result comes in", text: "×", onclick: function () {
          try { sessionStorage.setItem(NOTICE_KEY, String(n)); } catch (e) {}
          box.remove();
        } })
      ]);
      main.insertBefore(box, main.firstChild);
    }
    refreshNav();
    setInterval(function () { if (!document.hidden) refreshNav(); }, 60000);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) refreshNav(); });
    window.V360Admin.refreshCheckBadge = refreshNav;
    window.V360Admin.refreshFollowupBadge = refreshNav;
  }

  /* The loading eye with visible text, announced politely. lg = a whole
     empty panel. row(tbody, cols) fills a table body with one loading row. */
  function loading(text, lg) {
    return el("p", { class: "hint", role: "status" }, [el("span", { class: "v360-loading" + (lg ? " v360-loading-lg" : "") }, [el("span", { class: "v360-eye", "aria-hidden": "true" }), el("span", { text: text || "Loading…" })])]);
  }
  function loadingRow(tbody, cols, text) {
    tbody.textContent = "";
    tbody.appendChild(el("tr", { class: "loading-row" }, [el("td", { colspan: String(cols) }, [loading(text, true)])]));
  }
  function setPublishKey(k) { try { if (k) sessionStorage.setItem(KEY, k.trim()); } catch (e) {} }
  window.V360Admin = { el: el, api: api, loading: loading, loadingRow: loadingRow, publishKey: publishKey, setPublishKey: setPublishKey, when: when, ago: ago, svg: svg, confirm2: confirm2, setBadge: setBadge, pageLabel: pageLabel, NAV: NAV };
  if (document.body) mount(); else document.addEventListener("DOMContentLoaded", mount);
})();
