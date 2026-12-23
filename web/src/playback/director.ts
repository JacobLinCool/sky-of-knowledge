import { upperBound } from '../sky/clock.ts';
import { FLAG_BRIGHT } from '../sky/data.ts';
import { EVENT_STAR_BITS, EVENT_STAR_MASK, STANCE_DIM } from '../sky/filter.ts';
import type { Sky } from '../sky/sky.ts';
import {
  angleBetween,
  conjugate,
  dot,
  fromRotationVector,
  length,
  normalise,
  rotate,
  scale,
  turnBetween,
  type Vec3,
} from '../sky/vec.ts';

/**
 * The limits for slow turns, in fields of view per second and per second squared. This way the stars cross the
 * screen equally fast at every zoom: a star needs at least ten seconds from the top to the bottom. In a wide view
 * the speed stays below that, see `topSpeed`.
 */
export const TOP_SPEED = 0.1;
export const TOP_ACCELERATION = 0.04;
/** Every change of speed is also spread over about this time. */
const SOFT_SECONDS = 0.9;
/** The camera does not correct smaller differences than this, in fields of view. */
const TOLERANCE = 0.05;
/** The camera heads for the place where the plan wants it to be after this time. */
const LEAD_SECONDS = 2.5;

/** The sky is divided into rings of patches that are all about equally wide. */
const RINGS = 24;
const PATCH_ANGLE = Math.PI / RINGS;
const NEIGHBOUR_ANGLE = 1.45 * PATCH_ANGLE;
/** How far a plan looks ahead: about half a minute of playback. */
const STEPS = 48;
const LONGEST_STEP_SECONDS = 0.7;
/** How many pieces of a plan are made in a second. A plan has about 50. */
const PIECES_PER_SECOND = 60;
/** A trip that has not begun by this many steps after its time is dropped. */
const LATEST_START = 2;
/** A turn of one radian must show more flashes than staying does, by this share of the flashes of a year. */
const TURN_COST = 0.03;
/** A year is taken to have at least this many flashes, so that a few papers cannot turn the camera. */
const FEWEST_PER_YEAR = 2000;
/** Of more flashes than this, only an even sample is counted. This limits the work in one frame. */
const MOST_COUNTED = 30_000;

/** A place that is at least this many fields of view away can be reached by a trip, which is much faster. */
const TRIP_FROM = 1;
/** Like TURN_COST, but for a whole trip. */
const TRIP_COST = 0.015;
/** After a trip the camera stays for this long. The next trip is dearer at first, and this passes slowly. */
export const STAY_SECONDS = 5;
const SOON_SECONDS = 30;
const SOON_COST = 0.05;

/** The share of its flashes that every field should have in view, compared with the share of the sky in view. */
const FAIR_SHARE = 0.5;
/** What a field has missed counts up to this many years of its flashes. */
const MOST_MISSED = 0.4;
/** How much more the flashes of such a field count for each year, if they are as dense as on average. */
const MISSED_WEIGHT = 2;
/** A field with fewer flashes in a year is not missed. */
const FEWEST_OF_FIELD = 200;
/** If the date has moved by more than this since the last plan, it has jumped, and nothing was missed. */
const JUMP_SECONDS = 10;

/** Shares of the way from the middle of the view to its edge. A flash counts fully up to the first, then less. */
const FULL_UNTIL = 0.85;
const NONE_AFTER = 1.15;
/** A flash at the edge counts a little less than one in the middle, so that a single crowd is not left there. */
const LESS_AT_EDGE = 0.05;
const PATCHES_PER_FRAME = 50;
/** The same limit as in Sky.starAt. */
const FAINT_IS_VISIBLE = 0.25;

interface Plan {
  /** Playback positions. `step` is negative when the sky plays backwards. */
  start: number;
  step: number;
  /** Where the camera should be in the middle of each step, up to the trip. */
  path: Vec3[];
  /** The first trip, with the step in which it begins. */
  trip: { step: number; to: Vec3 } | null;
}

/** `count` is the number of flashes that this one stands for. */
type Visit = (star: number, field: number, count: number) => void;

interface Near {
  patch: number;
  /** Radians from the middle of the other patch. */
  angle: number;
}

/** Which patches are inside the view of a camera that faces a patch, and how much a flash there counts. */
interface View {
  radius: number;
  inside: { patches: Uint16Array; weights: Float32Array }[];
}

