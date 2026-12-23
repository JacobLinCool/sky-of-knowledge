import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Conference } from '../../src/playback/conferences.ts';
import { Player, SPEEDS } from '../../src/playback/player.svelte.ts';
import { dayFromDate, easeSpeed } from '../../src/sky/clock.ts';
import { DEFAULT_PAPER_FILTER } from '../../src/sky/filter.ts';
import type { Frame } from '../../src/sky/renderer.ts';
import { Sky } from '../../src/sky/sky.ts';
import { editionsOf, skyOf } from './helpers.ts';

/** The drawing is left out. The test reads from the last frame how strongly each paper would flash. */
const drawn = vi.hoisted(() => ({
  frame: null as Frame | null,
  eventStart: new Uint32Array(),
  positions: new Float64Array(),
}));

vi.mock('../../src/sky/renderer.ts', () => ({
  Renderer: class {
    setCounts() {}
    setCount() {}
    resize() {}
    setEvents(_events: Uint32Array, eventStart: Uint32Array, positions: Float64Array) {
      Object.assign(drawn, { eventStart, positions });
    }
    render(frame: Frame) {
      drawn.frame = frame;
    }
  },
}));

/** The same curve as in flash.glsl, for each matching paper. */
function flashes(): number[] {
  const { position, secondsPerYear, slice, timing } = drawn.frame!;
  return Array.from(drawn.positions, (moment, i) => {
    const event = drawn.eventStart[i];
    if (event < slice.first || event >= slice.first + slice.count) return 0;
    const age = (position - moment) * secondsPerYear;
    return timing.strength * Math.max(0, 1 - (age < 0 ? -age / timing.rise : age / timing.decay)) ** 2;
  });
}

const litPapers = () => flashes().filter((strength) => strength > 0).length;

interface Row {
  name: string;
  start: number;
  days?: number;
  papers?: number;
  venue?: number;
  dated?: boolean;
}

/** Each year has two conferences that begin on one day, and one that holds two smaller ones. */
function rowsOf(year: number): Row[] {
  const day = (month: number, date: number) => dayFromDate(year, month, date);
  return [
    { name: `Winter ${year}`, start: day(1, 19), days: 6, papers: 30 },
    { name: `Twin A ${year}`, start: day(4, 24), days: 5, papers: 60 },
    { name: `Twin B ${year}`, start: day(4, 24), days: 5, papers: 40, venue: 1 },
    { name: `Outer ${year}`, start: day(7, 10), days: 12, papers: 90 },
    { name: `Inner ${year}`, start: day(7, 13), days: 2, papers: 8, venue: 1 },
    { name: `Short ${year}`, start: day(7, 14), days: 1, papers: 5 },
    { name: `Early ${year}`, start: day(12, 2), days: 6, papers: 90, venue: 1 },
    { name: `Late ${year}`, start: day(12, 20), days: 5, papers: 40 },
  ];
}

const YEARS = Array.from({ length: 29 }, (_, i) => 1998 + i);
const ROWS: Row[] = [
  ...YEARS.flatMap(rowsOf),
  { name: 'Undated 2003', start: dayFromDate(2003, 8), days: 31, papers: 9, dated: false },
  { name: 'Undated 2026', start: dayFromDate(2026), days: 365, papers: 9, dated: false },
];
const [FIRST_DAY, START, BORDER, END] = [1998, 2000, 2026, 2027].map((year) => dayFromDate(year));

function open(rows = ROWS, partialYears = [2026]) {
  const sorted = [...rows].sort((a, b) => a.start - b.start);
  const editions = editionsOf(
    sorted.map(({ start, days = 5, papers = 20, venue = 0 }) => ({
      venues: [venue],
      start,
      end: start + days - 1,
      papers,
    })),
  );
  editions.name = sorted.map((r) => r.name);
  editions.dated = sorted.map((r) => Number(r.dated ?? true));
  // Half of the papers have a bright author.
  const count = editions.papers.reduce((sum, n) => sum + n, 0);
  const data = skyOf(editions, Array.from({ length: count }, (_, p) => [p % 2, 2 + (p % 7)]), 9);
  data.stars.flags[0] = 1;
  data.manifest.partialYears = partialYears;

  const canvas = { clientWidth: 0, clientHeight: 0, style: {}, addEventListener() {}, removeEventListener() {} };
  let player: Player | undefined;
  const sky = new Sky(canvas as unknown as HTMLCanvasElement, data, { onFrame: () => player?.onFrame() });
  sky.setPublications(data);
  player = new Player(sky, data);
  const named = (name: string) => player.conferences.find((c) => c.name === name)!;
  /** Runs the page for some seconds. `each` is called after every frame. */
  const run = (seconds: number, each?: () => void, step = 1 / 60) => {
    for (let i = 0; i < Math.round(seconds / step); i++) {
      sky.advance(step);
      each?.();
    }
  };
  /** Runs until playback stops by itself. */
  const runToStop = () => {
    for (let i = 0; player.playing; i++) {
      if (i > 60_000) throw new Error('does not stop');
      sky.advance(0.1);
    }
  };
  return { sky, player, data, named, run, runToStop };
}

