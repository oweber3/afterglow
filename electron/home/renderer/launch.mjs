import { uiAccent } from "./model.mjs";

const MOCKUP_OPENING = 200;
const OPENING = 500;

// Stretch only the opening. All subsequent beats retain the approved spacing.
export function launchTime(ms) {
  return ms <= MOCKUP_OPENING ? ms * OPENING / MOCKUP_OPENING : ms + OPENING - MOCKUP_OPENING;
}

export const launchTimeline = Object.freeze({
  flightStart: launchTime(MOCKUP_OPENING),
  flightEnd: launchTime(580),
  handoffStart: launchTime(535),
  dockFade: launchTime(560),
  revealStart: launchTime(320),
  revealEnd: launchTime(650),
  end: launchTime(900),
  fadeEnd: 200,
});

export function launchMode({ firstShow, setup, fullScreen, reduced }) {
  if (!firstShow || setup || fullScreen) return "skip";
  return reduced ? "fade" : "eclipse";
}

export function launchColours(track, playing) {
  if (!track || !playing) return null;
  const palette = [track.color, ...(Array.isArray(track.palette) ? track.palette : [])]
    .filter((colour) => typeof colour === "string" && /^#[\da-f]{6}$/i.test(colour))
    .map((colour) => colour.toLowerCase());
  const main = palette[0];
  if (!main) return null;
  const second = palette.find((colour) => colour !== main);
  // The backend sends this fallback while it waits for the actual palette.
  if (!track.art_url && main === "#8a8aff" && !second) return null;
  return { accent: uiAccent(track).accent, secondary: second ? uiAccent({ color: second }).accent : null };
}

const fadeIn = [{ opacity: 0 }, { opacity: 1 }];
const riseIn = [
  { opacity: 0, transform: "translateY(10px)" },
  { opacity: 1, transform: "translateY(0)" },
];
const stopping = "translate(0, 0) scale(1)";
const landing = "cubic-bezier(.45, 0, .2, 1)";
const between = (time, start, end) => (time - start) / (end - start);

function alignDock(anchor, flyer, target) {
  const from = anchor.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  const x = to.left + to.width / 2 - (from.left + from.width / 2);
  const y = to.top + to.height / 2 - (from.top + from.height / 2);
  flyer.style.setProperty("--launch-dock", `translate(${x}px, ${y}px) scale(${to.width / from.width}, ${to.height / from.height})`);
}

export function playLaunch(mode, onFinish) {
  if (mode === "skip") return null;
  const animations = [];
  const startTime = document.timeline.currentTime;
  function animate(element, frames, start, end, easing = "ease-out") {
    const animation = element.animate(frames, { duration: end - start, delay: start, easing, fill: "backwards" });
    if (startTime !== null) animation.startTime = startTime;
    animations.push(animation);
    return animation;
  }

  const { flightStart, flightEnd, handoffStart, dockFade, revealStart, revealEnd, end, fadeEnd } = launchTimeline;
  if (mode === "fade") {
    const fade = animate(document.body, fadeIn, 0, fadeEnd);
    const stop = () => {
      fade.cancel();
      onFinish();
    };
    fade.addEventListener("finish", stop, { once: true });
    return { stop };
  }

  const overlay = document.getElementById("launch-layers").content.firstElementChild.cloneNode(true);
  const layer = (name) => overlay.querySelector(`.launch-${name}`);
  const logo = document.querySelector(".titlebar .logo");
  const name = document.getElementById("app-name");
  const word = layer("word").firstElementChild;
  const mark = layer("mark");
  const screen = document.getElementById("hero-preview");
  const previewCorona = screen.previousElementSibling;
  const sample = document.getElementById("sample-tag");
  const dockLogo = logo.cloneNode();
  dockLogo.className = "launch-dock-logo";
  mark.append(dockLogo);
  word.textContent = name.textContent;
  function setColours(colours) {
    // Artwork can arrive on a later track message during the opening.
    overlay.classList.toggle("launch-album", Boolean(colours));
    overlay.style.setProperty("--launch-accent", colours?.accent ?? "");
    overlay.style.setProperty("--launch-secondary", colours?.secondary ?? "");
  }
  document.body.append(overlay);

  function align() {
    alignDock(layer("mark-anchor"), mark, logo);
    alignDock(layer("word"), word, name);
  }
  align();
  const resize = new ResizeObserver(align);
  for (const element of [overlay, layer("word"), logo, name]) resize.observe(element);

  const discOffset = "translate(-4.032258%, -4.032258%)";
  animate(layer("corona"), fadeIn, 0, launchTime(115));
  animate(layer("halo"), [
    { opacity: 0, transform: "scale(.86)" },
    { opacity: .9, transform: "scale(1)" },
  ], launchTime(30), flightStart);
  animate(layer("disc"), [
    { transform: "translate(0, 0)" }, { transform: discOffset },
  ], launchTime(15), launchTime(195));
  const launchRim = layer("corona").getBoundingClientRect();
  const stage = screen.getBoundingClientRect();
  const rimX = launchRim.left - stage.left;
  const rimY = launchRim.top - stage.top;
  const shape = "var(--ag-radius-10)";
  const handoffEnd = launchTime(800);
  // The flight leaves a ring behind. Its centre and shape become the preview's rim.
  animate(layer("eclipse"), [{ opacity: 1 }, { opacity: 0 }], flightStart, launchTime(275), "linear");
  animate(previewCorona, [
    { opacity: 0, left: `${rimX}px`, top: `${rimY}px`, width: `${launchRim.width}px`, height: `${launchRim.height}px`, borderRadius: "50%" },
    { opacity: 1, offset: .24 },
    { opacity: 1, left: "0px", top: "0px", width: "100%", height: "100%", borderRadius: shape },
  ], flightStart, handoffEnd, landing);
  animate(screen, [
    { opacity: 0, clipPath: "inset(calc(50% - 32px) calc(50% - 32px) round 32px)" },
    { opacity: 1, clipPath: `inset(0px round ${shape})` },
  ], launchTime(330), handoffEnd, landing);
  animate(document.getElementById("ambient"), fadeIn, launchTime(400), end);
  animate(sample, fadeIn, handoffEnd, end);
  animate(dockLogo, [
    { opacity: 0 }, { opacity: 1, offset: between(dockFade, handoffStart, flightEnd) }, { opacity: 0 },
  ], handoffStart, flightEnd, "linear");
  animate(mark, [{ transform: stopping }, { transform: "var(--launch-dock)" }], flightStart, flightEnd, landing);

  const wordStart = launchTime(85);
  animate(word, [
    { transform: "translate(0, 10px) scale(1)", easing: "ease-out" },
    { transform: stopping, offset: between(flightStart, wordStart, flightEnd), easing: landing },
    { transform: "var(--launch-dock)" },
  ], wordStart, flightEnd, "linear");
  animate(word, [
    { opacity: 0, easing: "ease-out" },
    { opacity: 1, offset: between(launchTime(195), wordStart, flightEnd) },
    { opacity: 1, offset: between(handoffStart, wordStart, flightEnd) },
    { opacity: 0 },
  ], wordStart, flightEnd, "linear");
  for (const element of [logo, name]) animate(element, fadeIn, dockFade, flightEnd, "linear");

  for (const element of document.querySelectorAll(".titlebar .icon-btn, #mock-note")) {
    animate(element, fadeIn, revealStart, revealEnd);
  }
  for (const element of document.querySelectorAll(".look-heading, .look-description, .lyrics-actions, .home-side, #home-footer, #update-note")) {
    animate(element, riseIn, revealStart, revealEnd);
  }

  for (const sweep of overlay.querySelectorAll(".launch-sweep")) {
    animate(sweep, [{ transform: "rotate(0turn)" }, { transform: "rotate(1turn)" }], flightStart, end, "linear");
  }
  const edge = animate(layer("edge"), [
    { opacity: 0, easing: "ease-in-out" },
    { opacity: .8, offset: .27, easing: "ease-in-out" },
    { opacity: .8, offset: .63, easing: "ease-in-out" },
    { opacity: 0 },
  ], flightStart, end, "linear");

  const stop = () => {
    resize.disconnect();
    for (const animation of animations) animation.cancel();
    overlay.remove();
    onFinish();
  };
  edge.addEventListener("finish", stop, { once: true });
  return { stop, setColours };
}
