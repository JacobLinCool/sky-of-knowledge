import { expect, test, type Page } from '@playwright/test';
import { STANCE_DIM, STANCE_GROUP } from '../../src/sky/filter.ts';
import { graphicsCard, openBench } from '../openBench.ts';

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await openBench(browser, { width: 900, height: 600, ratio: 2 });
  await page.evaluate(() => {
    const { sky } = window.bench;
    sky.playing = false;
    Object.assign(window, {
      /** All pixels of the current view, straight from the canvas. */
      pixels() {
        const { gl, canvas } = sky.renderer;
        sky.draw();
        const bytes = new Uint8Array(4 * canvas.width * canvas.height);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        return bytes;
      },
      /** The brightest sum of red, green and blue within a star's own radius. */
      lightAt(star: number) {
        const { canvas } = sky.renderer;
        const bytes = window.pixels();
        const ratio = sky.camera.viewport.pixelRatio;
        const [x, y] = sky.camera.project(sky.directionOf(star)).map((v) => v * ratio);
        let most = 0;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const at = 4 * ((canvas.height - 1 - Math.floor(y + dy)) * canvas.width + Math.floor(x + dx));
            most = Math.max(most, bytes[at] + bytes[at + 1] + bytes[at + 2]);
          }
        }
        return most;
      },
      /** A bright star with its first paper well inside the data, and the moment of that paper. */
      firstPaper() {
        const { data } = window.bench;
        const matching = sky.matching!;
        const seen = new Set<number>();
        for (let i = 0; i < matching.count; i++) {
          for (let e = matching.eventStart[i]; e < matching.eventStart[i + 1]; e++) {
            const star = matching.events[e] & 0xffffff;
            const isNew = !seen.has(star);
            seen.add(star);
            if (isNew && i > matching.count / 4 && data.stars.flags[star] & 1) {
              return { star, day: matching.moment[i] };
            }
          }
        }
        throw new Error('no such paper');
      },
    });
  });
});

test.beforeEach(async () => {
  await page.evaluate(() => {
    const { sky } = window.bench;
    sky.setPaperFilter({ venues: null, types: new Set([0, 1, 2]), years: null });
    sky.setPeopleFilter({ groups: [], minPapers: 1 });
    sky.select(null);
    sky.speed = 20;
    sky.renderer.layers.core = true;
    sky.renderer.layers.glow = true;
  });
});

declare global {
  interface Window {
    pixels(): Uint8Array;
    lightAt(star: number): number;
    firstPaper(): { star: number; day: number };
  }
}

test('draws with the real graphics card', async () => {
  const card = await graphicsCard(page);
  console.log(`  ${card}`);
  expect(card).not.toMatch(/swiftshader|software|llvmpipe/i);
  expect(await page.evaluate(() => window.bench.sky.renderer.gl.getError())).toBe(0);
});

test('a star flashes at the moment of its paper and stays brighter afterwards', async () => {
  const light = await page.evaluate(() => {
    const { sky } = window.bench;
    const { star, day } = window.firstPaper();
    sky.camera.lookAt(sky.directionOf(star), 20);
    const at = (seconds: number) => {
      sky.day = sky.clock!.advance(day, seconds, sky.speed);
      return window.lightAt(star);
    };
    return { before: at(-0.2), rising: at(-0.04), peak: at(0), fading: at(0.3), after: at(1) };
  });
  console.log(`  ${JSON.stringify(light)}`);
  expect(light.before).toBeLessThan(90);
  expect(light.peak).toBeGreaterThan(550);
  expect(light.rising).toBeGreaterThan(light.before);
  expect(light.rising).toBeLessThan(light.peak);
  expect(light.fading).toBeLessThan(light.peak);
  expect(light.after).toBeLessThan(light.fading);
  expect(light.after).toBeGreaterThan(light.before);
});

