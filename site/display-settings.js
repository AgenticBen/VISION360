/* One set of display settings for every page: text size, colors and the
   pointer. A change on any page (the directory, the home page, the assistant,
   the Vision Assessment, the guide) carries over to the others.

   Load it in <head>, before any stylesheet that depends on it, so the page
   never paints in the wrong size or colors:

     <script src="/display-settings.js" data-default-size="150" data-default-theme="high"></script>

   The data-default-* attributes are what the page shows to someone who has
   never chosen anything. data-legacy names the page's own older saved
   settings ("assistant" or "directory").

   Saved in localStorage under "v360-display" (this device only). The first
   time a page loads with nothing saved there, it copies over what that page
   used to keep (the assistant's "v360-demo-settings" or the directory's
   "vrd-display-v1"), so nobody loses what they chose. Each page reads only
   its own older key: the assistant used to save its defaults on every visit,
   so its old key would wrongly override a directory visitor's choice.

   Sets on <html>:
     data-textsize  100 | 125 | 150 | 200 | 300 | 400
     data-theme     standard | blue | dark | high   (blue = white on dark blue)
     data-contrast  normal | high            (directory, guide: dark shows as normal)
     data-cursor    default | large | xl | xxl   (pointer 64, 96 or 128px, on computers)
     data-cursor-color  black | white | yellow | pink
     data-bold      off | on                  (heavier text, from the screen check)
     data-highlight off | on                  (light up each word as it's spoken)
*/
(function (root) {
  "use strict";
  var D = {};
  D.KEY = "v360-display";
  D.LEGACY_ASSISTANT = "v360-demo-settings";
  D.LEGACY_DIRECTORY = "vrd-display-v1";
  D.SIZES = ["100", "125", "150", "200", "300", "400"];
  D.THEMES = ["standard", "blue", "dark", "high"];
  D.CURSORS = ["default", "large", "xl", "xxl"];
  D.CURSOR_COLORS = ["black", "white", "yellow", "pink"];
  // 128px is the largest custom pointer browsers allow.
  D.CURSOR_PX = { large: 64, xl: 96, xxl: 128 };
  D.BOLDS = ["off", "on"];
  D.HIGHLIGHTS = ["off", "on"];

  function pick(v, list, dflt) { v = v == null ? "" : String(v); return list.indexOf(v) !== -1 ? v : dflt; }

  // Valid settings from anything, filling gaps from the page's defaults.
  D.normalize = function (raw, defaults) {
    raw = raw || {}; defaults = defaults || {};
    return {
      textSize: pick(raw.textSize, D.SIZES, pick(defaults.textSize, D.SIZES, "100")),
      theme: pick(raw.theme, D.THEMES, pick(defaults.theme, D.THEMES, "standard")),
      cursor: pick(raw.cursor, D.CURSORS, "default"),
      cursorColor: pick(raw.cursorColor, D.CURSOR_COLORS, "black"),
      bold: pick(raw.bold, D.BOLDS, "off"),
      highlight: pick(raw.highlight, D.HIGHLIGHTS, "off")
    };
  };

  function parse(text) { try { var v = JSON.parse(text || "null"); return v && typeof v === "object" ? v : null; } catch (e) { return null; } }

  // What this person chose, or null if they never chose anything.
  // `get` reads a localStorage key (passed in so this can be tested).
  // `own` is the page's older key: "assistant" or "directory".
  // Returns { settings, migrated } — migrated: true when it came from an older key.
  D.read = function (get, own) {
    var now = parse(get(D.KEY));
    if (now) return { settings: now, migrated: false };
    if (own === "assistant") {
      var a = parse(get(D.LEGACY_ASSISTANT));
      if (a && (a.textSize || a.theme)) return { settings: { textSize: a.textSize, theme: a.theme }, migrated: true };
    }
    if (own === "directory") {
      var d = parse(get(D.LEGACY_DIRECTORY));
      if (d && (d.textsize || d.contrast)) return { settings: { textSize: d.textsize, theme: d.contrast === "high" ? "high" : "standard" }, migrated: true };
    }
    return { settings: null, migrated: false };
  };
  D.saved = function (get, own) { return D.read(get, own).settings; };

  // Until Dec 2026 the assistant opened at 150% with high contrast and saved
  // that on every visit, so a saved 150% + high contrast with nothing else
  // changed is almost always the old default, not a choice. Pages that now
  // default to standard colors reset it once per device (D.REV_KEY marks it).
  D.REV_KEY = "v360-display-rev";
  D.REV = "2";
  D.isOldAssistantDefault = function (s) {
    if (!s) return false;
    return String(s.textSize) === "150" && s.theme === "high" &&
      (!s.cursor || s.cursor === "default") && (!s.cursorColor || s.cursorColor === "black") &&
      s.bold !== "on" && s.highlight !== "on";
  };

  // The attributes to put on <html>.
  D.attributes = function (s) {
    return {
      "data-textsize": s.textSize,
      "data-theme": s.theme,
      "data-contrast": s.theme === "high" ? "high" : "normal",
      "data-cursor": s.cursor,
      "data-cursor-color": s.cursorColor,
      "data-bold": s.bold,
      "data-highlight": s.highlight
    };
  };

  // A plain arrow pointer drawn at the chosen size, with an outline in the
  // opposite color so it shows on any background.
  // Each pointer is drawn with two outlines (a contrasting ring, then a
  // ring in the opposite shade), so it stays visible over any background or
  // button: a yellow pointer over a yellow button still shows its black and
  // white rings. [fill, inner ring, outer ring]
  D.CURSOR_FILLS = { black: ["#000000", "#ffffff", "#000000"], white: ["#ffffff", "#000000", "#ffffff"], yellow: ["#ffd24a", "#000000", "#ffffff"], pink: ["#ff2bd6", "#000000", "#ffffff"] };
  var ARROW = "M2 2 L2 26 L8.5 20 L13 30 L17 28 L12.5 18.5 L21 18.5 Z";
  D.cursorSvg = function (px, color) {
    var f = D.CURSOR_FILLS[color] || D.CURSOR_FILLS.black;
    return "<svg xmlns='http://www.w3.org/2000/svg' width='" + px + "' height='" + px + "' viewBox='-2 -2 36 36'>" +
      "<path d='" + ARROW + "' fill='none' stroke='" + f[2] + "' stroke-width='5' stroke-linejoin='round'/>" +
      "<path d='" + ARROW + "' fill='" + f[0] + "' stroke='" + f[1] + "' stroke-width='2.2' stroke-linejoin='round'/></svg>";
  };
  // The click point is the arrow's tip.
  D.cursorUrl = function (size, color) {
    var px = D.CURSOR_PX[size], tip = Math.round(px * 4 / 36);
    return "url(\"data:image/svg+xml," + encodeURIComponent(D.cursorSvg(px, color)) + "\") " + tip + " " + tip + ", auto";
  };
  D.cursorCss = function () {
    var css = "";
    Object.keys(D.CURSOR_PX).forEach(function (size) {
      D.CURSOR_COLORS.forEach(function (color) {
        var url = D.cursorUrl(size, color);
        css += "html[data-cursor='" + size + "'][data-cursor-color='" + color + "'], html[data-cursor='" + size + "'][data-cursor-color='" + color + "'] * { cursor: " + url + " !important; }\n";
        // Tiles in the pointer test: moving over one shows that pointer.
        css += "html .cursor-try[data-size='" + size + "'][data-color='" + color + "'], html .cursor-try[data-size='" + size + "'][data-color='" + color + "'] * { cursor: " + url + " !important; }\n";
      });
    });
    css += "html .cursor-try[data-size='default'], html .cursor-try[data-size='default'] * { cursor: default !important; }\n";
    // Heavier text everywhere (headings are already bold).
    css += "html[data-bold='on'] body, html[data-bold='on'] body :is(p, li, a, span, label, button, input, select, textarea, td, th, dd, dt, summary, legend) { font-weight: 700 !important; }\n";
    return css;
  };

  root.V360DisplayCore = D;

  // ---- in the browser -------------------------------------------------
  if (typeof document === "undefined" || !document.documentElement) return;
  var script = document.currentScript;
  var html = document.documentElement;
  var defaults = {
    textSize: (script && script.getAttribute("data-default-size")) || html.getAttribute("data-textsize") || "100",
    theme: (script && script.getAttribute("data-default-theme")) || "standard"
  };
  function get(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  var own = (script && script.getAttribute("data-legacy")) || (defaults.textSize === "100" ? "directory" : "assistant");
  var listeners = [];
  var first = D.read(get, own);
  var resetOld = defaults.theme !== "high" && get(D.REV_KEY) !== D.REV && D.isOldAssistantDefault(first.settings);
  var current = D.normalize(resetOld ? null : first.settings, defaults);
  // One-time copy from the page's older key, so later pages see it too.
  if (first.migrated || resetOld) { try { window.localStorage.setItem(D.KEY, JSON.stringify(current)); } catch (e) {} }
  try { window.localStorage.setItem(D.REV_KEY, D.REV); } catch (e) {}

  function apply() {
    var attrs = D.attributes(current);
    Object.keys(attrs).forEach(function (k) { html.setAttribute(k, attrs[k]); });
  }
  var style = document.createElement("style");
  style.id = "v360-display-cursor";
  style.textContent = D.cursorCss();
  (document.head || html).appendChild(style);
  apply();

  root.V360Display = {
    get: function () { return Object.assign({}, current); },
    defaults: function () { return Object.assign({}, defaults); },
    // Change one or more settings, save them and redraw.
    set: function (patch) {
      current = D.normalize(Object.assign({}, current, patch || {}), defaults);
      try { window.localStorage.setItem(D.KEY, JSON.stringify(current)); } catch (e) { /* private mode */ }
      apply();
      listeners.forEach(function (fn) { try { fn(Object.assign({}, current)); } catch (e) {} });
      return Object.assign({}, current);
    },
    onChange: function (fn) { listeners.push(fn); },
    // Back to the page's standard look, and forget what this device saved.
    // Settings are kept in this browser on this device only (localStorage),
    // never on the server, so another device always starts fresh.
    reset: function () {
      [D.KEY, D.LEGACY_ASSISTANT, D.LEGACY_DIRECTORY].forEach(function (k) {
        try {
          if (k === D.LEGACY_ASSISTANT) {
            // The assistant keeps its voice there too: drop only size and colors.
            var a = parse(window.localStorage.getItem(k));
            if (a) { delete a.textSize; delete a.theme; window.localStorage.setItem(k, JSON.stringify(a)); }
          } else window.localStorage.removeItem(k);
        } catch (e) {}
      });
      current = D.normalize(null, defaults);
      apply();
      listeners.forEach(function (fn) { try { fn(Object.assign({}, current)); } catch (e) {} });
      return Object.assign({}, current);
    }
  };
  // Another tab changed them: follow along.
  window.addEventListener("storage", function (e) {
    if (e.key !== D.KEY) return;
    current = D.normalize(parse(e.newValue), defaults);
    apply();
    listeners.forEach(function (fn) { try { fn(Object.assign({}, current)); } catch (er) {} });
  });
})(typeof window !== "undefined" ? window : globalThis);
