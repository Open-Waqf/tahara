/*
 * The calendar and the daily log (mood, colour, wellbeing).
 */
import {STORES} from '../lib/db.js';
import {TaharaEngine} from '../lib/engine.js';
import {calculateStats} from './facts.js';
import {App, S, el, getIsoDate} from './state.js';
import {commitChange} from './storage.js';

let calDate = new Date();

const TAGS = {
    moods: ['mood_happy', 'mood_calm', 'mood_irritable', 'mood_sad'],
    fiqh: ['sym_spotting', 'col_white', 'col_yellow', 'col_brown', 'col_red', 'col_black'],
    wellbeing: ['flow_light', 'flow_medium', 'flow_heavy', 'sym_pain', 'sym_fatigue', 'sym_sleep']
};

const EXCLUSIVE_GROUPS = [
    ['mood_happy', 'mood_calm', 'mood_irritable', 'mood_sad'],
    ['col_white', 'col_yellow', 'col_brown', 'col_red', 'col_black'],
    ['flow_light', 'flow_medium', 'flow_heavy']
];

// ==========================================
// 4. CALENDAR UI & LOGGING
// ==========================================
export const changeMonth = (delta) => {
    calDate.setMonth(calDate.getMonth() + delta);
    renderCalendar();
};

function getStateForDate(dateObj) {
    const entry = App.history.find(e => new Date(e.time) <= dateObj);
    return entry ? entry.status : 'purity';
}

export function renderCalendar() {
    const grid = el("calendarDays");
    const monthLabel = el("calMonthYear");
    const weekHeader = el("calendarWeekdays");
    const legendContainer = el("calendarLegend");
    if (!grid || !monthLabel) return;

    calculateStats();
    App.history.sort((a, b) => new Date(b.time) - new Date(a.time));
    grid.replaceChildren();
    monthLabel.innerText = calDate.toLocaleString(App.currentLang, {month: 'long', year: 'numeric'});

    const weekdaysStr = S("calendar_weekdays");
    const days = weekdaysStr.split(',');

    if (weekHeader) {
        weekHeader.replaceChildren();
        const frag = document.createDocumentFragment();
        days.forEach((d) => {
            const span = document.createElement("span");
            span.className = "text-[11px] text-slate-500 dark:text-slate-400 font-bold";
            span.textContent = d;
            frag.appendChild(span);
        });
        weekHeader.appendChild(frag);
    }
    if (legendContainer) {
        legendContainer.replaceChildren();
        const makeLegendItem = (dotClass, label) => {
            const item = document.createElement("div");
            item.className = "flex items-center gap-1";
            const dot = document.createElement("span");
            dot.className = `w-2 h-2 rounded-full ${dotClass}`;
            const text = document.createElement("span");
            text.className = "text-slate-500 dark:text-slate-300 font-bold";
            text.textContent = label;
            item.appendChild(dot);
            item.appendChild(text);
            return item;
        };
        legendContainer.appendChild(makeLegendItem("bg-amber-200 dark:bg-amber-700", S("status_purity")));
        legendContainer.appendChild(makeLegendItem("bg-purple-300 dark:bg-purple-700", S("status_change")));
        legendContainer.appendChild(makeLegendItem("bg-rose-200 dark:bg-rose-700", S("status_hayd")));
    }

    const year = calDate.getFullYear();
    const month = calDate.getMonth();
    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const now = new Date();
    // Reset now to start of day for comparison
    const todayMidnight = new Date(now);
    todayMidnight.setHours(0, 0, 0, 0);

    const selDateKey = getIsoDate(App.selectedDate);

    // Prediction Window
    const {predStart, predEnd} = TaharaEngine.predictNextCycle(App.history, App.avgCycleLength, App.avgHaydLength);

    const frag = document.createDocumentFragment();
    for (let i = 0; i < firstDay; i++) frag.appendChild(document.createElement("div"));

    for (let day = 1; day <= daysInMonth; day++) {
        const currentDayDate = new Date(year, month, day, 12, 0, 0);
        const checkDate = new Date(year, month, day); // Midnight for comparison
        const dateKey = getIsoDate(currentDayDate);

        // FIX: Disable Future Dates
        const isFuture = checkDate > todayMidnight;

        const hasTransition = App.history.some(e => {
            const d = new Date(e.time);
            return d.getDate() === day && d.getMonth() === month && d.getFullYear() === year;
        });
        const endState = getStateForDate(currentDayDate);
        let isPredicted = false;
        if (predStart && currentDayDate >= predStart && currentDayDate <= predEnd && currentDayDate > now) isPredicted = true;

        let bgClass = "", textClass = "", borderClass = "";
        const cursorClass = isFuture ? "cursor-default opacity-40" : "cursor-pointer";

        if (isPredicted) {
            bgClass = "bg-transparent";
            textClass = "text-slate-400 dark:text-slate-500 font-bold";
            borderClass = "border-2 border-dashed border-slate-300 dark:border-slate-700";
        } else if (hasTransition) {
            bgClass = "bg-purple-100 dark:bg-purple-900/60";
            textClass = "text-purple-700 dark:text-purple-100 font-bold";
        } else if (endState === 'hayd') {
            bgClass = "bg-rose-100 dark:bg-rose-500/30";
            textClass = "text-rose-600 dark:text-rose-100 font-bold";
        } else if (currentDayDate <= now) {
            bgClass = "bg-amber-50 dark:bg-amber-900/20";
            textClass = "text-amber-700 dark:text-amber-200 font-bold";
        }

        const isToday = day === now.getDate() && month === now.getMonth() && year === now.getFullYear();
        const isSelected = dateKey === selDateKey && !isFuture;

        if (isSelected) borderClass = "ring-2 ring-slate-400 dark:ring-slate-500 z-20 scale-105";
        if (isToday) borderClass = "ring-2 ring-amber-500 font-black z-30 scale-110";

        // A real button, so screen readers and keyboards can use it.
        const dayEl = document.createElement("button");
        dayEl.type = "button";
        dayEl.className = `relative h-9 w-9 flex items-center justify-center text-[13px] rounded-full mx-auto mb-1 transition-all ${cursorClass} ${bgClass} ${textClass} ${borderClass}`;
        dayEl.textContent = String(day);
        const hasLog = App.dailyLogs[dateKey] && App.dailyLogs[dateKey].length > 0;
        const dayState = isFuture ? (isPredicted ? S("next_period") : "")
            : hasTransition ? S("status_change")
                : endState === 'hayd' ? S("status_hayd") : S("status_purity");
        const label = [
            currentDayDate.toLocaleDateString(App.currentLang, {weekday: 'long', day: 'numeric', month: 'long'}),
            dayState,
            hasLog ? S("log_title") : ""
        ].filter(Boolean).join(", ");
        dayEl.setAttribute("aria-label", label);
        if (isToday) dayEl.setAttribute("aria-current", "date");
        if (isFuture) {
            dayEl.disabled = true;
        } else {
            dayEl.setAttribute("data-date", dateKey);
            dayEl.setAttribute("aria-pressed", String(isSelected));
        }
        if (hasLog) {
            const dot = document.createElement("span");
            dot.setAttribute("aria-hidden", "true");
            dot.className = "absolute bottom-1 w-1 h-1 rounded-full bg-slate-400 dark:bg-slate-400";
            dayEl.appendChild(dot);
        }
        frag.appendChild(dayEl);
    }
    grid.appendChild(frag);
}

