// Notifications, one frame of it: where the few visible slots of the plan sit at one playback
// position. A browser port of Stanza's Sources/NotificationsFeed.swift.
//
// Stanza is a macOS lyric overlay by Harvey Rayhanson (Rayhanson-Git), MIT licensed, revision
// a98885b; the full MIT notice is in web/shared/third-party/stanza-LICENSE.txt. The newest slot
// rests on a baseline; each arrival pushes the feed up on a spring and older slots leave through
// the top. Every value is a closed-form function of the position, so there is no state to keep,
// which is what makes a pause, a seek and a replay all land in the same place.
//
// Pure: no DOM, no canvas. The painter (paint.js) draws what this places.

import {
  KIND, METRICS, SALTS, SPRINGS, kick, lerp, ring, seededUnit, smooth, springValue,
} from "./plan.js";

// MARK: Sizing and motion tables (NotificationsFeed.swift: NotifySizing, NotifyMotion)

export const SIZING = Object.freeze({
  bandShare: 0.125, referenceLine: 40, boost: 1.13, widthShare: 0.94,
  baseMin: 0.55, baseMax: 0.76, baseRoomBelow: 52,
  widgetHeadroom: 0.12, widgetHeadroomPad: 2, widgetScaleMin: 0.5,
  slotGap: 8,
  topCutoff: -22,          // slots whose bottom is above this are out of sight
  pushSlots: 4,            // arrivals that can still be pushing the feed
});

export const MOTION = Object.freeze({
  frame: 1 / 60,
  presenceFloor: 0.002,
  lastFadeDelay: 4.0, lastFadeLength: 2.5,
  idleDim: 0.45, idleDelay: 5.0, idleLength: 2.0, idleLead: 2.0, idleLeadLength: 0.8,
  // Stands in for a vertical motion blur (a Metal shader the source cannot compile): the same
  // travel value, as a much weaker all-round blur so the text stays readable.
  smearGain: 0.9, smearMax: 26, smearThreshold: 0.75, smearStandIn: 0.05,
  // Arrival
  wobbleDecay: 0.17,
  zoomOmega: 15.6, zoomStacked: 0.0315, zoomLongWord: 0.027,
  zoom: Object.freeze({ banner: 0.045, assistant: 0.054, widget: 0.0675, glance: 0.027 }),
  rippleReach: 3.0, rippleOmega: 12.0, rippleDelay: 0.035,
  arrivalScale: 0.88, arrivalFade: 0.07, arrivalBlur: 4, arrivalBlurLength: 0.14,
  handoff: 0.16,
  // Word kicks
  kickWindow: 1.5, longKick: 1.7,
  shoveReach: 1.9, shoveDecay: 0.17, shoveOmega: 12.0,
  thumpDecay: 0.12, thumpOmega: 17.0, thumpSquash: 0.032, thumpTilt: 1.8,
  // Slot tilt and squash
  tiltDegrees: 0.992, tiltFromWords: 0.25,
  squash: 0.028, squashOmega: 16.8, squashFromStack: 0.014, squashFromWords: 0.4,
  // Echo ring
  echoLength: 0.5, echoArrival: 0.4, echoStack: 0.3, echoLongWord: 0.85,
  // Stacks
  stackPeek: 6.5, stackInset: 16, stackTopStep: 5.5,
  stackMaxInsets: 3, stackMaxPeeks: 2, stackHidden: 2.9,
  stackRadiusGain: 1.5, stackContentFade: 0.45, stackFadeFrom: 2.0, stackFadeLength: 0.8,
  stackEnterShare: 0.6, stackEnterExtra: 14, stackEnterScale: 0.95,
});

// MARK: Kicks (NotificationsFeed.swift: NotifyKicks)

