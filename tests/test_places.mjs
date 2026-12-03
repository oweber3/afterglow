// node --test tests/test_places.mjs
// All lyric lines below are original, made-up test lines.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createPlaceFinder, setPlacesData, findPlace as globalFind } from '../web/shared/places.js';

const here = dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(readFileSync(join(here, '..', 'web', 'shared', 'data', 'places.json'), 'utf8'));
const { findPlace } = createPlaceFinder(data);

// [line, expected name]
const MATCHES = [
  ['Driving all night down to Chicago', 'Chicago'],
  ['we left Tulsa before the sun came up', 'Tulsa'],
  ['I keep dreaming of Paris in the rain', 'Paris'],
  ['She grew up in Houston, Texas', 'Houston'],
  ['lights go out in new york', 'New York City'],
  ['Welcome to NYC, where the lights are loud', 'New York City'],
  ['Landed in LA with a dollar and a plan', 'Los Angeles'],
  ['Back home in ATL I know every street', 'Atlanta'],
  ['Throwing up the sign for H-Town tonight', 'Houston'],
  ['Everybody in the Bay is moving slow', 'San Francisco Bay Area'],
  ['We walked across the Golden Gate Bridge at dawn', 'Golden Gate Bridge'],
  ['Standing on the Brooklyn Bridge at midnight', 'Brooklyn Bridge'],
  ['London Bridge is where we said goodbye', 'London Bridge'],
  ['Rolling down Sunset Boulevard with the windows down', 'Sunset Boulevard'],
  ['Meet me on Bourbon Street when the band plays', 'Bourbon Street'],
  ['A kid from Compton with a notebook full of rhymes', 'Compton'],
  ['Nothing but sunshine in Phoenix this time', 'Phoenix'],
  ['I left my heart in Nice last summer', 'Nice'],
  ['Took a train from Reading to the sea', 'Reading'],
  ['We drove through Mobile and never looked back', 'Mobile'],
  ['She said hello from Mobile', 'Mobile'],
  ['sailing to nice at dawn', 'Nice'], // all-lowercase line, after a preposition
  ['hello from phoenix tonight', 'Phoenix'],
  ['Sold out the show at Madison Square Garden', 'Madison Square Garden'],
  ['Under the bright lights of Wrigley Field', 'Wrigley Field'],
  ['Philly summers, never going back', 'Philadelphia'],
  ['Vegas lights are calling me', 'Las Vegas'],
  ['Cold nights in Boston and Detroit', 'Boston'],
  ['Montmartre at midnight, a violin plays', 'Montmartre'],
  ['The Windy City knows my name', 'Chicago'],
  ['We ride the A train to Harlem', 'Harlem'],
  ['Flying into Tokyo on a Tuesday', 'Tokyo'],
  ['Back in California, nothing is the same', 'California'],
  ['Cali sunsets and a dusty car', 'California'],
  ['Texas heat on a Sunday', 'Texas'],
  ['From Canada to Mexico we ran', 'Canada'],
  ['Hello from Wembley, are you ready', 'Wembley'],
  ['Walking down Abbey Road in the fog', 'Abbey Road'],
  ['Saint Louis blues on a rainy day', 'St. Louis'],
  ['Hanging out in Washington, D.C. all summer', 'Washington, D.C.'],
  ['Stood at the edge of the Grand Canyon', 'Grand Canyon'],
  ['Memphis, Tennessee, give me one more night', 'Memphis'],
  ['Nashville nights and neon signs', 'Nashville'],
  ['She is from Buffalo, a cold winter town', 'Buffalo'],
  ['I want to be in America tonight', 'United States'],
  ['I was born in Madrid and raised in Lisbon', 'Madrid'],
  ["That's Chicago's finest, no doubt", 'Chicago'],
  ['She got her start in Phoenix, Arizona', 'Phoenix'],
  ['Dancing all night in The Mission', 'The Mission'],
];

for (const [line, name] of MATCHES) {
  test(`match: ${line}`, () => {
    const r = findPlace(line);
    assert.ok(r, `expected a match for: ${line}`);
    assert.equal(r.name, name);
    assert.ok(r.display && r.kind);
  });
}

