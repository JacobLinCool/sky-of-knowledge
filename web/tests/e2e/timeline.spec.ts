import { expect, test, type Locator } from '@playwright/test';
import { dayFromDate } from '../../src/sky/clock.ts';
import { encodeSky } from '../encodeSky.ts';
import { distanceTo, madeUpSky, opacity, openPage as open, PHONE, placeOf, state, yearOf } from '../openPage.ts';

const QUIET = 4000;

/** The same sky, but its first two years are 1980 and 1981. */
const EARLY_SKY = madeUpSky();
for (const [e, start] of EARLY_SKY.editions.start.entries()) {
  if (start >= dayFromDate(2002)) break;
  EARLY_SKY.editions.start[e] -= 7305;
  EARLY_SKY.editions.end[e] -= 7305;
  const name = EARLY_SKY.editions.name[e];
  EARLY_SKY.editions.name[e] = name.replace(/20(\d\d)/, (_, year) => String(1980 + Number(year)));
}
const EARLY_FILES = encodeSky(EARLY_SKY);

test('plays and pauses with the buttons and with the space bar', async ({ browser }) => {
  const { page, button } = await open(browser);
  const { day } = await state(page);
  expect((await state(page)).playing).toBe(false);
  await button('Play').click();
  await expect.poll(async () => (await state(page)).day).toBeGreaterThan(day);

  // The button that was clicked does not keep the focus, so the space bar does what it does everywhere.
  await button('Next conference').click();
  await page.keyboard.press('Space');
  expect((await state(page)).playing).toBe(false);
  await expect(button('Play')).toBeVisible();
  await page.keyboard.press('Space');
  await expect(button('Pause')).toBeVisible();

  await button('Play backwards').click();
  expect(await state(page)).toMatchObject({ playing: true, backwards: true });
  await expect(button('Play')).toBeVisible();
  const later = (await state(page)).day;
  await expect.poll(async () => (await state(page)).day).toBeLessThan(later);
  await button('Pause').click();
  expect((await state(page)).playing).toBe(false);

  await button('Play backwards').focus();
  await page.keyboard.press('Space');
  expect(await state(page)).toMatchObject({ playing: true, backwards: true });
  await page.close();
});

test('goes to the next and the previous conference and shows its name', async ({ browser }) => {
  const { page, button, names } = await open(browser);
  const shown = async () => (await names.getByRole('listitem').allInnerTexts()).join(' ');
  const visited: string[] = [];
  const announced = page.locator('[aria-live="polite"]').last();
  for (const move of ['ArrowRight', 'ArrowRight', 'button', 'ArrowLeft']) {
    const before = await state(page);
    if (move === 'button') await button('Next conference').click();
    else await page.keyboard.press(move);
    await expect.poll(async () => (await state(page)).day).not.toBe(before.day);
    const name = (await announced.innerText()).split(',')[0];
    expect(name).toMatch(/20\d\d$/);
    expect(await shown()).toContain(name);
    visited.push(name);
  }
  expect(new Set(visited.slice(0, 3)).size).toBe(3);
  expect(visited[3]).toBe(visited[1]);
  await page.close();
});

test('waits for the camera on the way to a conference, and then plays on', async ({ browser }) => {
  const { page, button, nameOf } = await open(browser, '/?date=2018-02-20', { reducedMotion: 'no-preference' });
  await expect(button('Pause')).toBeVisible();
  // Away from everybody, so that the way is long.
  await page.evaluate(() => window.page.sky.camera.lookAt([0, 0, 1]));
  await page.keyboard.press('ArrowRight');
  const onTheWay = await state(page);
  expect(onTheWay).toMatchObject({ playing: true, waiting: true });
  await expect(nameOf('NLP 6 2018')).toBeVisible();
  // Pausing and playing again does not make the date run ahead of the camera.
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  expect(await state(page)).toMatchObject({ playing: true, waiting: true, day: onTheWay.day });
  await expect(button('Pause')).toBeVisible();
  await expect.poll(async () => (await state(page)).waiting, { timeout: 10_000 }).toBe(false);
  expect(await distanceTo(page, 'NLP 6 2018')).toBeLessThan(5);
  await expect.poll(async () => (await state(page)).day).toBeGreaterThan(onTheWay.day);
  await page.close();
});