let frameCallback: (time: number) => void;
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => {
    frameCallback = callback;
    return 1;
  });
});

describe('the pace', () => {
  test.each(SPEEDS.flatMap((speed) => [false, true].map((backwards) => ({ speed, backwards }))))(
    'is even: %o',
    ({ speed, backwards }) => {
      const { player, run } = open();
      player.setSpeed(speed);
      player.seek(dayFromDate(2012, 7, 12));
      const from = player.position;
      player.play(backwards);
      run(5);
      expect((player.position - from) * speed).toBeCloseTo(backwards ? -5 : 5, 6);
    },
  );

  test('changes of speed and direction neither move the date nor switch flashes on or off', () => {
    const { player, run } = open();
    const step = 1 / 240;
    // A flash grows from nothing to its peak in 0.1 seconds, so this is the most that one frame changes.
    const usual = 1 - (1 - step / 0.1) ** 2;
    let position = player.position;
    let before: number[] | null = null;
    let largestStep = 0;
    let largestChange = 0;
    const watch = () => {
      largestStep = Math.max(largestStep, Math.abs(player.position - position));
      position = player.position;
      const now = flashes();
      if (before) now.forEach((s, i) => (largestChange = Math.max(largestChange, Math.abs(s - before![i]))));
      before = now;
    };
    for (const from of SPEEDS) {
      for (const to of SPEEDS) {
        player.setSpeed(from);
        player.seek(dayFromDate(2012, 7, 17));
        [position, before] = [player.position, null];
        largestStep = 0;
        player.play();
        run(0.5, watch, step);
        player.setSpeed(to);
        run(0.3, watch, step);
        player.play(true);
        run(0.4, watch, step);
        player.setSpeed(from);
        player.play();
        run(0.5, watch, step);
        expect(largestStep).toBeLessThan((1.001 * step) / Math.min(from, to));
      }
    }
    expect(largestChange).toBeGreaterThan(0.05);
    expect(largestChange).toBeLessThan(1.05 * usual);
    // It takes some seconds, and longer on a busy computer.
  }, 30_000);

  test('a new speed is reached in about a second and never passed', () => {
    let speed = 80;
    for (let i = 0; i < 90; i++) {
      const next = easeSpeed(speed, 10, 1 / 60);
      expect(next).toBeLessThanOrEqual(speed);
      expect(next).toBeGreaterThanOrEqual(10);
      speed = next;
    }
    expect(speed).toBe(10);
    expect(easeSpeed(-20, -80, 10)).toBe(-80);
  });

  test('a new speed while paused leaves the lit stars alone until playing goes on', () => {
    const { player, sky, run, named } = open();
    player.goTo(named('Outer 2010'));
    run(0.1);
    const lit = flashes();
    player.setSpeed(80);
    run(1);
    sky.draw();
    expect(flashes()).toEqual(lit);
    player.play();
    run(1 / 60);
    expect(litPapers()).toBeGreaterThan(0.6 * lit.filter(Boolean).length);
    run(2);
    expect(sky.speed).toBe(80);
  });

  test('a hidden tab does not move the date', () => {
    const { player, sky } = open();
    player.play();
    sky.start();
    const time = performance.now();
    frameCallback(time + 16);
    const { position } = player;
    frameCallback(time + 3_600_000);
    expect((player.position - position) * player.speed).toBeCloseTo(0.1, 6);
  });
});

