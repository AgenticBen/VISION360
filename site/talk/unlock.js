/* The test page's password: checked on the server, which then sets a signed
   cookie for 12 hours. Nothing here knows the password. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  function show(unlocked) {
    $("lock").hidden = unlocked;
    $("talk-body").hidden = !unlocked;
    // Locked: leave focus at the top, so the note about the open tools is seen and read first.
    if (unlocked) $("start").focus();
  }
  fetch("/api/talk/status", { credentials: "same-origin" }).then(function (r) { return r.json(); }).then(function (j) {
    if (!j.configured) { $("not-ready").hidden = false; $("not-ready").textContent = "This test page isn't switched on yet."; return; }
    if (!j.voiceReady) { $("not-ready").hidden = false; $("not-ready").textContent = "The voice service isn't set up yet."; }
    show(!!j.unlocked);
  }).catch(function () { $("not-ready").hidden = false; $("not-ready").textContent = "Couldn't reach the server. Reload the page to try again."; });

  $("lock").addEventListener("submit", function (e) {
    e.preventDefault();
    var msg = $("lock-msg"); msg.textContent = "Checking\u2026";
    fetch("/api/talk/unlock", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: $("pw").value }) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (x.ok) { msg.textContent = ""; $("pw").value = ""; show(true); return; }
        msg.textContent = x.j.error || "That didn't work. Try again.";
        $("pw").select();
      }).catch(function () { msg.textContent = "Couldn't reach the server. Try again."; });
  });

  $("fullscreen").addEventListener("click", function () {
    var d = document;
    if (d.fullscreenElement) { d.exitFullscreen && d.exitFullscreen(); return; }
    var t = d.documentElement;
    if (t.requestFullscreen) t.requestFullscreen().catch(function () {});
  });
  document.addEventListener("fullscreenchange", function () { $("fullscreen").textContent = document.fullscreenElement ? "Leave full screen" : "Full screen"; });
})();
