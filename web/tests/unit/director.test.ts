import { describe, expect, test } from 'vitest';
import { Director, STAY_SECONDS, TOP_ACCELERATION, TOP_SPEED } from '../../src/playback/director.ts';
import { Camera, SLOW_SPEED } from '../../src/sky/camera.ts';
import { Clock } from '../../src/sky/clock.ts';
import { FLAG_BRIGHT } from '../../src/sky/data.ts';
import { DEFAULT_PAPER_FILTER, PaperIndex, STANCE_DIM, STANCE_NORMAL } from '../../src/sky/filter.ts';
import type { Sky } from '../../src/sky/sky.ts';
import { angleBetween, conjugate, dot, multiply, normalise, type Vec3 } from '../../src/sky/vec.ts';
import { DAY_2024, editionsOf, skyOf } from './helpers.ts';

const RATE = 60;
const STARS_PER_CROWD = 50;
const AUTHORS = 5;
const DEGREES = 180 / Math.PI;
/** Radians per second. What is left is rounding. */
const STILL = 1e-9;
/** The highest speed of a slow turn, in radians per second. */
const topSpeed = (fov: number) => Math.min(TOP_SPEED * fov, SLOW_SPEED) / DEGREES;

/** A place on the equator. The camera starts at 0 degrees. */
const at = (degrees: number): Vec3 => [Math.sin(degrees / DEGREES), 0, -Math.cos(degrees / DEGREES)];

interface Crowd {
  at: number;
  /** Day of the year, from 0. The papers are spread over three days. */
  day: number;
  papers: number;
  venue?: number;
  faint?: boolean;
}

/** The parts of a sky that the director uses, in 2024. The crowds must be in order of their days. */
function skyWith(crowds: Crowd[], speed = 40): Sky {
  const editions = editionsOf(
    crowds.map(({ day, papers, venue = 0 }) => ({
      venues: [venue],
      start: DAY_2024 + day,
      end: DAY_2024 + day + 2,
      papers,
    })),
  );
  const authors = crowds.flatMap(({ papers }, c) =>
    Array.from({ length: papers }, (_, p) =>
      Array.from({ length: AUTHORS }, (_, a) => c * STARS_PER_CROWD + ((p * AUTHORS + a) % STARS_PER_CROWD)),
    ),
  );
  const data = skyOf(editions, authors, crowds.length * STARS_PER_CROWD);
  crowds.forEach((crowd, c) => {
    for (let i = 0; i < STARS_PER_CROWD; i++) {
      const star = c * STARS_PER_CROWD + i;
      const [x, , z] = at(crowd.at + (i % 7) - 3);
      data.stars.position.set(normalise([x, ((i % 5) - 2) / 60, z]), 3 * star);
      data.stars.flags[star] = crowd.faint ? 0 : FLAG_BRIGHT;
    }
  });
  const camera = new Camera();
  camera.setViewport({ width: 1440, height: 900, pixelRatio: 2 }, data.manifest.radius.bright);
  const sky = {
    data,
    camera,
    renderer: { stanceOf: () => STANCE_NORMAL, faintVisibility: () => 0, isAlwaysVisible: () => false },
    day: DAY_2024,
    speed,
  } as unknown as Sky;
  filterVenues(sky, null);
  return sky;
}

function filterVenues(sky: Sky, venues: Set<number> | null): void {
  const { editions, papers, manifest } = sky.data as ReturnType<typeof skyOf>;
  const index = new PaperIndex({ editions, papers }, manifest.venues);
  const matching = index.match({ ...DEFAULT_PAPER_FILTER, venues });
  Object.assign(sky, { matching, clock: new Clock(matching.moment, 2024, 2024) });
}

interface Move {
  /** Radians per second in sky space, measured from the change of the orientation. */
  velocity: Vec3;
  /** The part of it that turns the picture about its middle. */
  roll: number;
  isTrip: boolean;
  rush: number;
}

/** Plays like Sky.advance. Without a director the camera is on its own. */
function play(sky: Sky, director: Director | null, seconds: number): Move[] {
  const { camera } = sky;
  return Array.from({ length: Math.round(seconds * RATE) }, () => {
    const before = camera.orientation;
    director?.update(1 / RATE);
    const isTrip = camera['glide'] !== null;
    camera.update(1 / RATE);
    sky.day = sky.clock!.advance(sky.day, Math.sign(sky.speed) / RATE, Math.abs(sky.speed));
    const [x, y, z, w] = multiply(camera.orientation, conjugate(before));
    const k = 2 * RATE * Math.sign(w);
    const velocity: Vec3 = [x * k, y * k, z * k];
    return { velocity, roll: Math.abs(dot(velocity, camera.direction)), isTrip, rush: camera.rush };
  });
}

