// Featured-artist credits out of a song title (pure, no DOM).
//
// Mirrors the "feat." part of clean_title() in afterglow/lyrics.py: a bracket
// holding feat./ft./featuring anywhere, or a " - feat. X" tail. On top of that
// it also takes "(with X)" / "[with X]" (credit word first) and a bare
// trailing "feat. X" / "ft. X" / "featuring X". Other brackets such as
// "(Live)" or "(Remastered 2011)" are left alone.

const CREDIT = String.raw`(?:feat\.?|ft\.?|featuring)`;
// "(Remix feat. X)" keeps "(Remix)"; "(feat. X)" goes entirely.
const BRACKET = new RegExp(String.raw`\s*([\(\[])([^\)\]]*?)\s*(?<![\p{L}\p{N}])` + CREDIT + String.raw`(?![\p{L}\p{N}])\s*([^\)\]]*)[\)\]]`, "giu");
const WITH = /\s*[\(\[]\s*with\s+([^\)\]]+?)\s*[\)\]]/giu;
const TAIL = new RegExp(String.raw`\s+(?:[-–—]\s+)?(?:feat\.|ft\.|featuring\s)\s*(.+)$`, "iu");
const DASH = new RegExp(String.raw`\s+[-–—]\s+(?:feat|ft)(?![\p{L}\p{N}])\s*(.+)$`, "iu");

const norm = (s) => ` ${String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
const NAME_SPLIT = /\s*(?:,|&|\+|\band\b)\s*/i;

// names in "A & B" not already on the artist line; "" if all are there
function missingCredit(credit, artist) {
  const a = norm(artist || "");
  const names = credit.split(NAME_SPLIT).map((n) => n.trim()).filter(Boolean);
  const left = names.filter((n) => norm(n).trim() && !a.includes(norm(n)));
  if (!left.length) return "";
  if (left.length === names.length) return credit;
  return left.length === 1 ? left[0] : left.slice(0, -1).join(", ") + " & " + left[left.length - 1];
}

/**
 * splitTitle("Glass Rivers (feat. Mara Vell)", "Odd Lanterns")
 *   -> { title: "Glass Rivers", artist: "Odd Lanterns", featured: "Mara Vell" }
 * featured is "" when there is no credit or the artist line already names it.
 */
export function splitTitle(title, artist) {
  const t = typeof title === "string" ? title : "";
  const ar = typeof artist === "string" ? artist : "";
  const credits = [];
  let out = t.replace(BRACKET, (_m, open, before, who) => {
    if (who.trim()) credits.push(who.trim());
    const close = open === "[" ? "]" : ")";
    return before.trim() ? ` ${open}${before.trim()}${close}` : "";
  });
  out = out.replace(WITH, (_m, who) => { credits.push(who.trim()); return ""; });
  const tail = TAIL.exec(out) || DASH.exec(out);
  if (tail) { credits.push(tail[1].trim()); out = out.slice(0, tail.index); }
  out = out.replace(/\s+/g, " ").trim();
  if (!credits.length || !out) return { title: t.replace(/\s+/g, " ").trim(), artist: ar, featured: "" };
  const featured = missingCredit(credits.filter(Boolean).join(", "), ar);
  return { title: out, artist: ar, featured };
}
