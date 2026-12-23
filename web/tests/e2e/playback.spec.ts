import { expect, test, type Browser, type JSHandle, type Page } from '@playwright/test';
import type { Conference } from '../../src/playback/conferences.ts';
import type { Player } from '../../src/playback/player.svelte.ts';
import { dayFromDate } from '../../src/sky/clock.ts';
import type { SkyData } from '../../src/sky/data.ts';
import type { Sky } from '../../src/sky/sky.ts';
import { createSyntheticSky } from '../../src/sky/synthetic.ts';
import { encodeSky } from '../encodeSky.ts';

const SKY = createSyntheticSky({ stars: 5000, authorships: 18_000, seed: 5 });
SKY.manifest.partialYears = [2025];
const FILES = encodeSky(SKY);
const BORDER = dayFromDate(2025);
const SPEEDS = [10, 20, 40, 80];

interface Tools {
  sky: Sky;
  player: Player;
  data: SkyData;
  /** The brightest sum of red, green and blue near a star, straight from the canvas. */
  lightAt(star: number): number;
  /** A bright star that has a paper at this conference close to the current date, and the day of the paper. */
  flashing(conference: Conference): { star: number; day: number };
  /** Waits for some seconds and calls `each` before every frame. */
  watch(seconds: number, each?: () => void): Promise<void>;
}

async function open(browser: Browser): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  page.on('pageerror', (error) => {
    throw error;
  });
  await page.route(/\/data\//, (route) =>
    route.fulfill({ body: FILES[new URL(route.request().url()).pathname.split('/').at(-1)!] }),
  );
  await page.goto('/');
  await page.waitForFunction(() => 'page' in window);
  return page;
}

let page: Page;
let tools: JSHandle<Tools>;

