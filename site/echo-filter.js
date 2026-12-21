/* When the microphone stays on while the app talks through speakers, the
 * browser can hear the app's own voice, and the person's answer may run on
 * from it in one piece of speech ("which is easier to read left or right
 * left"). V360Echo.strip(heard, spoken) takes off the front of `heard` the
 * words that follow the spoken line in order (one misheard word allowed),
 * and returns what is left: the person's own words. Two or more words must
 * match before anything is taken off, so a one-word answer that happens to
 * be in the question ("left") is never lost.
 *
 * V360Mic.restarts: see below (iPhone and iPad).
 */
(function (root) {
  "use strict";
  function words(t) { return String(t || "").toLowerCase().replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean); }
  function strip(heard, spoken) {
    var raw = String(heard || "").trim().split(/\s+/).filter(Boolean);
    var hw = raw.map(function (w) { return words(w).join(""); });
    var sw = words(spoken);
    var i = 0, j = 0, matched = 0;
    while (i < hw.length) {
      var k = hw[i] ? sw.indexOf(hw[i], j) : -1;
      if (k !== -1) { j = k + 1; i++; matched++; continue; }
      // One misheard word inside the echo: skip it if the next word matches.
      var k2 = matched && i + 1 < hw.length ? sw.indexOf(hw[i + 1], j) : -1;
      if (k2 !== -1) { j = k2 + 1; i += 2; matched++; continue; }
      break;
    }
    if (matched < 2) return raw.join(" ");
    return raw.slice(i).join(" ");
  }
  root.V360Echo = { strip: strip };

  // Whether the microphone must close while the app talks and open fresh
  // after: true on iPhone and iPad (every browser there runs on Safari's
  // engine; iPadOS reports itself as a Mac with a touch screen). There,
  // playing audio while recognition is open silently stops the microphone.
  // ?mic=always or ?mic=restart in the address forces one way, for testing.
  var nav = root.navigator || {};
  var ua = String(nav.userAgent || "");
  var ios = /iPad|iPhone|iPod/.test(ua) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
  var force = root.location ? (/[?&]mic=(always|restart)\b/.exec(root.location.search) || [])[1] : null;
  root.V360Mic = { ios: ios, restarts: force ? force === "restart" : ios };
})(typeof window !== "undefined" ? window : globalThis);
