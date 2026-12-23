import { expect, test } from '@playwright/test';
import { encodeSky } from '../encodeSky.ts';
import { distanceTo, madeUpSky, openPage as open, state } from '../openPage.ts';

/** The page opens with these two names. */
const LARGEST = 'SPEECH 1 2024';
const NEIGHBOUR = 'NLP 4 2024';

const SKY = madeUpSky();
SKY.editions.name.forEach((name, e) => {
  SKY.editions.city[e] =
    name === LARGEST ? 'Vancouver and Whistler, British Columbia, Canada' : 'Quebec, Quebec, Canada';
});
const FILES = encodeSky(SKY);

test('a click on a name goes to that conference', async ({ browser }) => {
  const { page, names, nameOf, button } = await open(browser, '/', { files: FILES });
  await nameOf(NEIGHBOUR).click();
  expect(await distanceTo(page, NEIGHBOUR)).toBeLessThan(5);
  await expect(page.locator('[aria-live="polite"]').last()).toContainText(NEIGHBOUR);
  // The name stands out until playback has left the conference.
  const opacityOf = async (name: string) =>
    Number(await nameOf(name).evaluate((element) => getComputedStyle(element).opacity));
  await expect.poll(() => opacityOf(LARGEST)).toBeLessThan(0.7);
  await expect.poll(() => opacityOf(NEIGHBOUR)).toBe(1);
  // The space bar still plays and pauses.
  await page.keyboard.press('Space');
  await expect(button('Pause')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.page.player.goal), { timeout: 10_000 }).toBeNull();
  await expect(names).not.toContainText(NEIGHBOUR);
  await page.close();
});

test('a name points to its people when they are outside the view', async ({ browser }) => {
  const { page, nameOf } = await open(browser, '/', { files: FILES });
  const arrow = nameOf(LARGEST).locator('.arrow');
  await expect(arrow).toBeHidden();
  /** Turns the camera so that the people are at this many degrees to the left of the middle. */
  const turnRight = (degrees: number) =>
    page.evaluate((degrees) => {
      const { camera } = window.page.sky;
      const { width, height } = camera.viewport;
      const step = Math.sign(degrees) * 10;
      for (let turned = 0; turned !== degrees; turned += step) {
        const x = width / 2 + camera.scale * 2 * Math.tan((step * Math.PI) / 360);
        camera.lookAt(camera.directionAt(x, height / 2));
      }
    }, degrees);
  await turnRight(90);
  await expect(arrow).toBeVisible();
  const angle = Number((await arrow.evaluate((element) => getComputedStyle(element).rotate)).replace('deg', ''));
  expect(Math.abs(angle)).toBeGreaterThan(150);
  await turnRight(-90);
  await expect(arrow).toBeHidden();

  // A click on the name brings them back.
  await turnRight(120);
  await expect(arrow).toBeVisible();
  await nameOf(LARGEST).click();
  await expect(arrow).toBeHidden();
  expect(await distanceTo(page, LARGEST)).toBeLessThan(5);
  await page.close();
});

test('names do not get in the way of the sky or of the Tab key', async ({ browser }) => {
  const { page, nameOf } = await open(browser, '/', { files: FILES });
  const box = (await nameOf(NEIGHBOUR).locator('.words').boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const before = await state(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 90, y - 120, { steps: 6 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  const dragged = await state(page);
  expect(dragged.day).toBe(before.day);
  expect(dragged.direction).not.toEqual(before.direction);

  await page.mouse.move(x, y);
  await page.mouse.wheel(0, -300);
  await expect.poll(async () => (await state(page)).fov).toBeLessThan(before.fov - 5);

  // Beside the words, the sky gets the click.
  const dates = (await nameOf(NEIGHBOUR).locator('.dates').boundingBox())!;
  const beside = [dates.x + dates.width + 3, dates.y + 5];
  expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, beside)).toBe('CANVAS');

  await page.mouse.click(600, 300);
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.closest('.captions'))).toBeNull();
  }
  await page.close();
});

test('a very quick drag from a name turns the sky and chooses nobody', async ({ browser }) => {
  const { page, nameOf, card } = await open(browser, '/', { files: FILES });
  const box = (await nameOf(NEIGHBOUR).locator('.words').boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const [toX, toY] = await page.evaluate(() => {
    const { sky } = window.page;
    for (let y = 150; y < 400; y += 5) {
      for (let x = 100; x < 900; x += 5) if (sky.starAt(x, y) !== null) return [x, y];
    }
    throw new Error('no star here');
  });
  const before = await state(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(toX, toY);
  await page.mouse.up();
  await expect.poll(async () => (await state(page)).direction).not.toEqual(before.direction);
  await expect(card).toBeHidden();
  await page.close();
});

test('a click on a name closes the search', async ({ browser }) => {
  const { page, nameOf, search, button } = await open(browser, '/', { files: FILES });
  await search.fill('person');
  await expect(page.getByRole('listbox')).toBeVisible();
  await nameOf(NEIGHBOUR).click();
  await expect(page.getByRole('listbox')).toBeHidden();
  await page.keyboard.press('Space');
  await expect(button('Pause')).toBeVisible();
  await page.close();
});

test('only a place that is too long loses its middle part', async ({ browser }) => {
  const { page, nameOf } = await open(browser, '/', { files: FILES });
  await expect(nameOf(LARGEST)).toContainText('Vancouver and Whistler, Canada');
  await expect(nameOf(NEIGHBOUR)).toContainText('Quebec, Quebec, Canada');
  // It is measured again when the window changes.
  await page.setViewportSize({ width: 899, height: 700 });
  await expect(nameOf(LARGEST)).toContainText('British Columbia');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(nameOf(LARGEST)).toContainText('Vancouver and Whistler, Canada');
  await page.close();
});

test('the name goes when a filter removes the conference', async ({ browser }) => {
  const { page, names, nameOf } = await open(browser, '/', { files: FILES });
  await expect(nameOf(LARGEST)).toBeVisible();
  await page.evaluate(() => {
    const { sky, player } = window.page;
    sky.setPaperFilter({ venues: new Set([0]), types: new Set([0, 1, 2]), years: null });
    player.refresh();
  });
  await expect(names).not.toContainText(LARGEST);
  await page.close();
});

test('the bar shows the day only while paused, and nothing moves when it appears', async ({ browser }) => {
  for (const width of [1440, 1024, 768]) {
    const { page, bar, button } = await open(browser, '/?date=2012-09-28', { viewport: { width, height: 800 } });
    const places = async () => {
      const buttons = await bar.locator('button').all();
      return Promise.all(buttons.map(async (control) => (await control.boundingBox())!));
    };
    await expect(bar).toContainText('28 Sept 2012');
    const paused = await places();
    await button('Play').click();
    await expect(bar.locator('.date')).toHaveText('');
    expect(await places()).toEqual(paused);
    await page.close();
  }
});