// What the newest item's words do to the whole feed: each one shoves it a little, long ones
// harder. Returns the offset, squash and tilt of the whole feed and, while a long-held word is
// recent, how long ago it began.
export function kicksOf(words, position) {
  let dx = 0;
  let dy = 0;
  let squash = 0;
  let tilt = 0;
  let longAge = null;
  for (const word of words) {
    const age = position - word.start;
    if (!(age >= 0 && age <= MOTION.kickWindow)) continue;
    const strength = word.isLong ? MOTION.longKick : 1;
    const shove = MOTION.shoveReach * strength * kick(age, MOTION.shoveDecay, MOTION.shoveOmega);
    const angle = 2 * Math.PI * seededUnit(word.start, SALTS.kickAngle);
    const thump = strength * kick(age, MOTION.thumpDecay, MOTION.thumpOmega);
    dx += shove * Math.cos(angle);
    dy += shove * Math.sin(angle);
    squash += MOTION.thumpSquash * thump;
    tilt += MOTION.thumpTilt * (seededUnit(word.start, SALTS.kickTilt) - 0.5) * thump;
    if (word.isLong) longAge = age;
  }
  return { offset: { dx, dy }, squash, tilt, longAge };
}

// MARK: Presence (NotificationsFeed.swift: NotifyFeed.presence)

// The feed fades out after the last line, and dims in a long silence that has no glance row.
// With reduced motion there is no fade at all: the same change happens where the fade would have
// finished, in one step (the owner's rule for this look: instant, no arriving or fading motion).
export function presenceOf(plan, current, position, reduceMotion = false) {
  const sinceEnd = position - plan.items[current].end;
  const step = (elapsed, length) => elapsed >= length;
  if (current + 1 >= plan.items.length) {
    if (reduceMotion) return step(sinceEnd, MOTION.lastFadeDelay + MOTION.lastFadeLength) ? 0 : 1;
    return 1 - smooth((sinceEnd - MOTION.lastFadeDelay) / MOTION.lastFadeLength);
  }
  const untilNext = plan.items[current + 1].start - position;
  if (reduceMotion) {
    const dimmed = step(sinceEnd, MOTION.idleDelay + MOTION.idleLength)
      && step(untilNext, MOTION.idleLead + MOTION.idleLeadLength);
    return dimmed ? 1 - MOTION.idleDim : 1;
  }
  return 1
    - MOTION.idleDim
      * smooth((sinceEnd - MOTION.idleDelay) / MOTION.idleLength)
      * smooth((untilNext - MOTION.idleLead) / MOTION.idleLeadLength);
}

// MARK: Stage (NotificationsFeed.swift: NotifyStage)

class NotifyStage {
  constructor({ plan, current, position, canvas, band, scale, reduceMotion }) {
    const byHeight = (band * SIZING.bandShare * scale) / SIZING.referenceLine * SIZING.boost;
    const unit = Math.min(byHeight, (canvas.width * SIZING.widthShare) / METRICS.columnWidth);
    const height = band / unit;
    const base = Math.max(SIZING.baseMin * height, Math.min(SIZING.baseMax * height, height - SIZING.baseRoomBelow));
    const room = base - SIZING.widgetHeadroom * height - SIZING.widgetHeadroomPad;
    this.plan = plan;
    this.position = position;
    this.current = current;
    this.unit = unit;
    this.base = base;
    this.widgetScale = Math.min(Math.max(room / METRICS.widgetHeight, SIZING.widgetScaleMin), 1);
    this.motion = reduceMotion ? 0 : 1;
    this.kicks = kicksOf(plan.items[current].words, position);
  }

  get newestSlot() {
    return this.plan.slotOf[this.current];
  }

  get newestSlotAge() {
    return this.position - this.plan.items[this.plan.slots[this.newestSlot][0]].start;
  }

  sizeOf(item) {
    return item.kind === KIND.widget
      ? { width: item.size.width * this.widgetScale, height: item.size.height * this.widgetScale }
      : item.size;
  }

  radiusOf(item) {
    switch (item.kind) {
      case KIND.assistant: return METRICS.panelRadius;
      case KIND.widget: return METRICS.widgetRadius * this.widgetScale;
      default: return METRICS.bannerRadius;
    }
  }

