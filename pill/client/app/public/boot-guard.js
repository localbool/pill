// The boot loader's guard (itm_01MACRDDR8JYGK0AKM3ZZND03Z): a classic script `index.html` runs before the app's module,
// never inline (the page's Content-Security-Policy allows `script-src 'self'` alone). Until `main.tsx` has run (its
// module and every module it imports evaluated, which then calls `__pillBootGuard.off()`), a failure of the app's own
// that would leave the static "Connecting…" up for good (a module of this origin that throws as it is evaluated, or the
// app's script or a chunk of this origin that would not load) does what `main.tsx`'s `bootFailed` does: the page loads
// again, once, from what is kept; a second failure within a minute says "Pill couldn't start", with a Reload. The same
// markup and key (`pill.boot-reload`) as `bootFailed`, so the two never loop each other.
//
// Only the app's own failures count. A script of another origin (a browser extension's, one injected and refused by
// the policy, a cross-origin "Script error."), a picture, a font or a stylesheet is no reason. Nor is a rejection with
// nothing to catch it: the app's module graph runs in one task (no top-level await), so one it makes is reported only
// after `main.tsx` has turned this guard off; before, a rejection is never the app's boot failing.
(function () {
  var KEY = "pill.boot-reload";
  var on = true;

  function off() {
    if (!on) return;
    on = false;
    window.removeEventListener("error", onError, true);
  }

  /**
   * Whether `url` is this page's own origin. By scheme and host, not `URL.origin`: a custom scheme (the iOS app's
   * `capacitor://localhost`) has an opaque origin ("null") by the URL standard, while its scheme and host still match.
   */
  function ours(url) {
    if (!url) return false;
    try {
      var u = new URL(String(url), location.href);
      return u.protocol === location.protocol && u.host === location.host;
    } catch (e) {
      return false;
    }
  }

  function failed(why) {
    if (!on) return;
    off();
    try {
      console.error("Pill could not start", why);
    } catch (e) {
      /* no console */
    }
    try {
      var last = Number(sessionStorage.getItem(KEY) || 0);
      if (Date.now() - last >= 60000) {
        sessionStorage.setItem(KEY, String(Date.now()));
        location.reload();
        return;
      }
    } catch (e) {
      /* no session storage: said below, with no reload in a loop */
    }
    var root = document.getElementById("root");
    if (!root) return;
    var boot = document.createElement("div");
    boot.className = "boot now failed";
    boot.setAttribute("role", "alert");
    var words = document.createElement("b");
    words.textContent = "Pill couldn't start";
    var again = document.createElement("button");
    again.type = "button";
    again.textContent = "Reload";
    again.addEventListener("click", function () {
      location.reload();
    });
    boot.append(words, again);
    root.replaceChildren(boot);
  }

  // A script that would not load (its element's `error`, seen as it is captured), or an error thrown (the window's own).
  function onError(event) {
    if (!event) return;
    var target = event.target;
    if (target && target !== window && target.tagName) {
      var tag = String(target.tagName).toUpperCase();
      var preload = tag === "LINK" && /(^|\s)modulepreload(\s|$)/i.test(String(target.rel || ""));
      if (tag !== "SCRIPT" && !preload) return;
      var src = tag === "SCRIPT" ? target.src : target.href;
      if (!ours(src)) return;
      failed(new Error("the app's script would not load: " + src));
      return;
    }
    // Thrown by a script of another origin: its file names it, or the browser hides it as "Script error." with no error.
    // A file left empty with an error kept (WebKit may leave it empty) is the app's.
    if (event.filename && !ours(event.filename)) return;
    if (!event.error && event.message === "Script error.") return;
    failed(event.error || new Error(event.message || "the app would not run"));
  }

  window.addEventListener("error", onError, true);
  window.__pillBootGuard = { off: off };
})();
