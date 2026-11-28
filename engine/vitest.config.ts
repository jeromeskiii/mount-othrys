import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['**/*.test.ts'],
    exclude: ['node_modules', 'dist', '**/._*'],
    // Several tests start a sandboxed worker, and the platform sandbox costs
    // seconds per process. The default five seconds is too tight when the
    // suite runs under load.
    testTimeout: 30_000,
  },
})