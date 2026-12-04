// "What's new" in the home window: a short summary per version (electron/lib/whatsnew.js),
// drawn as plain text, with "See everything that changed" opening the version's
// GitHub release page (the main process builds the URL). The lines come from files
// made from commit messages, so nothing here ever goes through innerHTML: only
// createElement and textContent. The newest version shows open; older ones are folded.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// "2026-12-03" -> "December 3, 2026" (no time zones involved); "" for anything else.
export function formatDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return "";
  const month = MONTHS[Number(m[2]) - 1];
  const day = Number(m[3]);
  return month && day >= 1 && day <= 31 ? `${month} ${day}, ${m[1]}` : "";
}

// "and 30 more fixes and improvements"; "" for none.
export function moreLine(n) {
  if (!Number.isInteger(n) || n <= 0) return "";
  return n === 1 ? "and 1 more fix or improvement" : `and ${n} more fixes and improvements`;
}

// Only a released version (X.Y.Z) has a release page; a dev build's X.Y.Z-dev.N has none.
export function hasReleasePage(version) {
  return typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version);
}

// The dialog's line under the title.
export function whatsNewLead(info) {
  const versions = info && Array.isArray(info.versions) ? info.versions : [];
  if (!versions.length) return "There are no notes in this copy of Afterglow.";
  if (info.mode === "update") return `Afterglow was updated to ${versions[0].version}. The highlights:`;
  return "The highlights of each version of Afterglow, newest first.";
}

function el(doc, tag, className, text) {
  const e = doc.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = String(text);
  return e;
}

function versionHead(doc, v, tag) {
  const head = el(doc, tag, "wn-version");
  head.append(el(doc, "span", "wn-number", `Afterglow ${v.version}`));
  const date = formatDate(v.date);
  if (date) head.append(el(doc, "span", "wn-date", date));
  return head;
}

function summaryOf(doc, v) {
  const box = el(doc, "div", "wn-summary");
  const ul = el(doc, "ul", "wn-list");
  for (const t of Array.isArray(v.highlights) ? v.highlights : []) {
    if (typeof t === "string" && t) ul.append(el(doc, "li", null, t));
  }
  box.append(ul);
  const more = moreLine(v.more);
  const release = hasReleasePage(v.version);
  if (more || release) {
    const foot = el(doc, "p", "wn-more");
    if (more) foot.append(el(doc, "span", null, more));
    if (release) {
      const b = el(doc, "button", "link wn-release", "See everything that changed");
      b.type = "button";
      b.dataset.release = v.version; // home.mjs sends it to the main process, which checks it again
      foot.append(b);
    }
    box.append(foot);
  }
  return box;
}

// Fills `box` with the versions (newest first). doc: the document (a stand-in in tests).
export function renderWhatsNew(box, versions, doc = globalThis.document) {
  box.replaceChildren();
  const list = Array.isArray(versions) ? versions.filter((v) => v && typeof v.version === "string") : [];
  list.forEach((v, i) => {
    if (i === 0) {
      const sec = el(doc, "section", "wn-latest");
      sec.append(versionHead(doc, v, "h3"), summaryOf(doc, v));
      box.append(sec);
      return;
    }
    const d = el(doc, "details", "wn-older");
    const sum = el(doc, "summary");
    sum.append(versionHead(doc, v, "span"));
    d.append(sum, summaryOf(doc, v));
    box.append(d);
  });
}