describe('the ends', () => {
  test('playing stops exactly at the first incomplete year, and its last flashes fade', () => {
    const { player, run, runToStop } = open();
    player.seek(dayFromDate(2025, 11, 30));
    player.play();
    let lit = 0;
    while (player.playing) {
      run(1 / 60);
      lit = litPapers();
    }
    expect(player.day).toBe(BORDER);
    expect(lit).toBeGreaterThan(5);
    let light = Infinity;
    run(0.9, () => {
      const now = flashes().reduce((a, b) => a + b);
      expect(now).toBeLessThanOrEqual(light);
      light = now;
    });
    expect(light).toBe(0);
    expect(player.day).toBe(BORDER);

    // Playing goes on into the incomplete year, and the faded flashes stay dark.
    player.toggle();
    const old = drawn.positions.filter((position) => position < 2026).length;
    run(1.5, () => expect(Math.max(...flashes().slice(0, old))).toBeLessThan(1e-6));
    runToStop();
    expect(player.day).toBe(END);
    player.toggle();
    expect(player.day).toBe(START);
    expect(player.playing).toBe(true);
  });

  test('playing backwards after such a stop lights the last papers again, one after the other', () => {
    const { player, run, runToStop } = open();
    player.seek(dayFromDate(2025, 12, 1));
    player.play();
    runToStop();
    run(1);
    player.play(true);
    let before = 0;
    let most = 0;
    run(1, () => {
      const lit = litPapers();
      expect(lit - before).toBeLessThan(10);
      before = lit;
      most = Math.max(most, lit);
    });
    expect(most).toBeGreaterThan(20);
  });

  test('pausing soon after such a stop keeps the stars lit', () => {
    const { player, run, runToStop } = open();
    player.seek(dayFromDate(2025, 12, 1));
    player.play();
    runToStop();
    run(1);
    player.play(true);
    run(0.6);
    player.pause();
    run(0.1);
    const lit = flashes();
    run(2);
    expect(flashes()).toEqual(lit);
    expect(litPapers()).toBeGreaterThan(5);
  });

  test('playing backwards stops at the usual start, then at the start of the data, then begins again', () => {
    const { player, runToStop } = open();
    player.seek(dayFromDate(2000, 12, 1));
    player.play(true);
    runToStop();
    expect(player.day).toBe(START);
    player.toggle();
    runToStop();
    expect(player.day).toBe(FIRST_DAY);
    player.toggle();
    expect(player.day).toBe(BORDER);
    runToStop();
    expect(player.day).toBe(START);
  });

  test('a border counts only when it lies ahead of where playing began or of where it was moved to', () => {
    const { player, run, runToStop } = open();
    const stopAfter = (...days: number[]) => {
      for (const day of days) {
        player.seek(day);
        run(0.2);
      }
      runToStop();
      return player.day;
    };
    player.play();
    expect(stopAfter(dayFromDate(2024), dayFromDate(2026, 3))).toBe(END);
    player.play();
    expect(stopAfter(dayFromDate(2026, 3), dayFromDate(2025, 6))).toBe(BORDER);
    player.play();
    expect(stopAfter(BORDER)).toBe(END);
    player.play(true);
    expect(stopAfter(dayFromDate(2001), dayFromDate(1999, 6))).toBe(FIRST_DAY);
    player.play(true);
    expect(stopAfter(dayFromDate(1999, 6), dayFromDate(2001))).toBe(START);
    // Turned round in the incomplete year, it does not stop on the way back.
    player.seek(dayFromDate(2026, 3));
    player.play();
    run(0.5);
    player.play(true);
    runToStop();
    expect(player.day).toBe(START);
  });

  test('while the date is dragged the clock stands still, and letting go at the very end stops there', () => {
    const { player, run } = open();
    player.play();
    player.hold();
    for (const day of [dayFromDate(2010), dayFromDate(2020), END + 500]) {
      player.seek(day);
      run(0.5);
      expect(player).toMatchObject({ day: Math.min(day, END), playing: true });
    }
    player.release();
    run(1 / 60);
    expect(player).toMatchObject({ day: END, playing: false });
    player.play();
    expect(player.day).toBe(START);
  });

  test('without an incomplete year it plays to the end', () => {
    const { player, runToStop } = open(ROWS, []);
    player.seek(dayFromDate(2025, 11));
    player.play();
    runToStop();
    expect(player.day).toBe(END);
  });
});