test('people with many papers still flash clearly', async () => {
  const light = await page.evaluate(() => {
    const { sky, data } = window.bench;
    const matching = sky.matching!;
    const { papers } = data.stars;
    let star = 0;
    for (let i = 0; i < papers.length; i++) if (papers[i] > papers[star]) star = i;
    let last = matching.count - 1;
    const wrote = (i: number) =>
      matching.events
        .subarray(matching.eventStart[i], matching.eventStart[i + 1])
        .some((event) => (event & 0xffffff) === star);
    while (!wrote(last)) last--;
    sky.camera.lookAt(sky.directionOf(star), 20);
    const day = matching.moment[last];
    sky.day = sky.clock!.advance(day, 1, sky.speed);
    const resting = window.lightAt(star);
    sky.day = day;
    return { papers: papers[star], resting, flashing: window.lightAt(star) };
  });
  console.log(`  ${JSON.stringify(light)}`);
  expect(light.papers).toBeGreaterThan(80);
  expect(light.flashing).toBeGreaterThan(1.25 * light.resting);
});

test('flashes stay lit when the date stops, and fade after settle without a new one', async () => {
  const light = await page.evaluate(() => {
    const { sky } = window.bench;
    const { star, day } = window.firstPaper();
    sky.camera.lookAt(sky.directionOf(star), 20);
    sky.day = day;
    const wait = () => {
      for (let i = 0; i < 12; i++) sky.advance(0.1);
      return window.lightAt(star);
    };
    const stopped = wait();
    sky.settle();
    const settled = wait();
    const lit = sky.activeSlice().count;
    sky.day = sky.clock!.advance(day, 0.05, sky.speed);
    return { stopped, settled, lit, moved: window.lightAt(star), same: sky.day > day };
  });
  console.log(`  ${JSON.stringify(light)}`);
  expect(light.stopped).toBeGreaterThan(550);
  expect(light.settled).toBeLessThan(250);
  expect(light.lit).toBe(0);
  expect(light.moved).toBeGreaterThan(450);
});

test('a paper that is filtered out does not flash', async () => {
  const light = await page.evaluate(() => {
    const { sky, data } = window.bench;
    const { star, day } = window.firstPaper();
    const field = data.stars.field[star];
    sky.camera.lookAt(sky.directionOf(star), 20);
    const others = data.manifest.venues.filter((v) => v.field !== field).map((v) => v.id);
    sky.day = day;
    const shown = window.lightAt(star);
    sky.setPaperFilter({ venues: new Set(others), types: new Set([0, 1, 2]), years: null });
    return { shown, filtered: window.lightAt(star), day: sky.day === day };
  });
  console.log(`  ${JSON.stringify(light)}`);
  expect(light.day).toBe(true);
  expect(light.shown).toBeGreaterThan(550);
  expect(light.filtered).toBeLessThan(90);
});

test('the same date gives the same pixels forwards, backwards and after a jump', async () => {
  for (const fov of [60, 20]) {
    const result = await page.evaluate((fov) => {
      const { sky, burst, busiest } = window.bench;
      sky.camera.lookAt(busiest, fov);
      const target = burst.start + 2.5;
      const different = (a: Uint8Array, b: Uint8Array) => a.reduce((n, v, i) => n + Number(v !== b[i]), 0);
      const playTo = (from: number) => {
        sky.day = from;
        const step = from < target ? 0.05 : -0.05;
        while (Math.abs(target - sky.day) > 0.05) {
          sky.day += step;
          sky.draw();
        }
        sky.day = target;
        return window.pixels();
      };
      const forwards = playTo(target - 4);
      const flashes = sky.activeSlice().count;
      sky.day = target + 1;
      const elsewhere = window.pixels();
      const backwards = playTo(target + 4);
      sky.day = burst.start - 5000;
      sky.draw();
      sky.day = target;
      const jumped = window.pixels();
      return {
        flashes,
        backwards: different(forwards, backwards),
        jumped: different(forwards, jumped),
        elsewhere: different(forwards, elsewhere),
      };
    }, fov);
    console.log(`  ${fov} degrees: ${JSON.stringify(result)}`);
    expect(result.flashes).toBeGreaterThan(5000);
    expect(result.backwards).toBe(0);
    expect(result.jumped).toBe(0);
    // Shows that the comparison can fail.
    expect(result.elsewhere).toBeGreaterThan(1000);
  }
});