/**
 * Turns the camera so that as many of the coming flashes as possible are inside the view: slowly to places close
 * by, and now and then with a trip to a far one.
 *
 * It plans the next seconds of playback from the far end back to the present. For every patch of the sky it finds
 * how many flashes can still be seen from there, and whether to stay, to move to a neighbour or to begin a trip.
 * Turns and trips have a price, so the camera stays where it is unless a move is worth it. The flashes of a field
 * that has been out of view for long count more. Otherwise the camera would hardly ever leave the busiest fields.
 *
 * Each plan is made in small pieces, some in each frame, and the next one starts right after it. This way a change
 * of the filters, the speed or the date needs no special care.
 */
export class Director {
  private readonly centres: Vec3[] = [];
  /** For each ring, its first patch and the number of patches. */
  private readonly rings: { first: number; count: number }[] = [];
  private readonly neighbours: Near[][];
  private readonly patchOfStar: Uint16Array;
  /** The visible flashes of each patch, and those of each field in each patch. */
  private readonly flashes: Float32Array;
  private readonly flashesByField: Float32Array[];
  private view: View = { radius: 0, inside: [] };
  /** For each field, the visible flashes of a year, and how much was missed. */
  private readonly yearly: Float64Array;
  private readonly missed: Float64Array;
  private plan: Plan | null = null;
  private planning = this.makePlans();
  /** Since the last trip, or since something else has moved the camera. */
  private secondsHere = 0;
  /** The speed that the camera got last. If it has another one now, something else has moved it. */
  private spin: Vec3 | null = null;
  /** The speed that the camera is approaching, in its own space. */
  private wanted: Vec3 = [0, 0, 0];

  constructor(private readonly sky: Sky) {
    for (let r = 0; r < RINGS; r++) {
      const height = (r + 0.5) * PATCH_ANGLE - Math.PI / 2;
      const count = Math.max(3, Math.round(2 * RINGS * Math.cos(height)));
      this.rings.push({ first: this.centres.length, count });
      for (let i = 0; i < count; i++) {
        const turn = ((i + 0.5) / count) * 2 * Math.PI - Math.PI;
        const across = Math.cos(height);
        this.centres.push([across * Math.cos(turn), Math.sin(height), across * Math.sin(turn)]);
      }
    }
    this.neighbours = this.centres.map((centre) => this.patchesWithin(NEIGHBOUR_ANGLE, centre));
    this.flashes = new Float32Array(this.centres.length);
    const { fields } = sky.data.manifest;
    this.flashesByField = fields.map(() => new Float32Array(this.centres.length));
    this.yearly = new Float64Array(fields.length);
    this.missed = new Float64Array(fields.length);
    const { count, position } = sky.data.stars;
    this.patchOfStar = new Uint16Array(count);
    for (let i = 0; i < count; i++) {
      this.patchOfStar[i] = this.patchAt(position[3 * i], position[3 * i + 1], position[3 * i + 2]);
    }
  }

  /** Call before each frame while the camera may move by itself. After a break it starts softly again. */
  update(seconds: number): void {
    this.sky.camera.steer((spin) => this.steer(spin, seconds));
  }

  private steer(spin: Vec3, seconds: number): Vec3 | null {
    const { camera } = this.sky;
    const fov = radians(camera.fov);
    const top = this.topSpeed;
    const toCamera = conjugate(camera.orientation);
    const present = rotate(toCamera, spin);
    if (spin !== this.spin) {
      // Wait until a flick by hand has nearly died out, then start from its speed.
      if (length(spin) > top) return null;
      this.wanted = present;
      this.secondsHere = 0;
      this.plan = null;
      this.planning = this.makePlans();
    }
    this.secondsHere += seconds;
    const pieces = Math.max(1, Math.round(PIECES_PER_SECOND * seconds));
    for (let i = 0; i < pieces; i++) this.planning.next();

    const { plan } = this;
    const passed = plan ? this.stepsSince(plan) : -1;
    if (plan?.trip && passed >= plan.trip.step && passed < plan.trip.step + LATEST_START) {
      const { to } = plan.trip;
      camera.glideTo(to, camera.fov, camera.calmSeconds(angleBetween(camera.direction, to)), true);
      return null;
    }

    const goal = plan && passed >= 0 && passed < STEPS ? this.goal(plan, passed) : null;
    const turn: Vec3 = goal ? turnBetween([0, 0, -1], rotate(toCamera, goal)) : [0, 0, 0];
    const angle = length(turn);
    const speed = Math.min(top, Math.max(0, angle - TOLERANCE * fov) / LEAD_SECONDS);
    this.wanted = approach(this.wanted, scale(turn, speed / (angle || 1)), TOP_ACCELERATION * fov * seconds);
    // The result lies between the present and the wanted speed, so it stays within the same limits.
    const next = mix(present, this.wanted, 1 - Math.exp(-seconds / SOFT_SECONDS));
    this.spin = rotate(camera.orientation, next);
    return this.spin;
  }

