#!/usr/bin/env node
/**
 * build-js.cjs: bundles the app code into one file for the browser and the Android app.
 *
 *   npm run build:js        src/script.js and what it imports -> www/script.js (minified)
 *   npm run watch:js        the same on every change, not minified, with a source map
 *
 * www/script.js is made by this build and is not kept in git.
 */
'use strict';
const esbuild = require('esbuild');

const watch = process.argv.includes('--watch');

const options = {
    entryPoints: ['src/script.js'],
    bundle: true,
    outfile: 'www/script.js',
    format: 'iife',
    minify: !watch,
    sourcemap: watch ? 'inline' : false,
    // Android 8 (minSdk 26) runs an updatable WebView; ES2020 also covers older Safari.
    target: ['es2020'],
    logLevel: 'warning',
};

if (watch) {
    esbuild.context(options).then((ctx) => ctx.watch());
} else {
    esbuild.build(options).catch(() => process.exit(1));
}
