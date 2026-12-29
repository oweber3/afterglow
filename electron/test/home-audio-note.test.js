'use strict';
// Home window: where the audio notice goes in the dock, and how it is laid out.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

test('the audio notice gets a row of its own in the dock (AG20)', () => {
  const home = read('home', 'renderer', 'home.mjs');
  const css = read('home', 'renderer', 'room.css');

  // Built as a row inside the dock, with the words in a paragraph of that row.
  assert.match(home, /audioNoteRow = document\.createElement\("div"\)/);
  assert.match(home, /audioNoteRow\.id = "audio-note-row"/);
  assert.match(home, /audioNoteEl = document\.createElement\("p"\)/);
  assert.match(home, /audioNoteRow\.append\(audioNoteEl\)/);
  assert.match(home, /\$\("home-footer"\)\.append\(audioNoteRow\)/);
  assert.doesNotMatch(home, /\$\("home-footer"\)\.append\(audioNoteEl\)/,
    'appended straight into the dock, it is one more item on the controls\' line');
  assert.match(home, /audioNoteRow\.hidden = !text/);

  // The dock wraps, and the row takes a whole line: full width, its own line.
  assert.match(css, /\.dock \{[^}]*flex-wrap: wrap/);
  assert.match(css, /\.dock-note-row \{[^}]*flex: 1 0 100%/);
  // Tokens, not hard-coded colours, sizes or spacing.
  assert.match(css, /\.dock-note-row p \{[^}]*margin: var\(--ag-space-4\)/);
  assert.match(css, /\.dock-note-row p \{[^}]*font-size: var\(--ag-text-12\)/);
  assert.match(css, /\.dock-note-row p \{[^}]*color: var\(--room-muted\)/);
  assert.doesNotMatch(css.split('.dock-note-row p {')[1].split('}')[0],
    /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|\d+px/,
    'the notice uses the design tokens');
});

test('the dock keeps its note out of the way while audio works', () => {
  const model = read('home', 'renderer', 'model.mjs');
  // Nothing to say while audio works: audioNotice() is "" and the row hides.
  assert.match(model, /export function audioNotice\(status\)/);
  assert.match(model, /if \(!status \|\| status\.audio !== "unavailable"\) return "";/);
});
