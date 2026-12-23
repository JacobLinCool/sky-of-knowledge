import { expect, test } from '@playwright/test';
import { createSyntheticSky } from '../../src/sky/synthetic.ts';
import { encodeSky } from '../encodeSky.ts';

const SKY = createSyntheticSky({ stars: 5000, authorships: 18_000, seed: 5 });

for (const isLabelled of [false, true]) {
  const how = isLabelled ? 'with a Content-Encoding header' : 'as plain files';
  test(`reads and draws the documented files, served ${how}`, async ({ browser }) => {
    const files = encodeSky(SKY);
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const isDataFile = (url: URL) => url.pathname.startsWith('/made-up/');
    await page.route(isDataFile, (route) => {
      const name = new URL(route.request().url()).pathname.split('/').at(-1)!;
      const isPacked = name.endsWith('.gz');
      return route.fulfill({
        body: files[name],
        headers: isPacked && isLabelled ? { 'Content-Encoding': 'gzip' } : {},
      });
    });
    await page.goto('/bench.html?bare&data=/made-up/');
    await page.waitForFunction(() => window.bench !== undefined);
    const loaded = await page.evaluate(() => {
      const { data, sky } = window.bench;
      sky.draw();
      return {
        position: [...data.stars.position],
        papers: [...data.stars.papers],
        authors: [...data.papers.authors],
        moment: [...data.papers.moment],
        overlap: sky.measureOverlap(),
      };
    });
    expect(errors).toEqual([]);
    expect(loaded.position).toEqual([...SKY.stars.position]);
    expect(loaded.papers).toEqual([...SKY.stars.papers]);
    expect(loaded.authors).toEqual([...SKY.papers.authors]);
    expect(loaded.moment).toEqual([...SKY.papers.moment]);
    expect(loaded.overlap.coveredPixels).toBeGreaterThan(1000);
    expect(loaded.overlap.sharedPixels).toBe(0);
    await page.close();
  });
}
