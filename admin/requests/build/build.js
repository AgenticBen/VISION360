/* Admin › Change requests › Build dashboard: a live build log with nothing
   to load. Reads /api/admin/build-log (signed-in admins only): pull requests
   waiting for a go, merged ones by day, what the live site runs, change
   requests that need you, and the change log. Every value is set as text. */
(function () {
  "use strict";
  var A = window.V360Admin, el = A.el;
  var dash = document.getElementById("dash"), live = document.getElementById("live"), refresh = document.getElementById("refresh");
  var TZ = "America/New_York";

  function day(iso) { return new Date(iso).toLocaleDateString(undefined, { timeZone: TZ, weekday: "long", month: "short", day: "numeric" }); }
  function time(iso) { return new Date(iso).toLocaleTimeString(undefined, { timeZone: TZ, hour: "numeric", minute: "2-digit" }); }
  function short(sha) { return sha ? String(sha).slice(0, 7) : ""; }
  function prLink(p) { return el("a", { href: p.url, target: "_blank", rel: "noopener", text: "PR " + p.number + ": " + p.title }); }
  function stat(num, label) { return el("div", { class: "stat" }, [el("div", { class: "num", text: String(num) }), el("div", { class: "lbl", text: label })]); }
  function section(id, title, kids) { return el("section", { class: "card bd-panel", "aria-labelledby": id }, [el("h2", { id: id, text: title })].concat(kids)); }

  function render(d) {
    dash.textContent = "";
    var waiting = d.openPrs || [], needReq = d.requests.needsYou || [];

    // What needs you: PRs waiting for a go, and requests marked "needs you".
    if (waiting.length || needReq.length) {
      var box = el("section", { class: "bd-alert soft", "aria-labelledby": "bd-need-h" }, [
        el("h2", { id: "bd-need-h", text: (waiting.length + needReq.length) + " waiting on you" })
      ]);
      if (waiting.length) {
        box.appendChild(el("p", { text: "Changes built and checked, waiting for your go:" }));
        box.appendChild(el("ul", { class: "bd-list" }, waiting.map(function (p) {
          return el("li", {}, [prLink(p), el("span", { class: "upd", text: " · opened " + A.ago(p.created_at) + (p.draft ? " · draft" : "") })]);
        })));
      }
      if (needReq.length) {
        box.appendChild(el("p", {}, ["Change requests that need you (", el("a", { href: "/admin/requests/", text: "open Requests" }), "):"]));
        box.appendChild(el("ul", { class: "bd-list" }, needReq.map(function (r) { return el("li", { text: r.body }); })));
      }
      dash.appendChild(box);
    } else {
      dash.appendChild(el("p", { class: "bd-clear", text: "Nothing is waiting on you right now." }));
    }

    var merged = d.mergedPrs || [], now = Date.now();
    var week = merged.filter(function (p) { return now - new Date(p.merged_at).getTime() < 7 * 864e5; }).length;
    var today = day(new Date().toISOString());
    var todayN = merged.filter(function (p) { return day(p.merged_at) === today; }).length;
    dash.appendChild(el("div", { class: "grid stats bd-stats" }, [
      stat(todayN, "changes live today"),
      stat(week, "changes live in the last 7 days"),
      stat(waiting.length, "waiting for your go"),
      stat(d.requests.open, "open change requests")
    ]));

    if (!d.github.ok) dash.appendChild(el("p", { class: "note", role: "status", text: "GitHub didn't answer just now (" + d.github.error + "), so pull requests are missing. The change log below still shows." }));

    // Build log: merged PRs grouped by day, newest first.
    if (merged.length) {
      var kids = [el("p", { class: "src", text: "Every merged change, newest first. Merged changes go live on the site a minute or two later." })], cur = null, ol = null;
      merged.forEach(function (p) {
        var dd = day(p.merged_at);
        if (dd !== cur) { cur = dd; kids.push(el("h3", { class: "bd-day", text: dd })); ol = el("ol", { class: "bd-log" }); kids.push(ol); }
        var isLive = d.live.commit && p.sha && d.live.commit.indexOf(p.sha) === 0;
        ol.appendChild(el("li", { class: "success" }, [
          el("time", { datetime: p.merged_at, text: time(p.merged_at) }),
          el("span", {}, [prLink(p), isLive ? el("span", { class: "bd-chip done", text: "running on the live site now" }) : null])
        ]));
      });
      dash.appendChild(section("bd-log-h", "Build log", kids));
    }

    var log = d.changelog || [];
    if (log.length) {
      dash.appendChild(section("bd-cl-h", "Change log", [
        el("p", { class: "src" }, ["The newest 20 of the admin change log. ", el("a", { href: "/admin/changelog/", text: "See all of it" }), "."]),
        el("ol", { class: "bd-log" }, log.slice(0, 20).map(function (e) {
          return el("li", {}, [el("time", { datetime: e.at, text: A.when(e.at) }), el("span", {}, [el("strong", { text: e.title }), e.summary ? el("span", { class: "upd", text: " · " + e.summary }) : null])]);
        }))
      ]));
    }
  }

  function load(fresh, quiet) {
    return A.api("GET", "/api/admin/build-log" + (fresh ? "?fresh=1" : "")).then(function (d) {
      render(d);
      live.textContent = "Live site is running " + (d.live.commit ? "commit " + short(d.live.commit) : "a local copy") + " · checked " + new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }).catch(function (e) {
      if (!quiet) { dash.textContent = ""; dash.appendChild(el("p", { class: "danger-text", role: "alert", text: "Couldn't load the build log: " + e.message })); }
    });
  }

  refresh.addEventListener("click", function () { refresh.disabled = true; live.textContent = "Checking…"; load(true).finally(function () { refresh.disabled = false; }); });
  load(false);
  setInterval(function () { if (!document.hidden) load(false, true); }, 60000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) load(false, true); });
})();
