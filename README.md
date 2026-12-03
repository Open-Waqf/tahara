# Tahara (طهارة) - Private Islamic Purity Tracker

Tahara is a private, offline app for Muslim women to track hayd and tuhr. It counts the
days, shows the limits of the chosen school with their source, and keeps a ledger of fasts
to make up. It runs as a website (PWA) and as an Android app. It gives facts, never rulings.

> This project is part of the **Open Waqf** umbrella (open-waqf.org). 
> Global organization principles (Amanah, Universal Benefit, Offline-First) apply.

## 🌟 Key Features

* **🔒 100% Private:** No cloud, no analytics, no servers. Your health data stays in **IndexedDB** on your device.
* **⚖️ Four schools, shown honestly:**
    * **Facts, not rulings:** the app counts the days and shows the limits of the chosen school (**Hanafi, Shafi'i, Maliki or Hanbali**) with the book they come from. It never says what to pray. When a limit is crossed, it says so and adds "ask a scholar".
    * **Three limits per school:** shortest hayd, longest hayd, shortest purity between two hayd. For Maliki the longest hayd is the user's habit plus 3 days, at most 15.
    * **Sources:** one book per school: *Mukhtasar al-Quduri*, *Minhaj al-Talibin*, *Mukhtasar Khalil*, *Zad al-Mustaqni*. No scholar has reviewed the limits yet.
* **⚖️ Your choice of school:** chosen on first start, with the book behind each school named. "I am not sure" tracks the days with no school limit. It can be changed in Settings.
* **🕰️ Log what already happened:** a start or an end can be logged at an earlier time, and the time of any entry can be changed (always between its neighbours, never in the future).
* **🛡️ Privacy Vault (Android app only):** encrypts the data (AES-256-GCM); the app asks for the fingerprint or face each time it opens. Export a backup first: if the sensor stops working, encrypted data cannot be opened. The website offers no new vault (a browser keeps the key next to the data); a website vault from before 3.0 can still be unlocked and turned off.
* **🌙 Ramadan Ledger:** a tracker for missed fasts (Qada) and fasts made up, with an optional weekly reminder.
* **🔔 Honest reminders (Android app only):** off for new users; the lock screen note never says what it is about; no exact-alarm permission (a reminder may come a few minutes late); a switch never shows "on" while Android blocks notifications, and a refused permission gets a button to the phone's settings.
* **♿ Accessible:** pinch zoom allowed, no text under 11 px, real labelled buttons for calendar days and history entries.
* **📊 Cycle Insights:** Automated calculation of average cycle/hayd length and future cycle predictions.
* **🌍 Multi-lingual & RTL:** Full RTL (Right-to-Left) UI mirroring for Arabic, plus English, French, Spanish, and Italian.

## 🛠️ Tech Stack

* **Core:** plain JavaScript (ES modules, no framework), bundled into one file by esbuild.
* **Styling:** Tailwind CSS v4.
* **Storage:** **IndexedDB** (the data) + localStorage (settings).
* **Platform:** website (PWA) + **Capacitor 9** for the Android app (Android 8 or newer). There is no iOS app.

## 📉 Low-Connectivity & Global Access Standards

Tahara is built for slow phones and poor connections:
* **Small:** everything the website keeps for offline use is under 1 MB (about 0.9 MB, most
  of it icons and the Arabic font). `npm run check` fails above 1 MB.
* **Size budget:** at most 35 kB of JavaScript and 20 kB of CSS (compressed). `npm run check`
  fails above that.
* **Light on memory:** the database is closed while the app is in the background.

## 🏗️ Architectural Pillars

* **Pure engine**: all fiqh counting is pure functions in `src/lib/engine.js`, tested on their own.
* **Data Amanah**: Strict schema migrations (`runDataMigrations`) ensure data integrity across app updates.
* **Zero-Cloud Policy**: No external APIs, CDNs, or tracking scripts. All assets are local.
* **Auditability**: Scholars and developers can verify the engine using the [Synthetic Test-Vector Corpus](VECTORS.md).

## 🧪 Documentation & Audit

For legal, religious, and technical governance, please refer to:
* **[GOVERNANCE.md](GOVERNANCE.md):** where the fiqh limits come from and how to change them.
* **[FIQH_CONTRIBUTORS.md](FIQH_CONTRIBUTORS.md):** Legal clarity on religious expertise and non-commercial use.
* **[VECTORS.md](VECTORS.md):** Guide for auditing the mathematical engine against classical sources.
* **[docs/MAINTAINING.md](docs/MAINTAINING.md):** the project's status, where the code is, and the open points.

## 🚀 Development

The code: `src/script.js` starts the app, `src/app/` holds the screens (one file per part,
shared state in `src/app/state.js`), `src/lib/` the pure code with unit tests (fiqh engine
and limits, storage, encryption, backup). `www/` holds the page, the texts
(`strings.json`), the styles (`input.css`) and the icons.

You need Node.js 24 or newer (see `.nvmrc`). For the Android app you also need JDK 21
and the Android SDK; the scripts find them in `JAVA_HOME`, `~/.jdks`,
`ANDROID_HOME` or `~/Android/Sdk`.

```bash
npm install          # once
npm run dev          # build, then serve the app at http://localhost:3000
npm run check        # everything before a commit: build, unit tests, size, browser tests
```

`npm run check` runs, in order:

1. `npm run build`: the JavaScript bundle (`src/` -> `www/script.js`, esbuild), the CSS
   (Tailwind, only `www/` and `src/` are scanned) and the offline file list
   (`www/sw-assets.js`). These three files are made by the build and are not in git.
2. Unit tests (Vitest, the `*.test.js` files): the fiqh engine, storage, backup and restore.
3. The size budget (`scripts/check-size.mjs`).
4. Browser tests (Playwright, `tests/`), on a phone screen. The first time, install the
   browser with `npx playwright install chromium`.

GitHub runs the same check on every push to `develop` (`.github/workflows/ci.yml`).

### Run on an Android phone

```bash
npm run android:run   # build, install and open "Tahara Dev" on the phone
npm run android:live  # the phone loads the app from this computer and reloads on every change
```

Phone setup, once: Settings → About phone → tap "Build number" 7 times, then Developer
options → turn on "USB debugging", plug in the cable and tap "Allow".

The test app is called **Tahara Dev** (`org.openwaqf.tahara.dev`). It has its own data and
installs next to the Play Store app without touching it.

`npm run android:build` builds the debug and release apps without a phone, and
`npm run check:android` then checks the release app: only the permissions on the list in
`scripts/check-android.mjs`, and no tracking library inside.

### Release

```bash
npm run release -- --dry-run   # show what would happen, change nothing
npm run release                # 2.3 -> 2.4
npm run release -- 3.0         # an exact version
```

One command (`scripts/release.mjs`): it checks the repo is clean and up to date, sets the
version everywhere (`package.json`, `package-lock.json`, `android/app/build.gradle`,
`www/sw.js`), runs `npm run check` and the Android build with its check, commits
"Release X", tags `vX` and pushes both. If a check fails, every file is put back.
The tag makes GitHub run the check again and deploy the website. Then the script builds
the signed Android bundle (`npm run android:release`) to upload in Play Console.

Signing reads `android/keystore.properties` (never committed): `storeFile`,
`storePassword`, `keyAlias`, `keyPassword`. Without that file, release builds stay
unsigned, so a fresh clone and GitHub still build.

App icons: `npx @capacitor/assets generate --android` (from `assets/`).

## 🧱 How your data is kept safe

The rules the storage code follows (`src/lib/db.js`, tested in `db-safety.test.js` and in the
"Data safety" browser tests):

* **Never replace what could not be read.** Reading tells "nothing saved" apart from
  "saved but unreadable" (vault locked, wrong key, damaged record). A normal save over an
  unreadable record is refused, and the app shows a notice instead of an empty screen.
* **All or nothing.** History and status are saved in one transaction, so they cannot
  disagree after a crash. Restore and reset are one transaction each.
* **A failed save is said out loud.** The screen goes back to what is really stored.
* **Restore keeps a copy.** What a restore replaces is kept next to the new data (key
  `before_restore` in each store) until the next restore, a vault change or a reset.
* **The vault key is given up last.** Turning the vault off first rewrites everything as
  plain data, and only then deletes the key. Turning it on stores the key first.
* **Encrypted data found with the vault switch off** (possible after "Reset All Data" in
  version 2.3) turns the vault back on and asks for the key.
* **No Android backup.** `allowBackup="false"` and `data_extraction_rules.xml`: the history
  is not copied to Google's cloud backup or to a new phone. Use the app's own export.

## 🔒 Privacy Policy

**Tahara collects ZERO data.**
All health data is stored in your device's **IndexedDB**. If you clear your browser cache, you lose your data (unless you use the **Backup/JSON Export** feature).

*Built with ❤️ for the Ummah.*