  // How far below its resting place the feed still is: every recent arrival starts a full slot down.
  // With reduced motion an arrival is where it lands at once, so the feed never travels.
  push(time) {
    if (!this.motion) return 0;
    let total = 0;
    const from = Math.max(0, this.newestSlot - SIZING.pushSlots + 1);
    for (let slot = from; slot <= this.newestSlot; slot++) {
      const first = this.plan.items[this.plan.slots[slot][0]];
      total += (this.sizeOf(first).height + SIZING.slotGap) * (1 - springValue(SPRINGS.push, time - first.start));
    }
    return total;
  }

  // A swell of the whole feed as an item lands, and a smaller one for a long-held word.
  get zoom() {
    const item = this.plan.items[this.current];
    const stackedOn = this.plan.slots[this.newestSlot][0] !== this.current;
    const strength = stackedOn ? MOTION.zoomStacked : (MOTION.zoom[item.kind] || 0);
    const landing = ring(this.position - item.start, MOTION.wobbleDecay, MOTION.zoomOmega);
    const held = this.kicks.longAge === null ? 0 : ring(this.kicks.longAge, MOTION.wobbleDecay, MOTION.zoomOmega);
    return 1 + this.motion * (strength * landing + MOTION.zoomLongWord * held);
  }

  // The small "listening" capsule that shows before an assistant panel.
  get pillPose() {
    if (this.current + 1 >= this.plan.items.length) return null;
    const next = this.plan.items[this.current + 1];
    const age = this.position - (next.start - next.lead);
    if (next.kind !== KIND.assistant || !(next.lead > 0) || !(age >= 0)) return null;
    return { seed: next.seed, age, top: this.base + this.push(this.position) + SIZING.slotGap };
  }

  // Slots from the newest upward until they pass the top of the band, returned oldest first.
  slotPoses() {
    const poses = [];
    let bottom = this.base + this.push(this.position);
    let slot = this.newestSlot;
    while (slot >= 0 && bottom > SIZING.topCutoff) {
      const pose = this.slotPose(slot, poses.length, bottom);
      poses.push(pose);
      bottom -= pose.rect.height + SIZING.slotGap;
      slot -= 1;
    }
    return poses.reverse();
  }

  slotPose(slot, level, bottom) {
    const range = this.plan.slots[slot];
    const started = [];
    for (let index = range[0]; index < range[1]; index++) {
      if (this.plan.items[index].start <= this.position) started.push(this.plan.items[index]);
    }
    const shown = started.length ? started : [this.plan.items[range[0]]];
    const sizes = shown.map((item) => this.sizeOf(item));
    const settles = shown.slice(1).map((item) => (this.motion ? springValue(SPRINGS.stack, this.position - item.start) : 1));
    // A stack grows by a peek per added banner, plus whatever taller or shorter the new front card is.
    let growth = 0;
    settles.forEach((settled, offset) => {
      growth += settled * (MOTION.stackPeek + sizes[offset + 1].height - sizes[offset].height);
    });
    const rippleAge = this.newestSlotAge - MOTION.rippleDelay * level;
    const ripple = level === 0
      ? 0
      : -MOTION.rippleReach * this.motion * ring(rippleAge, MOTION.wobbleDecay, MOTION.rippleOmega);
    const height = sizes[0].height + growth;
    const rect = {
      x: (METRICS.columnWidth - sizes[0].width) / 2,
      y: bottom - height + ripple,
      width: sizes[0].width,
      height,
    };
    const cards = shown.length === 1
      ? [this.arrivingCard(shown[0], rect)]
      : this.stackCards(shown, sizes, settles, rect);
    const age = this.position - shown[0].start;
    const stackAge = shown.length > 1 ? this.position - shown[shown.length - 1].start : null;
    const isStill = shown[0].kind === KIND.glance;
    const ringShape = shown.length === 1
      ? { rect: cards[0].rect, radius: cards[0].radius }
      : { rect, radius: METRICS.bannerRadius };
    return {
      cards,
      rect,
      ringRect: ringShape.rect,
      ringRadius: ringShape.radius,
      tiltDegrees: isStill ? 0 : this.tilt(shown[0].seed, age, level === 0),
      squash: isStill ? 0 : this.squash(age, stackAge, level === 0),
      echoes: this.echoes(age, stackAge, level === 0),
    };
  }

