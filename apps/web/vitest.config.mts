// Web unit tests run in Node. Browser interactions run separately in Playwright.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'src/app/apps/ledger/**/*.test.ts',
      'src/app/api/**/*.test.ts',
      'src/app/studio/**/*.test.ts',
      'src/lib/**/*.test.ts',
    ],
  },
});
