const ID = "afterglow-ui-tokens";
const HREF = new URL("./tokens.css", import.meta.url).href;

// The player bar and quick panel can mount in the same view.
export function loadUITokens(doc) {
  if (doc.getElementById?.(ID)) return;
  const link = doc.createElement("link");
  link.id = ID;
  link.rel = "stylesheet";
  link.href = HREF;
  (doc.head || doc.documentElement).appendChild(link);
}
