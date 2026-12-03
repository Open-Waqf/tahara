# Fiqh limits: sources and changes

Tahara counts days and shows the limits of the school the user chose. It never gives a
ruling: when a limit is crossed, it shows the fact and says "ask a scholar". This file says
where the limits come from and how they may change.

## 1. Sources

Each school's limits come from one classical book. The app shows the book's name next to
the limits.

| School | Book | Shortest hayd | Longest hayd | Shortest purity between two hayd |
| :--- | :--- | :--- | :--- | :--- |
| **Hanafi** | *Mukhtasar al-Quduri* | 3 days | 10 days | 15 days |
| **Shafi'i** | *Minhaj al-Talibin* (al-Nawawi) | 1 day | 15 days | 15 days |
| **Maliki** | *Mukhtasar Khalil* | no minimum | the user's usual length + 3 days, at most 15 | 15 days |
| **Hanbali** | *Zad al-Mustaqni'* | 1 day | 15 days | 13 days |

The numbers are in `src/lib/rules.js`. The engine (`src/lib/engine.js`) compares the
user's history with them and reports facts only. A day is 24 hours, counted from the logged
time. A limit is crossed only when it is passed: exactly 10 days is not more than 10 days.

"I am not sure" (no school) counts the days and shows no limit.

## 2. Review

**No scholar has reviewed these limits yet.** They were taken from the books above by the
developers. Within a school there can be more than one view; the app shows one, and does
not claim it is the only one.

## 3. Changing a limit

A change to `src/lib/rules.js` needs, in the same pull request:

1. the book, with the chapter or page, that supports the new value;
2. updated or new cases in `tests/fiqh-vectors.json` (see [VECTORS.md](VECTORS.md)), so
   `npm run check` proves the engine follows the new value;
3. if possible, the name of a qualified scholar who reviewed it.

Texts shown to users stay factual: what was counted, which limit, which book. They do not
tell anyone to pray, fast or make ghusl.

## 4. Open audit

All the logic is in `src/lib/engine.js` and `src/lib/rules.js`. Scholars and developers are
welcome to check it against the books with the test cases in `tests/fiqh-vectors.json`, and
to open an issue when something is wrong.
