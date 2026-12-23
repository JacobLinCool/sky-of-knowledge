import { expect, test, type Page } from '@playwright/test';
import { dayFromDate, yearOfDay } from '../../src/sky/clock.ts';
import { encodeSky } from '../encodeSky.ts';
import { distanceTo, madeUpSky, opacity, openPage as open, state } from '../openPage.ts';

/** The usual made-up sky has no large conference, so this one gets the papers of those that follow it. */
const LARGE = 'ML 1 2009';
const SKY = madeUpSky();
{
  const { name, papers } = SKY.editions;
  const large = name.indexOf(LARGE);
  for (let e = large + 1; papers[large] < 150; e++) {
    papers[large] += papers[e];
    papers[e] = 0;
  }
}
const FILES = encodeSky(SKY);

/** The visible authors of the coming half year near the middle of the view, as a share of the most in any view. */
const shareOfBusiest = (page: Page) =>
  page.evaluate(() => {
    const { sky, player, data } = window.page;
    const { matching, clock } = sky;
    const end = clock!.dayAt(player.position + 0.5);
    const authors: (readonly number[])[] = [];
    matching!.moment.forEach((moment, paper) => {
      if (moment < player.day || moment > end) return;
      for (let e = matching!.eventStart[paper]; e < matching!.eventStart[paper + 1]; e++) {
        const star = matching!.events[e] & 0xffffff;
        if (data.stars.flags[star] & 1) authors.push(sky.directionOf(star));
      }
    });
    const nearby = Math.cos((25 * Math.PI) / 180);
    const near = (a: readonly number[]) =>
      authors.filter((b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] > nearby).length;
    return near(sky.camera.direction) / Math.max(...authors.map(near));
  });

test('opens just before the first large conference, and faces the busiest place', async ({ browser }) => {
  const { page, names, nameOf } = await open(browser, '/', { reducedMotion: 'no-preference', files: FILES });
  const { day, playing } = await state(page);
  expect(playing).toBe(true);
  const start = SKY.editions.start[SKY.editions.name.indexOf(LARGE)];
  expect(day).toBeLessThan(start);
  expect(yearOfDay(day)).toBe(2009);
  expect(await shareOfBusiest(page)).toBeGreaterThan(0.9);
  await expect(names).not.toContainText('2008');
  await expect(nameOf(LARGE)).toBeVisible();
  await page.close();
});

test('a date in the address is kept, and faces the busiest place as well', async ({ browser }) => {
  const { page } = await open(browser, '/?date=2018-04-02');
  expect(await state(page)).toMatchObject({ day: dayFromDate(2018, 4, 2), playing: false });
  expect(await shareOfBusiest(page)).toBeGreaterThan(0.9);
  await page.close();
});

test('a date after the end of the data starts again, and faces the busiest place there', async ({ browser }) => {
  const { page } = await open(browser, '/?date=2031-06-01', { reducedMotion: 'no-preference', files: FILES });
  expect(yearOfDay((await state(page)).day)).toBe(2009);
  expect(await shareOfBusiest(page)).toBeGreaterThan(0.9);
  await page.close();
});

test('with less motion, opens paused on the largest conference of the last complete year', async ({ browser }) => {
  const { page, names, nameOf } = await open(browser, '/');
  await expect(nameOf('SPEECH 1 2024')).toBeVisible();
  for (const name of await names.getByRole('button').allInnerTexts()) expect(name).toContain('2024');
  expect(await distanceTo(page, 'SPEECH 1 2024')).toBeLessThan(5);
  const [calm, usual] = await page.evaluate(() => {
    const { sky } = window.page;
    const calm = sky.activeSlice().count;
    sky.calm = false;
    return [calm, sky.activeSlice().count];
  });
  // Calm flashes are longer, so more of them are lit at one time.
  expect(usual).toBeGreaterThan(20);
  expect(calm).toBeGreaterThan(usual);
  const { day, playing } = await state(page);
  expect(playing).toBe(false);
  await page.waitForTimeout(300);
  expect((await state(page)).day).toBe(day);
  await page.close();
});

test('with less motion, the first play begins at the usual start', async ({ browser }) => {
  const { page, button } = await open(browser, '/', { files: FILES });
  await button('Play').click();
  expect(yearOfDay((await state(page)).day)).toBe(2009);
  expect(await shareOfBusiest(page)).toBeGreaterThan(0.9);
  await button('Pause').click();
  // From then on, and from a date that somebody has chosen, playing goes on from there.
  const { day } = await state(page);
  await button('Play').click();
  expect((await state(page)).day - day).toBeLessThan(60);
  await page.close();

  const chosen = await open(browser, '/', { files: FILES });
  await chosen.page.keyboard.press('ArrowLeft');
  await chosen.button('Play').click();
  expect(yearOfDay((await state(chosen.page)).day)).toBe(2024);
  await chosen.page.close();
});

test('takes a speed from the address only if the page offers it', async ({ browser }) => {
  for (const [speed, expected] of [
    ['40', 40],
    ['-20', 20],
    ['0.01', 20],
    ['15', 20],
  ] as const) {
    const { page, bar } = await open(browser, `/?date=2012-01-01&speed=${speed}`);
    expect((await state(page)).speed).toBe(expected);
    await expect(bar).toContainText(`${expected} s per year`);
    await page.close();
  }
});

test('the controls stay for a moment even if the sky took long to load', async ({ browser }) => {
  const { page, bar } = await open(browser, '/', {
    reducedMotion: 'no-preference',
    answer: async (name) => {
      if (name === 'manifest.json') await new Promise((resolve) => setTimeout(resolve, 4500));
      return false;
    },
  });
  await page.waitForTimeout(1500);
  expect((await state(page)).playing).toBe(true);
  expect(await opacity(bar)).toBe(1);
  await page.close();
});

test('a person without a name still shows the number of papers', async ({ browser }) => {
  for (const [file, text] of [
    ['names', /The name could not be loaded.*\d+ papers?/s],
    ['institutions', /Person \d+.*The institution could not be loaded.*\d+ papers?/s],
  ] as const) {
    const { page, card } = await open(browser, '/?date=2018-04-02', {
      answer: async (name, route) => {
        if (!name.startsWith(file)) return false;
        await route.fulfill({ status: 503 });
        return true;
      },
    });
    const [x, y] = await page.evaluate(() => {
      const { sky } = window.page;
      for (let y = 150; y < 500; y += 5) {
        for (let x = 100; x < 1100; x += 5) if (sky.starAt(x, y) !== null) return [x, y];
      }
      throw new Error('no star here');
    });
    await page.mouse.click(x, y);
    await expect(card).toHaveText(text);
    await page.close();
  }
});
