/* Keeps the screen from going to sleep while someone is taking the vision
 * assessment or talking with the Resource Assistant (Dec 21: a computer fell
 * asleep mid-test, which also turns the microphone off).
 *
 *   V360KeepAwake.on()   ask the device to keep the screen on
 *   V360KeepAwake.off()  let it sleep again
 *
 * Uses the Screen Wake Lock API (Chrome, Edge, Safari 16.4+ on Mac, iPhone
 * and iPad). The browser drops the lock whenever the tab is hidden, so it is
 * asked for again when the tab comes back. Browsers without the API get a
 * fallback: a tiny silent video that plays on a loop, which most of them
 * treat as "something is playing" and keep the screen on for. Nothing here
 * stops the person's own power settings (for example closing a laptop lid).
 */
(function () {
  "use strict";
  var wanted = false, lock = null, video = null;

  function request() {
    if (!wanted || document.visibilityState !== "visible") return;
    if (navigator.wakeLock && navigator.wakeLock.request) {
      if (lock) return;
      navigator.wakeLock.request("screen").then(function (l) {
        if (!wanted) { l.release().catch(function () {}); return; }
        lock = l;
        l.addEventListener("release", function () { if (lock === l) lock = null; });
      }).catch(function () { fallback(); });
      return;
    }
    fallback();
  }

  // A one-pixel canvas streamed into a muted, inline video. Muted inline
  // video may autoplay without a tap; playing video keeps many browsers awake.
  function fallback() {
    if (!wanted) return;
    // Not on iPhone or iPad: playing media there can take the microphone away
    // from speech recognition, and Safari 16.4+ has the Wake Lock API anyway.
    if (window.V360Mic && window.V360Mic.ios) return;
    try {
      if (!video) {
        var c = document.createElement("canvas");
        c.width = 2; c.height = 2;
        var ctx = c.getContext("2d");
        if (!c.captureStream) return;
        var stream = c.captureStream(1);
        // Repaint now and then so the stream keeps sending frames.
        var n = 0;
        setInterval(function () { if (!wanted) return; n = 1 - n; ctx.fillStyle = n ? "#000" : "#010101"; ctx.fillRect(0, 0, 2, 2); }, 1000);
        video = document.createElement("video");
        video.muted = true; video.setAttribute("muted", ""); video.setAttribute("playsinline", ""); video.setAttribute("aria-hidden", "true");
        video.style.cssText = "position:fixed;width:1px;height:1px;left:-10px;top:-10px;opacity:0;pointer-events:none;";
        video.srcObject = stream;
        document.body.appendChild(video);
      }
      var p = video.play();
      if (p && p.catch) p.catch(function () {});
    } catch (e) { /* nothing more we can do */ }
  }

  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") request(); });

  window.V360KeepAwake = {
    on: function () { wanted = true; request(); },
    off: function () {
      wanted = false;
      if (lock) { var l = lock; lock = null; l.release().catch(function () {}); }
      if (video) { try { video.pause(); } catch (e) {} }
    },
    isOn: function () { return wanted && (!!lock || !!(video && !video.paused)); }
  };
})();