test('the camera follows the papers while it plays, and only then', async ({ browser }) => {
  const { page, bar } = await open(browser, '/?date=2023-01-01', { reducedMotion: 'no-preference' });
  const turned = async (seconds: number) => {
    const { direction } = await state(page);
    await page.waitForTimeout(1000 * seconds);
    const later = (await state(page)).direction;
    return Math.hypot(...later.map((v, axis) => v - direction[axis]));
  };
  await page.evaluate(() => window.page.sky.camera.lookAt([1, 0, 0]));
  expect(await turned(3)).toBeGreaterThan(0.03);
  await bar.getByRole('switch', { name: 'Follow the action' }).click();
  await page.waitForTimeout(1500);
  expect(await turned(1)).toBeLessThan(0.001);
  await page.close();
});

test('a conference that is chosen in the search is shown and played', async ({ browser }) => {
  const { page, button, search, nameOf } = await open(browser);
  await search.fill('SPEECH 3 2018');
  await expect(page.getByRole('option').first()).toContainText('SPEECH 3 2018');
  await page.keyboard.press('Enter');
  await expect(nameOf('SPEECH 3 2018')).toBeVisible();
  await expect(button('Pause')).toBeVisible();
  expect(yearOf((await state(page)).day)).toBe(2018);
  expect(await distanceTo(page, 'SPEECH 3 2018')).toBeLessThan(5);
  await page.close();
});

test('stops the date while it is dragged, and plays on only if it was playing', async ({ browser }) => {
  const { page, bar, button, names, slider } = await open(browser);
  const drag = async (from: number, to: number) => {
    await page.mouse.move(...(await placeOf(slider, from)));
    await page.mouse.down();
    await page.mouse.move(...(await placeOf(slider, to)), { steps: 5 });
  };
  await page.keyboard.press('ArrowRight');
  await expect(names.getByRole('button')).not.toHaveCount(0);
  await drag(2012.2, 2006.5);
  // The name of the conference that somebody went to does not come along.
  await expect(names).not.toContainText('2012');
  const { day } = await state(page);
  expect(yearOf(day)).toBe(2006);
  await page.mouse.up();
  await page.waitForTimeout(200);
  expect(await state(page)).toMatchObject({ day, playing: false });

  await button('Play').click();
  await drag(2006.6, 2018.4);
  const held = await state(page);
  expect(yearOf(held.day)).toBe(2018);
  const line = (await bar.locator('.head').boundingBox())!;
  expect(Math.abs(line.x + line.width / 2 - (await placeOf(slider, 2018.4))[0])).toBeLessThan(1.5);
  await page.waitForTimeout(300);
  expect((await state(page)).day).toBe(held.day);
  // Neither these keys nor pausing and playing again take the date away from the pointer.
  for (const key of ['ArrowRight', 'Space', 'Space']) await page.keyboard.press(key);
  await page.waitForTimeout(100);
  expect(await state(page)).toMatchObject({ day: held.day, playing: true, waiting: true });
  await page.mouse.up();
  await expect.poll(async () => (await state(page)).day).toBeGreaterThan(held.day);
  expect(yearOf((await state(page)).day)).toBe(2018);
  await page.close();
});

test('a click on the track goes to the conference that the pointer shows', async ({ browser }) => {
  const { page, bar, slider, names } = await open(browser);
  await page.mouse.move(...(await placeOf(slider, 2008.5)));
  const name = await bar.locator('strong').innerText();
  expect(name).toMatch(/ 2008$/);
  await expect(bar.locator('.tip')).toContainText(/\d+ \w+ 2008/);
  await page.mouse.down();
  await page.mouse.up();
  expect(yearOf((await state(page)).day)).toBe(2008);
  await expect(names).toContainText(name.trim());
  await page.mouse.move(600, 300);
  await expect(bar.locator('.tip')).toBeHidden();
  await page.close();
});

