#!/usr/bin/env node
/**
 * check.mjs: everything to run before a commit, in one command.
 *
 *   npm run check
 *
 * Runs in order and stops at the first failure (fast checks first):
 *   1. build          the offline file list and the CSS (npm run build)
 *   2. unit tests     Vitest: the fiqh engine, the storage layer, backup and restore
 *   3. size           scripts/check-size.mjs
 *   4. browser tests  Playwright against www/, on a phone screen
 *
 * GitHub runs the same command on every push (.github/workflows/ci.yml).
 */
import {spawnSync} from 'node:child_process';

const env = {
    ...process.env,
    // Ubuntu 26.04 is not known to Playwright yet; the 24.04 browsers work.
    PLAYWRIGHT_HOST_PLATFORM_OVERRIDE: process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE || 'ubuntu24.04-x64',
};

const steps = [
    {name: 'Build', cmd: 'npm', args: ['run', '--silent', 'build'], hint: 'Fix the build errors above.'},
    {name: 'Unit tests', cmd: 'npx', args: ['vitest', 'run'], hint: 'See the failing tests above.'},
    {name: 'Size', cmd: 'node', args: ['scripts/check-size.mjs'], hint: 'See the sizes above.'},
    {
        name: 'Browser tests',
        cmd: 'npx',
        args: ['playwright', 'test'],
        hint: 'See the failing tests above. `npx playwright show-report` opens the details.',
    },
];

const started = Date.now();
const times = [];
for (const [i, step] of steps.entries()) {
    console.log(`\n▶ ${i + 1}/${steps.length} ${step.name}…`);
    const t0 = Date.now();
    const r = spawnSync(step.cmd, step.args, {stdio: 'inherit', env});
    times.push(`${step.name} ${Math.round((Date.now() - t0) / 1000)} s`);
    if (r.status !== 0) {
        console.error(`\n✖ ${step.name} failed. ${step.hint}`);
        const skipped = steps.slice(i + 1).map((s) => s.name.toLowerCase());
        if (skipped.length) console.error(`  Not run yet: ${skipped.join(', ')}.`);
        console.error('  Fix it, then run `npm run check` again.');
        process.exit(1);
    }
}
console.log(
    `\n✓ All checks passed in ${Math.round((Date.now() - started) / 1000)} s (${times.join(', ')}). Safe to commit.`,
);
