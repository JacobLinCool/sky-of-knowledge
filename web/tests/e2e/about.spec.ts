import { expect, test, type Locator, type Page } from '@playwright/test';
import { encodeSky } from '../encodeSky.ts';
import { madeUpSky, opacity, openPage as open, PHONE, state } from '../openPage.ts';

const SITE = 'https://jacoblincool.github.io/sky-of-knowledge/';
const PLAYS: Parameters<typeof open>[2] = { reducedMotion: 'no-preference' };
const opacityOf = (part: Locator) => part.evaluate((element) => Number(getComputedStyle(element).opacity));
/** Faster than waiting. The page itself allows no longer steps than this. */
const passSeconds = (page: Page, seconds: number) =>
  page.evaluate((seconds) => {
    for (let i = 0; i < 10 * seconds; i++) window.page.sky.advance(0.1);
  }, seconds);

test('the first words say what a star is, and leave by themselves', async ({ browser }) => {
  const { page, intro, bar } = await open(browser, '/?speed=80', PLAYS);
  await expect(intro.getByRole('heading', { name: 'Sky of Knowledge' })).toBeVisible();
  await expect(intro.getByRole('listitem')).toHaveText(madeUpSky().manifest.fields.map(({ name }) => name));
  await page.mouse.move(600, 300);
  await page.mouse.move(700, 350, { steps: 3 });
  await passSeconds(page, 5);
  await expect.poll(() => opacityOf(intro)).toBe(1);
  await passSeconds(page, 6);
  await expect.poll(() => opacityOf(intro)).toBe(0);
  // Screen readers can still find the words.
  await expect(intro.getByRole('heading')).toHaveCount(1);
  await expect(bar).toBeVisible();
  await page.close();
});

for (const [input, act] of Object.entries({
  key: (page: Page) => page.keyboard.press('ArrowRight'),
  click: (page: Page) => page.mouse.click(600, 300),
  wheel: (page: Page) => page.mouse.wheel(0, 100),
})) {
  test(`the first words leave at once with the first ${input}`, async ({ browser }) => {
    const { page, intro } = await open(browser, '/');
    await page.mouse.move(600, 300);
    await expect.poll(() => opacityOf(intro)).toBe(1);
    await act(page);
    await expect.poll(() => opacityOf(intro), { timeout: 600, intervals: [50] }).toBe(0);
    await page.close();
  });
}

test('a link to a moment shows that moment without the first words', async ({ browser }) => {
  const { page, intro } = await open(browser, '/?date=2012-03-01', PLAYS);
  expect(await opacityOf(intro)).toBe(0);
  await page.close();
});

test('About works with the keyboard alone, and playback waits for it', async ({ browser }) => {
  const { page, aboutButton, about, search } = await open(browser, '/?date=2012-03-01', PLAYS);
  await search.focus();
  await page.keyboard.press('Tab');
  await expect(aboutButton).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(about).toBeVisible();
  await expect(about.getByRole('heading', { level: 3 })).toHaveCount(6);
  const before = await state(page);
  expect(before).toMatchObject({ playing: true, waiting: true });

  const top = () => about.locator('.text').evaluate((text) => text.scrollTop);
  await page.keyboard.press('Space');
  await expect.poll(top).toBeGreaterThan(100);
  for (const key of ['ArrowRight', 'ArrowLeft', '/']) await page.keyboard.press(key);
  // The same after a click on the text, which takes the focus.
  await about.getByRole('heading', { name: 'Corrections' }).click();
  for (const key of ['Space', 'ArrowRight']) await page.keyboard.press(key);
  await page.waitForTimeout(200);
  expect(await state(page)).toEqual(before);
  await expect(search).not.toBeFocused();

  await page.keyboard.press('Escape');
  await expect(about).toBeHidden();
  await expect(aboutButton).toBeFocused();
  await expect.poll(async () => (await state(page)).waiting).toBe(false);
  expect((await state(page)).playing).toBe(true);
  await page.close();
});

