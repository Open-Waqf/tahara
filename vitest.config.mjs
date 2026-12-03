import {defineConfig} from 'vitest/config';

// Unit tests are the *.test.js files at the top of the repo. The browser tests in tests/
// belong to Playwright (npm run test:e2e).
export default defineConfig({
    test: {
        include: ['*.test.js'],
    },
});
