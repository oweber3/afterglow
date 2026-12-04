// The view picker, the singing headline and the phone menu. The page reads fine without this file.
// Always open at the top, so the opening plays (unless the link points at a section; the inline
// script in index.html drops the #section on a reload). Again once everything has loaded, in case
// the browser put back the old position late.
(function () {
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  var moved = false; // someone already scrolled: leave them where they are
  ["wheel", "touchstart", "keydown"].forEach(function (e) { window.addEventListener(e, function () { moved = true; }, { once: true, passive: true }); });
  function top() { if (!location.hash && !moved) window.scrollTo({ top: 0, left: 0, behavior: "instant" }); }
  top();
  window.addEventListener("load", top);
})();

(function () {
  var stage = document.getElementById("stage");
  var img = document.getElementById("stage-img");
  var what = document.getElementById("view-what");
  var tabs = Array.prototype.slice.call(document.querySelectorAll('.picker [role="tab"]'));
  var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var timer = null;

  function src(view) { return "img/views/" + view + ".webp"; }
  function srcset(view) { return "img/views/" + view + "-800.webp 800w, " + src(view) + " 1600w"; }

  // A short silent clip of each view plays over its still (not with reduced motion).
  // While the picker steps through the views on its own it moves on when a clip ends;
  // once someone picks a view, that clip loops.
  var video = null;
  var auto = false;
  var guard = null;
  if (!still && img && document.createElement("video").canPlayType("video/mp4")) {
    video = document.createElement("video");
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.setAttribute("muted", "");
    video.setAttribute("playsinline", "");
    video.setAttribute("aria-hidden", "true");
    video.className = "stage-video";
    img.parentNode.appendChild(video);
    video.addEventListener("playing", function () { video.classList.add("on"); });
    video.addEventListener("ended", function () {
      if (auto) show((current() + 1) % tabs.length);
      else { video.currentTime = 0; play(); }
    });
  }

  function play() {
    var p = video.play();
    if (p && p.catch) p.catch(function () {});
  }

  function playClip(view) {
    if (!video) return;
    video.classList.remove("on");
    video.src = "video/views/" + view + ".mp4";
    play();
    // If a clip can't play (blocked, offline), keep stepping through the stills.
    clearTimeout(guard);
    if (auto) guard = setTimeout(function () { if (auto) show((current() + 1) % tabs.length); }, 7000);
  }

  function show(i, focus) {
    var t = tabs[i];
    tabs.forEach(function (o) {
      var on = o === t;
      o.setAttribute("aria-selected", on ? "true" : "false");
      o.tabIndex = on ? 0 : -1;
    });
    stage.dataset.view = t.dataset.view;
    stage.setAttribute("aria-labelledby", t.id);
    stage.style.setProperty("--glow", t.dataset.color);
    img.classList.add("swap");
    setTimeout(function () {
      img.srcset = srcset(t.dataset.view);
      img.src = src(t.dataset.view);
      img.alt = t.dataset.alt;
      if (what) what.textContent = t.dataset.what;
      img.classList.remove("swap");
      playClip(t.dataset.view);
    }, still ? 0 : 160);
    if (focus) t.focus();
  }

  function current() {
    for (var i = 0; i < tabs.length; i++) if (tabs[i].getAttribute("aria-selected") === "true") return i;
    return 0;
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
    auto = false;
    // Announce the description only for views people pick, not while it steps on its own.
    if (what) what.setAttribute("aria-live", "polite");
    clearTimeout(guard);
  }

  tabs.forEach(function (t, i) {
    t.tabIndex = i === 0 ? 0 : -1;
    t.addEventListener("click", function () { picked = true; stop(); show(i); });
    t.addEventListener("keydown", function (e) {
      var n = tabs.length, j = null;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") j = (i + 1) % n;
      if (e.key === "ArrowLeft" || e.key === "ArrowUp") j = (i - 1 + n) % n;
      if (e.key === "Home") j = 0;
      if (e.key === "End") j = n - 1;
      if (j !== null) { e.preventDefault(); stop(); show(j, true); }
    });
  });

  // Once the views are close to the screen: fetch the other stills so switching is instant,
  // and step through the views on its own until someone picks one. Nothing loads before then.
  var started = false;
  function start() {
    if (started) return;
    started = true;
    var wide = Math.min(window.innerWidth * 0.92, 924) * (window.devicePixelRatio || 1) > 800;
    tabs.forEach(function (t) { var p = new Image(); p.src = wide ? src(t.dataset.view) : "img/views/" + t.dataset.view + "-800.webp"; });
    if (still || picked) return;
    if (video) {
      auto = true;
      playClip(tabs[current()].dataset.view);
    } else {
      timer = setInterval(function () { show((current() + 1) % tabs.length); }, 4500);
    }
  }
  var picked = false;
  if (tabs.length) {
    document.querySelector(".picker").addEventListener("focusin", function () { picked = true; stop(); });
    // Clicking the screen itself stops the stepping too, and keeps the current view looping.
    stage.addEventListener("click", function () { picked = true; stop(); });
    if ("IntersectionObserver" in window) {
      var io = new IntersectionObserver(function (entries) {
        if (entries.some(function (e) { return e.isIntersecting; })) { io.disconnect(); start(); }
      }, { rootMargin: "100px 0px" });
      io.observe(stage);
    } else start();
  }

  // The headline sings: each word lights up in turn, then it starts again.
  var line = document.querySelector(".sing");
  if (line && !still) {
    var words = Array.prototype.slice.call(line.querySelectorAll("span"));
    var w = 0;
    function step() {
      words.forEach(function (s, k) {
        s.classList.toggle("sung", k < w);
        s.classList.toggle("now", k === w);
      });
      w++;
      if (document.hidden) { w = 0; setTimeout(step, 1000); return; }
      if (w > words.length) { w = 0; setTimeout(step, 2600); }
      else setTimeout(step, w === words.length ? 900 : 420);
    }
    // Start once the opening has settled (it plays on every load).
    setTimeout(function () { line.classList.add("live"); step(); }, 1500);
  }

  // The menu button on narrow screens.
  var menu = document.querySelector(".menu");
  var toggle = menu && menu.querySelector(".menu-toggle");
  if (toggle) {
    function setOpen(open) {
      menu.classList.toggle("open", open);
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.textContent = open ? "Close" : "Menu";
    }
    toggle.addEventListener("click", function () { setOpen(!menu.classList.contains("open")); });
    menu.addEventListener("click", function (e) { if (e.target.closest("a")) setOpen(false); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && menu.classList.contains("open")) { setOpen(false); toggle.focus(); }
    });
  }
})();
