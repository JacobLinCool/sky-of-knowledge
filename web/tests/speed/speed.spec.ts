import { expect, test } from '@playwright/test';
import { graphicsCard, openBench, type Screen } from '../openBench.ts';

const SCREENS: Screen[] = [
  { width: 1512, height: 982, ratio: 2 },
  { width: 1920, height: 1080, ratio: 1 },
];
const CASES = ['play', 'pan', 'zoom', 'all', 'wide'];
const SECONDS_PER_CASE = 4;
const WHOLE_FRAMES = 240;
const FRAME_AT_60 = 1000 / 60;

const show = ([median, high]: [number, number]) => `${median.toFixed(2)} / ${high.toFixed(2)}`;

for (const screen of SCREENS) {
  test(`${screen.width}x${screen.height} at ratio ${screen.ratio}`, async ({ browser }) => {
    const page = await openBench(browser, screen);
    const inView = await page.evaluate(() => {
      const { sky, data } = window.bench;
      const { stars } = data;
      const { width, height } = sky.camera.viewport;
      let count = 0;
      for (let i = 0; i < stars.count; i++) {
        const [x, y] = sky.camera.project(sky.directionOf(i));
        if (x >= 0 && x < width && y >= 0 && y < height) count++;
      }
      return count / stars.count;
    });
    console.log(`\n${await graphicsCard(page)}`);
    console.log(`${(100 * inView).toFixed(0)}% of all stars in the starting view`);
    console.log('milliseconds, median / 95th percentile. whole: script and GPU, one after the other');
    for (const name of CASES) {
      const result = await page.evaluate(
        async ([name, seconds]) => {
          const { bench } = window;
          bench.run(name);
          bench.start();
          await new Promise((resolve) => setTimeout(resolve, 1000));
          bench.clearSamples();
          await new Promise((resolve) => setTimeout(resolve, 1000 * seconds));
          bench.stop();
          return bench.summary();
        },
        [name, SECONDS_PER_CASE] as const,
      );
      const whole = await page.evaluate(
        ([name, frames]) => window.bench.measureWholeFrames(name, frames),
        [name, WHOLE_FRAMES] as const,
      );
      const gpu = result.gpu ? show(result.gpu) : 'not measured';
      console.log(
        `${name.padEnd(5)} frame ${show(result.interval)}   script ${show(result.script)}   gpu ${gpu}   whole ${show(whole)}`,
      );
      expect(result.interval[0]).toBeLessThan(FRAME_AT_60 * 1.05);
      expect(whole[1]).toBeLessThan(FRAME_AT_60);
    }
    await page.close();
  });
}