test('About closes with its button and a click outside, but not when text is selected', async ({ browser }) => {
  const { page, aboutButton, about, button } = await open(browser);
  const isOpenAfter = async (act: () => Promise<void>) => {
    await aboutButton.click();
    await expect(about).toBeVisible();
    await act();
    return about.isVisible();
  };
  expect(await isOpenAfter(() => about.getByRole('button', { name: 'Close' }).click())).toBe(false);
  expect(await isOpenAfter(() => page.mouse.click(60, 300))).toBe(false);
  const stays = await isOpenAfter(async () => {
    await about.getByRole('heading', { name: 'What you see' }).hover();
    await page.mouse.down();
    await page.mouse.move(60, 300, { steps: 4 });
    await page.mouse.up();
  });
  expect(stays).toBe(true);
  await page.keyboard.press('Escape');
  // It was paused before. After a click, the space bar belongs to playback again.
  expect(await state(page)).toMatchObject({ playing: false });
  await page.keyboard.press('Space');
  await expect(button('Pause')).toBeVisible();
  await expect(about).toBeHidden();
  await page.close();
});

test('playback also waits when About is opened on the way to a conference', async ({ browser }) => {
  const { page, aboutButton, about, button } = await open(browser, '/?date=2012-03-01', PLAYS);
  await page.evaluate(() => {
    const { camera } = window.page.sky;
    const [x, y, z] = camera.direction;
    camera.lookAt([-x, -y, -z]);
  });
  await button('Next conference').click();
  await aboutButton.click();
  await expect.poll(() => page.evaluate(() => window.page.sky.camera.moving), { timeout: 8000 }).toBe(false);
  await page.waitForTimeout(200);
  expect(await state(page)).toMatchObject({ playing: true, waiting: true });
  await page.keyboard.press('Escape');
  await expect(about).toBeHidden();
  await expect.poll(async () => (await state(page)).waiting).toBe(false);
  await page.close();
});

test('About takes its facts from the data', async ({ browser }) => {
  const sky = madeUpSky();
  Object.assign(sky.manifest, { dataDate: '2031-02-03', partialYears: [2025] });
  Object.assign(sky.manifest.counts, { researchers: 1234567, papers: 7654 });
  const { page, aboutButton, about } = await open(browser, undefined, { files: encodeSky(sky) });
  await aboutButton.click();
  await expect(about).toContainText('1,234,567 researchers and 7,654 papers from DBLP (CC0)');
  await expect(about).toContainText('as of 3 February 2031.');
  await expect(about).toContainText('The newest year, 2025, is not complete.');
  const { fields, venues } = sky.manifest;
  const lines = about.locator('.fields li');
  await expect(lines).toHaveCount(fields.length);
  for (const { name, field } of venues) await expect(lines.nth(field)).toContainText(name);
  await page.close();
});

test('About is there on a phone, and the search box does not speak of a key', async ({ browser }) => {
  const phone = await open(browser, '/?date=2012-03-01&speed=80', { ...PHONE, ...PLAYS });
  await expect(phone.page.locator('kbd')).toBeHidden();
  // The first tap only brings the controls back.
  await expect.poll(() => opacity(phone.aboutButton), { timeout: 8000 }).toBe(0);
  const box = (await phone.aboutButton.boundingBox())!;
  const tap = () => phone.page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await tap();
  await expect.poll(() => opacity(phone.aboutButton)).toBe(1);
  await expect(phone.about).toBeHidden();
  await tap();
  await expect(phone.about).toBeVisible();
  const { width, height } = PHONE.viewport!;
  const dialog = (await phone.about.boundingBox())!;
  expect(dialog.x).toBeGreaterThanOrEqual(0);
  expect(dialog.x + dialog.width).toBeLessThanOrEqual(width);
  expect(dialog.y + dialog.height).toBeLessThanOrEqual(height);
  expect(await phone.about.locator('.text').evaluate((text) => text.scrollWidth - text.clientWidth)).toBe(0);
  await phone.page.touchscreen.tap(4, height / 2);
  await expect(phone.about).toBeHidden();
  await phone.page.close();

  const desk = await open(browser);
  await expect(desk.page.locator('kbd')).toBeVisible();
  await desk.page.close();
});