test('no pixel receives light from two stars', async () => {
  for (const fov of [100, 60, 30, 10]) {
    const report = await page.evaluate((fov) => {
      const { sky, burst, busiest } = window.bench;
      sky.day = burst.start + 3;
      sky.camera.lookAt(busiest, fov);
      return { fov: sky.camera.fov, ...sky.measureOverlap() };
    }, fov);
    console.log(`  ${JSON.stringify(report)}`);
    expect(report.coveredPixels).toBeGreaterThan(10_000);
    expect(report.sharedPixels).toBe(0);
    expect(report.mostStarsOnAPixel).toBe(1);
  }
});

test('the overlap check notices stars that are too large', async () => {
  const report = await page.evaluate(() => {
    const { sky, busiest } = window.bench;
    sky.camera.lookAt(busiest, 30);
    const { radius } = sky.data.manifest;
    const faint = radius.faint;
    radius.faint *= 1.3;
    const result = sky.measureOverlap();
    radius.faint = faint;
    return result;
  });
  expect(report.sharedPixels).toBeGreaterThan(100);
  expect(report.mostStarsOnAPixel).toBeGreaterThan(1);
});

test('the glow stays under 10% luminance at the busiest moment', async () => {
  const highest = await page.evaluate(() => {
    const { sky, burst, busiest } = window.bench;
    sky.renderer.layers.core = false;
    const linear = Float64Array.from({ length: 256 }, (_, i) => {
      const c = i / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const found: Record<string, number> = {};
    for (const fov of [100, 60, 30, 10, 5]) {
      sky.camera.lookAt(busiest, fov);
      let most = 0;
      for (let day = burst.start - 1; day <= burst.end + 2; day += 1) {
        sky.day = day;
        const bytes = window.pixels();
        for (let i = 0; i < bytes.length; i += 4) {
          const luminance =
            0.2126 * linear[bytes[i]] + 0.7152 * linear[bytes[i + 1]] + 0.0722 * linear[bytes[i + 2]];
          if (luminance > most) most = luminance;
        }
      }
      found[`${fov} degrees`] = most;
    }
    return found;
  });
  console.log(`  ${JSON.stringify(highest)}`);
  for (const luminance of Object.values(highest)) {
    expect(luminance).toBeGreaterThan(0.005);
    expect(luminance).toBeLessThan(0.1);
  }
});

test('hidden faint stars do not flash, unless they are selected', async () => {
  const result = await page.evaluate(() => {
    const { sky, data } = window.bench;
    const matching = sky.matching!;
    let star = -1;
    let day = 0;
    for (let e = Math.floor(matching.events.length / 2); star < 0; e++) {
      const candidate = matching.events[e] & 0xffffff;
      if (data.stars.flags[candidate] & 1) continue;
      star = candidate;
      day = matching.moment[matching.eventStart.findIndex((start) => start > e) - 1];
    }
    sky.day = day;
    sky.camera.lookAt(sky.directionOf(star), 60);
    const middle = [sky.camera.viewport.width / 2, sky.camera.viewport.height / 2] as const;
    sky.renderer.layers.glow = false;
    const hidden = window.lightAt(star);
    const pickedWhileHidden = sky.starAt(...middle);
    const collaborators = sky.select(star).length;
    return {
      star,
      hidden,
      pickedWhileHidden,
      collaborators,
      selected: window.lightAt(star),
      picked: sky.starAt(...middle),
    };
  });
  console.log(`  ${JSON.stringify(result)}`);
  expect(result.hidden).toBeLessThan(40);
  expect(result.pickedWhileHidden).not.toBe(result.star);
  expect(result.collaborators).toBeGreaterThan(0);
  expect(result.selected).toBeGreaterThan(300);
  expect(result.picked).toBe(result.star);
});

test('highlighting a country dims everybody else', async () => {
  const result = await page.evaluate(() => {
    const { sky, data, burst, busiest } = window.bench;
    sky.day = burst.start - 14;
    sky.renderer.layers.glow = false;
    sky.camera.lookAt(busiest, 60);
    const { stars } = data;
    const pick = (inside: boolean) => {
      for (let i = 0; i < stars.count; i++) {
        if ((stars.country[i] === 3) !== inside || stars.papers[i] < 12 || !(stars.flags[i] & 1)) continue;
        const [x, y] = sky.camera.project(sky.directionOf(i));
        if (x > 50 && x < 850 && y > 50 && y < 550) return i;
      }
      throw new Error('no star');
    };
    const [member, other] = [pick(true), pick(false)];
    const before = [window.lightAt(member), window.lightAt(other)];
    sky.setPeopleFilter({ groups: [{ country: 3 }], minPapers: 1 });
    const stances = [member, other].map((star) => sky.renderer.stanceOf(star));
    return { before, after: [window.lightAt(member), window.lightAt(other)], stances };
  });
  console.log(`  ${JSON.stringify(result)}`);
  expect(result.stances).toEqual([STANCE_GROUP, STANCE_DIM]);
  expect(result.after[0]).toBeGreaterThan(result.before[0]);
  expect(result.after[1]).toBeLessThan(result.before[1]);
});

test('draws the same picture after the graphics context was lost', async () => {
  const result = await page.evaluate(async () => {
    const { sky, burst, busiest } = window.bench;
    sky.day = burst.start + 3;
    sky.camera.lookAt(busiest, 40);
    sky.select(sky.starAt(450, 300));
    const before = window.pixels().slice();
    const { gl, canvas } = sky.renderer;
    const loss = gl.getExtension('WEBGL_lose_context')!;
    const lost = new Promise((resolve) => canvas.addEventListener('webglcontextlost', resolve, { once: true }));
    loss.loseContext();
    await lost;
    sky.day = burst.start + 4;
    sky.draw();
    sky.day = burst.start + 3;
    const restored = new Promise((resolve) =>
      canvas.addEventListener('webglcontextrestored', resolve, { once: true }),
    );
    // The browser allows restoring only after the event handlers have finished.
    await new Promise((resolve) => setTimeout(resolve, 50));
    loss.restoreContext();
    await restored;
    const after = window.pixels();
    return { different: before.reduce((n, v, i) => n + Number(v !== after[i]), 0), error: gl.getError() };
  });
  expect(result).toEqual({ different: 0, error: 0 });
});

test('follows changes of the window and of the sharpness', async () => {
  const sizeAfter = async () =>
    page.evaluate(() => {
      const { sky } = window.bench;
      sky.advance(0);
      return [sky.canvas.width, sky.canvas.height, Math.round(sky.camera.maxFov), sky.renderer.gl.getError()];
    });
  await page.setViewportSize({ width: 400, height: 700 });
  expect(await sizeAfter()).toEqual([800, 1400, 100, 0]);
  await page.evaluate(() => (window.bench.sky.maxPixelRatio = 1));
  expect(await sizeAfter()).toEqual([400, 700, 60, 0]);
  await page.evaluate(() => (window.bench.sky.maxPixelRatio = Infinity));
  await page.setViewportSize({ width: 900, height: 600 });
  expect((await sizeAfter()).slice(0, 2)).toEqual([1800, 1200]);
});

test('dragging and the wheel move the sky under the pointer', async () => {
  const under = (x: number, y: number) =>
    page.evaluate(([x, y]) => [...window.bench.sky.camera.directionAt(x, y)], [x, y] as const);
  const advance = (seconds: number) => page.evaluate((s) => window.bench.sky.advance(s), seconds);
  await page.evaluate(() => window.bench.sky.camera.lookAt(window.bench.busiest, 60));
  const grabbed = await under(300, 300);
  await page.mouse.move(300, 300);
  await page.mouse.down();
  await page.mouse.move(500, 380, { steps: 8 });
  const dragged = await under(500, 380);
  dragged.forEach((value, i) => expect(value).toBeCloseTo(grabbed[i], 9));
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(50);
  for (let i = 0; i < 60; i++) await advance(1 / 60);
  const zoomed = await under(500, 380);
  zoomed.forEach((value, i) => expect(value).toBeCloseTo(grabbed[i], 9));
  expect(await page.evaluate(() => window.bench.sky.camera.fov)).toBeLessThan(55);
});
