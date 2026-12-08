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

// "With your music": one real recording at a time. One video per clip, stacked; the shown one fades in
// over the still (a quick fade on a click, a slow one when a clip ends and the next comes on), and the
// one it replaces is hidden at once, so no clip is ever painted over the picture of the tab showing.
// Each clip is fetched only when its tab is showing and the frame is really on screen, so the page
// never downloads all four: the still under the videos covers the wait, and a clip only covers it once
// it is playing. The still follows the tab, and only once its own file is there, so the tab picked is
// never painted under the last tab's picture. Each tab's bar fills as its clip plays, drawn every
// frame. Nothing plays or advances off screen; a tab picked while the frame is away starts when it
// comes back, from its start, while a clip already playing when the frame left carries on where it
// stopped. With reduced motion the stills stay and the tabs switch the still.
(function () {
  var sec = document.getElementById("real");
  if (!sec) return;
  var wrap = sec.querySelector(".reel-wrap"), screen = sec.querySelector(".reel-screen"), poster = sec.querySelector(".reel-poster");
  var tabs = Array.prototype.slice.call(sec.querySelectorAll(".reel-tab"));
  var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // VP9 WebM only where the browser is sure of it (Safari can say "maybe" and then fail); MP4 otherwise
  var probe = document.createElement("video");
  var ext = probe.canPlayType('video/webm; codecs="vp9"') === "probably" ? ".webm" : probe.canPlayType("video/mp4") ? ".mp4" : "";
  var motion = !still && !!ext && "IntersectionObserver" in window;
  var i = 0, raf = 0, vids = [], loaded = [], inView = false, leftPlaying = -1;
  var stillSrc = poster.getAttribute("src") || ""; // the picture the markup already shows

  function bar(k) { return tabs[k].querySelector(".reel-bar"); }
  function mark(k) {
    tabs.forEach(function (b, j) {
      b.setAttribute("aria-selected", j === k ? "true" : "false");
      b.tabIndex = j === k ? 0 : -1;
      bar(j).style.setProperty("--p", j < k ? 1 : 0);
    });
    wrap.style.setProperty("--glow", tabs[k].getAttribute("data-color"));
    screen.setAttribute("aria-labelledby", tabs[k].id);
    poster.alt = tabs[k].getAttribute("data-alt");
  }

  function tick() {
    raf = 0;
    var v = vids[i];
    if (!v || v.paused) return;
    if (v.duration) bar(i).style.setProperty("--p", Math.min(1, v.currentTime / v.duration));
    raf = requestAnimationFrame(tick);
  }
  function run() { if (!raf) raf = requestAnimationFrame(tick); }
  function play(v) { var p = v.play(); if (p && p.catch) p.catch(function () {}); }

  // Point the layers at the tab picked: its label, its colour, its still. The clip it owns is the only
  // layer that can be shown, and only once it is playing; every other one is hidden on the spot, with
  // no fade, so nothing from an earlier clip can sit over the new still until the frame comes back.
  function select(k) {
    i = k;
    mark(k);
    setStill(k);
    vids.forEach(function (o, j) {
      var on = j === k;
      o.style.zIndex = on ? 2 : 0; // over the still (1) only for the clip that is showing
      o.style.display = on ? "" : "none";
      if (on) return;
      o.classList.remove("on");
      o.pause();
    });
  }

  // The still under the videos always matches the tab showing, so a clip still loading shows its own
  // picture. A new picture is a file of its own and takes a while to arrive on a slow connection,
  // while the one on screen belongs to the tab left behind: it is hidden (`swap`, as the stage's
  // still is) until its replacement is really there. The same picture again needs nothing at all.
  function setStill(k) {
    var next = "video/real/" + tabs[k].getAttribute("data-clip") + ".webp";
    if (next === stillSrc) return;
    stillSrc = next;
    poster.classList.add("swap");
    poster.src = next;
    if (poster.complete) poster.classList.remove("swap"); // already in the cache: no wait at all
  }
  poster.addEventListener("load", function () { poster.classList.remove("swap"); });
  poster.addEventListener("error", function () { poster.classList.remove("swap"); }); // a hole helps nobody

  // A tab's clip has no source until it is first wanted: "auto" fetches enough to play it. This is
  // only ever reached once the frame is on screen, so the page fetches no clip it may never show.
  function load(k) {
    var v = vids[k];
    if (!v || loaded[k]) return v;
    loaded[k] = true;
    v.preload = "auto";
    v.src = v.getAttribute("data-src");
    v.load();
    return v;
  }

  // Play the clip that is showing now, and let it cover the still only once it is playing: a slow
  // first load keeps its picture up rather than a black rectangle, and so does a refused play().
  // A clip picked now starts at its start; `resume` is only for the one that was playing when the
  // frame left view, carrying on where it stopped.
  function reveal(k, quick, resume) {
    select(k);
    var v = load(k);
    v.style.transitionDuration = quick ? ".25s" : "";
    if (!resume) { try { v.currentTime = 0; } catch (e) { /* not loaded enough yet */ } }
    play(v); // a refused play() leaves the still up; picking the tab again tries once more
    run();
  }

  // On screen: play, starting the clip that is showing the first time. Off screen: stop every clip on
  // the spot, so nothing plays and no clip ends and hands over to the next while nobody is looking.
  // `leftPlaying` remembers which clip that was, for a resume that only applies to the tab still
  // showing: a clip picked while the frame was away starts at its own start. Only a real change
  // counts: scrolling down to a sliver and then fully past the frame both say "off screen", and the
  // second one would find every clip already paused and forget which one was playing, so coming back
  // would start it over from 0.
  function onScreen(on) {
    if (on === inView) return;
    inView = on;
    if (!on) {
      leftPlaying = vids[i] && !vids[i].paused ? i : -1;
      vids.forEach(function (v) { v.pause(); });
      return;
    }
    reveal(i, false, leftPlaying === i);
    leftPlaying = -1;
  }

  if (motion) {
    vids = tabs.map(function (b, k) {
      var v = document.createElement("video");
      v.muted = true; v.defaultMuted = true; v.playsInline = true; v.preload = "none";
      v.setAttribute("muted", ""); v.setAttribute("playsinline", ""); v.setAttribute("aria-hidden", "true");
      v.setAttribute("data-src", "video/real/" + b.getAttribute("data-clip") + ext);
      // Only a clip that is really playing covers the still: a frame on its own (or a play() the
      // browser refused) leaves the still on top, where it belongs.
      v.addEventListener("playing", function () { if (k === i) v.classList.add("on"); run(); });
      v.addEventListener("ended", function () {
        if (k !== i) return;
        bar(k).style.setProperty("--p", 1);
        // Only while it is on screen: off screen the clip is paused, so the next one is never queued up.
        if (inView) reveal((i + 1) % tabs.length, false);
      });
      screen.appendChild(v);
      return v;
    });
  }

  tabs.forEach(function (b, k) {
    b.addEventListener("click", function () {
      if (!motion) { select(k); return; }      // stills only: the tab switches the still
      if (k === i && !vids[k].paused) return;  // already playing
      if (inView) reveal(k, true);
      else select(k);                          // picked now, fetched and played once it is on screen
    });
    b.addEventListener("keydown", function (e) {
      var n = tabs.length;
      var to = e.key === "ArrowRight" ? (k + 1) % n : e.key === "ArrowLeft" ? (k - 1 + n) % n
        : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
      if (to < 0) return;
      e.preventDefault();
      tabs[to].focus(); tabs[to].click();
    });
  });

  if (motion) {
    // Playback follows the frame itself, with no early margin: on screen it plays, off screen it stops.
    // The ratio is checked as well as the flag: the callback that ends a pass can arrive with the frame
    // only touching the screen (ratio 0, the same threshold 0.25), and that is not "on screen". One
    // callback can also carry two entries for the frame at once (a quick scroll in and back out), and
    // only the last of them says where it is now: acting on each in turn would fetch and play a clip
    // the frame has already left. The frame is the only thing watched here.
    new IntersectionObserver(function (es) {
      var e = es[es.length - 1];
      onScreen(e.isIntersecting && e.intersectionRatio >= 0.25);
    }, { threshold: 0.25 }).observe(screen);
  }
})();
