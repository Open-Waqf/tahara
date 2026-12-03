# Maintaining Tahara

Tahara 3.0 is the last planned release from its current maintainer. The app does what it
is meant to do, and the code is left ready for someone to pick up: one build command, one
check command, tests for the parts that matter, and this note.

To talk about taking it over, write to contact@open-waqf.org.

## Read first

1. [README.md](../README.md): how to build, test and release, and the rules that keep the
   users' data safe.
2. [GOVERNANCE.md](../GOVERNANCE.md): where the fiqh limits come from and how to change them.
3. [VECTORS.md](../VECTORS.md): the test cases for the fiqh engine, and what they do not decide.
4. [AUDIT.md](AUDIT.md): the audit of 2.3 that led to 3.0, for the history.

## Where things are

| Path | What it is |
|---|---|
| `src/script.js` | The entry point: loads the texts and the data, binds the buttons. |
| `src/app/` | The screens and their actions, one file per part. `state.js` holds the shared state. |
| `src/lib/` | Pure code with unit tests: fiqh engine and limits, storage, encryption, backup. |
| `www/` | The page, the texts (`strings.json`), the styles (`input.css`), icons, service worker. |
| `tests/` | Browser tests (Playwright) and the fiqh test cases (`fiqh-vectors.json`). |
| `*.test.js` | Unit tests (Vitest). |
| `scripts/` | Check, size budget, phone run, release. |
| `android/` | The Capacitor Android project. |

`www/script.js`, `www/compiled.css` and `www/sw-assets.js` are made by `npm run build` and
are not in git.

## Rules worth keeping

- **Never lose a user's data.** A record that cannot be read is never replaced; saves are all
  or nothing; old formats keep loading. The details are in the README. Any change to
  `src/lib/db.js` or to backup and restore needs a test that shows the data survives.
- **Facts, never rulings.** The app counts days and shows the chosen school's limits with
  their book. It does not say what to pray or fast. A crossed limit shows the fact and "ask a
  scholar".
- **Every fix comes with a test that fails without the fix.**
- **Stay small and fast.** `npm run check` fails when a file goes over its size budget.
  Measure the start time before and after a change to the start path.

## Open points

Known and not done, from the most to the least important:

1. **No scholar has reviewed the limits** in `src/lib/rules.js`. Each comes from one cited
   book. A review by a qualified scholar is the most useful thing the project could get.
2. **The 3.0 texts in Arabic, French, Spanish and Italian were not checked by native
   speakers**, the Arabic ones most of all.
3. **Questions the engine does not decide** (see VECTORS.md): whether limits count hours
   (240 h) or calendar days, the status of a flow that is too short or too early, and nifas
   (not modelled at all).
4. **Averages cap a long flow at the school's limit.** Whether a flow past the limit should
   count at all in the averages is a fiqh question, not answered.
5. **Website only: "Emergency Reset" can wait forever** when the app is open in a second
   tab, because the browser does not delete a database another tab holds open.
6. **The page title says "Salah Tracker"** (`app_title` in `strings.json` and the `<title>`
   in `index.html`), while the app no longer says anything about prayers. Changing it
   changes how search engines list the site.
