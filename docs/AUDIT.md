# Tahara audit (12 Oct 2026)

A read-only audit of version 2.3, made before the 3.0 work. It is kept as a record of why
3.0 changed what it changed: the data safety fixes, the facts instead of rulings, the school
choice, the vault on Android only. Line numbers point to the 2.3 code. What is still open
is listed in [MAINTAINING.md](MAINTAINING.md).

## 2. First-look findings: verified

| Claim | Result |
|---|---|
| Fiqh limits in `www/rules.js`, one cited text per madhhab | True. But the source names are never shown in the app (see F-6). |
| Logic in `www/engine.js`, vectors in `tests/fiqh-vectors.json` | True. |
| `script.js` is one 2,200-line file | True (2,215 lines). |
| Capacitor 8.1 | True (8.1.0 installed). It has a critical advisory, fixed in 8.3.5+ (see S-5). |
| Unused Windows scripts | True: `scripts/sync-android-win.mjs`, `scripts/android-smoke.ps1`, `android:*:win` npm scripts. |
| No one-command phone testing or release | True. Only a GitHub Pages web deploy on push to `develop`. |
| Scholar questions 1 to 4 | All confirmed in code, plus more found. See section 7. |

## 3. Test status

- Unit (vitest): 36 of 36 pass.
- E2E (Playwright): 33 tests. All pass in the end, but 4 to 5 are flaky on every run
  (onboarding, dark mode, fasting ledger, calendar future date, Maliki habit).
  They pass only on retry. The suite cannot be trusted as a regression net as is.
- The Playwright browser was not installed. I installed chromium for Playwright 1.58.
- `npm audit`: 4 issues (2 critical, 2 high). The critical ones are in Capacitor itself.

## 4. Data safety (most serious first)

**D-1. Reset with the vault on silently loses everything logged afterwards. HIGH. Proven.**
`script.js:1655` `clearAllData()` runs `localStorage.clear()`, which removes `tahara_vault_enabled`,
but keeps the vault key in memory. New entries are saved encrypted. On next start the app thinks
the vault is off, cannot read the encrypted data, and shows an empty app.
I proved it with a temporary Playwright probe: 1 entry after reset, 0 entries after restart.
The native key also stays in secure storage.

**D-2. Turning the vault off deletes the key before the data is decrypted and rewritten. HIGH.**
`script.js:247-259`: `deleteCredentials` runs first, then the data is re-read and re-saved as plain text.
If the app is killed in between, or a save fails, the data stays encrypted with a key that no longer exists.
This breaks rule 3 ("safe if killed halfway").

**D-3. Data that could not be read is replaced by defaults, and later saves overwrite the real data. HIGH.**
`db.js:301` returns `null` when decryption fails. `script.js:494-499` turns `null` into empty
history, zero fasts, purity. The next tap (for example "+1 missed fast") writes the defaults over
the real encrypted record. This breaks rule 3 ("never delete what it could not read").

**D-4. Saves can fail silently. MEDIUM.**
`db.js:323` `set()` returns `false` when the DB is closed or a write fails. No caller checks it.
The DB is closed every time the app goes to the background (`script.js:325`). The user sees "Saved".

**D-5. Lost biometrics means lost data. MEDIUM. To confirm on the phone.**
Turning the vault on requires biometrics (`script.js:203-208`). Unlock calls `verifyIdentity` with
no device PIN fallback. If the fingerprint is removed or the sensor breaks, the only way out
is "Emergency Reset", which wipes everything. The settings text promises "FaceID, TouchID, or Passcode",
and the HTML fallback text and README talk about a PIN. There is no PIN.

**D-6. Restore is not atomic and takes no safety copy. MEDIUM.**
`script.js:1597-1600` writes 4 stores one by one over the current data. Killed halfway gives a
mix of old and new. There is no automatic backup of the current data before overwriting.

**D-7. Prediction can use the wrong cycle. LOW.**
`script.js:843-844` computes stats before sorting history. `predictNextCycle` takes the first
`hayd` in the array, not the newest. Proven with the engine: an unsorted history predicts from January.
Usually history is already sorted, so this is latent.

## 5. Privacy and vault security

**S-1. Android cloud backup is on. HIGH for a privacy app.**
`AndroidManifest.xml:4` `allowBackup="true"` with no backup rules. With the vault off, the
menstrual history in IndexedDB goes to the user's Google Drive backup. The app promises
"Your data stays on your device. No servers". That promise is not kept.

**S-2. Anyone holding the unlocked phone can wipe all data. MEDIUM (design question).**
"Emergency Reset" is on the lock screen and needs no authentication (`index.html:522`).
That is the point of a panic button, but it is also easy to trigger by mistake or by someone else.

**S-3. The biometric check is a UI gate, not a cryptographic one. LOW.**
The key is read from secure storage after a separate `verifyIdentity` call. It is not bound to
the biometric prompt. Fine for normal threats, weak against a rooted phone.

**S-4. Web vault is cosmetic.** The key sits in localStorage next to the data. The app already says so.

**S-5. Capacitor Android 8.0.0 to 8.3.4 critical advisory** (GHSA-rvm3-566m-v7fv, remote content
loaded at the app origin). Update to 8.3.5+.

**S-6. Lock screen notification shows the missed-fast count. LOW.** The weekly reminder body
contains the number of missed fasts, visible on the lock screen.

## 6. Functional and fiqh logic bugs (code facts, not rulings)

**F-1. You cannot log a start or end time in the past. HIGH (core UX).**
`script.js:1181` always uses "now". You also cannot edit an entry's time, only delete it.
If a woman notices her period started last night, or forgets to tap, every limit (3, 10, 15 days),
every warning and every average is wrong. This is likely the biggest reason to stop using the app.

