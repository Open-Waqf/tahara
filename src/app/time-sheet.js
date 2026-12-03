/*
 * The time sheet: log a change that happened earlier, or change the time of an entry.
 */
import {STORES} from '../lib/db.js';
import {agoParts, checkEntryTime, dayWord, entryTimeLimits, localDateTime, pickerValues} from '../lib/entry-time.js';
import {App, S, el, formatDateTime} from './state.js';
import {syncStatusStateUI, toggleStatus} from './status.js';
import {commitChange} from './storage.js';
import {showToast} from './ui.js';

// ==========================================
// TIME SHEET: log a change that happened earlier, or change the time of an entry
// ==========================================
export let timeSheetIndex = null; // -1 = a new entry, otherwise the index in App.history
const SUMMARY_OK = ["bg-amber-50", "border-amber-200", "text-amber-800", "dark:bg-amber-900/20", "dark:border-amber-900/40", "dark:text-amber-100"];
const SUMMARY_ERROR = ["bg-rose-50", "border-rose-200", "text-rose-700", "dark:bg-rose-900/20", "dark:border-rose-900/40", "dark:text-rose-100"];

function entryStatusFor(index) {
    if (index === -1) return App.status === "purity" ? "hayd" : "purity";
    return App.history[index]?.status;
}

function formatWhen(date) {
    const time = date.toLocaleTimeString(App.currentLang, {hour: 'numeric', minute: '2-digit'});
    const word = dayWord(date, new Date());
    if (word === 'today') return S("when_today").replace("%time%", time);
    if (word === 'yesterday') return S("when_yesterday").replace("%time%", time);
    const day = date.toLocaleDateString(App.currentLang, {weekday: 'short', day: 'numeric', month: 'short'});
    return S("when_on").replace("%date%", day).replace("%time%", time);
}

function formatAgo(date) {
    const {value, unit} = agoParts(date, new Date());
    try {
        return new Intl.RelativeTimeFormat(App.currentLang, {numeric: 'always'}).format(-value, unit);
    } catch {
        return "";
    }
}

function readTimeSheet() {
    const date = localDateTime(el("timeSheetDate").value, el("timeSheetTime").value);
    const limits = entryTimeLimits(App.history, timeSheetIndex, new Date());
    return {date, limits, result: checkEntryTime(date, limits)};
}

// Says the chosen time back in plain words, or why it cannot be saved.
export function updateTimeSheetSummary() {
    if (timeSheetIndex === null) return;
    const {date, limits, result} = readTimeSheet();
    let text;
    if (result === 'ok') {
        const key = entryStatusFor(timeSheetIndex) === 'hayd' ? "when_sum_hayd" : "when_sum_purity";
        text = S(key).replace("%when%", formatWhen(date)).replace("%ago%", formatAgo(date));
    } else if (result === 'future') {
        text = S("when_err_future");
    } else if (result === 'too_early') {
        text = S("when_err_before").replace("%time%", formatDateTime(limits.min));
    } else if (result === 'too_late') {
        text = S("when_err_after").replace("%time%", formatDateTime(limits.max));
    } else {
        text = S("when_err_empty");
    }
    const summary = el("timeSheetSummary");
    summary.textContent = text;
    summary.classList.remove(...SUMMARY_OK, ...SUMMARY_ERROR);
    summary.classList.add(...(result === 'ok' ? SUMMARY_OK : SUMMARY_ERROR));
    el("timeSheetSave").disabled = result !== 'ok';
}

export function openTimeSheet(index) {
    if (index !== -1 && !App.history[index]) return;
    timeSheetIndex = index;
    const isNew = index === -1;
    const status = entryStatusFor(index);
    el("timeSheetTitle").textContent = isNew
        ? S(status === 'hayd' ? "when_title_hayd" : "when_title_purity")
        : S("when_title_edit");
    el("timeSheetDesc").textContent = isNew
        ? S("when_desc_new")
        : S("when_desc_edit")
            .replace("%status%", S(status === 'hayd' ? "status_hayd" : "status_purity"))
            .replace("%time%", formatDateTime(App.history[index].time));

    const values = pickerValues(isNew ? new Date() : new Date(App.history[index].time));
    const dateInput = el("timeSheetDate");
    dateInput.value = values.date;
    el("timeSheetTime").value = values.time;
    const limits = entryTimeLimits(App.history, index, new Date());
    dateInput.max = pickerValues(limits.max).date;
    if (limits.min) dateInput.min = pickerValues(limits.min).date;
    else dateInput.removeAttribute("min");

    el("timeSheet").classList.remove("hidden");
    updateTimeSheetSummary();
    el("timeSheetTitle").setAttribute("tabindex", "-1");
    el("timeSheetTitle").focus();
}

export function closeTimeSheet() {
    timeSheetIndex = null;
    el("timeSheet")?.classList.add("hidden");
}

export async function saveTimeSheet() {
    const index = timeSheetIndex;
    if (index === null) return;
    // Checked again against the data as it is now.
    const {date, result} = readTimeSheet();
    if (result !== 'ok') {
        updateTimeSheetSummary();
        return;
    }
    closeTimeSheet();
    if (index === -1) {
        await toggleStatus(date);
        return;
    }
    const saved = await commitChange([STORES.HISTORY, STORES.STATUS], () => {
        App.history[index].time = date.toISOString();
        App.history.sort((a, b) => new Date(b.time) - new Date(a.time));
        App.status = App.history[0].status;
        App.lastChanged = App.history[0].time;
    });
    syncStatusStateUI({includeHistory: true});
    if (saved) showToast("toast_time_changed", "success");
}