for (const [width, height] of [
  [1440, 900],
  [1300, 800],
  [1024, 700],
  [768, 1024],
  [640, 480],
  [844, 390],
  [667, 375],
  [390, 844],
  [360, 640],
]) {
  test(`the first words, About and a person have their own place at ${width}x${height}`, async ({ browser }) => {
    const isPhone = Math.min(width, height) < 500;
    const { page, intro, aboutButton, bar, search, card } = await open(browser, '/', {
      viewport: { width, height },
      hasTouch: isPhone,
      isMobile: isPhone,
    });
    const box = page.locator('.box');
    // The list of names is as wide as the screen, but its words are not.
    const names = await page.locator('.captions button, .captions .month').all();
    const areApart = async (parts: Locator[]) => {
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
    };
    expect(names.length).toBeGreaterThan(1);
    await areApart([intro, box, aboutButton, bar]);
    for (const name of names) await areApart([intro, name, bar]);
    const { width: buttonWidth, height: buttonHeight } = (await aboutButton.boundingBox())!;
    expect(Math.min(buttonWidth, buttonHeight)).toBeGreaterThanOrEqual(40);

    await search.fill('Person 4321');
    await page.keyboard.press('Enter');
    await expect(card).toBeVisible();
    await areApart([card, box, aboutButton, bar]);
    await page.close();
  });
}

test('everything loads when the page lies below another path', async ({ browser }) => {
  const asked: string[] = [];
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const failed: string[] = [];
  page.on('pageerror', (error) => failed.push(error.message));
  page.on('response', (response) => response.ok() || failed.push(response.url()));
  const files = encodeSky(madeUpSky());
  await page.route('**/*', async (route) => {
    const { origin, pathname } = new URL(route.request().url());
    asked.push(pathname);
    if (!pathname.startsWith('/some/where/')) return route.fulfill({ status: 404 });
    const name = pathname.split('/').at(-1)!;
    if (pathname.startsWith('/some/where/data/')) return route.fulfill({ body: files[name] });
    const url = `${origin}/${pathname.slice('/some/where/'.length)}`;
    return route.fulfill({ response: await route.fetch({ url }) });
  });
  await page.goto('/some/where/');
  await page.getByRole('combobox', { name: /Search people/ }).fill('Person 4321');
  await expect(page.getByRole('option').first()).toContainText('Person 4321');
  expect(failed).toEqual([]);
  expect(asked.some((path) => /worker.*\.js$/.test(path))).toBe(true);
  expect(asked.filter((path) => path.includes('/data/'))).toContain('/some/where/data/manifest.json');
  await page.close();
});

test('asks the server whether the manifest is still the newest', async ({ browser }) => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const files = encodeSky(madeUpSky());
  await page.route(/\/data\//, (route) => {
    const name = route.request().url().split('/').at(-1)!;
    return route.fulfill({ body: files[name] });
  });
  await page.addInitScript(() => {
    const { fetch } = window;
    window.fetch = (url, options) => {
      if (options?.cache) sessionStorage.setItem(String(url), options.cache);
      return fetch(url, options);
    };
  });
  await page.goto('/');
  await page.waitForFunction(() => 'page' in window);
  // The names of the other files change with their content, so any copy of them is good.
  expect(await page.evaluate(() => ({ ...sessionStorage }))).toEqual({ 'data/manifest.json': 'no-cache' });
  await page.close();
});

test('says so in a sentence when the browser has no WebGL2, and loads nothing', async ({ browser }) => {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  let files = 0;
  await page.route(/\/data\//, (route) => {
    files++;
    return route.abort();
  });
  await page.goto('/');
  await expect(page.getByRole('status')).toContainText('This page needs WebGL2');
  await expect(page.getByRole('heading', { name: 'Sky of Knowledge' })).toBeVisible();
  expect(files).toBe(0);
  await page.close();
});

test('other sites find a picture and a description', async ({ request, browser }) => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  await page.goto('/');
  await expect(page.locator('noscript')).toBeVisible();
  const content = (name: string) =>
    page.locator(`meta[property="${name}"], meta[name="${name}"]`).getAttribute('content');
  expect(await content('description')).toContain('Every star is a person');
  for (const name of ['og:image', 'twitter:image']) expect(await content(name)).toBe(`${SITE}preview.jpg`);
  const picture = await request.get('/preview.jpg');
  expect(picture.headers()['content-type']).toBe('image/jpeg');
  expect((await picture.body()).length).toBeLessThan(250_000);
  const icon = page.locator('link[rel="icon"]');
  expect((await request.get(`/${await icon.getAttribute('href')}`)).headers()['content-type']).toContain('svg');
  await page.close();
});