const speedOf = ({ velocity }: Move) => Math.hypot(...velocity);
const highest = (values: number[]) => values.reduce((a, b) => Math.max(a, b), 0);
/** The highest acceleration, with the speed before the first move. */
const highestAcceleration = (moves: Move[], before: Vec3 = [0, 0, 0]) =>
  highest(
    moves.map(({ velocity }, i) => {
      const last = i > 0 ? moves[i - 1].velocity : before;
      return RATE * Math.hypot(...velocity.map((v, axis) => v - last[axis]));
    }),
  );
/** The stretches of moves that are trips, or those between them. `from` is the number of moves before it. */
function stretches(moves: Move[], areTrips: boolean): { from: number; moves: Move[] }[] {
  const found: { from: number; moves: Move[] }[] = [];
  moves.forEach((move, i) => {
    if (move.isTrip !== areTrips) return;
    if (i === 0 || moves[i - 1].isTrip !== areTrips) found.push({ from: i, moves: [] });
    found.at(-1)!.moves.push(move);
  });
  return found;
}
const degreesTo = (sky: Sky, degrees: number) => angleBetween(sky.camera.direction, at(degrees)) * DEGREES;

describe('where it looks', () => {
  test('faces the crowd by the time that its papers flash', () => {
    const sky = skyWith([
      { at: -5, day: 5, papers: 100 },
      { at: 50, day: 180, papers: 400 },
    ]);
    const director = new Director(sky);
    play(sky, director, 2);
    expect(degreesTo(sky, 0)).toBeLessThan(6);
    const wait = (sky.clock!.positionOf(DAY_2024 + 180) - sky.clock!.positionOf(sky.day)) * sky.speed;
    play(sky, director, wait);
    expect(degreesTo(sky, 50)).toBeLessThan(25);
  });

  test('chooses the larger of two crowds that flash together', () => {
    const sky = skyWith([
      { at: -60, day: 150, papers: 200 },
      { at: 60, day: 150, papers: 400 },
    ]);
    play(sky, new Director(sky), 20);
    expect(degreesTo(sky, 60)).toBeLessThan(25);
  });

  test('looks at what comes next in either direction of playback', () => {
    const crowds = [
      { at: -50, day: 60, papers: 300 },
      { at: 50, day: 300, papers: 300 },
    ];
    for (const speed of [40, -40]) {
      const sky = skyWith(crowds, speed);
      sky.day = DAY_2024 + 180;
      play(sky, new Director(sky), 12);
      expect(degreesTo(sky, speed > 0 ? 50 : -50)).toBeLessThan(25);
    }
  });

  test('stays still for a few papers, and when nothing happens', () => {
    for (const crowds of [[], [{ at: 70, day: 100, papers: 4 }]]) {
      const sky = skyWith(crowds);
      expect(highest(play(sky, new Director(sky), 30).map(speedOf))).toBeLessThan(STILL);
    }
  });

  test('ignores hidden stars and dimmed people', () => {
    const hidden = skyWith([{ at: 50, day: 100, papers: 400, faint: true }]);
    expect(highest(play(hidden, new Director(hidden), 20).map(speedOf))).toBeLessThan(STILL);

    const dimmed = skyWith([
      { at: -50, day: 100, papers: 200 },
      { at: 50, day: 100, papers: 400 },
    ]);
    dimmed.renderer.stanceOf = (star) => (star < STARS_PER_CROWD ? STANCE_NORMAL : STANCE_DIM);
    play(dimmed, new Director(dimmed), 15);
    expect(degreesTo(dimmed, -50)).toBeLessThan(25);
  });

  test('takes a new paper filter into account on its own', () => {
    const sky = skyWith([
      { at: 50, day: 200, papers: 400, venue: 0 },
      { at: -50, day: 200, papers: 200, venue: 1 },
    ]);
    const director = new Director(sky);
    play(sky, director, 5);
    expect(degreesTo(sky, 50)).toBeLessThan(50);
    filterVenues(sky, new Set([1]));
    play(sky, director, 18);
    expect(degreesTo(sky, -50)).toBeLessThan(25);
  });
});