  /** Radians per second. A slow turn is never so fast that the flashes would have to fade. */
  private get topSpeed(): number {
    const { fov, slowSpeed } = this.sky.camera;
    return radians(Math.min(TOP_SPEED * fov, slowSpeed));
  }

  /** How much of a plan has passed. It is not between 0 and STEPS if the date has moved elsewhere. */
  private stepsSince({ start, step }: Plan): number {
    return (this.sky.clock!.positionOf(this.sky.day) - start) / step;
  }

  /** Where the plan wants the camera to be soon. */
  private goal({ path, step }: Plan, passed: number): Vec3 {
    const at = passed + LEAD_SECONDS / Math.abs(step * this.sky.speed) - 0.5;
    const before = Math.min(Math.floor(at), STEPS - 2);
    return normalise(mix(path[before], path[before + 1], Math.min(1, at - before)));
  }

  /** Makes one plan after the other. Every pause ends a piece of the work. */
  private *makePlans(): Generator<void, never> {
    const { sky, centres, neighbours } = this;
    const rows = (count: number) => Array.from({ length: count }, () => new Float64Array(centres.length));
    /** What is seen from each patch in each step, and in all steps from there on. */
    const seen = rows(STEPS);
    const values = rows(STEPS + 1);
    /** What is seen during a stay after a trip. */
    const [stay] = rows(1);
    /** The next patch from each patch in each step. A trip to a patch is written as `centres.length + patch`. */
    const moves = seen.map(() => new Uint16Array(centres.length));
    /** The best place to reach in each step, for a stay of some seconds. */
    const arrivals = seen.map(() => ({ value: 0, patch: 0 }));
    let start = sky.clock!.positionOf(sky.day);
    for (;;) {
      yield* this.measureView();
      const last = start;
      start = sky.clock!.positionOf(sky.day);
      if (Math.abs((start - last) * sky.speed) < JUMP_SECONDS) this.noteMissed(last, start);
      const flashesPerYear = Math.max(FEWEST_PER_YEAR, this.countYear(start));
      yield;

      const secondsPerMove = PATCH_ANGLE / this.topSpeed;
      const stepsPerMove = Math.ceil(secondsPerMove / LONGEST_STEP_SECONDS);
      const stepSeconds = secondsPerMove / stepsPerMove;
      const step = stepSeconds / sky.speed;
      const turnCost = TURN_COST * flashesPerYear;
      const staySteps = Math.ceil(STAY_SECONDS / stepSeconds);
      const reach = this.measureTrips(stepSeconds);
      const { secondsHere } = this;

      stay.fill(0);
      for (let s = STEPS - 1; s >= 0; s--) {
        this.findFlashes(start + s * step, start + (s + 1) * step);
        this.addVisible(seen[s].fill(0));
        const here = secondsHere + s * stepSeconds;
        const soon = SOON_COST * Math.max(0, 1 - here / SOON_SECONDS);
        const tripCost = here < STAY_SECONDS ? Infinity : (TRIP_COST + soon) * flashesPerYear;
        const later = values[s + 1];
        for (let p = 0; p < centres.length; p++) {
          let best = later[p];
          let move = p;
          if (s % stepsPerMove === 0) {
            for (const { patch, angle } of neighbours[p]) {
              const value = later[patch] - turnCost * angle;
              if (value <= best) continue;
              best = value;
              move = patch;
            }
          }
          for (let t = reach.first; t < reach.lowest.length && s + t < STEPS; t++) {
            const { value, patch } = arrivals[s + t];
            // Flashes that are lit just after the start are cut off, so they count twice.
            const gain = value - tripCost - seen[s + 1][p];
            if (gain <= best) continue;
            const cosine = dot(centres[p], centres[patch]);
            if (cosine > reach.nearest || cosine < reach.lowest[t]) continue;
            best = gain;
            move = centres.length + patch;
          }
          values[s][p] = seen[s][p] + best;
          moves[s][p] = move;
        }
        const end = Math.min(STEPS, s + staySteps);
        const arrival = { value: -Infinity, patch: 0 };
        for (let p = 0; p < centres.length; p++) {
          stay[p] += seen[s][p] - (end < STEPS ? seen[end][p] : 0);
          const value = stay[p] + values[end][p];
          if (value <= arrival.value) continue;
          arrival.value = value;
          arrival.patch = p;
        }
        arrivals[s] = arrival;
        yield;
      }

      const here = this.restingPlace();
      const angles = centres.map((centre) => angleBetween(here, centre));
      const nearest = angles.indexOf(Math.min(...angles));
      const tripAt = (s: number, patch: number) => {
        const to = moves[s][patch] - centres.length;
        return to < 0 ? null : { step: s, to: centres[to] };
      };
      let trip = tripAt(0, nearest);
      let next = nearest;
      if (!trip) {
        angles.forEach((angle, patch) => {
          const gain = values[1][patch] - values[1][next] - turnCost * (angle - angles[next]);
          if (angle < NEIGHBOUR_ANGLE && gain > 0) next = patch;
        });
      }
      const path = [here];
      for (let s = 1; s < STEPS; s++) {
        // The middle of the present patch is not worth a movement.
        path.push(next === nearest ? here : centres[next]);
        trip ??= tripAt(s, next);
        if (!trip) next = moves[s][next];
      }
      this.plan = { start, step, path, trip };
    }
  }

