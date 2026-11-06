import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Database tests share one PostgreSQL; run files one after another.
    fileParallelism: false,
  },
});
