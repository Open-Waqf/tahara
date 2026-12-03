#!/usr/bin/env node
/**
 * check-size.mjs: the app must stay small, so it opens at once on any phone.
 *
 *   npm run check-size      (after `npm run build`)
 *
 * Each file on the startup path has a budget, measured compressed (Brotli), the way a web
 * server sends it. The real sizes are printed on every run, so growth is seen long before
 * a budget is reached. Raise a budget only on purpose, with the reason in the commit.
 * The files kept for offline use have a budget too, so a large image cannot slip in.
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {brotliCompressSync} from 'node:zlib';

// Compressed kB (1 kB = 1000 bytes), the same limits the project always had.
const BUDGETS = {
    'www/script.js': 35,
    'www/compiled.css': 20,
    'www/index.html': 25,
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lines = [];
let tooBig = false;
for (const [file, budget] of Object.entries(BUDGETS)) {
    const abs = path.join(ROOT, file);
    if (!fs.existsSync(abs)) {
        console.error(`✖ ${file} is missing. Run \`npm run build\` first.`);
        process.exit(1);
    }
    const raw = fs.readFileSync(abs);
    const kb = brotliCompressSync(raw).length / 1000;
    const over = kb > budget;
    tooBig ||= over;
    lines.push(
        `${over ? '✖' : ' '} ${file}: ${kb.toFixed(1)} kB compressed (${(raw.length / 1000).toFixed(1)} kB raw), budget ${budget} kB`,
    );
}
// Everything the website keeps for offline use (the list in www/sw-assets.js), not compressed:
// what a first visit downloads and what the phone stores.
const OFFLINE_BUDGET_KB = 1000;
const manifest = fs.readFileSync(path.join(ROOT, 'www/sw-assets.js'), 'utf8');
const assets = [...manifest.matchAll(/"\.\/([^"]+)"/g)].map((m) => m[1]);
const offlineKb = assets.reduce((sum, a) => sum + fs.statSync(path.join(ROOT, 'www', a)).size, 0) / 1000;
const offlineOver = offlineKb > OFFLINE_BUDGET_KB;
tooBig ||= offlineOver;
lines.push(
    `${offlineOver ? '✖' : ' '} offline files (${assets.length}): ${offlineKb.toFixed(0)} kB raw, budget ${OFFLINE_BUDGET_KB} kB`,
);
if (tooBig) {
    console.error(`✖ Too big:\n${lines.join('\n')}`);
    process.exit(1);
}
console.log(`✓ Size OK:\n${lines.join('\n')}`);