  tilt(seed, age, isNewest) {
    const sign = seededUnit(seed, SALTS.slotTilt) >= 0.5 ? 1 : -1;
    const landing = sign * MOTION.tiltDegrees * kick(age, MOTION.shoveDecay, MOTION.shoveOmega);
    return this.motion * (landing + (isNewest ? MOTION.tiltFromWords * this.kicks.tilt : 0));
  }

  squash(age, stackAge, isNewest) {
    const landing = MOTION.squash * ring(age, MOTION.wobbleDecay, MOTION.squashOmega);
    const stacking = MOTION.squashFromStack
      * (stackAge === null ? 0 : kick(stackAge, MOTION.shoveDecay, MOTION.shoveOmega));
    return this.motion * (landing + stacking + (isNewest ? MOTION.squashFromWords * this.kicks.squash : 0));
  }

  echoes(age, stackAge, isNewest) {
    // An echo is a ring that grows and fades out of the card: with Reduce Motion nothing travels, so
    // there is no ring at all (the card is where it lands from its first frame).
    if (!this.motion) return [];
    const sources = [
      { strength: MOTION.echoArrival, age },
      { strength: MOTION.echoStack, age: stackAge },
      { strength: MOTION.echoLongWord, age: isNewest ? this.kicks.longAge : null },
    ];
    const echoes = [];
    for (const source of sources) {
      if (source.age === null || !(source.age >= 0) || source.age >= MOTION.echoLength) continue;
      echoes.push({ strength: source.strength, phase: source.age / MOTION.echoLength });
    }
    return echoes;
  }

  // A card on its own: it swells into place, or (an assistant panel after a pause) grows out of
  // the pill.
  arrivingCard(item, slot) {
    const age = this.position - item.start;
    const grown = this.motion ? springValue(SPRINGS.panel, age) : 1;
    const radius = this.radiusOf(item);
    if (item.kind === KIND.assistant && item.lead > 0) {
      const size = {
        width: lerp(METRICS.pillWidth, slot.width, grown),
        height: lerp(METRICS.pillHeight, slot.height, grown),
      };
      const rect = {
        x: slot.x + slot.width / 2 - size.width / 2,
        y: slot.y,
        width: size.width,
        height: size.height,
      };
      // NotifyCardPose's defaults: alpha 1, no blur, full content.
      return {
        item,
        rect,
        rest: slot,
        radius,
        age,
        alpha: 1,
        blur: 0,
        content: 1,
        handoff: this.motion ? Math.max(0, 1 - age / MOTION.handoff) : 0,
      };
    }
    const scale = lerp(MOTION.arrivalScale, 1, grown);
    const size = { width: slot.width * scale, height: slot.height * scale };
    const rect = {
      x: slot.x + slot.width / 2 - size.width / 2,
      y: slot.y + slot.height - size.height,
      width: size.width,
      height: size.height,
    };
    return {
      item,
      rect,
      rest: slot,
      radius: radius * scale,
      age,
      alpha: this.motion ? fadeIn(age) : 1,
      blur: this.motion ? arrivalBlur(age) : 0,
      content: 1,
      handoff: 0,
    };
  }

  // A stack: the newest banner in front, each older one sunk behind it and peeking out below.
  stackCards(shown, sizes, settles, slot) {
    const frontIndex = shown.length - 1;
    const lift = MOTION.stackPeek * settles.reduce((sum, settled) => sum + settled, 0);
    const frontRest = {
      x: slot.x,
      y: slot.y + slot.height - lift - sizes[frontIndex].height,
      width: slot.width,
      height: sizes[frontIndex].height,
    };
    const front = frontCard(shown[frontIndex], frontRest, settles[frontIndex - 1], this.position, this.motion);
    const cards = [front];
    const cutouts = [{ rect: front.rect, radius: front.radius }];
    for (let index = frontIndex - 1; index >= 0; index--) {
      // settles[j - 1] belongs to shown[j], so the cards in front of `index` are settles[index...].
      let depth = 0;
      for (let j = index; j < settles.length; j++) depth += settles[j];
      if (depth >= MOTION.stackHidden) continue;
      const card = buriedCard(shown[index], sizes[index].height, depth, frontRest, cutouts, this.position);
      cards.unshift(card);
      cutouts.push({ rect: card.rect, radius: card.radius });
    }
    return cards;
  }
}

