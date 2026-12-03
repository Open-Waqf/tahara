// playwright.config.js
import {defineConfig, devices} from '@playwright/test';

export default defineConfig({
    testDir: './tests',
    fullyParallel: true,
    // Fail on GitHub if a test.only was left in.
    forbidOnly: !!process.env.CI,
    // No retries on this computer: a test that passes only on the second try is a broken test.
    retries: process.env.CI ? 2 : 0,
    // GitHub: one at a time. Here: at most 4 browsers at once (more can run out of memory).
    workers: process.env.CI ? 1 : 4,
    reporter: [['list'], ['html', {open: 'never'}]],
    use: {
        baseURL: 'http://localhost:3000',
        trace: 'retain-on-failure',
        // Disable Service Workers to prevent random reloads during E2E testing
        serviceWorkers: 'block',
        ...devices['Pixel 5'],
    },
    webServer: {
        command: 'node scripts/serve.mjs www 3000',
        url: 'http://localhost:3000',
        reuseExistingServer: !process.env.CI,
    },
});
