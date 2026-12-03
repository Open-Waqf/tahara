# Test-Vector Corpus: Public Audit Guide

Tahara keeps a set of test vectors, so that anyone (a scholar or a developer) can check what
the engine does with the limits of each school.

The engine states facts only. It counts days and compares them with three numbers per school
(shortest hayd, longest hayd, shortest purity between two hayd). It never gives a ruling and
never says what to pray. When a limit is crossed, the app shows the fact, its source, and
"ask a scholar".

## 1. What is a vector?

A vector is one user scenario:

1. **Input:** a history of entries (`hayd` or `purity`, each with a time).
2. **Now:** the moment the app is opened.
3. **Expected facts**, per school:
   - `pastMax`: the current flow is longer than the school's longest hayd.
   - `shortPurity`: the current flow began sooner after the last one than the school's shortest purity.
   - `shortHayd`: the last flow, now ended, was shorter than the school's shortest hayd.
   - `longHayd`: the last flow, now ended, was longer than the school's longest hayd.
   - `dayNumber` (in some vectors): 1 during the first 24 hours of the state, 2 during the next, and so on.

## 2. Where the corpus is

`tests/fiqh-vectors.json`, run by `engine.test.js` (`npm run test:unit`).

## 3. Scenarios covered

* **10-day limit (Hanafi):** not passed at exactly 240 hours, passed one minute later.
* **15-day limit (Shafi'i, Hanbali):** not passed at exactly 360 hours, passed at 16 days.
* **Maliki habit:** the longest hayd is the habit plus 3 days, at most 15 days.
* **Short flow:** 2 days is under the Hanafi minimum (3 days); 12 hours is under the 1-day
  minimum of Shafi'i and Hanbali; Maliki has no minimum.
* **Short purity:** a flow 14 days after the last one is under 15 days, but not under the
  Hanbali 13 days.
* **Averages:** a flow longer than the school's longest hayd counts only up to that limit in
  the average length.

## 4. What is not decided here

The limits themselves are in `src/lib/rules.js`, one cited book per school. No scholar has reviewed
them yet. Open points, written down so they are not forgotten:

* whether "10 days" means exactly 240 hours or 10 calendar days;
* what the status of a too-short flow or a too-early flow is (the app only names the case);
* nifas, and bleeding that stops and starts again inside one period, are not modelled.

## 5. Auditing the engine

Compare the limits in `src/lib/rules.js` and the expected facts in the JSON file with the cited
books. If something is wrong, please open an issue.
