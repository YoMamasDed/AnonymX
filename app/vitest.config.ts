import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./test/setup.ts'],
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Argon2 e Signal sono CPU-bound: pochi worker evitano timeout spuri su 2 core.
    pool: 'forks',
    poolOptions: { forks: { maxForks: 2 } },
  },
});