describe('the opening', () => {
  const first = { name: 'First 1999', start: dayFromDate(1999, 9), papers: 400 };
  const large = { name: 'Large 2003', start: dayFromDate(2003, 9), papers: 150 };
  const larger = { name: 'Larger 2004', start: dayFromDate(2004, 9), papers: 300 };

  test('is the first possible moment of the first large conference of the usual years', () => {
    const { player, run, named, runToStop } = open([...ROWS, first, large, larger]);
    const opening = player.day;
    expect(opening).toBe(named('Large 2003').start - 3);
    expect(player.captions.find(({ from, to }) => from <= player.position && player.position < to)).toMatchObject({
      conference: { name: 'Large 2003' },
      from: player.position,
    });
    player.play();
    run(1.5);
    expect(litPapers()).toBeGreaterThan(5);
    player.seek(END);
    player.play();
    expect(player.day).toBe(opening);
    // It is not a border: playing backwards goes on to the usual start.
    player.play(true);
    runToStop();
    expect(player.day).toBe(START);
  });

  test('never lies in the year before', () => {
    const { player } = open([...ROWS, { ...large, start: START }]);
    expect(player.day).toBe(START);
  });

  test('offers the largest conference of the last complete year', () => {
    const rows = [...ROWS, large, { name: 'New 2026', start: dayFromDate(2026, 2), papers: 500 }];
    expect(open(rows).player.largestOfLastYear?.name).toBe('Outer 2025');
    expect(open(rows, []).player.largestOfLastYear?.name).toBe('New 2026');
  });
});

describe('going to a date', () => {
  test('shows the lit stars of that date while paused, also after an end', () => {
    const { player, run, runToStop } = open();
    const busy = dayFromDate(2012, 7, 16);
    player.seek(busy);
    run(1);
    const lit = flashes();
    expect(litPapers()).toBeGreaterThan(5);
    player.seek(dayFromDate(2025, 12, 30));
    player.play();
    runToStop();
    run(1);
    player.seek(busy);
    run(1);
    expect(flashes()).toEqual(lit);
    expect(player.playing).toBe(false);
  });

  test('goes on playing from there', () => {
    const { player, run } = open();
    player.play();
    run(1);
    player.seek(dayFromDate(2010));
    run(2);
    expect(player.position).toBeCloseTo(2010.1, 6);
  });
});

describe('going to a conference', () => {
  const papersOf = ({ data, player }: ReturnType<typeof open>, { editions }: Conference, onlyBright = false) =>
    [...data.papers.moment]
      .filter((_, p) => editions.includes(data.papers.edition[p]) && !(onlyBright && p % 2))
      .map((moment) => player.clock.positionOf(moment));
  const lightOf = (moments: number[], position: number, speed: number) =>
    moments.reduce((sum, moment) => {
      const age = (position - moment) * speed;
      return sum + Math.max(0, 1 - (age < 0 ? -age / 0.1 : age / 0.8)) ** 2;
    }, 0);

  test.each(SPEEDS)('while paused, its bright stars are lit as much as they ever are, at speed %i', (speed) => {
    const page = open();
    const { player, named } = page;
    player.setSpeed(speed);
    for (const conference of ['Outer 2012', 'Inner 2012', 'Twin B 2012', 'Winter 2020'].map(named)) {
      player.goTo(conference);
      const moments = papersOf(page, conference, true);
      const most = Math.max(...moments.map((moment) => lightOf(moments, moment, speed)));
      expect(lightOf(moments, player.position, speed)).toBeGreaterThan(0.95 * most);
      expect(player.playing).toBe(false);
    }
  });

  test.each([
    { direction: 'forwards', backwards: false },
    { direction: 'backwards', backwards: true },
  ])('while playing $direction, it is still dark and then flashes from end to end', ({ backwards }) => {
    const page = open();
    const { player, named, run } = page;
    for (const speed of SPEEDS) {
      player.setSpeed(speed);
      player.play(backwards);
      const outer = named('Outer 2012');
      const moments = papersOf(page, outer);
      player.goTo(outer);
      expect(lightOf(moments, player.position, speed)).toBe(0);
      const length = (Math.max(...moments) - Math.min(...moments)) * speed;
      run(1.5);
      expect(lightOf(moments, player.position, speed)).toBeGreaterThan(0);
      run(length + 1.5);
      expect(lightOf(moments, player.position, speed)).toBe(0);
    }
  });

  test('the date can wait for the camera', () => {
    const { player, named, run } = open();
    player.play();
    player.goTo(named('Outer 2012'));
    player.hold();
    const { day } = player;
    run(2);
    expect(player).toMatchObject({ day, playing: true, waiting: true });
    player.release();
    run(0.5);
    expect(player.day).toBeGreaterThan(day);
  });

  test('playing that begins while the date is held waits too', () => {
    const { player, run, sky } = open();
    player.play();
    player.hold();
    player.pause();
    expect(player.waiting).toBe(false);
    const { day } = player;
    for (const backwards of [false, true]) {
      player.play(backwards);
      run(0.5);
      expect(player).toMatchObject({ day, waiting: true });
      expect(sky.playing).toBe(false);
    }
    player.release();
    run(0.5);
    expect(player.day).toBeLessThan(day);
  });

  test('it is the goal until playback has left it, or until the date is moved', () => {
    const { player, named, run } = open();
    const winter = named('Winter 2012');
    player.play();
    player.goTo(winter);
    run(1);
    expect(player.goal).toBe(winter);
    run(6);
    expect(player.goal).toBeNull();
    // Coming back by playing is not the same as going there.
    player.play(true);
    while (player.position > player.clock.positionOf(winter.end)) run(0.1);
    expect(player.goal).toBeNull();
    player.goTo(winter);
    expect(player.goal).toBe(winter);
    player.seek(dayFromDate(2012, 1, 20));
    expect(player.goal).toBeNull();
    player.pause();
    player.goTo(named('Undated 2003'));
    run(5);
    expect(player.goal?.name).toBe('Undated 2003');
  });

  test('one of the incomplete year is not cut off at its beginning', () => {
    const { player, named, runToStop } = open();
    player.play();
    player.goTo(named('Undated 2026'));
    expect(player.day).toBeLessThan(BORDER);
    runToStop();
    expect(player.day).toBe(END);
  });
});

