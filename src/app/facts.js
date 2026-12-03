/*
 * The averages and the facts card on the home screen: counted days and the school's limits,
 * never a ruling.
 */
import {TaharaEngine} from '../lib/engine.js';
import {FiqhRules} from '../lib/rules.js';
import {App, S, el, getRules} from './state.js';
import {announce} from './ui.js';

// ==========================================
// 3. CORE LOGIC (Stats & Context)
// ==========================================
export function calculateStats() {
    const {avgCycleLengthMs, avgHaydLengthMs} = TaharaEngine.calculateAverages(App.history, getRules(), App.habitDays);
    App.avgCycleLength = avgCycleLengthMs;
    App.avgHaydLength = avgHaydLengthMs;

    const unit = S("unit_days");
    const toDays = (ms) => Math.round(ms / 86400000) + unit;

    // B5: EMPTY STATE LOGIC
    const haydCount = App.history.filter(e => e.status === 'hayd').length;

    if (haydCount < 2) {
        // Not enough data yet
        const emptyAverages = S("empty_averages");
        if (el("avgCycleText")) {
            el("avgCycleText").textContent = emptyAverages;
            el("avgCycleText").className = "text-xs font-normal text-rose-400/70 dark:text-rose-300/60";
        }
        if (el("avgPurityText")) {
            el("avgPurityText").textContent = emptyAverages;
            el("avgPurityText").className = "text-xs font-normal text-amber-600/70 dark:text-amber-400/60";
        }
        if (el("nextPeriodText")) el("nextPeriodText").innerText = "--";
    } else {
        // We have data!
        if (el("avgCycleText")) el("avgCycleText").innerText = toDays(App.avgCycleLength);
        if (el("avgPurityText")) el("avgPurityText").innerText = toDays(App.avgCycleLength - App.avgHaydLength);

        const {predStart} = TaharaEngine.predictNextCycle(App.history, App.avgCycleLength, App.avgHaydLength);
        if (predStart && el("nextPeriodText")) {
            const dayMs = 86400000;
            const rangeStart = new Date(predStart.getTime() - (2 * dayMs));
            const rangeEnd = new Date(predStart.getTime() + (2 * dayMs));

            const fmt = { month: 'short', day: 'numeric' };
            const rangeStr = `${rangeStart.toLocaleDateString(App.currentLang, fmt)} – ${rangeEnd.toLocaleDateString(App.currentLang, fmt)}`;

            el("nextPeriodText").innerText = rangeStr;

            // Accessibility
            announce(`${S("next_period")}: ${rangeStr}. ${S("prediction_disclaimer")}`);
        } else {
            if (el("nextPeriodText")) el("nextPeriodText").innerText = "--";
        }
    }
}

// "10 days", "1 day", "18 hours", in the app language.
function formatUnit(value, unit) {
    try {
        return new Intl.NumberFormat(App.currentLang, {style: 'unit', unit, unitDisplay: 'long'}).format(value);
    } catch {
        return `${value} ${unit}`;
    }
}

const DAY_MS = 86400000;
export const formatDays = (ms) => formatUnit(Math.round(ms / DAY_MS), 'day');
// A measured length, never rounded up: 2 days and 20 hours is "2 days".
const formatLength = (ms) => ms >= DAY_MS
    ? formatUnit(Math.floor(ms / DAY_MS), 'day')
    : formatUnit(Math.floor(ms / 3600000), 'hour');

const schoolName = () => S(`madhhab_${App.madhhab}`);
export const sourceLine = () => `${S("fiqh_source_label")} ${S(FiqhRules[App.madhhab].sourceKey)}.`;

function maxHaydLine(facts) {
    if (getRules().dynamicMaxHayd) {
        return S("fact_max_hayd_habit")
            .replace("%school%", schoolName())
            .replace("%max%", formatDays(getRules().maxHaydMs))
            .replace("%days%", formatDays(facts.maxHaydMs));
    }
    return S("fact_max_hayd").replace("%school%", schoolName()).replace("%days%", formatDays(facts.maxHaydMs));
}

/**
 * The card under the status: facts only. The day count, the limit of the chosen school
 * with its source, and, when a limit is crossed, the fact and "ask a scholar".
 * It never says what to pray or when: the app does not know her case.
 */
export function updateContextMessage() {
    const main = el("factMain");
    const limit = el("factLimit");
    const note = el("factNote");
    if (!main || !limit || !note) return;
    const show = (node, text) => {
        if (node.textContent !== text) node.textContent = text;
        node.classList.toggle("hidden", !text);
    };

    const facts = TaharaEngine.getFacts(App.history, new Date(), getRules(), App.habitDays);
    if (!facts.status) {
        show(main, S("msg_welcome"));
        show(limit, "");
        show(note, "");
        return;
    }

    const isHayd = facts.status === "hayd";
    show(main, S(isHayd ? "fact_hayd_day" : "fact_purity_day").replace("%n%", String(facts.dayNumber)));

    let limitText = "";
    let noteText = "";
    if (getRules()) {
        limitText = isHayd
            ? maxHaydLine(facts)
            : S("fact_min_tuhr").replace("%school%", schoolName()).replace("%days%", formatDays(facts.minTuhrMs));
        limitText += ` ${sourceLine()}`;

        if (facts.pastMax) {
            noteText = S("note_past_max");
        } else if (facts.shortPurityMs !== null) {
            noteText = S("note_short_purity").replace("%length%", formatLength(facts.shortPurityMs));
        } else if (facts.shortHaydMs !== null) {
            noteText = S("note_short_hayd")
                .replace("%length%", formatLength(facts.shortHaydMs))
                .replace("%days%", formatDays(facts.minHaydMs));
        } else if (facts.longHaydMs !== null) {
            noteText = S("note_long_hayd")
                .replace("%length%", formatLength(facts.longHaydMs))
                .replace("%days%", formatDays(facts.maxHaydMs));
        }
    }
    show(limit, limitText);
    show(note, noteText);
}
