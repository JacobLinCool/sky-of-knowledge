import { expect, test, type Page } from '@playwright/test';
import { FLAG_UNCONFIRMED } from '../../src/sky/data.ts';
import { createSyntheticSky } from '../../src/sky/synthetic.ts';
import { encodeSky } from '../encodeSky.ts';

// The names are "Person 0", "Person 1" and so on.
const SKY = createSyntheticSky({ stars: 5000, authorships: 18_000, seed: 5 });
const UNSURE = 4000;
SKY.stars.flags[UNSURE] |= FLAG_UNCONFIRMED;
SKY.stars.papers[UNSURE] = 0;
const FILES = encodeSky(SKY);

async function open(browser: { newPage(options: object): Promise<Page> }, waitForNames?: Promise<void>) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, reducedMotion: 'reduce' });
  await page.route(/\/data\//, async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1)!;
    if (name.startsWith('names')) await waitForNames;
    await route.fulfill({ body: FILES[name] });
  });
  await page.goto('/');
  const box = page.getByRole('combobox', { name: /Search people/ });
  await box.waitFor();
  return { page, box, suggestions: page.getByRole('listbox', { name: 'Suggestions' }).getByRole('option') };
}

test('the search works with the keyboard alone', async ({ browser }) => {
  const { page, box, suggestions } = await open(browser);
  await page.keyboard.press('/');
  await expect(box).toBeFocused();
  await page.keyboard.type('persn 4321');
  await expect(suggestions.first()).toContainText('Person 4321');
  await expect(suggestions.first()).toContainText(/\d+ papers?/);
  await expect(box).toHaveAttribute('aria-expanded', 'true');
  await expect(box).toHaveAttribute('aria-activedescendant', 'search-result-0');

  await page.keyboard.press('Enter');
  await expect(box).toHaveValue('Person 4321');
  await expect(suggestions.first()).toBeHidden();
  await expect(page.getByRole('region', { name: 'Selected person' })).toContainText('Person 4321');

  await box.focus();
  await page.keyboard.press('Escape');
  await expect(box).toHaveValue('Person 4321');
  await page.keyboard.press('Escape');
  await expect(box).toHaveValue('');
  await expect(page.getByRole('region', { name: 'Selected person' })).toBeHidden();
  await page.close();
});

test('says when papers do not flash, and when their author is not certain', async ({ browser }) => {
  const { page, box, suggestions } = await open(browser);
  const card = page.getByRole('region', { name: 'Selected person' });
  await box.fill(`person ${UNSURE}`);
  await expect(suggestions.first()).toContainText('Only workshop papers');
  await suggestions.first().click();
  await expect(card).toContainText('Only workshop papers');
  await expect(card).toContainText('DBLP does not say');
  await box.fill('person 1234');
  await suggestions.first().click();
  await expect(card).toContainText(/\d+ papers?/);
  await expect(card).not.toContainText('DBLP does not say');
  await page.close();
});

test('Enter right after typing waits for the names and takes the full text', async ({ browser }) => {
  let deliver = () => {};
  const { page, box } = await open(browser, new Promise((resolve) => (deliver = resolve)));
  await box.focus();
  await page.keyboard.type('person 1234');
  await expect(page.getByRole('status')).toHaveText('Loading the names…');
  await page.keyboard.press('Enter');
  deliver();
  await expect(page.getByRole('region', { name: 'Selected person' })).toContainText('Person 1234');
  await page.close();
});

test('says when nothing was found', async ({ browser }) => {
  const { page, box } = await open(browser);
  await box.fill('qqqqqq');
  await expect(page.getByRole('status')).toContainText('Nothing found');
  await expect(box).toHaveAttribute('aria-expanded', 'false');
  await page.close();
});