function fadeIn(age) {
  return Math.min(Math.max(age / MOTION.arrivalFade, 0), 1);
}

function arrivalBlur(age) {
  return MOTION.arrivalBlur * Math.max(0, 1 - age / MOTION.arrivalBlurLength);
}

function frontCard(item, rest, settled, position, motion = 1) {
  const age = position - item.start;
  const scale = motion ? lerp(MOTION.stackEnterScale, 1, settled) : 1;
  const drop = motion ? (MOTION.stackEnterShare * rest.height + MOTION.stackEnterExtra) * (1 - settled) : 0;
  const rect = {
    x: rest.x + rest.width / 2 - (rest.width * scale) / 2,
    y: rest.y + rest.height / 2 + drop - (rest.height * scale) / 2,
    width: rest.width * scale,
    height: rest.height * scale,
  };
  return {
    item,
    rect,
    rest,
    radius: METRICS.bannerRadius * scale,
    age,
    alpha: motion ? fadeIn(age) : 1,
    blur: motion ? arrivalBlur(age) : 0,
    content: 1,
    handoff: 0,
    cutouts: [],
  };
}

function buriedCard(item, height, depth, front, cutouts, position) {
  const sunk = depth;
  const inset = MOTION.stackInset * Math.min(sunk, MOTION.stackMaxInsets);
  const peeks = Math.min(sunk, MOTION.stackMaxPeeks);
  const bottom = front.y + front.height + MOTION.stackPeek * peeks;
  const top = lerp(bottom - height, front.y + MOTION.stackTopStep * peeks, Math.min(sunk, 1));
  const rect = {
    x: front.x + inset,
    y: top,
    width: front.width - 2 * inset,
    height: bottom - top,
  };
  return {
    item,
    rect,
    rest: rect,
    radius: METRICS.bannerRadius + MOTION.stackRadiusGain * Math.min(sunk, 1),
    age: position - item.start,
    alpha: 1 - smooth((depth - MOTION.stackFadeFrom) / MOTION.stackFadeLength),
    blur: 0,
    content: 1 - smooth(depth / MOTION.stackContentFade),
    handoff: 0,
    // Value semantics in the source: this card keeps only the outlines in front of it as they were.
    cutouts: cutouts.slice(),
  };
}

// MARK: One frame (NotificationsFeed.swift: NotifyFeed)

// nil when nothing is on screen: before the first item, or once the last one has faded.
export function buildFeed({ plan, position, canvas, band, scale, reduceMotion }) {
  if (!(band > 0) || !(canvas.width > 0) || !plan.items.length) return null;
  const current = plan.currentIndex(position);
  if (current === null) return null;
  const presence = presenceOf(plan, current, position, reduceMotion);
  if (presence < MOTION.presenceFloor) return null;
  const stage = new NotifyStage({ plan, current, position, canvas, band, scale, reduceMotion });
  const zoom = stage.zoom;
  const unit = stage.unit;
  const travel = stage.push(position) - stage.push(position + MOTION.frame);
  const smear = Math.min(unit * Math.abs(travel) * MOTION.smearGain, MOTION.smearMax);
  return {
    plan,
    presence,
    slots: stage.slotPoses(),
    pill: stage.pillPose,
    scale: unit * zoom,
    origin: {
      x: canvas.width / 2 - (METRICS.columnWidth / 2) * unit * zoom + unit * stage.kicks.offset.dx * stage.motion,
      // The zoom is anchored on the baseline, so the newest card swells in place.
      y: unit * stage.kicks.offset.dy * stage.motion + (1 - zoom) * unit * stage.base,
    },
    blur: smear > MOTION.smearThreshold ? smear * MOTION.smearStandIn : 0,
    base: stage.base,
    motion: stage.motion,
  };
}
