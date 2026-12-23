import type { Browser, BrowserContextOptions, Locator, Page, Route } from '@playwright/test';
import type { Conference } from '../src/playback/conferences.ts';
import type { Player } from '../src/playback/player.svelte.ts';
import { dateFromDay } from '../src/sky/clock.ts';
import type { SkyData } from '../src/sky/data.ts';
import type { Sky } from '../src/sky/sky.ts';
import { createSyntheticSky } from '../src/sky/synthetic.ts';
import { encodeSky } from './encodeSky.ts';

declare global {
  interface Window {
    page: { sky: Sky; player: Player; data: SkyData };
  }
}

/** A small sky with papers from 2000 to 2025, of which the last year is incomplete. */
export function madeUpSky(): SkyData {
  const sky = createSyntheticSky({ stars: 5000, authorships: 18_000, seed: 5 });
  sky.manifest.partialYears = [2025];
  return sky;
}
const USUAL_FILES = encodeSky(madeUpSky());

export const PHONE: BrowserContextOptions = {
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
};

interface Options extends BrowserContextOptions {
  files?: Record<string, Buffer>;
  /** Answers a request for a data file in another way. Returns false to leave it to the usual answer. */
  answer?: (name: string, route: Route) => Promise<boolean>;
}

/** Opens the page with a made-up sky. Nothing plays by itself, because the browser asks for less motion. */
export async function openPage(browser: Browser, address = '/?date=2012-03-01', options: Options = {}) {
  const { files = USUAL_FILES, answer, ...context } = options;
  const usual: BrowserContextOptions = { viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' };
  const page = await browser.newPage({ ...usual, ...context });
  page.on('pageerror', (error) => {
    throw error;
  });
  await page.route(/\/data\//, async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1)!;
    if (await answer?.(name, route)) return;
    await route.fulfill({ body: files[name] });
  });
  await page.goto(address);
  await page.waitForFunction(() => 'page' in window);
  const bar = page.getByRole('region', { name: 'Timeline' });
  const names = page.getByRole('list', { name: 'Conferences now' });
  return {
    page,
    bar,
    slider: bar.getByRole('slider', { name: 'Date' }),
    button: (name: string) => bar.getByRole('button', { name, exact: true }),
    names,
    /** The name of a conference on the screen. */
    nameOf: (conference: string) => names.getByRole('button', { name: conference }),
    search: page.getByRole('combobox', { name: /Search people/ }),
    card: page.getByRole('region', { name: 'Selected person' }),
    /** The name of the site and what a star is. */
    intro: page.locator('header').filter({ hasText: 'Every star is a researcher' }),
    aboutButton: page.getByRole('button', { name: 'About' }),
    about: page.getByRole('dialog', { name: 'About this sky' }),
  };
}

export const state = (page: Page) =>
  page.evaluate(() => {
    const { player, sky } = window.page;
    const { day, playing, waiting, backwards, speed, following } = player;
    const { direction, fov } = sky.camera;
    return { day, playing, waiting, backwards, speed, following, direction: [...direction], fov };
  });

export const yearOf = (day: number) => dateFromDay(day).getUTCFullYear();

/** Where a playback position lies on the screen, on a track from `first` to 2026 with equal years. */
export async function placeOf(slider: Locator, position: number, first = 2000): Promise<[number, number]> {
  const box = (await slider.locator('..').boundingBox())!;
  return [box.x + ((position - first) / (2026 - first)) * box.width, box.y + 25];
}

/** 0 while the controls are hidden. */
export const opacity = (bar: Locator) =>
  bar.evaluate((element) => Number(getComputedStyle(element.parentElement!).opacity));

/** How far the middle of the view is from most of the visible authors of a conference, in degrees. */
export const distanceTo = (page: Page, conference: string) =>
  page.evaluate((name) => {
    const { player, sky, data } = window.page;
    const { papers, stars } = data;
    const { editions } = player.conferences.find((c: Conference) => c.name === name)!;
    const degrees = (a: readonly number[], b: readonly number[]) =>
      (Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * 180) / Math.PI;
    const authors: (readonly number[])[] = [];
    for (let p = 0; p < papers.count; p++) {
      if (!editions.includes(papers.edition[p])) continue;
      for (const star of papers.authors.subarray(papers.start[p], papers.start[p + 1])) {
        if (stars.flags[star] & 1) authors.push(sky.directionOf(star));
      }
    }
    const near = (place: readonly number[]) => authors.filter((author) => degrees(author, place) < 25);
    const crowd = authors.map(near).reduce((a, b) => (b.length > a.length ? b : a));
    const middle = [0, 1, 2].map((axis) => crowd.reduce((sum, author) => sum + author[axis], 0));
    const length = Math.hypot(...middle);
    return degrees(
      sky.camera.direction,
      middle.map((v) => v / length),
    );
  }, conference);