describe('the next and the previous conference', () => {
  const inOrder = (player: Player) => player.conferences.filter((c) => c.dated).map((c) => c.name);

  /** Presses the button until there is nothing left, with some seconds of playing in between. */
  function walk({ player, run }: ReturnType<typeof open>, step: 1 | -1, seconds: number): string[] {
    const names: string[] = [];
    for (let c = player.neighbour(step); c; c = player.neighbour(step)) {
      if (names.length > ROWS.length) throw new Error(`does not get past ${c.name}`);
      player.goTo(c);
      names.push(c.name);
      run(seconds);
    }
    return names;
  }

  const cases = SPEEDS.flatMap((speed) => [
    { speed, how: 'paused', seconds: 0.1 },
    { speed, how: 'forwards', seconds: 0.1 },
    { speed, how: 'forwards', seconds: 1.4 },
    { speed, how: 'backwards', seconds: 0.1 },
    { speed, how: 'backwards', seconds: 1.4 },
  ]);
  test.each(cases)('every one is visited once and in order: %o', ({ speed, how, seconds }) => {
    // With a quiet year after the last conference, playback does not reach an end between two steps.
    const page = open([...ROWS, { name: 'Undated 2027', start: END, days: 365, dated: false }], []);
    const { player } = page;
    const all = inOrder(player);
    const start = (day: number) => {
      player.setSpeed(speed);
      player.seek(day);
      if (how !== 'paused') player.play(how === 'backwards');
    };
    start(FIRST_DAY + 1);
    expect(walk(page, 1, seconds)).toEqual(all);
    start(END - 1);
    expect(walk(page, -1, seconds)).toEqual(all.toReversed());
  });

  test('those without a real date are left out', () => {
    const { player } = open();
    expect(player.conferences.some((c) => c.name === 'Undated 2003')).toBe(true);
    expect(inOrder(player)).toHaveLength(8 * YEARS.length);
  });

  test('from a date, they are the next one to begin and the last one that began', () => {
    const { player } = open();
    player.seek(dayFromDate(2012, 5, 20));
    expect(player.neighbour(1)?.name).toBe('Outer 2012');
    expect(player.neighbour(-1)?.name).toBe('Twin B 2012');
    player.seek(FIRST_DAY);
    expect(player.neighbour(-1)).toBeUndefined();
    player.seek(END);
    expect(player.neighbour(1)).toBeUndefined();
    expect(player.neighbour(-1)?.name).toBe('Late 2026');
  });

  test.each([
    { backwards: false, against: -1, before: 'Winter 2012', after: 'Twin B 2012' },
    { backwards: true, against: 1, before: 'Twin B 2012', after: 'Winter 2012' },
  ] as const)('the button against the play starts the current one again, as in music players: %o', (c) => {
    const { player, named, run } = open();
    player.play(c.backwards);
    player.goTo(named('Twin A 2012'));
    const { day } = player;
    run(1.4);
    expect(player.neighbour(c.against)?.name).toBe(c.before);
    run(0.3);
    expect(player.neighbour(c.against)?.name).toBe('Twin A 2012');
    expect(player.neighbour(c.against === 1 ? -1 : 1)?.name).toBe(c.after);
    player.goTo(player.neighbour(c.against)!);
    expect(player.day).toBe(day);
    expect(player.neighbour(c.against)?.name).toBe(c.before);
  });

  test('after pausing, "previous" goes back to the current one and then further', () => {
    const { player, named, run } = open();
    player.play();
    player.goTo(named('Twin A 2012'));
    run(0.8);
    player.pause();
    expect(player.neighbour(-1)?.name).toBe('Twin A 2012');
    expect(player.neighbour(1)?.name).toBe('Twin B 2012');
    player.goTo(named('Twin A 2012'));
    expect(player.neighbour(-1)?.name).toBe('Winter 2012');
  });

  test('after playing has stopped at an end, "previous" shows the last conference first', () => {
    const { player, named, run, runToStop } = open();
    player.setSpeed(10);
    player.play();
    player.goTo(named('Late 2025'));
    runToStop();
    run(1);
    const names = [1, 2, 3].map(() => {
      const conference = player.neighbour(-1)!;
      player.goTo(conference);
      return conference.name;
    });
    expect(names).toEqual(['Late 2025', 'Early 2025', 'Short 2025']);
  });

  test('once playback has left a conference, the date alone decides', () => {
    const { player, named, run } = open();
    player.play();
    player.goTo(named('Winter 2012'));
    run(10);
    expect(player.neighbour(1)?.name).not.toBe('Twin A 2012');
    player.goTo(named('Winter 2012'));
    player.seek(dayFromDate(2015, 6, 1));
    expect(player.neighbour(1)?.name).toBe('Outer 2015');
  });
});

