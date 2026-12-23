import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The page can be put below any path.
  base: './',
  plugins: [svelte()],
  build: { target: 'es2023', rolldownOptions: { input: ['index.html', 'bench.html'] } },
  test: { include: ['tests/unit/**/*.test.ts'] },
});
