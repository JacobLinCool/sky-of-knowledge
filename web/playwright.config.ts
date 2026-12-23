import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.PORT ?? 5210);
/** The tests use a build of their own, so they run next to an open dev server and do not touch dist. */
const SITE = `node_modules/.test-site-${PORT}`;

export default defineConfig({
  testDir: 'tests',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    // The installed Chrome in its new headless mode draws with the real GPU. Playwright's own headless
    // shell would fall back to software.
    channel: 'chrome',
    baseURL: `http://localhost:${PORT}`,
  },
  projects: [
    { name: 'picture', testDir: 'tests/e2e' },
    { name: 'speed', testDir: 'tests/speed' },
  ],
  webServer: {
    command: `vite build --outDir ${SITE} --emptyOutDir && vite preview --outDir ${SITE} --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/bench.html`,
    reuseExistingServer: false,
  },
});
