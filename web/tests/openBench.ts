import type { Browser, Page } from '@playwright/test';
import type { Bench } from '../src/bench.ts';

declare global {
  interface Window {
    bench: Bench;
  }
}

export interface Screen {
  width: number;
  height: number;
  ratio: number;
}

/** Opens the speed test page without its panel and waits until the made-up sky is ready. */
export async function openBench(browser: Browser, { width, height, ratio }: Screen): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: ratio });
  page.on('pageerror', (error) => {
    throw error;
  });
  await page.goto('/bench.html?bare');
  await page.waitForFunction(() => window.bench !== undefined, null, { timeout: 90_000 });
  return page;
}

export function graphicsCard(page: Page): Promise<string> {
  return page.evaluate(() => {
    const { gl } = window.bench.sky.renderer;
    const info = gl.getExtension('WEBGL_debug_renderer_info')!;
    return gl.getParameter(info.UNMASKED_RENDERER_WEBGL) as string;
  });
}
