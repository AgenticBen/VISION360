/* All AI beta: the browser side of the phone-call style assistant.

   ElevenLabs (window.ElevenLabsClient) handles the microphone, the voice and
   turn-taking. The agent changes this page only through "client tools" below.
   Every answer it proposes goes to our server first (/api/admin/ai-beta/*),
   which checks it against the workflow; only an accepted answer appears on
   the card. Nothing here is saved on the server, emailed or sent to staff. */
(function () {
  "use strict";
  var A = window.V360Admin;
  var $ = function (id) { return document.getElementById(id); };
  var stage = $("stage");

  var conv = null;          // the live ElevenLabs conversation
  var answers = [];         // [{questionId, kind, value, heard}] as the server accepted them
  var name = "";
  var confirmed = false;
  var lastResults = "";     // JSON of the last get_results, for the fact check
  var log = [];             // transcript and tool calls, for download
  var flagCount = 0;
  var muted = false;

  /* ---------- small helpers ---------- */
  function post(path, body) { return A.api("POST", "/api/admin/ai-beta/" + path, body || {}); }
  function setState(text) { $("state").textContent = text; }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }

  function addLog(kind, who, text, extra) {
    var item = { at: new Date().toISOString(), kind: kind, who: who, text: text };
    if (extra) item.extra = extra;
    log.push(item);
    var li = el("li");
    if (kind === "tool") { li.appendChild(el("span", "tool", who + " " + text)); if (extra && extra.bad) li.lastChild.classList.add("bad"); }
    else {
      li.appendChild(el("span", "who", who + ": "));
      li.appendChild(document.createTextNode(text));
      if (extra && extra.flags && extra.flags.length) li.appendChild(el("span", "flag", "Check this: " + extra.flags.join(", ")));
    }
    $("log").appendChild(li);
    $("log").scrollTop = $("log").scrollHeight;
    $("download").disabled = false;
  }

  // Phone numbers and prices the assistant said that weren't in the directory
  // results it was given (same rule as unverifiedFacts on the server).
  function unverified(text) {
    var known = lastResults.replace(/\D/g, "");
    var flags = [];
    (String(text).match(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g) || []).forEach(function (m) {
      if (known.indexOf(m.replace(/\D/g, "").slice(-10)) === -1) flags.push(m);
    });
    (String(text).match(/\$\s?\d[\d,.]*/g) || []).forEach(function (m) { if (lastResults.indexOf(m.replace(/\s/g, "")) === -1) flags.push(m); });
    return flags;
  }

  /* ---------- the answer card ---------- */
  function renderCard(rows, justSaved, open) {
    var ul = $("answers");
    ul.textContent = "";
    if (!rows.length) { ul.appendChild(el("li", "beta-empty", "Nothing yet.")); }
    rows.forEach(function (r) {
      var li = el("li", r.questionId === justSaved ? "just-saved" : "");
      li.appendChild(el("span", "q", r.label));
      li.appendChild(el("span", "v", r.value));
      if (r.heard) li.appendChild(el("span", "heard", "Heard: \u201c" + r.heard + "\u201d"));
      ul.appendChild(li);
    });
    if (open) $("left").textContent = open.length ? open.length + (open.length === 1 ? " question" : " questions") + " left." : "All questions answered.";
  }

  /* ---------- how the screen looks ---------- */
  var LOOK_SITE = { black_on_white: "standard", white_on_black: "dark", yellow_on_black: "high", white_on_blue: "blue" };
  var SIZE = { normal: "100", bigger: "150", big: "200", very_big: "300", biggest: "400" };
  var LOOK_WORDS = { black_on_white: "black text on white", white_on_black: "white text on black", yellow_on_black: "yellow text on black", black_on_yellow: "black text on yellow", white_on_blue: "white text on dark blue" };
  function applyLook(look, size) {
    var said = [];
    if (look && LOOK_WORDS[look]) { stage.setAttribute("data-look", look); said.push(LOOK_WORDS[look]); }
    if (size && SIZE[size]) { stage.setAttribute("data-size", SIZE[size]); said.push(size.replace("_", " ") + " text"); }
    // Carry the choice over to the public tools on this device.
    try {
      var patch = {};
      if (look && LOOK_SITE[look]) patch.theme = LOOK_SITE[look];
      if (size && SIZE[size]) patch.textSize = SIZE[size];
      if (window.V360Display && Object.keys(patch).length) window.V360Display.set(patch);
    } catch (e) {}
    try { localStorage.setItem("v360-ai-beta-look", JSON.stringify({ look: stage.getAttribute("data-look"), size: stage.getAttribute("data-size") })); } catch (e) {}
    return said;
  }
  (function restoreLook() {
    try {
      var s = JSON.parse(localStorage.getItem("v360-ai-beta-look") || "null");
      if (s && s.look && LOOK_WORDS[s.look]) stage.setAttribute("data-look", s.look);
      if (s && s.size && /^(100|125|150|200|300|400)$/.test(s.size)) stage.setAttribute("data-size", s.size);
    } catch (e) {}
  })();

  /* ---------- the agent's tools ---------- */
  function toolLog(name, params, result, bad) { addLog("tool", "\u2699 " + name, JSON.stringify(params || {}) + " \u2192 " + String(result).slice(0, 300), { bad: !!bad }); }

  var tools = {
    record_answer: function (params) {
      return post("answer", { answers: answers, call: params }).then(function (r) {
        if (!r.ok) { toolLog("record_answer", params, "refused: " + r.reason, true); return "Not saved. " + r.reason; }
        answers = r.answers;
        confirmed = false; // any change means the recap must be checked again
        renderCard(r.card, r.saved.questionId, r.open);
        var res = "Saved " + r.saved.questionId + " as " + r.saved.value + ". " + (r.open.length ? "Still open: " + r.open.join(", ") + "." : "Nothing left to ask: call show_recap.");
        toolLog("record_answer", params, res);
        return res;
      }).catch(function (e) { toolLog("record_answer", params, "error: " + e.message, true); return "Saving failed because of a connection problem. Ask the person to repeat that."; });
    },
    set_display: function (params) {
      var said = applyLook(params && params.colors, params && params.text_size);
      var res = said.length ? "Done. The screen now shows " + said.join(", ") + "." : "Nothing changed: use one of the listed colors or sizes.";
      toolLog("set_display", params, res);
      return res;
    },
    set_name: function (params) {
      name = String((params && params.name) || "").trim().slice(0, 40);
      var line = $("name-line");
      line.hidden = !name; line.textContent = name ? "Name: " + name : "";
      toolLog("set_name", params, "saved");
      return name ? "Saved." : "No name given.";
    },
    show_recap: function () {
      return post("recap", { answers: answers }).then(function (r) {
        renderCard(r.card, null, r.open);
        $("recap").hidden = false;
        $("recap").focus({ preventScroll: false });
        var res = "On screen now. " + r.card.map(function (x) { return x.label + ": " + x.value; }).join(". ") + "." + (r.open.length ? " Still open: " + r.open.join(", ") + "." : "");
        toolLog("show_recap", {}, res);
        return res;
      }).catch(function (e) { return "The list couldn't be shown (" + e.message + ")."; });
    },
    confirm_recap: function (params) {
      confirmed = true;
      $("recap").hidden = true;
      toolLog("confirm_recap", params, "confirmed");
      return "Confirmed. Now call get_results.";
    },
    get_results: function () {
      return post("results", { answers: answers, confirmed: confirmed, name: name }).then(function (r) {
        if (!r.ok) { toolLog("get_results", {}, "refused: " + r.reason, true); return r.reason; }
        lastResults = JSON.stringify(r.forAgent);
        renderResults(r.results);
        toolLog("get_results", {}, r.results.matches.length + " suggestions");
        return lastResults;
      }).catch(function (e) { toolLog("get_results", {}, "error: " + e.message, true); return "The suggestions couldn't be loaded. Say sorry and that Lions Services staff can help."; });
    },
    urgent_notice: function () {
      var text = "If your vision changed suddenly, or you have eye pain or flashes of light, please call your eye doctor or go to urgent care right away. If it's an emergency, call 911.";
      var box = $("urgent"); box.hidden = false; box.textContent = text;
      toolLog("urgent_notice", {}, "shown");
      return text;
    }
  };

  function renderResults(res) {
    var box = $("results"), ol = $("matches"), hand = $("handoffs");
    ol.textContent = ""; hand.textContent = "";
    $("results-why").textContent = res.shownBecause || "";
    res.matches.forEach(function (m) {
      var li = el("li");
      li.appendChild(el("span", "m-name", m.name));
      if (m.reasons && m.reasons[0]) li.appendChild(el("span", "m-why", m.reasons[0]));
      if (m.firstStep) li.appendChild(el("span", "m-step", "First step: " + m.firstStep));
      var c = m.contacts || {};
      var contact = el("span", "m-contact");
      if (c.general_phone) { var tel = el("a", null, c.general_phone); tel.href = "tel:" + c.general_phone.replace(/[^\d+]/g, ""); contact.appendChild(tel); }
      if (c.website && /^https:\/\//.test(c.website)) { if (contact.childNodes.length) contact.appendChild(document.createTextNode(" \u00b7 ")); var w = el("a", null, "Website"); w.href = c.website; w.rel = "noopener"; w.target = "_blank"; contact.appendChild(w); }
      if (contact.childNodes.length) li.appendChild(contact);
      ol.appendChild(li);
    });
    if (!res.matches.length) ol.appendChild(el("li", null, "No strong match in the directory. Lions Services staff can help."));
    (res.handoffs || []).forEach(function (h) { var p = el("p"); p.appendChild(el("strong", null, h.headline + " ")); p.appendChild(document.createTextNode(h.body || "")); hand.appendChild(p); });
    box.hidden = false;
    box.focus({ preventScroll: false });
  }

  /* ---------- buttons on the recap ---------- */
  $("recap-yes").addEventListener("click", function () {
    if (!conv) return;
    conv.sendUserMessage("Yes, the answers on the screen are right.");
  });
  $("recap-change").addEventListener("click", function () {
    if (!conv) return;
    conv.sendUserMessage("I'd like to change something in the list.");
  });

  /* ---------- typing instead of talking ---------- */
  $("type-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var box = $("type-box"), text = box.value.trim();
    if (!text || !conv) return;
    conv.sendUserMessage(text);
    box.value = "";
  });

  /* ---------- start and stop ---------- */
  function caption(who, text) { $("caption-who").textContent = who; $("caption-text").textContent = text; }

  function callbacks() {
    return {
      clientTools: tools,
      onConnect: function () { setState("Connected. Say hello, or wait for the assistant."); $("type-form").hidden = false; $("mute").hidden = false; },
      onDisconnect: function () { stopped("The conversation ended."); },
      onError: function (msg) { addLog("tool", "\u26a0 error", String(msg), { bad: true }); },
      onModeChange: function (m) { stage.setAttribute("data-mode", m.mode); if (conv) setState(m.mode === "speaking" ? "The assistant is talking. You can interrupt any time." : "Listening\u2026"); },
      onMessage: function (m) {
        var isUser = m.role === "user" || m.source === "user";
        var who = isUser ? "You" : "Assistant";
        var text = String(m.message || "");
        if (!text) return;
        var flags = isUser ? [] : unverified(text);
        if (flags.length) { flagCount += flags.length; $("flags").textContent = flagCount + " thing(s) to check."; }
        addLog("say", who, text, { flags: flags });
        caption(who === "You" ? "You said" : "Assistant", text);
      },
      onUnhandledClientToolCall: function (call) { addLog("tool", "\u26a0 unknown tool", JSON.stringify(call), { bad: true }); }
    };
  }

  function stopped(msg) {
    conv = null;
    $("start").textContent = "Start talking";
    $("start").disabled = false;
    $("mute").hidden = true;
    $("type-form").hidden = true;
    stage.removeAttribute("data-mode");
    setState(msg || "Stopped.");
  }

  // Three steps, each with its own message, so a failure says which one it was:
  // 1 the microphone (asked here first, then released), 2 our server and
  // ElevenLabs setup, 3 the voice connection itself. The raw error text is
  // always shown and kept in the transcript.
  function fail(step, err) {
    var raw = String((err && (err.message || err.name)) || err || "unknown error");
    var name = err && err.name ? err.name : "";
    var msg = raw;
    if (step === "mic") {
      if (name === "NotAllowedError" || name === "SecurityError") msg = "The browser said no to the microphone (" + name + "). If the address bar shows it allowed, this browser may block it for this page: try Chrome or Safari.";
      else if (name === "NotFoundError") msg = "No microphone was found (" + name + ").";
      else if (name === "NotReadableError") msg = "The microphone is busy in another app or tab (" + name + ").";
      else msg = "The microphone didn't start: " + raw;
    } else if (step === "server") msg = "Setup failed on the server: " + raw;
    else msg = "The voice connection failed: " + raw;
    stopped("Couldn't start. " + msg);
    addLog("tool", "\u26a0 start failed (" + step + ")", raw + (name ? " [" + name + "]" : ""), { bad: true });
  }

  function start() {
    if (!window.ElevenLabsClient) { setState("The voice library didn't load. Reload the page."); return; }
    $("start").disabled = true;
    answers = []; name = ""; confirmed = false; lastResults = "";
    renderCard([], null, null); $("left").textContent = ""; $("results").hidden = true; $("recap").hidden = true; $("urgent").hidden = true; $("name-line").hidden = true;
    addLog("tool", "\u25b6 start", new Date().toLocaleString() + " \u00b7 " + navigator.userAgent);
    setState("Checking the microphone\u2026");
    var md = navigator.mediaDevices;
    var micCheck = md && md.getUserMedia ? md.getUserMedia({ audio: true }).then(function (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); })
      : Promise.reject(Object.assign(new Error("This browser has no microphone access here (navigator.mediaDevices is missing)."), { name: "Unsupported" }));
    micCheck.then(function () {
      setState("Connecting\u2026");
      return post("session").catch(function (e) { e.step = "server"; throw e; });
    }, function (e) { e.step = "mic"; throw e; }).then(function (s) {
      var C = window.ElevenLabsClient.Conversation;
      var base = callbacks();
      function withWebSocket(err) {
        if (!s.signedUrl) throw err;
        addLog("tool", "\u2139 fallback", "WebRTC didn't connect (" + (err && err.message || err) + "), trying a websocket");
        return C.startSession(Object.assign({ signedUrl: s.signedUrl, connectionType: "websocket" }, base));
      }
      var p = s.token ? C.startSession(Object.assign({ conversationToken: s.token, connectionType: "webrtc" }, base)).catch(withWebSocket) : withWebSocket(new Error("no WebRTC token"));
      return p.then(function (c) {
        conv = c;
        $("start").textContent = "End conversation";
        $("start").disabled = false;
        addLog("tool", "\u2139 agent", s.agentId + " \u00b7 " + (s.llm || ""));
      }, function (e) { if (e && typeof e === "object") e.step = "voice"; throw e; });
    }).catch(function (e) { fail((e && e.step) || "voice", e); });
  }

  $("start").addEventListener("click", function () {
    if (conv) { var c = conv; $("start").disabled = true; c.endSession().catch(function () {}).then(function () { stopped("You ended the conversation."); }); return; }
    start();
  });
  $("mute").addEventListener("click", function () {
    if (!conv) return;
    muted = !muted;
    conv.setMicMuted(muted);
    $("mute").setAttribute("aria-pressed", String(muted));
    $("mute").textContent = muted ? "Unmute my microphone" : "Mute my microphone";
  });
  window.addEventListener("beforeunload", function () { if (conv) try { conv.endSession(); } catch (e) {} });

  /* ---------- transcript download ---------- */
  $("download").addEventListener("click", function () {
    var blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), name: name, answers: answers, confirmed: confirmed, log: log }, null, 2)], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "vision360-ai-beta-" + new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-") + ".json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  });

  /* ---------- setup card ---------- */
  function showSetup(j) {
    var dl = $("setup"); dl.textContent = "";
    function row(k, v) { dl.appendChild(el("dt", null, k)); dl.appendChild(el("dd", null, v)); }
    row("ElevenLabs key", j.keySet ? "Set in Vercel" : "Missing: add ELEVENLABS_API_KEY in Vercel");
    row("Agent", j.agent ? j.agent.id + " (" + j.agent.llm + ")" : "Made or updated when you press Start");
    row("Questions", String(j.questions) + " from the referral workflow");
  }
  A.api("GET", "/api/admin/ai-beta/status").then(showSetup).catch(function (e) { $("setup").textContent = "Couldn't load: " + e.message; });
  $("update-agent").addEventListener("click", function () {
    var b = $("update-agent"); b.disabled = true; $("setup-msg").textContent = "Updating\u2026";
    post("setup").then(function (r) { $("setup-msg").textContent = "Up to date: " + r.agent.id + " (" + r.agent.llm + ")."; return A.api("GET", "/api/admin/ai-beta/status").then(showSetup); })
      .catch(function (e) { $("setup-msg").textContent = "Failed: " + e.message; })
      .then(function () { b.disabled = false; });
  });
})();
