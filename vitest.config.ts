import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./ui/test/setup.ts'],
    include: ['ui/**/*.test.{ts,tsx}'],
  },
});
