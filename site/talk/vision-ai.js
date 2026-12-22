/* The Vision Assessment by voice (/assessment/?ai=1): an AI voice agent talks
   with the person and drives the full-screen check through window.V360CheckAI
   (screen-check/check.js). The page decides what to show and the server
   scores every answer; the agent only talks, and is never told the phrase or
   picture being tested. Needs the /talk/ password (or an admin sign-in). */
(function () {
  "use strict";
  if (!/^\/assessment\/?$/.test(location.pathname) || !/(^|[?&])ai=1(&|$)/.test(location.search.slice(1))) return;
  document.body.classList.add("ai-mode");

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function api(method, path, body) {
    return fetch(path, { method: method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.error || ("HTTP " + r.status)); e.status = r.status; throw e; } return j; }); });
  }

  /* ---------- the bar at the top ---------- */
  var css = el("link"); css.rel = "stylesheet"; css.href = "/talk/vision-ai.css"; document.head.appendChild(css);
  var bar = el("section", "ai-bar"); bar.setAttribute("aria-label", "Voice assistant");
  var row = el("div", "ai-row");
  var start = el("button", "ai-btn ai-primary", "Start talking"); start.type = "button";
  var mute = el("button", "ai-btn", "Mute my microphone"); mute.type = "button"; mute.hidden = true; mute.setAttribute("aria-pressed", "false");
  var state = el("p", "ai-state", "Loading\u2026"); state.setAttribute("role", "status");
  var cam = el("button", "ai-btn", "Check my distance with the camera"); cam.type = "button"; cam.setAttribute("aria-pressed", "false");
  row.appendChild(start); row.appendChild(mute); row.appendChild(cam); row.appendChild(state);
  var dist = el("p", "ai-dist"); dist.setAttribute("role", "status"); dist.hidden = true;
  var lock = el("form", "ai-lock"); lock.hidden = true;
  var lbl = el("label", null, "Password for the voice test"); lbl.htmlFor = "ai-pw";
  var pw = el("input", "ai-input"); pw.id = "ai-pw"; pw.type = "password"; pw.autocomplete = "current-password"; pw.maxLength = 200;
  var go = el("button", "ai-btn ai-primary", "Open"); go.type = "submit";
  var lockMsg = el("p", "ai-msg"); lockMsg.setAttribute("role", "alert");
  lock.appendChild(lbl); lock.appendChild(pw); lock.appendChild(go); lock.appendChild(lockMsg);
  var cap = el("p", "ai-caption"); cap.setAttribute("aria-live", "off");
  var you = el("p", "ai-you"); you.hidden = true;
  bar.appendChild(row); bar.appendChild(dist); bar.appendChild(lock); bar.appendChild(cap); bar.appendChild(you);
  document.body.insertBefore(bar, document.body.firstChild);
  start.disabled = true;

  /* ---------- the assistant's words, lit up as they're spoken ---------- */
  var words = [], spans = [], idx = 0, timers = [], aligned = false, pace = null, mode = "";
  function norm(w) { return String(w).toLowerCase().replace(/[^a-z0-9']/g, ""); }
  function clearTimers() { timers.forEach(clearTimeout); timers = []; if (pace) { clearInterval(pace); pace = null; } }
  function light(i) { spans.forEach(function (s, j) { s.classList.toggle("now", j === i); }); }
  function showWords(text) {
    clearTimers(); aligned = false; idx = 0;
    words = String(text).split(/\s+/).filter(Boolean); spans = [];
    cap.textContent = "";
    words.forEach(function (w, i) { var s = el("span", "w", w); spans.push(s); cap.appendChild(s); if (i < words.length - 1) cap.appendChild(document.createTextNode(" ")); });
    if (mode === "speaking") paceWords();
  }
  function paceWords() { if (aligned || pace || !spans.length) return; pace = setInterval(function () { if (idx >= spans.length) { clearInterval(pace); pace = null; return; } light(idx++); }, 385); }
  function onAlignment(a) {
    a = a && (a.alignment || a);
    if (!a || !a.chars || !a.char_start_times_ms) return;
    if (!aligned) { aligned = true; if (pace) { clearInterval(pace); pace = null; } }
    var word = "", at = null;
    function flush() {
      if (!word) return;
      var n = norm(word);
      for (var k = idx; k < Math.min(spans.length, idx + 6); k++) {
        if (norm(words[k]) === n || (n && norm(words[k]).indexOf(n) === 0)) { (function (i, t) { timers.push(setTimeout(function () { light(i); }, Math.max(0, t))); })(k, at); idx = k + 1; break; }
      }
      word = ""; at = null;
    }
    for (var i = 0; i < a.chars.length; i++) { var ch = a.chars[i]; if (/\s/.test(ch)) { flush(); continue; } if (at === null) at = a.char_start_times_ms[i]; word += ch; }
    flush();
  }

  /* ---------- face distance (camera, on the person's yes) ---------- */
  var distReady = new Promise(function (resolve) {
    if (window.V360Distance) return resolve(window.V360Distance);
    var s = el("script"); s.src = "/talk/distance.js"; s.onload = function () { resolve(window.V360Distance); }; s.onerror = function () { resolve(null); };
    document.head.appendChild(s);
  });
  var DIST_TEXT = {
    starting: "Turning on the camera\u2026",
    no_face: "The camera can't see your eyes. Face the screen.",
    not_allowed: "The camera isn't allowed in this browser. That's fine: sit about an arm's length away.",
    no_camera: "No camera found. That's fine: sit about an arm's length away.",
    unavailable: "The distance check couldn't start. That's fine: sit about an arm's length away."
  };
  function showDist(l) {
    var on = l.status !== "off";
    cam.setAttribute("aria-pressed", String(on && ["not_allowed", "no_camera", "unavailable"].indexOf(l.status) < 0));
    cam.textContent = cam.getAttribute("aria-pressed") === "true" ? "Turn the camera off" : "Check my distance with the camera";
    dist.hidden = !on;
    if (l.status === "ok") dist.textContent = "Your face is " + l.words + " from the screen. " + (l.advice === "good" ? "That's just right." : l.advice === "back" ? "Move back a little (about two feet is right)." : "Move a little closer (about two feet is right).") + " The video stays on this device.";
    else dist.textContent = DIST_TEXT[l.status] || "";
  }
  distReady.then(function (D) { if (D) D.onChange(showDist); else cam.hidden = true; });
  cam.addEventListener("click", function () {
    distReady.then(function (D) { if (!D) return; if (cam.getAttribute("aria-pressed") === "true") D.stop(); else D.start(); });
  });
  window.addEventListener("pagehide", function () { if (window.V360Distance) window.V360Distance.stop(); });

  /* ---------- the agent's tools ---------- */
  var B = function () { return window.V360CheckAI; };
  function asText(o) { return JSON.stringify(o); }
  var tools = {
    get_screen: function () { return B() ? asText(B().info()) : "The page is still loading. Try again in a moment."; },
    give_answer: function (p) { return B().answer(p && p.person_said).then(asText); },
    press_button: function (p) { return B().press(p && p.label).then(asText); },
    camera_distance: function (p) {
      return distReady.then(function (D) {
        if (!D) return asText({ status: "unavailable" });
        if (p && p.action === "stop") { D.stop(); return asText({ status: "off" }); }
        return D.check().then(function (l) { showDist(l); return asText({ status: l.status, words: l.words, advice: l.advice }); });
      });
    },
    set_display: function (p) {
      var patch = {};
      if (p && /^(standard|dark|high|blue)$/.test(p.colors || "")) patch.theme = p.colors;
      if (p && /^(100|125|150|200|300|400)$/.test(String(p.text_size || ""))) patch.textSize = String(p.text_size);
      if (!Object.keys(patch).length) return "Nothing changed.";
      B().display(patch);
      return "Done.";
    }
  };

  /* ---------- start and stop ---------- */
  var conv = null, muted = false;
  function setState(t) { state.textContent = t; }
  function stopped(msg) { conv = null; start.textContent = "Start talking"; start.disabled = false; mute.hidden = true; clearTimers(); setState(msg); }
  function callbacks() {
    return {
      clientTools: tools,
      onConnect: function () { setState("Connected. The assistant will start talking."); mute.hidden = false; },
      onDisconnect: function () { stopped("The conversation ended. Your results so far are saved."); },
      onError: function (m) { setState("Problem: " + m); },
      onModeChange: function (m) {
        var was = mode; mode = m.mode; bar.setAttribute("data-mode", mode);
        if (mode === "speaking" && was !== "speaking") paceWords();
        if (mode !== "speaking") { clearTimers(); spans.forEach(function (s) { s.classList.remove("now"); }); }
        if (conv) setState(mode === "speaking" ? "The assistant is talking. You can interrupt any time." : "Listening\u2026");
      },
      onAudioAlignmentPlayback: onAlignment,
      onMessage: function (m) {
        var mine = m.role === "user" || m.source === "user";
        var text = String(m.message || ""); if (!text) return;
        if (mine) { you.hidden = false; you.textContent = "You said: " + text; } else showWords(text);
      }
    };
  }
  function loadLib() {
    if (window.ElevenLabsClient) return Promise.resolve();
    return new Promise(function (resolve, reject) { var s = el("script"); s.src = "/talk/vendor/elevenlabs-client.js"; s.onload = resolve; s.onerror = function () { reject(new Error("The voice library didn't load.")); }; document.head.appendChild(s); });
  }
  function begin() {
    start.disabled = true;
    setState("Checking the microphone\u2026");
    var md = navigator.mediaDevices;
    (md && md.getUserMedia ? md.getUserMedia({ audio: true }).then(function (s) { s.getTracks().forEach(function (t) { t.stop(); }); }) : Promise.reject(new Error("No microphone access in this browser.")))
      .then(function () { setState("Connecting\u2026"); return Promise.all([api("POST", "/api/talk/session", { agent: "vision" }), loadLib()]); })
      .then(function (r) {
        var s = r[0], C = window.ElevenLabsClient.Conversation, base = callbacks();
        var ws = function (err) { if (!s.signedUrl) throw err; return C.startSession(Object.assign({ signedUrl: s.signedUrl, connectionType: "websocket" }, base)); };
        return (s.token ? C.startSession(Object.assign({ conversationToken: s.token, connectionType: "webrtc" }, base)).catch(ws) : ws(new Error("no token")));
      })
      .then(function (c) { conv = c; start.textContent = "End conversation"; start.disabled = false; })
      .catch(function (e) { stopped("Couldn't start: " + (e && e.message || e)); });
  }
  start.addEventListener("click", function () {
    if (conv) { var c = conv; start.disabled = true; c.endSession().catch(function () {}).then(function () { stopped("You ended the conversation. Your results so far are saved."); }); return; }
    begin();
  });
  mute.addEventListener("click", function () { if (!conv) return; muted = !muted; conv.setMicMuted(muted); mute.setAttribute("aria-pressed", String(muted)); mute.textContent = muted ? "Unmute my microphone" : "Mute my microphone"; });
  window.addEventListener("pagehide", function () { if (conv) try { conv.endSession(); } catch (e) {} });

  /* ---------- the password ---------- */
  function ready() { lock.hidden = true; start.disabled = false; setState("Press Start talking. The assistant will guide you through the check."); }
  api("GET", "/api/talk/status").then(function (j) {
    if (j.unlocked) return ready();
    if (!j.configured) { setState("The voice version isn't switched on yet."); return; }
    lock.hidden = false; setState("Enter the password to use the voice version."); pw.focus();
  }).catch(function () { setState("Couldn't reach the server. Reload to try again."); });
  lock.addEventListener("submit", function (e) {
    e.preventDefault();
    lockMsg.textContent = "Checking\u2026";
    api("POST", "/api/talk/unlock", { password: pw.value }).then(function () { pw.value = ""; lockMsg.textContent = ""; ready(); start.focus(); })
      .catch(function (err) { lockMsg.textContent = err.message; pw.select(); });
  });
})();
