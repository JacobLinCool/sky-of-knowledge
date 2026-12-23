import { describe, expect, test } from 'vitest';
import { listConferences } from '../../src/playback/conferences.ts';
import { Places } from '../../src/playback/places.ts';
import { Camera } from '../../src/sky/camera.ts';
import { Clock } from '../../src/sky/clock.ts';
import { DEFAULT_PAPER_FILTER, PaperIndex } from '../../src/sky/filter.ts';
import type { Sky } from '../../src/sky/sky.ts';
import { angleBetween, type Vec3 } from '../../src/sky/vec.ts';
import { DAY_2024, editionsOf, skyOf } from './helpers.ts';

const DEGREES = 180 / Math.PI;
/** A place on the equator. The camera starts at 0 degrees. */
const at = (degrees: number): Vec3 => [Math.sin(degrees / DEGREES), 0, -Math.cos(degrees / DEGREES)];

/**
 * Forty stars, one degree apart. Star `i` is at `i - 20` degrees. Of three conferences, one is by the people on
 * the left, one by those on the right, and one by faint stars.
 */
function open() {
  const row = (day: number, papers: number) => {
    return { venues: [0], start: DAY_2024 + day, end: DAY_2024 + day, papers };
  };
  const editions = editionsOf([row(60, 10), row(180, 9), row(300, 1)]);
  editions.name = ['Left 2024', 'Right 2024', 'Faint 2024'];
  const left = Array.from({ length: 10 }, (_, i) => [i]);
  const right = Array.from({ length: 9 }, (_, i) => [30 + i]);
  const data = skyOf(editions, [...left, ...right, [39]], 40);
  for (let i = 0; i < 40; i++) {
    data.stars.position.set(at(i - 20), 3 * i);
    data.stars.flags[i] = i < 39 ? 1 : 0;
  }
  const matching = new PaperIndex(data, data.manifest.venues).match(DEFAULT_PAPER_FILTER);
  const camera = new Camera();
  camera.setViewport({ width: 600, height: 600, pixelRatio: 2 }, data.manifest.radius.bright);
  const clock = new Clock(matching.moment, 2024, 2024);
  const places = new Places({ camera, clock, matching } as unknown as Sky, data);
  const conferences = listConferences(editions, data.manifest.venues, matching.editionMatches);
  return { places, camera, clock, conferences };
}

const degreesOf = (place: Vec3 | null) => angleBetween(place!, at(0)) * DEGREES * Math.sign(place![0]);

test('finds the middle of the visible authors of a conference', () => {
  const { places, conferences } = open();
  expect(degreesOf(places.of(conferences[0]))).toBeCloseTo(-15.5, 3);
  expect(degreesOf(places.of(conferences[1]))).toBeCloseTo(14, 3);
  expect(places.of(conferences[2])).toBeNull();
});

test('finds the middle of everybody with a paper between two positions', () => {
  const { places, clock } = open();
  const position = (day: number) => clock.positionOf(DAY_2024 + day);
  expect(degreesOf(places.between(position(0), position(100)))).toBeCloseTo(-15.5, 3);
  expect(degreesOf(places.between(position(100), position(250)))).toBeCloseTo(14, 3);
  expect(places.between(position(70), position(120))).toBeNull();
});

describe('the way to people outside the view', () => {
  /** The camera sees 10 degrees to each side. */
  const look = (camera: Camera, degrees: number) => camera.lookAt(at(degrees), 20);

  test('points to them, and nowhere while enough of them are inside', () => {
    const { places, camera, conferences } = open();
    const [left, right, faint] = conferences;
    look(camera, -10);
    expect(places.wayTo(left)).toBeNull();
    look(camera, 60);
    expect(Math.abs(places.wayTo(left)!)).toBe(180);
    look(camera, -60);
    expect(Math.abs(places.wayTo(right)!)).toBe(0);
    expect(places.wayTo(faint)).toBeNull();
  });

  test('does not change at once at the border', () => {
    const { places, camera, conferences } = open();
    // The left group is from -20 to -11 degrees, so -1.5 shows one of ten people and -2.5 shows two.
    const isOutside = [0, -1.5, -2.5, -1.5, 0].map((degrees) => {
      look(camera, degrees);
      return places.wayTo(conferences[0]) !== null;
    });
    expect(isOutside).toEqual([true, true, false, false, true]);
  });
});
