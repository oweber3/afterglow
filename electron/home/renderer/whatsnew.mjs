// "What's new" in the home window: the notes the main process sends
// (electron/lib/whatsnew.js), drawn as plain text. The notes come from commit
// messages, so nothing here ever goes through innerHTML: only createElement and
// textContent. The newest version shows in full; older ones are folded away.

export const SECTIONS = [
  { key: "new", title: "New" },
  { key: "fixed", title: "Fixed" },
  { key: "faster", title: "Faster" },
];

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// "2026-12-03" -> "December 3, 2026" (no time zones involved); "" for anything else.
export function formatDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return "";
  const month = MONTHS[Number(m[2]) - 1];
  const day = Number(m[3]);
  return month && day >= 1 && day <= 31 ? `${month} ${day}, ${m[1]}` : "";
}

export function changeCount(v) {
  return SECTIONS.reduce((n, s) => n + (Array.isArray(v[s.key]) ? v[s.key].length : 0), 0);
}

// The dialog's heading line under the title.
export function whatsNewLead(info) {
  const versions = info && Array.isArray(info.versions) ? info.versions : [];
  if (!versions.length) return "There are no notes in this copy of Afterglow.";
  if (info.mode === "update") {
    return versions.length > 1
      ? `Afterglow was updated to ${versions[0].version}. Here's what changed since you last looked.`
      : `Afterglow was updated to ${versions[0].version}. Here's what changed.`;
  }
  return "What changed in each version of Afterglow, newest first.";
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

function sectionsOf(doc, v) {
  const frag = doc.createElement("div");
  frag.className = "wn-sections";
  for (const s of SECTIONS) {
    const items = Array.isArray(v[s.key]) ? v[s.key].filter((t) => typeof t === "string" && t) : [];
    if (!items.length) continue;
    frag.append(el(doc, "h4", `wn-kind wn-${s.key}`, s.title));
    const ul = el(doc, "ul", "wn-list");
    for (const t of items) ul.append(el(doc, "li", null, t));
    frag.append(ul);
  }
  return frag;
}

// Fills `box` with the versions (newest first). doc: the document (a stand-in in tests).
export function renderWhatsNew(box, versions, doc = globalThis.document) {
  box.replaceChildren();
  const list = Array.isArray(versions) ? versions.filter((v) => v && typeof v.version === "string") : [];
  list.forEach((v, i) => {
    if (i === 0) {
      const sec = el(doc, "section", "wn-latest");
      sec.append(versionHead(doc, v, "h3"), sectionsOf(doc, v));
      box.append(sec);
      return;
    }
    const d = el(doc, "details", "wn-older");
    const sum = el(doc, "summary");
    sum.append(versionHead(doc, v, "span"));
    const n = changeCount(v);
    sum.append(el(doc, "span", "wn-count", `${n} ${n === 1 ? "change" : "changes"}`));
    d.append(sum, sectionsOf(doc, v));
    box.append(d);
  });
}