const NO_MATCH = [
  'We danced all night and nobody cared',
  'It was a nice day for a long walk',
  'Nice try, but I am not coming back',
  'Mobile phones buzz in the dark',
  'Reading the letters you left on the floor',
  'Reading is my favorite thing to do',
  'You are so nice to me',
  'Phoenix rising from the ashes of the night',
  'la la la la, sing it again',
  'La la la, na na na',
  'LA LA LA LA',
  'She wore an orange scarf',
  'I told her the bay was cold', // lowercase "the bay" is just water
  'Austin was the name of my best friend',
  'Madison called me twice today',
  'I read the news and then I slept',
  'Take Me Home Reading Tonight',
  'Phoenix is where I got my start',
  'Nice Weather Down Here Tonight',
  'Hold On Tight Mobile Life Goes',
  'We are the champions of the neighborhood',
  'Hello. Nice to meet you again',
  'Paradise is just another word',
  '',
  '   ',
  '1 2 3 4',
  'dc comics and a cup of tea',
  'Buffalo wings and a cold drink', // first word, ambiguous
  'Jordan shot the ball at the buzzer',
  'The nicest thing about the road is leaving',
  'Mississippi mud and a tired old song'.replace('Mississippi', 'Misery'),
  'I wish you well, wherever you go',
];

for (const line of NO_MATCH) {
  test(`no match: ${JSON.stringify(line)}`, () => {
    assert.equal(findPlace(line), null, `unexpected match for: ${line}`);
  });
}

test('longest match wins over shorter ones', () => {
  assert.equal(findPlace('Crossing the Brooklyn Bridge into the city').name, 'Brooklyn Bridge');
  assert.equal(findPlace('Wall Street never sleeps').name, 'Wall Street');
  assert.equal(findPlace('Hollywood Boulevard in the rain').name, 'Hollywood Boulevard');
  assert.equal(findPlace('Madison Square Garden tonight').name, 'Madison Square Garden');
  assert.equal(findPlace('Houston Street and a dime').name, 'Houston Street');
  assert.equal(findPlace('Standing under the Tower Bridge lights').name, 'Tower Bridge');
});

test('returned entry has name, display, kind', () => {
  const r = findPlace('Wandering around Chicago');
  assert.equal(r.display, 'Chicago, IL');
  assert.equal(r.kind, 'city');
  assert.equal(r.matched, 'Chicago');
  const b = findPlace('Under the Golden Gate Bridge');
  assert.equal(b.kind, 'bridge');
  assert.equal(b.display, 'Golden Gate Bridge, San Francisco');
});

test('case-sensitive abbreviations do not fire on lowercase words', () => {
  assert.equal(findPlace('she said la la la as she walked away'), null);
  assert.equal(findPlace('I was lost in the la of it all'), null);
  assert.equal(findPlace('Welcome to LA').name, 'Los Angeles');
});

test('accents and punctuation are ignored', () => {
  assert.equal(findPlace('Montréal, Montreal, night after night').name.startsWith('Montr'), true);
  assert.equal(findPlace('"Chicago!" they shouted').name, 'Chicago');
});

test('module-level findPlace works after setPlacesData', () => {
  assert.equal(globalFind('Chicago tonight'), null); // nothing loaded yet
  setPlacesData(data);
  assert.equal(globalFind('Chicago tonight').name, 'Chicago');
});

test('data file is small and carries the GeoNames attribution', () => {
  const size = readFileSync(join(here, '..', 'web', 'shared', 'data', 'places.json')).length;
  assert.ok(size < 1.5 * 1024 * 1024, `places.json is ${size} bytes`);
  assert.match(data.meta.attribution, /GeoNames/);
  assert.match(data.meta.attribution, /CC BY 4\.0/);
  const kinds = new Set(data.places.map((p) => p.kind));
  for (const k of ['city', 'country', 'bridge', 'street', 'neighborhood', 'arena']) assert.ok(kinds.has(k), k);
  const landmarks = data.places.filter((p) => ['bridge', 'street', 'neighborhood', 'arena', 'landmark'].includes(p.kind));
  assert.ok(landmarks.length >= 150, `only ${landmarks.length} landmarks`);
});

test('lookups are fast', () => {
  const lines = [
    ...MATCHES.map((m) => m[0]),
    ...NO_MATCH,
    'And the music plays on and on and on while we drive',
  ];
  for (let i = 0; i < 2000; i++) findPlace(lines[i % lines.length]); // warm up
  const n = 20000;
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < n; i++) findPlace(lines[i % lines.length]);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / n;
  assert.ok(ms < 0.5, `average lookup ${ms.toFixed(4)} ms`);
});

test('index builds quickly', () => {
  const t0 = process.hrtime.bigint();
  createPlaceFinder(data);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(ms < 500, `index build ${ms.toFixed(1)} ms`);
});