  /** How far a trip can go, by the number of steps that it takes. All angles are given as their cosine. */
  private measureTrips(stepSeconds: number): { nearest: number; first: number; lowest: number[] } {
    const { camera } = this.sky;
    const nearest = TRIP_FROM * radians(camera.fov);
    const lowest: number[] = [];
    let first = STEPS;
    for (let angle = nearest; angle < Math.PI; angle += PATCH_ANGLE / 8) {
      const steps = Math.ceil(camera.calmSeconds(angle) / stepSeconds);
      first = Math.min(first, steps);
      lowest[steps] = Math.cos(angle);
    }
    lowest[lowest.length - 1] = -1;
    return { nearest: Math.cos(nearest), first, lowest };
  }

  /** Where the camera would come to rest if it began to stop now. A plan to stay must not make it turn back. */
  private restingPlace(): Vec3 {
    const { camera } = this.sky;
    if (!this.spin) return camera.direction;
    const braking = length(this.spin) / (2 * TOP_ACCELERATION * radians(camera.fov));
    return rotate(fromRotationVector(scale(this.spin, braking + SOFT_SECONDS)), camera.direction);
  }

  /** Follows how much each field has missed lately, from what the camera has seen since the last plan. */
  private noteMissed(from: number, to: number): void {
    const { yearly, missed, sky } = this;
    const { position } = sky.data.stars;
    const [x, y, z] = sky.camera.direction;
    const edge = Math.cos(this.view.radius);
    const fair = (FAIR_SHARE * (1 - edge)) / 2;
    this.visitFlashes(from, to, (star, field, count) => {
      const cosine = x * position[3 * star] + y * position[3 * star + 1] + z * position[3 * star + 2];
      const change = ((cosine > edge ? fair - 1 : fair) * count) / Math.max(1, yearly[field]);
      missed[field] = Math.min(MOST_MISSED, Math.max(0, missed[field] + change));
    });
  }

  /** Counts the visible flashes of each field in the year around a playback position, and returns their number. */
  private countYear(middle: number): number {
    const { yearly } = this;
    yearly.fill(0);
    this.visitFlashes(middle - 0.5, middle + 0.5, (_, field, count) => (yearly[field] += count));
    return yearly.reduce((a, b) => a + b);
  }

