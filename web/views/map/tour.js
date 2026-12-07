// The Map style's tour: the walking route for each leg of a song, from the fixed city graph.
//
// Adapted from Stanza, the macOS lyric overlay by Harvey Rayhanson (MIT), revision a98885b:
//   Sources/MapTour.swift  - MapTour (Rules, starts, deadEnds, anchorLeg, buildRoad, the three
//                            attempts and the preference for a road with a corner), MapService.walk
//                            (the detour limit), MapLegPlan, MapRoad
//   Sources/MapStyle.swift - MapScene.update(look:leg:nodes:): one heading for the whole song
// The full MIT notice is in web/shared/third-party/stanza-LICENSE.txt.
//
// Stanza asks MapKit for walking directions one leg at a time, a few legs ahead, and draws only
// the roads it has been given so far. This tour keeps that shape - an anchor leg, three attempts
// at a destination, a longer turn after a dead end, roads looked up ahead of the music, and a fresh
// start where a seek lands far from any known road - but the answers come from city.js, which
// routes over the drawn grid: no network, no keys, no throttling, and the same roads every time.
//
// Three things MapKit did that a grid cannot, and what stands in for them:
//   * The street graph snaps both endpoints to crossings, keeping the whole walk on streets.
//   * MapKit could answer the same request differently later. The grid cannot, so a leg that
//     failed every attempt takes the route it has rather than stopping the walk for ever.
//   * MapKit knew the whole city, so a route always existed. Here a leg always gets a road too:
//     the map has no frame without one (no camera, no banner), so a leg is never left empty.
// Pure: no DOM, so tests/test_stanza_map.mjs runs it in Node.

import { createLegPlan, createRoad } from "./mapmath.js";
import { routeBetween } from "./city.js";

export const TOUR_RULES = Object.freeze({
  legsAhead: 5,        // roads kept ready beyond the leg being sung
  legsBack: 3,         // how far back a seek looks for a road to continue from
  attempts: 3,         // destinations tried for one leg
  bendWorthSpan: 200,  // on a leg this long, a route with a turn is worth one more try
  longestDetour: 2.4,  // a leg may be this much longer than planned ...
  detourSlack: 80,     // ... plus this many metres
  headingSalt: 9,      // MapTour.Rules.headingSalt: one compass heading for the song
  // A road is an A* walk over the grid, so the whole look-ahead window is filled in one go: it
  // happens once per sung line (and once after a seek), and costs nothing in between.
  roadBudget: 6,
});

// One song's roads. `plan` is plan.js's createPlan() result.
export function createTour(plan) {
  const spans = plan.spans;
  const roads = [];
  // Legs that begin at a seeded place instead of continuing the road before them (MapTour.starts).
  const starts = new Set([0]);
  // How often each leg found no usable route; the next try swings its turn further (deadEnds).
  const deadEnds = new Map();
  // One compass heading for every leg of the song, so the camera only ever pans (MapTour.heading).
  const heading = Math.trunc(plan.seed.unit(TOUR_RULES.headingSalt) * 360);

  // The leg to build from: the latest one at or before `leg` that has a road or starts a walk.
  // A seek that lands far from any road begins a fresh walk there (MapTour.anchorLeg).
  function anchorLeg(leg) {
    const last = Math.min(Math.max(0, leg), spans.length - 1);
    const earliest = Math.max(0, last - TOUR_RULES.legsBack);
    for (let index = last; index >= earliest; index--) {
      if ((index in roads) || starts.has(index)) return index;
    }
    starts.add(last);
    return last;
  }

  // One destination tried: the route, measured the way MapRoad measures one. `limit` applies
  // MapService.walk's rule that a route far longer than planned is no route at all.
  function walk(legPlan, attempt, limit) {
    const route = routeBetween(legPlan.start, legPlan.destination(attempt));
    if (!route) return null;
    const road = createRoad(route.points, route.signposts);
    if (!road) return null;
    if (limit && !(road.metres < legPlan.span * TOUR_RULES.longestDetour + TOUR_RULES.detourSlack)) return null;
    return road;
  }

  // MapTour.buildRoad: up to three destinations, a long leg preferring a route with a corner.
  function buildRoad(leg) {
    const previous = starts.has(leg) ? null : roads[leg - 1] || null;
    const legPlan = createLegPlan({
      leg,
      seed: plan.seed,
      span: spans[leg],
      previous,
      nudge: deadEnds.get(leg) || 0,
    });
    let straight = null;
    for (let attempt = 0; attempt < TOUR_RULES.attempts; attempt++) {
      const road = walk(legPlan, attempt, true);
      // A straight road was already found; this was its one chance to be beaten by a road with a turn.
      if (straight) return road && road.bends.length ? road : straight;
      if (!road) continue;
      if (!road.bends.length && legPlan.span > TOUR_RULES.bendWorthSpan) {
        straight = road;
        continue;
      }
      return road;
    }
    if (straight) return straight;
    // A fixed grid cannot answer differently on a later try, so the leg takes the route it has
    // rather than stopping the walk for ever (see the note at the top).
    const kept = walk(legPlan, 0, false);
    if (kept) return kept;
    deadEnds.set(leg, (deadEnds.get(leg) || 0) + 1);
    return null;
  }

  // Fill in the roads this leg needs: from the anchor up to a few legs ahead.
  function ensure(leg, budget = TOUR_RULES.roadBudget) {
    if (!spans.length) return 0;
    const target = Math.min(spans.length - 1, Math.max(0, leg) + TOUR_RULES.legsAhead);
    let made = 0;
    for (let index = anchorLeg(leg); index <= target && made < budget; index++) {
      if (index in roads) continue;
      roads[index] = buildRoad(index); // null too: a failed leg is not asked for again
      made++;
    }
    return made;
  }

  return {
    roads,
    heading,
    ensure,
    anchorLeg,
    roadAt: (leg) => roads[leg] ?? null,
    // For a header or a test: how many legs already have a road.
    built: () => roads.reduce((count, road) => count + (road ? 1 : 0), 0),
  };
}