test.beforeAll(async ({ browser }) => {
  page = await open(browser);
  tools = await page.evaluateHandle(() => {
    const { sky, player, data } = (window as unknown as { page: Tools }).page;
    return {
      sky,
      player,
      data,
      lightAt(star: number) {
        const { gl, canvas } = sky.renderer;
        sky.draw();
        const [x, y] = sky.camera.project(sky.directionOf(star)).map((v) => v * sky.camera.viewport.pixelRatio);
        const [left, bottom] = [Math.floor(x) - 2, canvas.height - 3 - Math.floor(y)];
        const bytes = new Uint8Array(4 * 25);
        gl.readPixels(left, bottom, 5, 5, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        let most = 0;
        for (let i = 0; i < bytes.length; i += 4) most = Math.max(most, bytes[i] + bytes[i + 1] + bytes[i + 2]);
        return most;
      },
      flashing({ editions }: Conference) {
        const { papers, stars } = data;
        let nearest = { star: -1, day: Infinity };
        for (let p = 0; p < papers.count; p++) {
          if (!editions.includes(papers.edition[p])) continue;
          if (Math.abs(papers.moment[p] - player.day) >= Math.abs(nearest.day - player.day)) continue;
          const authors = papers.authors.subarray(papers.start[p], papers.start[p + 1]);
          const star = authors.find((author) => (stars.flags[author] & 1) === 1);
          if (star !== undefined) nearest = { star, day: papers.moment[p] };
        }
        return nearest;
      },
      watch: (seconds: number, each?: () => void) =>
        new Promise<void>((resolve) => {
          const end = performance.now() + 1000 * seconds;
          const step = () => {
            each?.();
            if (performance.now() < end) requestAnimationFrame(step);
            else resolve();
          };
          requestAnimationFrame(step);
        }),
    };
  });
});

test.beforeEach(async () => {
  await tools.evaluate(({ player, sky }) => {
    player.pause();
    player.following = false;
    player.setSpeed(20);
    player.seek(player.clock.dayAt(2012));
    sky.camera.stop();
  });
});

test('it plays by itself from 2000 on when the page opens', async ({ browser }) => {
  const fresh = await open(browser);
  const position = () => fresh.evaluate(() => (window as unknown as { page: Tools }).page.player.position);
  await expect.poll(position).toBeGreaterThan(2000.01);
  expect(await position()).toBeLessThan(2001);
  await fresh.close();
});

for (const backwards of [false, true]) {
  test(`a year takes the chosen time when it plays ${backwards ? 'backwards' : 'forwards'}`, async () => {
    for (const speed of SPEEDS) {
      const measured = await tools.evaluate(
        async ({ player, watch }, [speed, backwards]) => {
          player.setSpeed(speed);
          player.seek(player.clock.dayAt(2012.5));
          player.play(backwards);
          const samples: [seconds: number, position: number][] = [];
          await watch(1.5, () => samples.push([performance.now() / 1000, player.position]));
          const [first, last] = [samples[1], samples.at(-1)!];
          return (last[0] - first[0]) / (last[1] - first[1]);
        },
        [speed, backwards] as const,
      );
      console.log(`  ${speed}: ${measured.toFixed(2)} seconds per year`);
      expect(measured / (backwards ? -speed : speed)).toBeGreaterThan(0.95);
      expect(measured / (backwards ? -speed : speed)).toBeLessThan(1.05);
    }
  });
}

test('playing stops at the first incomplete year, and playing again goes on', async () => {
  const result = await tools.evaluate(async ({ player, sky, watch }) => {
    player.seek(player.clock.dayAt(2024.96));
    player.play();
    let largest = 0;
    await watch(1.2, () => (largest = Math.max(largest, player.day)));
    const stopped = { day: player.day, playing: player.playing };
    await watch(1);
    const later = { day: player.day, flashes: sky.activeSlice().count };
    player.toggle();
    await watch(1);
    return { largest, stopped, later, again: player.position };
  });
  console.log(`  ${JSON.stringify(result)}`);
  expect(result.largest).toBe(BORDER);
  expect(result.stopped).toEqual({ day: BORDER, playing: false });
  expect(result.later).toEqual({ day: BORDER, flashes: 0 });
  expect(result.again).toBeGreaterThan(2025.04);
  expect(result.again).toBeLessThan(2025.06);
});

test('going to a conference while paused shows its stars lit, and they stay lit', async () => {
  for (const speed of SPEEDS) {
    const light = await tools.evaluate(async ({ player, sky, watch, lightAt, flashing }, speed) => {
      player.setSpeed(speed);
      const conference = player.conferences.find((c) => c.name === 'ML 1 2018')!;
      player.goTo(conference);
      const { star } = flashing(conference);
      sky.camera.lookAt(sky.directionOf(star), 20);
      const arrived = lightAt(star);
      await watch(1);
      const later = lightAt(star);
      player.seek(player.clock.advance(player.day, 3, speed));
      return { name: conference.name, arrived, later, dark: lightAt(star) };
    }, speed);
    console.log(`  ${speed}: ${JSON.stringify(light)}`);
    expect(light.arrived).toBeGreaterThan(550);
    expect(light.later).toBe(light.arrived);
    expect(light.dark).toBeLessThan(light.arrived / 2);
  }
});

for (const backwards of [false, true]) {
  const direction = backwards ? 'backwards' : 'forwards';
  test(`going to a conference while playing ${direction} shows it from its beginning`, async () => {
    const light = await tools.evaluate(async ({ player, sky, watch, lightAt, flashing }, backwards) => {
      player.play(backwards);
      const conference = player.conferences.find((c) => c.name === 'ML 1 2018')!;
      player.goTo(conference);
      const { star, day } = flashing(conference);
      sky.camera.lookAt(sky.directionOf(star), 20);
      const from = player.day;
      const arrived = lightAt(star);
      let most = 0;
      let at = 0;
      await watch(1.8, () => {
        const now = lightAt(star);
        if (now > most) [most, at] = [now, player.day];
      });
      const late = (player.clock.positionOf(at) - player.clock.positionOf(day)) * player.speed;
      return { arrived, most, late, from, to: player.day };
    }, backwards);
    console.log(`  ${JSON.stringify(light)}`);
    expect(light.most).toBeGreaterThan(450);
    expect(light.arrived).toBeLessThan(light.most / 2);
    // Brightest at the moment of the paper, give or take a few frames.
    expect(Math.abs(light.late)).toBeLessThan(0.1);
    expect(Math.sign(light.to - light.from)).toBe(backwards ? -1 : 1);
  });
}

test('a frame that takes long does not make the date jump', async () => {
  const seconds = await tools.evaluate(async ({ player, watch }) => {
    player.play();
    await watch(0.3);
    const { position } = player;
    const until = performance.now() + 1500;
    while (performance.now() < until);
    await watch(0.02);
    return (player.position - position) * player.speed;
  });
  console.log(`  ${seconds.toFixed(3)} seconds were played`);
  expect(seconds).toBeGreaterThan(0);
  expect(seconds).toBeLessThan(0.25);
});

test('a filter with no papers leaves a quiet sky that still plays', async () => {
  const result = await tools.evaluate(async ({ player, sky, watch }) => {
    const { day } = player;
    const all = { venues: null, types: new Set([0, 1, 2]), years: null };
    sky.setPaperFilter({ ...all, venues: new Set() });
    player.refresh();
    const kept = player.day === day && sky.day === day;
    player.play();
    await watch(0.5);
    const quiet = {
      kept,
      moves: player.day > day,
      flashes: sky.activeSlice().count,
      captions: player.captions.length,
      next: player.neighbour(1) === undefined,
      error: sky.renderer.gl.getError(),
    };
    sky.setPaperFilter(all);
    player.refresh();
    return { ...quiet, nextAfterwards: player.neighbour(1)?.name };
  });
  expect(result).toMatchObject({ kept: true, moves: true, flashes: 0, captions: 0, next: true, error: 0 });
  expect(result.nextAfterwards).toMatch(/2012$/);
});
