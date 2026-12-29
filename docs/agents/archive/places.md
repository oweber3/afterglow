# Task: places

Branch: `places` (if your worktree's branch has another name, rename it first: `git branch -m places`).

Owns: tools/build_places.py, web/shared/data/places.json, web/shared/places.js, tests/test_places.mjs. Nothing else.

- tools/build_places.py builds places.json from GeoNames cities15000 + countryInfo (download.geonames.org), plus about 150 hand-picked famous landmarks (bridges, streets, neighborhoods, arenas) defined in the script. Each entry: name, aliases, display ("Chicago, IL" / "Golden Gate Bridge, San Francisco"), kind. Under 1.5 MB (trim by population and fields as needed). Commit the generated JSON but not the source data: download into the system temp directory, never into the repo. GeoNames is CC BY 4.0: put an attribution string in the JSON's top-level metadata.
- places.js: ES module that works in the browser (fetching ./data/places.json relative to itself) and can be given the data directly for Node tests. `findPlace(lineText)`: longest multi-word match first, word boundaries, case-insensitive, with short forms (NYC, LA, ATL, H-Town, the Bay). Returns the matched entry (at least name, display, kind) or null. It is called once per lyric line, so build an index once; a lookup should take well under 1 ms.
- Ambiguous names ("Mobile", "Reading", "Nice", "Phoenix", and other cities that are common English words) match only when capitalized in the original text and not the first word of the line, or when preceded by in, to, from, or at.
- tests/test_places.mjs (node --test): 40+ test lines of made-up lyrics, with both matches and must-not-match cases.

Run: `node --test tests/test_places.mjs`.