describe('a new paper filter', () => {
  test('keeps the date and fits the conferences and the captions', () => {
    const { player, sky, named, run } = open();
    player.goTo(named('Twin B 2012'));
    const { day, captions } = player;
    const filter = (venues: number[]) => {
      sky.setPaperFilter({ ...DEFAULT_PAPER_FILTER, venues: new Set(venues) });
      player.refresh();
    };
    filter([1]);
    expect(player.day).toBe(day);
    expect(sky.day).toBe(day);
    expect(player.captions).not.toEqual(captions);
    for (const { conference, from, to } of player.captions) {
      expect(conference.field).toBe(1);
      expect(from).toBeCloseTo(player.clock.positionOf(conference.start - 3), 9);
      expect(to).toBeGreaterThan(from);
    }
    expect(player.neighbour(1)?.name).toBe('Inner 2012');
    expect(player.neighbour(-1)?.name).toBe('Early 2011');
    filter([0]);
    expect(player.day).toBe(day);
    expect(player.neighbour(1)?.name).toBe('Outer 2012');
    player.play();
    run(1);
    filter([0, 1]);
    const { position } = player;
    run(1);
    expect((player.position - position) * player.speed).toBeCloseTo(1, 6);
  });

  test('takes away the goal if it removes the conference', () => {
    const { player, sky, named } = open();
    player.goTo(named('Twin B 2012'));
    for (const [venue, goal] of [
      [1, 'Twin B 2012'],
      [0, undefined],
    ] as const) {
      sky.setPaperFilter({ ...DEFAULT_PAPER_FILTER, venues: new Set([venue]) });
      player.refresh();
      expect(player.goal?.name).toBe(goal);
      expect(player.goal ?? undefined).toBe(player.conferences.find((c) => c.name === goal));
    }
  });

  test('may leave no papers at all', () => {
    const { player, sky, run, runToStop } = open();
    player.seek(dayFromDate(2025, 7, 12));
    sky.setPaperFilter({ ...DEFAULT_PAPER_FILTER, venues: new Set() });
    player.refresh();
    expect(player.day).toBe(dayFromDate(2025, 7, 12));
    expect(player.captions).toEqual([]);
    expect([player.neighbour(1), player.neighbour(-1)]).toEqual([undefined, undefined]);
    const { position } = player;
    player.play();
    run(2);
    expect(player.position - position).toBeCloseTo(0.1, 6);
    runToStop();
    expect(player.day).toBe(BORDER);
  });
});
