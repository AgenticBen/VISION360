/* How far the person's face is from the screen, from the front camera.
   The iris (the colored part of the eye) is about 11.7 mm across in almost
   every adult, so its size in the camera picture gives the distance. Runs
   only when the person turns it on. The video stays on this device: each
   frame is read here and thrown away; nothing is recorded or sent.

   Accuracy: the camera's angle of view isn't known to a web page, so this
   assumes a typical laptop or tablet front camera (about 60 degrees across).
   Expect it to be off by up to about a fifth. Good enough for "about two
   feet", not for an eye exam.

   window.V360Distance: start(), stop(), check() (start, then wait for a
   reading), latest(), onChange(fn). */
(function () {
  "use strict";
  var MP = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/";
  var MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
  var IRIS_MM = 11.7, HFOV_DEG = 60;
  var GOOD_MIN = 45, GOOD_MAX = 85; // cm: about 18 to 33 inches, centred on two feet (61 cm)

  var st = { status: "off", video: null, stream: null, lm: null, loading: null, timer: null, cm: [], at: 0, fns: [] };

  function words(cm) {
    var inches = Math.round(cm / 2.54 / 3) * 3; // to the nearest 3 inches
    if (inches < 12) return "less than a foot";
    var ft = Math.floor(inches / 12), rest = inches % 12;
    var f = ft === 1 ? "1 foot" : ft + " feet";
    if (rest === 0) return "about " + f;
    if (rest === 6) return "about " + (ft === 1 ? "a foot and a half" : ft + " and a half feet");
    return "about " + f + " " + rest + " inches";
  }
  function median(a) { var s = a.slice().sort(function (x, y) { return x - y; }); return s[Math.floor(s.length / 2)]; }

  function latest() {
    if (st.status !== "ok" && st.status !== "no_face") return { status: st.status };
    if (st.status === "no_face" || !st.cm.length || Date.now() - st.at > 2000) return { status: "no_face" };
    var cm = Math.round(median(st.cm));
    return { status: "ok", cm: cm, inches: Math.round(cm / 2.54), words: words(cm), advice: cm < GOOD_MIN ? "back" : cm > GOOD_MAX ? "closer" : "good" };
  }
  function emit() { var l = latest(); st.fns.forEach(function (f) { try { f(l); } catch (e) {} }); }
  function set(s) { if (st.status !== s) { st.status = s; emit(); } }

  function load() {
    if (st.lm) return Promise.resolve(st.lm);
    if (st.loading) return st.loading;
    st.loading = import(MP + "vision_bundle.mjs").then(function (m) {
      var files = { wasmLoaderPath: MP + "wasm/vision_wasm_internal.js", wasmBinaryPath: MP + "wasm/vision_wasm_internal.wasm" };
      var opts = function (delegate) { return { baseOptions: { modelAssetPath: MODEL, delegate: delegate }, runningMode: "VIDEO", numFaces: 1 }; };
      return m.FaceLandmarker.createFromOptions(files, opts("GPU")).catch(function () { return m.FaceLandmarker.createFromOptions(files, opts("CPU")); });
    }).then(function (lm) { st.lm = lm; return lm; }, function (e) { st.loading = null; throw e; });
    return st.loading;
  }

  // Iris size in pixels: the wider of across and up-down (a turned head
  // narrows one, not both), averaged over the eyes it can see.
  function irisPx(p, w, h) {
    var out = [];
    [[469, 471, 470, 472], [474, 476, 475, 477]].forEach(function (e) {
      var a = p[e[0]], b = p[e[1]], c = p[e[2]], d = p[e[3]];
      if (!a || !b || !c || !d) return;
      var across = Math.hypot((a.x - b.x) * w, (a.y - b.y) * h), updown = Math.hypot((c.x - d.x) * w, (c.y - d.y) * h);
      out.push(Math.max(across, updown));
    });
    return out.length ? out.reduce(function (s, x) { return s + x; }, 0) / out.length : 0;
  }
  function tick() {
    var v = st.video;
    if (!v || !st.lm || v.readyState < 2 || !v.videoWidth) return;
    var r;
    try { r = st.lm.detectForVideo(v, performance.now()); } catch (e) { return; }
    var p = r && r.faceLandmarks && r.faceLandmarks[0];
    var px = p ? irisPx(p, v.videoWidth, v.videoHeight) : 0;
    if (!px) { if (Date.now() - st.at > 1500) { st.cm = []; set("no_face"); } return; }
    var focal = v.videoWidth / (2 * Math.tan((HFOV_DEG / 2) * Math.PI / 180));
    var cm = (focal * IRIS_MM / px) / 10;
    if (!(cm > 10 && cm < 400)) return;
    st.cm.push(cm); if (st.cm.length > 7) st.cm.shift();
    st.at = Date.now();
    var before = JSON.stringify(latest());
    st.status = "ok";
    if (JSON.stringify(latest()) !== before) emit();
  }

  function start() {
    if (st.stream) return Promise.resolve(latest());
    var md = navigator.mediaDevices;
    if (!md || !md.getUserMedia) { set("no_camera"); return Promise.resolve(latest()); }
    set("starting");
    return md.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }).then(function (stream) {
      st.stream = stream;
      var v = st.video || document.createElement("video");
      v.setAttribute("playsinline", ""); v.muted = true; v.setAttribute("aria-hidden", "true");
      v.style.cssText = "position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:0;pointer-events:none";
      if (!v.parentNode) document.body.appendChild(v);
      st.video = v; v.srcObject = stream;
      return Promise.all([v.play(), load()]);
    }).then(function () {
      if (!st.stream) return latest();
      st.at = Date.now();
      clearInterval(st.timer); st.timer = setInterval(tick, 250);
      return latest();
    }).catch(function (e) {
      stop();
      set(e && (e.name === "NotAllowedError" || e.name === "SecurityError") ? "not_allowed" : e && (e.name === "NotFoundError" || e.name === "OverconstrainedError") ? "no_camera" : "unavailable");
      return latest();
    });
  }
  function stop() {
    clearInterval(st.timer); st.timer = null;
    if (st.stream) st.stream.getTracks().forEach(function (t) { t.stop(); });
    st.stream = null; st.cm = [];
    if (st.video) st.video.srcObject = null;
    set("off");
  }
  // Start if needed, then wait up to 6 seconds for a steady reading.
  function check() {
    return start().then(function () {
      return new Promise(function (resolve) {
        var t0 = Date.now();
        (function wait() {
          var l = latest();
          if ((l.status === "ok" && st.cm.length >= 3) || ["not_allowed", "no_camera", "unavailable", "off"].indexOf(l.status) >= 0 || Date.now() - t0 > 6000) return resolve(l);
          setTimeout(wait, 250);
        })();
      });
    });
  }

  window.V360Distance = { start: start, stop: stop, check: check, latest: latest, words: words, onChange: function (f) { st.fns.push(f); } };
})();
