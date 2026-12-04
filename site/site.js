// The view picker, the singing headline and the phone menu. The page reads fine without this file.
// The opening: draw the logo's arc segment by segment (same geometry and colours as the app's setup).
(function () {
  var host = document.getElementById("opening-mark");
  if (!host || !document.createElementNS) return;
  var NS = "http://www.w3.org/2000/svg";
  var STOPS = [[-40, [255, 176, 56]], [20, [255, 159, 28]], [95, [255, 92, 138]], [170, [158, 88, 255]], [240, [138, 79, 255]]];
  function sm(a, b, x) { var t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
  function colour(a) {
    for (var i = 1; i < STOPS.length; i++) {
      if (a <= STOPS[i][0]) {
        var t = (a - STOPS[i - 1][0]) / (STOPS[i][0] - STOPS[i - 1][0]);
        return STOPS[i - 1][1].map(function (v, k) { return Math.round(v + (STOPS[i][1][k] - v) * t); });
      }
    }
    return STOPS[4][1];
  }
  var svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.innerHTML = '<defs><filter id="og" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="3"/></filter></defs>' +
    '<rect width="100" height="100" rx="22.5" fill="#0b0b0f"/><circle cx="50" cy="50" r="31" fill="none" stroke="#fff" stroke-opacity=".05"/>';
  var glow = document.createElementNS(NS, "g"); glow.setAttribute("filter", "url(#og)");
  var line = document.createElementNS(NS, "g");
  svg.appendChild(glow); svg.appendChild(line);
  function pt(d) { var r = (d - 90) * Math.PI / 180; return (50 + 31 * Math.cos(r)).toFixed(2) + " " + (50 + 31 * Math.sin(r)).toFixed(2); }
  for (var a = -40; a < 240; a += 2.5) {
    var k = sm(-40, 15, a + 1.25) * (1 - sm(150, 240, a + 1.25));
    if (k < 0.01) continue;
    var c = colour(a + 1.25), d = "M" + pt(a) + "A31 31 0 0 1 " + pt(a + 2.9);
    [[glow, 6, k * 0.85], [line, 0.9 + 1.5 * k, Math.min(1, k * 1.2)]].forEach(function (g) {
      var p = document.createElementNS(NS, "path");
      p.setAttribute("d", d); p.setAttribute("fill", "none"); p.setAttribute("stroke", "rgb(" + c + ")");
      p.setAttribute("stroke-width", g[1].toFixed(2)); p.setAttribute("stroke-linecap", "round");
      p.style.setProperty("--t", ((a + 40) / 280).toFixed(3)); p.style.setProperty("--o", g[2].toFixed(3));
      g[0].appendChild(p);
    });
  }
  host.innerHTML = ""; host.appendChild(svg);
})();

(function () {
  var stage = document.getElementById("stage");
  var img = document.getElementById("stage-img");
  var what = document.getElementById("view-what");
  var tabs = Array.prototype.slice.call(document.querySelectorAll('.picker [role="tab"]'));
  var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var timer = null;

  // Preload so switching is instant.
  tabs.forEach(function (t) { new Image().src = "img/views/" + t.dataset.view + ".jpg"; });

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
    stage.style.setProperty("--glow", t.dataset.color);
    document.documentElement.style.setProperty("--accent", t.dataset.color);
    img.classList.add("swap");
    setTimeout(function () {
      img.src = "img/views/" + t.dataset.view + ".jpg";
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
    clearTimeout(guard);
  }

  tabs.forEach(function (t, i) {
    t.tabIndex = i === 0 ? 0 : -1;
    t.addEventListener("click", function () { stop(); show(i); });
    t.addEventListener("keydown", function (e) {
      var n = tabs.length, j = null;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") j = (i + 1) % n;
      if (e.key === "ArrowLeft" || e.key === "ArrowUp") j = (i - 1 + n) % n;
      if (e.key === "Home") j = 0;
      if (e.key === "End") j = n - 1;
      if (j !== null) { e.preventDefault(); stop(); show(j, true); }
    });
  });

  // Step through the views on its own until someone picks one.
  if (!still && tabs.length) {
    if (video) {
      auto = true;
      playClip(tabs[current()].dataset.view);
    } else {
      timer = setInterval(function () { show((current() + 1) % tabs.length); }, 4500);
    }
    document.querySelector(".picker").addEventListener("focusin", stop);
  }

  // The headline sings: each word lights up in turn, then it starts again.
  var line = document.querySelector(".sing");
  if (line && !still) {
    var words = Array.prototype.slice.call(line.querySelectorAll("span"));
    var w = 0;
    line.classList.add("live");
    (function step() {
      words.forEach(function (s, k) {
        s.classList.toggle("sung", k < w);
        s.classList.toggle("now", k === w);
      });
      w++;
      if (w > words.length) { w = 0; setTimeout(step, 2600); }
      else setTimeout(step, w === words.length ? 900 : 420);
    })();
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