**F-2. "Just became pure, pray ..." follows the current clock, not the time she became pure. HIGH.**
`engine.js:106` uses `now.getHours()`. Proven:
pure at 06:30 shows "pray Fajr" at 07:00, "pray Zuhr and Asr" at 13:00, "pray Maghrib and Isha" at 19:00.
Pure at 23:50 shows nothing about Isha 20 minutes later (the day changed).
This is wrong under any ruling.

**F-3. The madhhab is never asked. HIGH.**
Default is Hanafi (`script.js:17`). Onboarding (3 slides) does not mention it. Users who follow another school
get Hanafi limits unless they find the setting.

**F-4. The ruling depends on the app language. HIGH.**
Hanafi 10+ days warning:
- English: "You *may need* to resume prayer."
- Arabic: "... وتجب الصلاة" (prayer *is obligatory*).
- French: "Reprenez la prière." (Resume prayer.)
"Just became pure" in English says "You *should* pray"; Arabic says "عليكِ" (you *must*).

**F-5. Limits are used only for the "max days" warning.**
- Bleeding shorter than the minimum (for example under 3 days for Hanafi) then purity: no message.
- New bleeding a few days after purity (under the minimum tuhr): no message.
- Minimum tuhr is only used to drop short cycles from averages.

**F-6. The cited sources are never shown.** `rules.js` has `sourceKey`, and `strings.json` has
`fiqh_source_label` and the book names, but nothing in `script.js` or `index.html` displays them.
The user never sees which text a message is based on.

**F-7. Unsourced religious phrases.** "Rest is an act of worship", "Taking care of your health is worship".
Nice, but no source.

## 7. Questions for a scholar (I did not answer these)

1. After becoming pure, the app says "pray Zuhr and Asr" or "pray Maghrib and Isha" for all four
   madhhabs. Do the schools differ on whether the earlier prayer of the pair is owed?
2. What should the app say, and based on what time: the time she became pure, or the time she reads it?
   (Today it uses fixed clock ranges 04-12, 12-17, 17-04, not real prayer times.)
3. Bleeding shorter than the school's minimum (3 days Hanafi, 1 day Shafi'i and Hanbali) then stopping:
   what is its status, and are prayers left during it owed?
4. New bleeding before the minimum purity gap (15 days, 13 for Hanbali): what is its status?
5. Hanafi, bleeding past 10 days with a known habit: are prayers between the habit and day 10 owed?
   The app only says "you may need to resume prayer".
6. Exact boundaries: is "10 days" reached at exactly 240 hours, or does it mean more than 240 hours?
7. Wording strength: should warnings say "may", "should" or "must"? Today it differs by madhhab
   (Hanafi "may", Shafi'i "must") and by language (Arabic is always strong).
8. Not modeled at all: nifas (postpartum bleeding), and bleeding that stops and restarts within the
   hayd period. Should the app refuse to give a status in those cases?
9. Are the one-line summaries of the 4 books in GOVERNANCE.md correct and the relied-upon (mu'tamad)
   positions?
10. Are "Rest is an act of worship" and "Taking care of your health is worship" acceptable to show?

## 8. Accessibility

- Pinch zoom is blocked: `index.html:9` `maximum-scale=1.0, user-scalable=no`.
- Much text is 9 to 10 px (labels, nav, disclaimers, vault warnings).
- Calendar days are `div`s with click handlers: not reachable by keyboard or screen reader (`script.js:938`).
- Log tags have no `aria-pressed`; the history delete button is an emoji with no label (`script.js:1113`).
- Good: live region announcer, translated aria-labels on most buttons, RTL for Arabic.

## 9. First minute (UX friction)

1. Three intro slides about privacy and "smart insights". No "how to use", no madhhab choice, no disclaimer.
2. Home shows one big button, "Mark Flow Started". It means "right now". There is no "it started yesterday".
3. The vault is buried in Settings. It needs biometrics, and the text promises a passcode or PIN that does not exist.
4. Rulings appear right away, unreviewed, under a madhhab the user did not choose.

## 10. Why people might not find or keep the app

- **Find:** only a Play listing and a website, with no ratings or reviews. The name "Tahara" is generic
  (many apps and articles about wudu and ghusl). There has been no update in 7 months.
- **Keep:** cannot fix a forgotten or late tap (F-1), so the data drifts from reality after the first slip.
  Messages can name the wrong prayers (F-2). Wrong madhhab by default (F-3). Women who already use a
  general period tracker get little extra besides the rulings, and the rulings are unreviewed.
- **Trust:** README and settings promise things that are not there (PIN, iOS, passcode fallback,
  "data never leaves the device" while Android backup is on, "scholar consultation").

## 11. Code and tooling

- `script.js` 2,215 lines, one IIFE, many `window.*` globals.
- 4 to 5 flaky e2e tests (section 3).
- Committed `www/sw-assets.js` does not match a fresh generate (cache name differs).
- Windows-only scripts are unused on this machine.
- No one-command phone run, no release script, no versioned Android release flow.

## 12. What this means for the decision (details in Step 3)

- The fiqh part is the most expensive to keep honest: it needs a scholar the project does not have, and
  today it gives wrong or inconsistent instructions (F-2, F-4, F-5).
- The tracker part (states, calendar, logs, missed-fast ledger, export) is fairly small and fixable,
  but it has real data-loss bugs (D-1 to D-3) that must be fixed in any path, including "Discontinue",
  because the last version must export data safely.