export const selectDate = (dateStr) => {
    App.selectedDate = new Date(dateStr);
    const offset = App.selectedDate.getTimezoneOffset();
    App.selectedDate = new Date(App.selectedDate.getTime() + (offset * 60 * 1000));
    renderCalendar();
    renderLogUI();
};

export function renderLogUI() {
    const container = el("dailyLogContainer");
    const dateText = el("selectedDateText");
    const moodsDiv = el("moodOptions");
    const fiqhDiv = el("fiqhOptions");
    const wellbeingDiv = el("wellbeingOptions");
    if (!container || !moodsDiv || !fiqhDiv || !wellbeingDiv) return;

    const dateKey = getIsoDate(App.selectedDate);

    // Hide log UI if future date selected
    const todayKey = getIsoDate(new Date());
    if (dateKey > todayKey) {
        container.classList.add("hidden");
        return;
    }

    const activeLogs = App.dailyLogs[dateKey] || [];
    container.classList.remove("hidden");
    dateText.innerText = App.selectedDate.toLocaleDateString(App.currentLang, {
        weekday: 'long', month: 'short', day: 'numeric'
    });

    const createTag = (key) => {
        const isActive = activeLogs.includes(key);
        const baseClass = "px-3 py-1.5 rounded-full text-xs font-bold transition-all border";
        const activeClass = "bg-rose-500 text-white border-rose-500 shadow-sm";
        const inactiveClass = "bg-slate-50 dark:bg-white/5 text-slate-500 dark:text-slate-400 border-slate-100 dark:border-white/10 hover:border-rose-300";
        const btn = document.createElement("button");
        btn.setAttribute("data-log", key);
        btn.className = `${baseClass} ${isActive ? activeClass : inactiveClass}`;
        btn.textContent = S(key);
        return btn;
    };
    const renderTagGroup = (target, keys) => {
        const frag = document.createDocumentFragment();
        keys.forEach((k) => frag.appendChild(createTag(k)));
        target.replaceChildren(frag);
    };
    renderTagGroup(moodsDiv, TAGS.moods);
    renderTagGroup(fiqhDiv, TAGS.fiqh);
    renderTagGroup(wellbeingDiv, TAGS.wellbeing);
}

// Advanced Exclusivity Logic
export const toggleLog = async (tagKey) => {
    const dateKey = getIsoDate(App.selectedDate);
    const group = EXCLUSIVE_GROUPS.find(g => g.includes(tagKey));

    await commitChange([STORES.LOGS], () => {
        if (!App.dailyLogs[dateKey]) App.dailyLogs[dateKey] = [];

        if (group) {
            // Radio behavior for groups
            if (App.dailyLogs[dateKey].includes(tagKey)) {
                App.dailyLogs[dateKey] = App.dailyLogs[dateKey].filter(t => t !== tagKey);
            } else {
                App.dailyLogs[dateKey] = App.dailyLogs[dateKey].filter(t => !group.includes(t));
                App.dailyLogs[dateKey].push(tagKey);
            }
        } else {
            // Checkbox behavior for others
            const idx = App.dailyLogs[dateKey].indexOf(tagKey);
            if (idx > -1) App.dailyLogs[dateKey].splice(idx, 1); else App.dailyLogs[dateKey].push(tagKey);
        }

        if (App.dailyLogs[dateKey].length === 0) delete App.dailyLogs[dateKey];
    });

    renderLogUI();
    renderCalendar();
};