describe('how it moves', () => {
  /** Crowds on both sides, just outside a view of 60 degrees. */
  const busy = [-70, 60, -50, 80, -80, 40].map((at, i) => ({ at, day: 20 + 55 * i, papers: 100 * (i + 1) }));

  test('keeps to the limits for speed and acceleration between trips, and does not roll', () => {
    for (const speed of [40, 80, -80]) {
      for (const fov of [60, 25]) {
        // A narrow view turns more slowly, so there the crowds are closer together.
        const sky = skyWith(busy.map((crowd) => ({ ...crowd, at: (crowd.at * fov) / 60 })), speed);
        sky.camera.lookAt(at(0), fov);
        if (speed < 0) sky.day = sky.clock!.endDay;
        const all = play(sky, new Director(sky), Math.abs(speed));
        const top = topSpeed(fov);
        const slow = stretches(all, false);
        expect(highest(slow.flatMap(({ moves }) => moves.map(speedOf)))).toBeGreaterThan(0.25 * top);
        for (const { moves } of slow) {
          expect(highest(moves.map(speedOf))).toBeLessThan(1.0001 * top);
          expect(highestAcceleration(moves)).toBeLessThan((1.01 * TOP_ACCELERATION * fov) / DEGREES);
          expect(highest(moves.map(({ roll }) => roll))).toBeLessThan(1e-6);
        }
      }
    }
  });

  // Otherwise the flashes would become fainter in every turn.
  test('never turns so fast that the sky rushes past, unless it is on a trip', () => {
    for (const [fov, slowSpeed, crowd] of [
      [60, SLOW_SPEED, 55],
      [100, SLOW_SPEED, 90],
      [60, SLOW_SPEED / 2, 55],
    ]) {
      const sky = skyWith([{ at: crowd, day: 150, papers: 400 }]);
      sky.camera.slowSpeed = slowSpeed;
      sky.camera.lookAt(at(0), fov);
      const moves = play(sky, new Director(sky), 12);
      expect(moves.some(({ isTrip }) => isTrip)).toBe(false);
      expect(highest(moves.map(speedOf)) * DEGREES).toBeGreaterThan(0.7 * slowSpeed);
      expect(highest(moves.map(({ rush }) => rush))).toBeLessThan(1e-6);
    }
  });

  test('is the same at any frame rate', () => {
    const run = (steps: number) => {
      const sky = skyWith([{ at: 50, day: 180, papers: 400 }]);
      const director = new Director(sky);
      for (let i = 0; i < 15 * steps; i++) {
        director.update(1 / steps);
        sky.camera.update(1 / steps);
        sky.day = sky.clock!.advance(sky.day, 1 / steps, sky.speed);
      }
      return sky.camera.direction;
    };
    expect(angleBetween(run(30), run(120)) * DEGREES).toBeLessThan(3);
  });

  /** A sky in the middle of a turn. */
  const turning = () => {
    const sky = skyWith([{ at: 80, day: 150, papers: 400 }]);
    const director = new Director(sky);
    const moves = play(sky, director, 5);
    expect(speedOf(moves.at(-1)!)).toBeGreaterThan(0.6 * topSpeed(60));
    return { sky, director, velocity: moves.at(-1)!.velocity };
  };
  const softest = (1.01 * TOP_ACCELERATION * 60) / DEGREES;

  // With few frames a second, the camera gets far between one plan and the next.
  test.each([5, 60])('does not turn back when there is nothing more to see, at %i frames a second', (rate) => {
    const { sky, director } = turning();
    filterVenues(sky, new Set());
    let angle = degreesTo(sky, 0);
    for (let i = 0; i < 12 * rate; i++) {
      director.update(1 / rate);
      sky.camera.update(1 / rate);
      const next = degreesTo(sky, 0);
      expect(next).toBeGreaterThan(angle - 1e-6);
      angle = next;
    }
  });

  test('comes to rest softly when it is not asked any more', () => {
    const { sky, velocity } = turning();
    const speeds = play(sky, null, 3).map(speedOf);
    expect(speeds[0]).toBeGreaterThan(0.9 * Math.hypot(...velocity));
    speeds.forEach((speed, i) => expect(speed).toBeLessThanOrEqual(i ? speeds[i - 1] : Math.hypot(...velocity)));
    expect(speeds.at(-1)).toBeLessThan(STILL);
  });

  test('starts from rest after a pause and after a drag', () => {
    const paused = turning();
    play(paused.sky, null, 3);
    expect(highestAcceleration(play(paused.sky, paused.director, 5))).toBeLessThan(softest);

    const dragged = turning();
    dragged.sky.camera.grab(700, 400);
    dragged.sky.camera.dragTo(300, 500, 0);
    expect(highest(play(dragged.sky, dragged.director, 1).map(speedOf))).toBeLessThan(STILL);
    dragged.sky.camera.release(1);
    const moves = play(dragged.sky, dragged.director, 5);
    expect(highest(moves.map(speedOf))).toBeGreaterThan(0);
    expect(highestAcceleration(moves)).toBeLessThan(softest);
  });

  test('lets a flick die out before it takes over', () => {
    const { sky, director } = turning();
    const { camera } = sky;
    camera.grab(400, 300);
    for (let i = 1; i <= 5; i++) camera.dragTo(400 + 20 * i, 300, i / 60);
    camera.release(5 / 60);
    const moves = play(sky, director, 4);
    const top = topSpeed(60);
    const takeOver = moves.findIndex((move) => speedOf(move) < top);
    expect(speedOf(moves[0])).toBeGreaterThan(5 * top);
    expect(takeOver).toBeGreaterThan(20);
    for (let i = 1; i < takeOver; i++) expect(speedOf(moves[i])).toBeLessThan(speedOf(moves[i - 1]));
    expect(highestAcceleration(moves.slice(takeOver + 2), moves[takeOver + 1].velocity)).toBeLessThan(softest);
  });

  test('does not disturb a glide', () => {
    const { sky, director } = turning();
    const target = normalise([0.3, 0.8, 0.5]);
    sky.camera.glideTo(target, 40, 2);
    play(sky, director, 2.1);
    expect(angleBetween(sky.camera.direction, target)).toBeLessThan(1e-6);
    expect(sky.camera.fov).toBe(40);
    expect(highestAcceleration(play(sky, director, 3))).toBeLessThan(softest);
  });
});