test('on a phone, nothing covers the date while it is dragged', async ({ browser }) => {
  const { page, bar, slider } = await open(browser, '/', { viewport: { width: 390, height: 844 } });
  await page.mouse.move(...(await placeOf(slider, 2012)));
  await expect(bar.locator('.tip')).toBeVisible();
  await page.mouse.down();
  await page.mouse.move(...(await placeOf(slider, 2016)), { steps: 3 });
  expect(yearOf((await state(page)).day)).toBeGreaterThan(2014);
  await expect(bar.locator('.tip')).toBeHidden();
  await page.mouse.up();
  await page.close();
});

test('a tap on the short track of a phone stays within half a year of the place that was meant', async ({
  browser,
}) => {
  const { page, slider } = await open(browser, '/?date=2012-03-01', { ...PHONE, files: EARLY_FILES });
  const box = (await slider.locator('..').boundingBox())!;
  const position = () => page.evaluate(() => window.page.player.position);
  // The years up to 2000 are the narrowest: a finger covers six of them.
  for (const [share, meant] of [
    [0.05, 1980 + 20 / 3],
    [0.1, 1980 + 40 / 3],
    [0.575, 2013],
    [0.15 + 0.85 * (23.95 / 26), 2023.95],
  ]) {
    await page.touchscreen.tap(box.x + share * box.width, box.y + 25);
    await expect.poll(async () => Math.abs((await position()) - meant)).toBeLessThan(0.6);
  }
  await page.close();
});

test('the years before 2000 get a small part of the track', async ({ browser }) => {
  const { page, bar, button, slider } = await open(browser, '/?date=2001-06-01', { files: EARLY_FILES });
  const track = (await slider.locator('..').boundingBox())!;
  const middleOf = async (part: string) => {
    const box = (await bar.locator(part).boundingBox())!;
    return (box.x + box.width / 2 - track.x) / track.width;
  };
  const year = (text: string) => `.years span:text-is("${text}")`;
  expect(await middleOf('.bend')).toBeCloseTo(0.15, 2);
  expect(await middleOf(year('2000'))).toBeCloseTo(0.15, 2);
  expect(await middleOf(year('2010'))).toBeCloseTo(0.15 + 0.85 * (10 / 26), 2);
  await expect(bar.locator('.years')).toContainText('1980');

  // The pointer, the click, the white line and the picture agree.
  await page.mouse.move(track.x + 0.0752 * track.width, track.y + 25);
  await expect(bar.locator('.tip')).toHaveText(/\d+ \w+ 1990/);
  await page.mouse.down();
  await page.mouse.up();
  expect(yearOf((await state(page)).day)).toBe(1990);
  expect(await middleOf('.head')).toBeCloseTo(0.075, 2);
  const edges = await bar
    .locator('.ahead path')
    .first()
    .evaluate((path) => [...path.getAttribute('d')!.matchAll(/H([\d.]+)/g)].map(([, x]) => Number(x)));
  expect(edges).toHaveLength(46);
  expect(edges[19]).toBeCloseTo(0.15, 4);
  expect(edges[45]).toBe(1);

  // For the keyboard, a step is a month everywhere.
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(slider).toHaveAttribute('aria-valuetext', 'January 1980');
  await page.keyboard.press('PageUp');
  await expect(slider).toHaveAttribute('aria-valuetext', 'January 1981');
  expect(await middleOf('.head')).toBeCloseTo(0.15 / 20, 2);
  await button('Play').click();
  expect(yearOf((await state(page)).day)).toBe(1981);
  await page.close();
});

test('the hint at the end of the track names the right year', async ({ browser }) => {
  const { page, bar, slider } = await open(browser);
  const tip = bar.locator('.tip');
  const incomplete = 'Not all papers of this year are in yet';
  // The last conference of 2024 ends in November and is still close to the first days of 2025.
  await page.evaluate(() => {
    const { player } = window.page;
    const last = player.conferences.findLast((c) => c.name.endsWith('2024'))!;
    player.conferences = [{ ...last, start: last.start + 50, end: last.end + 50 }];
  });
  await page.mouse.move(...(await placeOf(slider, 2025.05)));
  await expect(tip).toContainText('2024');
  await expect(tip).not.toContainText(incomplete);
  const [right, y] = await placeOf(slider, 2026);
  await page.mouse.move(right - 1, y);
  await expect(tip).toContainText(incomplete);
  await page.mouse.down();
  await page.mouse.move(right + 40, y, { steps: 3 });
  await expect(tip).toContainText('31 Dec 2025');
  await expect(tip).toContainText(incomplete);
  await page.mouse.up();
  await page.close();
});