  /** Finds the visible flashes of each patch between two playback positions. */
  private findFlashes(from: number, to: number): void {
    const { flashes, flashesByField, patchOfStar, yearly, missed } = this;
    const found = flashesByField.map((list) => (list.fill(0), 0));
    this.visitFlashes(from, to, (star, field, count) => {
      flashesByField[field][patchOfStar[star]] += count;
      found[field] += count;
    });
    flashes.fill(0);
    flashesByField.forEach((list, field) => {
      // The largest conference of a field is the best time for a visit.
      const density = found[field] / Math.abs(to - from) / yearly[field];
      const weight = yearly[field] < FEWEST_OF_FIELD ? 1 : 1 + MISSED_WEIGHT * missed[field] * density;
      for (let p = 0; p < flashes.length; p++) flashes[p] += weight * list[p];
    });
  }

  /** Visits the visible flashes between two playback positions, or an even sample of them if they are many. */
  private visitFlashes(from: number, to: number, visit: Visit): void {
    const { clock, matching, renderer, camera, data } = this.sky;
    const { flags } = data.stars;
    const { moment, eventStart, events } = matching!;
    const eventAt = (position: number) => eventStart[upperBound(moment, clock!.dayAt(position))];
    const faintIsVisible = renderer.faintVisibility(camera) > FAINT_IS_VISIBLE;
    const first = eventAt(Math.min(from, to));
    const end = eventAt(Math.max(from, to));
    const every = Math.ceil((end - first) / MOST_COUNTED);
    for (let e = first; e < end; e += every) {
      const star = events[e] & EVENT_STAR_MASK;
      if (renderer.stanceOf(star) === STANCE_DIM) continue;
      if (!(flags[star] & FLAG_BRIGHT) && !faintIsVisible && !renderer.isAlwaysVisible(star)) continue;
      visit(star, events[e] >>> EVENT_STAR_BITS, every);
    }
  }

  /** Adds to each patch the flashes that are seen by a camera that faces it. */
  private addVisible(values: Float64Array): void {
    this.flashes.forEach((count, from) => {
      if (count === 0) return;
      const { patches, weights } = this.view.inside[from];
      for (let i = 0; i < patches.length; i++) values[patches[i]] += count * weights[i];
    });
  }

  /**
   * The view is taken to be round, with the same area on the screen as the real one. On the real data the exact
   * rectangle shows about one more flash in a hundred, but it would have to be measured again after every turn.
   */
  private *measureView(): Generator<void> {
    const { centres } = this;
    const { fov, viewport } = this.sky.camera;
    const halfHeight = 2 * Math.tan(radians(fov) / 4);
    const flatRadius = halfHeight * Math.sqrt((4 * viewport.width) / (Math.PI * viewport.height));
    const radius = 2 * Math.atan(flatRadius / 2);
    if (radius === this.view.radius) return;
    const inside: View['inside'] = [];
    for (const centre of centres) {
      const near = this.patchesWithin(NONE_AFTER * radius, centre);
      inside.push({
        patches: Uint16Array.from(near, ({ patch }) => patch),
        weights: Float32Array.from(near, ({ angle }) => {
          const way = angle / radius;
          const t = Math.min(1, (NONE_AFTER - way) / (NONE_AFTER - FULL_UNTIL));
          return t * t * (3 - 2 * t) * (1 - LESS_AT_EDGE * way * way);
        }),
      });
      if (inside.length % PATCHES_PER_FRAME === 0) yield;
    }
    this.view = { radius, inside };
  }

  private patchesWithin(radius: number, centre: Vec3): Near[] {
    const smallestCosine = Math.cos(Math.min(radius, Math.PI));
    const near: Near[] = [];
    this.centres.forEach((other, patch) => {
      if (dot(centre, other) >= smallestCosine) near.push({ patch, angle: angleBetween(centre, other) });
    });
    return near;
  }

  private patchAt(x: number, y: number, z: number): number {
    const ring = Math.min(RINGS - 1, Math.floor((Math.asin(y) + Math.PI / 2) / PATCH_ANGLE));
    const { first, count } = this.rings[ring];
    return first + Math.min(count - 1, Math.floor((Math.atan2(z, x) / (2 * Math.PI) + 0.5) * count));
  }
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

const mix = (a: Vec3, b: Vec3, share: number): Vec3 => [
  a[0] + (b[0] - a[0]) * share,
  a[1] + (b[1] - a[1]) * share,
  a[2] + (b[2] - a[2]) * share,
];

/** Moves from `a` to `b`, but not by more than `most`. */
function approach(a: Vec3, b: Vec3, most: number): Vec3 {
  const distance = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  return distance > most ? mix(a, b, most / distance) : b;
}
