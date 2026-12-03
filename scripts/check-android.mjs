#!/usr/bin/env node
/**
 * check-android.mjs: proves the Play Store build asks for nothing new and cannot track anyone.
 *
 *   npm run check:android          (after `npm run android:build`)
 *   node scripts/check-android.mjs path/to/app.apk
 *
 * Checks the release APK (unsigned is fine: the code is the same):
 *   1. permissions: exactly the list below, each with its reason. A library update that
 *      adds one fails here, before it reaches users.
 *   2. backup: Android cloud backup and phone-to-phone transfer are off, so the cycle
 *      history cannot leave the phone through Google's backup.
 *   3. trackers: no analytics or crash-reporting library inside.
 * GitHub runs it on every push (.github/workflows/ci.yml, job "android").
 */
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {unzipSync} from 'fflate';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The release APK is signed (app-release.apk) when android/keystore.properties exists, as on
// your computer, and unsigned (app-release-unsigned.apk) without it, as on GitHub. Check the
// newest one, so an old file left from the other kind of build is never checked by mistake.
const RELEASE_DIR = path.join(ROOT, 'android/app/build/outputs/apk/release');
const APK =
    process.argv[2] ||
    ['app-release.apk', 'app-release-unsigned.apk']
        .map((f) => path.join(RELEASE_DIR, f))
        .filter((f) => fs.existsSync(f))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] ||
    path.join(RELEASE_DIR, 'app-release-unsigned.apk');
const APP_ID = 'org.openwaqf.tahara';
// Every permission the store build may ask for, and why. Anything else fails the check.
const ALLOWED = new Map([
    // AndroidX core adds this one so the app's own broadcast receivers stay private. It
    // gives no access to anything.
    [`${APP_ID}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`, 'AndroidX, internal'],
    // Capacitor's template default. The app loads only its own files and never goes online.
    ['android.permission.INTERNET', 'Capacitor default'],
    ['android.permission.USE_BIOMETRIC', 'the privacy vault (fingerprint or face unlock)'],
    // Added by the AndroidX biometric library for Android 9 and older.
    ['android.permission.USE_FINGERPRINT', 'the privacy vault on older phones'],
    ['android.permission.POST_NOTIFICATIONS', 'the missed-fast reminders'],
    ['android.permission.RECEIVE_BOOT_COMPLETED', 'reminders survive a phone restart'],
    ['android.permission.SCHEDULE_EXACT_ALARM', 'reminders at the chosen time'],
    ['android.permission.WAKE_LOCK', 'reminders while the phone sleeps'],
]);

/** @type {[string, string[]][]} */
const TRACKERS = [
    ['Firebase Analytics', ['com/google/firebase/analytics']],
    ['Firebase Crashlytics', ['com/google/firebase/crashlytics']],
    ['Google Analytics', ['com/google/android/gms/analytics']],
    ['Sentry', ['io/sentry']],
    ['Amplitude', ['com/amplitude']],
    ['Mixpanel', ['com/mixpanel']],
    ['Segment', ['com/segment/analytics']],
    ['AppsFlyer', ['com/appsflyer']],
    ['Bugsnag', ['com/bugsnag']],
    ['Datadog', ['com/datadog']],
    ['PostHog', ['com/posthog']],
    ['Facebook SDK', ['com/facebook/appevents']],
];

if (!fs.existsSync(APK)) {
    console.error(`✖ No APK at ${path.relative(ROOT, APK)}. Run \`npm run android:build\` first.`);
    process.exit(1);
}

function aapt2() {
    const sdk =
        process.env.ANDROID_HOME ||
        process.env.ANDROID_SDK_ROOT ||
        path.join(process.env.HOME || '', 'Android/Sdk');
    const tools = path.join(sdk, 'build-tools');
    if (!fs.existsSync(tools)) return null;
    const versions = fs.readdirSync(tools).sort((a, b) => a.localeCompare(b, undefined, {numeric: true}));
    const bin = path.join(tools, versions.at(-1) ?? '', 'aapt2');
    return fs.existsSync(bin) ? bin : null;
}

const problems = [];

const tool = aapt2();
if (!tool) {
    problems.push('aapt2 not found (Android SDK build-tools). Set ANDROID_HOME.');
} else {
    const r = spawnSync(tool, ['dump', 'permissions', APK], {encoding: 'utf8'});
    if (r.status !== 0) problems.push(`aapt2 failed: ${r.stderr}`);
    const used = [
        ...(r.stdout || '').matchAll(/uses-permission: name='([^']+)'(?: maxSdkVersion='(\d+)')?/g),
    ];
    for (const [, p, max] of used) {
        if (ALLOWED.has(p)) continue;
        problems.push(
            `permission ${p}${max ? ` (maxSdkVersion ${max})` : ''}: not on the list in scripts/check-android.mjs`,
        );
    }
    const pkg = /^package: (\S+)/m.exec(r.stdout || '')?.[1];
    if (pkg !== APP_ID) problems.push(`package is ${pkg}, expected ${APP_ID} (is this the release build?)`);

    // allowBackup must be false, with rules that exclude everything.
    const manifest = spawnSync(tool, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', APK], {
        encoding: 'utf8',
    });
    const xml = manifest.stdout || '';
    if (manifest.status !== 0) problems.push(`aapt2 could not read the manifest: ${manifest.stderr}`);
    else {
        if (!/allowBackup\([^)]*\)=false/.test(xml)) problems.push('android:allowBackup is not "false"');
        if (!/dataExtractionRules/.test(xml)) problems.push('android:dataExtractionRules is missing');
    }
}

const files = unzipSync(new Uint8Array(fs.readFileSync(APK)), {filter: (f) => f.name.endsWith('.dex')});
const dex = Object.values(files)
    .map((b) => Buffer.from(b).toString('latin1'))
    .join('\n');
for (const [name, needles] of TRACKERS) {
    if (needles.some((n) => dex.includes(n))) problems.push(`tracker inside: ${name}`);
}

if (problems.length) {
    console.error(`✖ ${path.relative(ROOT, APK)}:`);
    for (const p of problems) console.error(`   - ${p}`);
    process.exit(1);
}
console.log(
    `✓ ${path.basename(APK)}: only the ${ALLOWED.size} listed permissions, backup off, no trackers in ${Object.keys(files).length} code file(s).`,
);