test('changes the speed in steps that are said in words', async ({ browser }) => {
  const { page, bar, button } = await open(browser);
  const speed = bar.getByRole('group', { name: 'Speed' });
  await expect(speed).toContainText('20 s per year');
  await button('Slower').click();
  await expect(speed).toContainText('40 s per year');
  // With the keyboard, the button keeps the focus at the end.
  await button('Slower').focus();
  await page.keyboard.press('Enter');
  await expect(button('Slower')).toBeDisabled();
  await page.waitForTimeout(100);
  await expect(button('Slower')).toBeFocused();
  await page.keyboard.press('Enter');
  expect((await state(page)).speed).toBe(80);
  for (let i = 0; i < 3; i++) await button('Faster').click();
  await expect(speed).toContainText('10 s per year');
  await expect(button('Faster')).toBeDisabled();
  expect((await state(page)).speed).toBe(10);
  await page.close();
});

test('leaves the keys to the search box while somebody types', async ({ browser }) => {
  const { page } = await open(browser);
  const before = await state(page);
  await page.keyboard.press('/');
  await page.keyboard.type('person 12');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');
  const box = page.getByRole('combobox', { name: /Search people/ });
  await expect(box).toHaveValue('person 12');
  expect(await state(page)).toEqual(before);
  await page.close();
});

test('the slider works with the keyboard and says the date in words', async ({ browser }) => {
  const { page, slider } = await open(browser);
  await slider.focus();
  await expect(slider).toHaveAttribute('aria-valuetext', 'March 2012');
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveAttribute('aria-valuetext', 'April 2012');
  await page.keyboard.press('PageDown');
  await expect(slider).toHaveAttribute('aria-valuetext', 'April 2011');
  await page.keyboard.press('Home');
  await expect(slider).toHaveAttribute('aria-valuetext', 'January 2000');
  await page.keyboard.press('End');
  await expect(slider).toHaveAttribute('aria-valuetext', 'December 2025');
  expect(yearOf((await state(page)).day)).toBe(2025);
  // The space bar has no meaning for a slider, so it plays and pauses here too.
  await page.keyboard.press('Space');
  expect((await state(page)).playing).toBe(true);
  await page.close();
});

test('the controls go away while it plays, and any input brings them back', async ({ browser }) => {
  const { page, bar } = await open(browser, '/?date=2012-03-01&speed=80');
  const canvas = page.locator('canvas');
  await page.mouse.move(600, 300);
  await page.waitForTimeout(QUIET + 1500);
  expect(await opacity(bar)).toBe(1);

  await page.keyboard.press('Space');
  await expect.poll(() => opacity(bar), { timeout: 8000 }).toBe(0);
  await expect(canvas).toHaveCSS('cursor', 'none');
  await expect(page.locator('.year')).toBeVisible();
  await page.mouse.move(610, 310);
  await expect.poll(() => opacity(bar), { timeout: 400, intervals: [50] }).toBe(1);
  await expect(canvas).toHaveCSS('cursor', 'grab');

  await expect.poll(() => opacity(bar), { timeout: 8000 }).toBe(0);
  await page.keyboard.press('Shift');
  await expect.poll(() => opacity(bar), { timeout: 400, intervals: [50] }).toBe(1);
  await page.close();
});

test('the controls stay while they are in use', async ({ browser }) => {
  const { page, bar, button } = await open(browser, '/?date=2012-03-01&speed=80');
  const staysVisible = async () => {
    await page.waitForTimeout(QUIET + 1200);
    expect(await opacity(bar)).toBe(1);
  };
  await button('Play').click();
  await staysVisible();
  await page.mouse.move(600, 300);
  await button('Slower').focus();
  await button('Next conference').focus();
  await page.keyboard.press('Tab');
  await staysVisible();
  await page.keyboard.press('/');
  await staysVisible();
  await page.close();
});

