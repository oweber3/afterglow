# Task: icons

Branch: `icons` (if your worktree's branch has another name, rename it first: `git branch -m icons`).

Owns: web/shared/data/icons.json, web/shared/icons.js, web/shared/icons/, tests/test_icons.mjs. Nothing else.

- icons.json: about 300 common lyric words mapped to Lucide icon names. Cover weather, nature, emotion, money, cars, city, night/day, body, music, fire/ice, time.
- web/shared/icons/: copy only the Lucide SVG files actually used, plus Lucide's license file (ISC). Get them from the lucide-static npm package in a temp directory outside the repo; do not add a package.json or node_modules to the repo.
- icons.js: ES module that works in the browser (fetching ./data/icons.json relative to itself) and can be given the data directly for Node tests. `iconFor(word)` returns the SVG's URL/path (relative to web/shared/, e.g. "icons/cloud-rain.svg") or null. Handle word variants: case, surrounding punctuation, plurals, -ing, -ed, and casual spellings (rainin').
- tests/test_icons.mjs (node --test): variants resolve, unknown words return null, every icon named in icons.json exists as a file in web/shared/icons/, and no unused SVG is present.

Run: `node --test tests/test_icons.mjs`.
