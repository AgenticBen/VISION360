/* All AI voice assistant: the browser side of the phone-call style assistant.
   Used by the admin page (/admin/ai-beta/, data-api="/api/admin/ai-beta") and
   the password page on the main site (/talk/, data-api="/api/talk").

   ElevenLabs (window.ElevenLabsClient) handles the microphone, the voice and
   turn-taking. The agent changes this page only through "client tools" below.
   Every answer it proposes goes to our server first, which checks it against
   the workflow; only an accepted answer appears on the card. The only thing
   sent anywhere is the plan email, and only after the person confirms the
   address and says yes (the server checks that too). */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var stage = $("stage");
  if (!stage) return;
  var API = stage.getAttribute("data-api") || "/api/admin/ai-beta";
  var debug = !!$("download");   // the admin page shows tool calls and checks

  var conv = null;          // the live ElevenLabs conversation
  var answers = [];         // [{questionId, kind, value, heard}] as the server accepted them
  var name = "";
  var confirmed = false;
  var lastResults = "";     // JSON of the last get_results, for the fact check
  var log = [];             // transcript and tool calls, for download
  var flagCount = 0;
  var muted = false;
  var resultsShown = false;
  var captionsOn = true;

  /* ---------- small helpers ---------- */
  function api(method, path, body) {
    if (window.V360Admin) return window.V360Admin.api(method, API + "/" + path, body);
    return fetch(API + "/" + path, { method: method, credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) { var e = new Error(j.error || ("HTTP " + r.status)); e.status = r.status; throw e; } return j; }); });
  }
  function post(path, body) { return api("POST", path, body || {}); }
  function setState(text) { $("state").textContent = text; }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }

  function addLog(kind, who, text, extra) {
    var item = { at: new Date().toISOString(), kind: kind, who: who, text: text };
    if (extra) item.extra = extra;
    log.push(item);
    if (kind === "tool" && !debug) return;
    if (!$("log")) return;
    var li = el("li");
    if (kind === "tool") { li.appendChild(el("span", "tool", who + " " + text)); if (extra && extra.bad) li.lastChild.classList.add("bad"); }
    else {
      li.appendChild(el("span", "who", who + ": "));
      li.appendChild(document.createTextNode(text));
      if (extra && extra.flags && extra.flags.length) li.appendChild(el("span", "flag", "Check this: " + extra.flags.join(", ")));
    }
    $("log").appendChild(li);
    $("log").scrollTop = $("log").scrollHeight;
    if ($("download")) $("download").disabled = false;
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
        resultsShown = true;
        renderResults(r.results);
        toolLog("get_results", {}, r.results.matches.length + " suggestions");
        return lastResults;
      }).catch(function (e) { toolLog("get_results", {}, "error: " + e.message, true); return "The suggestions couldn't be loaded. Say sorry and that Lions Services staff can help."; });
    },
    send_plan_email: function (params) {
      var addr = String((params && params.address) || "").trim();
      var box = $("email-status");
      if (box) { box.hidden = false; box.textContent = "Sending your suggestions to " + addr + "\u2026"; }
      return post("email", { answers: answers, name: name, confirmed: confirmed, resultsShown: resultsShown, address: addr, personSaid: params && params.person_said }).then(function (r) {
        var res = r.ok ? (r.said || "Sent.") : "Not sent. " + r.reason;
        if (box) box.textContent = r.ok ? "Email sent to " + addr + "." : "Not sent: " + r.reason;
        toolLog("send_plan_email", params, res, !r.ok);
        return res;
      }).catch(function (e) { if (box) box.textContent = "Not sent: " + e.message; toolLog("send_plan_email", params, "error: " + e.message, true); return "Not sent, because of a connection problem. Say sorry; everything is still on the screen."; });
    },
    scroll_screen: function (params) {
      var to = params && params.to;
      var target = { answers: "card-h", suggestions: "results-h", words: "caption", top: "stage" }[to];
      if (to === "up" || to === "down") window.scrollBy({ top: (to === "up" ? -1 : 1) * Math.round(window.innerHeight * 0.75), behavior: smooth() });
      else if (target && $(target) && !(to === "suggestions" && !resultsShown)) $(target).scrollIntoView({ behavior: smooth(), block: "start" });
      else { toolLog("scroll_screen", params, "nothing there yet"); return to === "suggestions" ? "There are no suggestions on the screen yet." : "Nothing changed."; }
      toolLog("scroll_screen", params, "moved");
      return "Done.";
    },
    set_captions: function (params) {
      captionsOn = !(params && params.show === false);
      $("caption").hidden = !captionsOn;
      toolLog("set_captions", params, captionsOn ? "shown" : "hidden");
      return captionsOn ? "Your words are on the screen again." : "The words are hidden now.";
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
  function smooth() { return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"; }

  /* ---------- the assistant's words, shown and lit up as they're spoken ----------
     With timing from ElevenLabs (audio alignment), each word lights up when it
     is heard. Without it, words light up at a steady speaking pace. */
  var cap = { words: [], spans: [], idx: 0, timers: [], aligned: false, pace: null, text: "" };
  function norm(w) { return String(w).toLowerCase().replace(/[^a-z0-9']/g, ""); }
  function clearTimers() { cap.timers.forEach(clearTimeout); cap.timers = []; if (cap.pace) { clearInterval(cap.pace); cap.pace = null; } }
  function light(i) {
    cap.spans.forEach(function (s, j) { s.classList.toggle("now", j === i); s.classList.toggle("said", j < i); });
    var s = cap.spans[i];
    // Keep the lit word in view inside the caption box (never moves the page).
    if (s) { var box = $("caption-text"); var top = s.offsetTop - box.offsetTop; if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - s.offsetHeight) box.scrollTop = Math.max(0, top - box.clientHeight / 3); }
  }
  function showWords(text) {
    clearTimers();
    cap = { words: String(text).split(/\s+/).filter(Boolean), spans: [], idx: 0, timers: [], aligned: false, pace: null, text: text };
    var box = $("caption-text"); box.textContent = ""; box.scrollTop = 0;
    cap.words.forEach(function (w, i) { var s = el("span", "w", w); cap.spans.push(s); box.appendChild(s); if (i < cap.words.length - 1) box.appendChild(document.createTextNode(" ")); });
    $("caption-who").textContent = "Assistant";
    if (stage.getAttribute("data-mode") === "speaking") paceWords();
  }
  function paceWords() {
    if (cap.aligned || cap.pace || !cap.spans.length) return;
    // About 2.6 words a second, the voice's usual pace.
    cap.pace = setInterval(function () { if (cap.idx >= cap.spans.length) { clearInterval(cap.pace); cap.pace = null; return; } light(cap.idx++); }, 385);
  }
  function onAlignment(a) {
    a = a && (a.alignment || a);
    if (!a || !a.chars || !a.char_start_times_ms) return;
    if (!cap.aligned) { cap.aligned = true; if (cap.pace) { clearInterval(cap.pace); cap.pace = null; } }
    // Split the chunk into words with their start times, then match them to
    // the words on screen in order.
    var word = "", start = null;
    function flush() {
      if (!word) return;
      var n = norm(word), at = start;
      for (var k = cap.idx; k < Math.min(cap.spans.length, cap.idx + 6); k++) {
        if (norm(cap.words[k]) === n || (n && norm(cap.words[k]).indexOf(n) === 0)) { (function (i, t) { cap.timers.push(setTimeout(function () { light(i); }, Math.max(0, t))); })(k, at); cap.idx = k + 1; break; }
      }
      word = ""; start = null;
    }
    for (var i = 0; i < a.chars.length; i++) {
      var ch = a.chars[i];
      if (/\s/.test(ch)) { flush(); continue; }
      if (start === null) start = a.char_start_times_ms[i];
      word += ch;
    }
    flush();
  }
  function caption(who, text) {
    if (who === "Assistant") { showWords(text); return; }
    var you = $("caption-you");
    if (you) { you.hidden = false; you.textContent = "You said: " + text; }
  }

  function callbacks() {
    return {
      clientTools: tools,
      onConnect: function () { setState("Connected. Say hello, or wait for the assistant."); $("type-form").hidden = false; $("mute").hidden = false; },
      onDisconnect: function () { stopped("The conversation ended."); },
      onError: function (msg) { addLog("tool", "\u26a0 error", String(msg), { bad: true }); },
      onModeChange: function (m) {
        var was = stage.getAttribute("data-mode");
        stage.setAttribute("data-mode", m.mode);
        if (m.mode === "speaking" && was !== "speaking") paceWords();
        if (m.mode !== "speaking") { clearTimers(); cap.spans.forEach(function (s) { s.classList.remove("now"); }); }
        if (conv) setState(m.mode === "speaking" ? "The assistant is talking. You can interrupt any time." : "Listening\u2026");
      },
      onAudioAlignmentPlayback: function (e) { onAlignment(e); },
      onMessage: function (m) {
        var isUser = m.role === "user" || m.source === "user";
        var who = isUser ? "You" : "Assistant";
        var text = String(m.message || "");
        if (!text) return;
        var flags = isUser ? [] : unverified(text);
        if (flags.length && $("flags")) { flagCount += flags.length; $("flags").textContent = flagCount + " thing(s) to check."; }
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
    answers = []; name = ""; confirmed = false; lastResults = ""; resultsShown = false;
    if ($("email-status")) $("email-status").hidden = true;
    if ($("caption-you")) $("caption-you").hidden = true;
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
  // Keyboard: Escape ends the conversation (same as the button).
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && conv) $("start").click(); });

  /* ---------- transcript download (admin page) ---------- */
  if ($("download")) $("download").addEventListener("click", function () {
    var blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), name: name, answers: answers, confirmed: confirmed, log: log }, null, 2)], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "vision360-ai-beta-" + new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-") + ".json";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  });

  /* ---------- setup card (admin page) ---------- */
  if (!$("setup")) return;
  function showSetup(j) {
    var dl = $("setup"); dl.textContent = "";
    function row(k, v) { dl.appendChild(el("dt", null, k)); dl.appendChild(el("dd", null, v)); }
    row("ElevenLabs key", j.keySet ? "Set in Vercel" : "Missing: add ELEVENLABS_API_KEY in Vercel");
    row("Agent", j.agent ? j.agent.id + " (" + j.agent.llm + ")" : "Made or updated when you press Start");
    row("Questions", String(j.questions) + " from the referral workflow");
  }
  api("GET", "status").then(showSetup).catch(function (e) { $("setup").textContent = "Couldn't load: " + e.message; });
  $("update-agent").addEventListener("click", function () {
    var b = $("update-agent"); b.disabled = true; $("setup-msg").textContent = "Updating\u2026";
    post("setup").then(function (r) { $("setup-msg").textContent = "Up to date: " + r.agent.id + " (" + r.agent.llm + ")."; return api("GET", "status").then(showSetup); })
      .catch(function (e) { $("setup-msg").textContent = "Failed: " + e.message; })
      .then(function () { b.disabled = false; });
  });
})();