test('the first tap on a phone only brings the controls back', async ({ browser }) => {
  const { page, bar, button, card, search } = await open(browser, '/?date=2012-03-01&speed=80', PHONE);
  const place = await page.evaluate(() => {
    const { sky } = window.page;
    for (let y = 150; y < 500; y += 5) {
      for (let x = 60; x < 330; x += 5) if (sky.starAt(x, y) !== null) return [x, y];
    }
    throw new Error('no star here');
  });
  const middleOf = async (part: Locator): Promise<[number, number]> => {
    const box = (await part.boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  const next = await middleOf(button('Next conference'));
  await button('Play').tap();
  // The tap hits a star, a button or the search box, none of which can be seen at that moment.
  for (const [x, y] of [next, await middleOf(search), place]) {
    await expect.poll(() => opacity(bar), { timeout: 8000 }).toBe(0);
    const { day } = await state(page);
    await page.evaluate(() => window.page.sky.camera.stop());
    await page.touchscreen.tap(x, y);
    await expect.poll(() => opacity(bar)).toBe(1);
    expect(await state(page)).toMatchObject({ playing: true, waiting: false });
    // Playing on for a moment is less than the way to the next conference.
    expect((await state(page)).day - day).toBeLessThan(10);
    await expect(search).not.toBeFocused();
    await expect(card).toBeHidden();
  }
  await page.touchscreen.tap(place[0], place[1]);
  await expect(card).toBeVisible();
  await page.close();
});

test('moving the sky by hand turns off the camera that follows', async ({ browser }) => {
  const { page, bar } = await open(browser);
  const follow = bar.getByRole('switch', { name: 'Follow the action' });
  await expect(follow).not.toBeChecked();
  await follow.click();
  await expect(follow).toBeChecked();
  await page.mouse.move(600, 300);
  await page.mouse.down();
  await page.mouse.move(650, 320, { steps: 4 });
  await page.mouse.up();
  await expect(follow).not.toBeChecked();
  await page.close();
});

test('says where the data is incomplete, and stops before it', async ({ browser }) => {
  const { page, bar, button, slider } = await open(browser, '/?date=2024-12-20&speed=10');
  const date = page.locator('.captions p');
  await expect(bar).toContainText('2025 so far');
  await button('Play').click();
  await expect.poll(async () => (await state(page)).playing, { timeout: 10_000 }).toBe(false);
  await expect(date).toContainText(/2024\s+31 December/);
  await expect(bar).toContainText('31 Dec 2024');
  await expect(date).not.toContainText('Not all papers');
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(date).toContainText(/2025\s+1 January/);
  await expect(date).toContainText('Not all papers are in yet');
  await page.close();
});

for (const [width, height] of [
  [1440, 900],
  [1024, 700],
  [920, 700],
  [768, 1024],
  [390, 844],
  [360, 640],
]) {
  test(`nothing lies on top of anything else at ${width}x${height}`, async ({ browser }) => {
    const isPhone = width < 500;
    // A date in September takes the most room.
    const { page, bar, card, search } = await open(browser, '/?date=2012-09-28', {
      viewport: { width, height },
      hasTouch: isPhone,
      isMobile: isPhone,
    });
    await search.fill('Person 4321');
    await page.keyboard.press('Enter');
    const parts = [
      page.locator('.box'),
      card,
      page.locator('.captions'),
      bar,
    ];
    const boxes = await Promise.all(parts.map(async (part) => (await part.boundingBox())!));
    for (const [i, a] of boxes.entries()) {
      expect(a.x).toBeGreaterThanOrEqual(0);
      expect(a.y).toBeGreaterThanOrEqual(0);
      expect(a.x + a.width).toBeLessThanOrEqual(width);
      expect(a.y + a.height).toBeLessThanOrEqual(height);
      for (const b of boxes.slice(i + 1)) {
        const isBeside = a.x + a.width <= b.x || b.x + b.width <= a.x;
        const isAbove = a.y + a.height <= b.y || b.y + b.height <= a.y;
        expect(isBeside || isAbove).toBe(true);
      }
    }
    const inside = boxes[3];
    for (const control of await bar.locator('button').all()) {
      const box = (await control.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(40);
      expect(box.x).toBeGreaterThanOrEqual(inside.x);
      expect(box.x + box.width).toBeLessThanOrEqual(inside.x + inside.width);
    }
    await page.close();
  });
}