describe('trips', () => {
  const top = topSpeed(60);

  /** Plays and returns the seconds at which trips began and ended. */
  const tripsOf = (sky: Sky, director: Director, seconds: number) =>
    stretches(play(sky, director, seconds), true).map(({ from, moves }) => ({
      from: from / RATE,
      to: (from + moves.length) / RATE,
    }));
  const secondsTo = (sky: Sky, day: number) =>
    (sky.clock!.positionOf(DAY_2024 + day) - sky.clock!.positionOf(sky.day)) * sky.speed;
  /** Plays until a trip to a crowd on the other side has begun. */
  const travelling = (fov = 60) => {
    const sky = skyWith([{ at: 150, day: 200, papers: 400 }]);
    sky.camera.lookAt(at(0), fov);
    const director = new Director(sky);
    for (let i = 0; degreesTo(sky, 0) < 50; i++) {
      expect(i).toBeLessThan(30 * RATE);
      play(sky, director, 1 / RATE);
    }
    return { sky, director };
  };

  test('reaches a far crowd before its papers flash, in either direction of playback', () => {
    for (const speed of [40, -40]) {
      const sky = skyWith(
        [
          { at: 0, day: 100, papers: 200 },
          { at: 160, day: 250, papers: 400 },
        ].map((crowd) => (speed > 0 ? crowd : { ...crowd, at: 160 - crowd.at })),
        speed,
      );
      if (speed < 0) sky.day = sky.clock!.endDay;
      const director = new Director(sky);
      const [first, second] = speed > 0 ? [100, 250] : [253, 103];
      play(sky, director, secondsTo(sky, first));
      expect(degreesTo(sky, 0)).toBeLessThan(25);
      play(sky, director, secondsTo(sky, second) - 0.1);
      expect(degreesTo(sky, 160)).toBeLessThan(25);
      expect(sky.camera.moving).toBe(false);
      expect(sky.camera.fov).toBe(60);
    }
  });

  test('stays when the far crowd is small, or no larger than what is close by', () => {
    for (const crowds of [
      [{ at: 160, day: 200, papers: 5 }],
      [
        { at: 10, day: 200, papers: 300 },
        { at: 160, day: 200, papers: 310 },
      ],
    ]) {
      const sky = skyWith(crowds);
      expect(tripsOf(sky, new Director(sky), 35)).toEqual([]);
    }
  });

  test('does not leave a large crowd while it flashes', () => {
    const sky = skyWith([
      { at: 0, day: 150, papers: 400 },
      { at: 160, day: 156, papers: 300 },
      { at: 160, day: 300, papers: 200 },
    ]);
    const director = new Director(sky);
    const end = secondsTo(sky, 153);
    const [trip] = tripsOf(sky, director, 38);
    expect(trip.from).toBeGreaterThan(end - 0.3);
    expect(degreesTo(sky, 160)).toBeLessThan(25);
  });

  test('stays for some time between two trips', () => {
    const sky = skyWith(
      Array.from({ length: 7 }, (_, i) => ({ at: 170 * (i % 2), day: 10 + 48 * i, papers: 200 })),
      80,
    );
    const trips = tripsOf(sky, new Director(sky), 78);
    expect(trips.length).toBeGreaterThan(3);
    for (let i = 1; i < trips.length; i++) {
      expect(trips[i].from - trips[i - 1].to).toBeGreaterThan(STAY_SECONDS - 0.02);
    }
  });

  test('visits a field that has been out of view for long', () => {
    for (const venue of [0, 1]) {
      const sky = skyWith(
        [
          { at: 0, day: 100, papers: 200 },
          { at: 0, day: 240, papers: 300 },
          { at: 160, day: 240, papers: 290, venue },
        ],
        20,
      );
      const director = new Director(sky);
      const places = Array.from({ length: 8 }, () => {
        sky.day = DAY_2024;
        play(sky, director, secondsTo(sky, 240) + 0.5);
        return degreesTo(sky, 0) > 100;
      });
      // Venue 0 is of the same field as the other crowds, so this field is always in view.
      expect(places[0]).toBe(false);
      expect(places.includes(true)).toBe(venue === 1);
    }
  });

  test('ends with the field of view that the visitor has chosen', () => {
    const { sky, director } = travelling(30);
    expect(sky.camera.fov).toBeGreaterThan(40);
    play(sky, director, 5);
    expect(sky.camera.fov).toBe(30);
    expect(degreesTo(sky, 150)).toBeLessThan(15);
  });

  test('has a soft start and end', () => {
    const { sky } = travelling();
    sky.camera.lookAt(at(0), 60);
    sky.day = DAY_2024;
    const moves = play(sky, new Director(sky), 36);
    expect(degreesTo(sky, 150)).toBeLessThan(25);
    expect(highest(moves.map(speedOf)) * DEGREES).toBeLessThan(60);
    expect(highestAcceleration(moves) * DEGREES).toBeLessThan(45);
    // A trip can begin during a slow turn, which leaves a roll that nobody can see.
    expect(highest(moves.map(({ roll }) => roll))).toBeLessThan(1e-4);
  });

  test('comes to rest softly when it is not asked any more', () => {
    const { sky } = travelling();
    const speeds = play(sky, null, 1.1).map(speedOf);
    for (let i = 1; i < speeds.length; i++) expect(speeds[i]).toBeLessThan(speeds[i - 1] + 1e-6);
    expect(sky.camera.moving).toBe(false);
    expect(sky.camera.fov).toBe(60);
    expect(degreesTo(sky, 150)).toBeGreaterThan(40);
  });

  test('gives way at once to a drag, a wheel and a glide of the page', () => {
    const dragged = travelling();
    dragged.sky.camera.grab(700, 400);
    expect(highest(play(dragged.sky, dragged.director, 1).map(speedOf))).toBeLessThan(STILL);

    const zoomed = travelling();
    zoomed.sky.camera.zoomBy(0.5, 720, 450);
    const chosen = 0.5 * zoomed.sky.camera.fov;
    expect(highest(play(zoomed.sky, zoomed.director, 1).map(speedOf))).toBeLessThan(top);
    expect(zoomed.sky.camera.fov).toBeCloseTo(chosen, 6);

    const sent = travelling();
    sent.sky.camera.glideTo(at(-90), 60, 2);
    play(sent.sky, sent.director, 2.1);
    expect(degreesTo(sent.sky, -90)).toBeLessThan(1e-3);
    // The visitor has just been sent there, so no trip begins right away.
    expect(tripsOf(sent.sky, sent.director, STAY_SECONDS - 0.5)).toEqual([]);
  });
});
