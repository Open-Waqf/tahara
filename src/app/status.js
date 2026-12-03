/*
 * The current state (hayd or purity): the main button, the home screen and the live counter.
 */
import {APP_TIMINGS} from '../lib/constants.js';
import {STORES} from '../lib/db.js';
import {renderCalendar} from './calendar.js';
import {updateContextMessage} from './facts.js';
import {updateFastingUI} from './fasting.js';
import {renderFullInsights} from './history.js';
import {updateSettingsUI} from './settings.js';
import {App, S, el, formatDateTime} from './state.js';
import {commitChange} from './storage.js';
import {announce, showToast} from './ui.js';

// ==========================================
// 7. STATE & ACTIONS
// ==========================================
let statusToggleQueue = Promise.resolve();
let pendingStatusToggleOps = 0;

function setMainActionBusy(isBusy) {
    const actionBtn = el("mainActionBtn");
    if (!actionBtn) return;
    if (isBusy) {
        actionBtn.setAttribute("aria-busy", "true");
        actionBtn.classList.add("opacity-70");
    } else {
        actionBtn.removeAttribute("aria-busy");
        actionBtn.classList.remove("opacity-70");
    }
}

export function syncStatusStateUI({includeHistory = false, includeSettings = false} = {}) {
    updateStatusUI();
    renderCalendar();
    if (includeHistory) renderFullInsights();
    if (includeSettings) updateSettingsUI();
    updateLiveCounter();
}

// time: when the change happened (now, or earlier when chosen in the time sheet).
async function applyStatusToggle(time = new Date()) {
    // History and status are saved together: they can never disagree after a crash.
    const saved = await commitChange([STORES.HISTORY, STORES.STATUS], () => {
        App.status = App.status === "purity" ? "hayd" : "purity";
        App.history.unshift({status: App.status, time: time.toISOString()});
        App.history.sort((a, b) => new Date(b.time) - new Date(a.time));
        App.lastChanged = App.history[0].time;
    });
    syncStatusStateUI({includeHistory: true});
    if (!saved) return;
    const statusLabel = App.status === "purity" ? S("status_purity") : S("status_hayd");
    announce(`${S("announce_status")} ${statusLabel}`);
    showToast("toast_status_saved", "success");
}

export async function toggleStatus(time) {
    pendingStatusToggleOps++;
    App.pendingStatusOps = pendingStatusToggleOps;
    setMainActionBusy(true);

    const run = async () => {
        try {
            await applyStatusToggle(time instanceof Date ? time : undefined);
            const historyTabBtn = document.querySelector('[data-tab="history"]');
            if (historyTabBtn) {
                historyTabBtn.classList.add('animate-bounce', 'text-rose-500');
                setTimeout(() => {
                    // Only remove the rose color if we aren't currently ON the history tab
                    historyTabBtn.classList.remove('animate-bounce');
                    const isHistoryVisible = !el('view-history').classList.contains('hidden');
                    if (!isHistoryVisible) {
                        historyTabBtn.classList.remove('text-rose-500');
                    }
                }, APP_TIMINGS.HISTORY_TAB_HIGHLIGHT_MS);
            }
        } finally {
            pendingStatusToggleOps = Math.max(0, pendingStatusToggleOps - 1);
            App.pendingStatusOps = pendingStatusToggleOps;
            if (pendingStatusToggleOps === 0) setMainActionBusy(false);
        }
    };

    statusToggleQueue = statusToggleQueue.then(run, run);
    return statusToggleQueue;
}

export function updateStatusUI() {
    const orb = document.querySelector(".status-orb");
    const statusText = el("current-state-text");
    const actionBtn = el("mainActionBtn");

    updateContextMessage();

    if (App.status === "purity") {
        if (statusText) {
            statusText.innerText = S("status_purity");
            statusText.className = "text-3xl font-black text-amber-600 dark:text-amber-100 transition-colors";
        }
        if (actionBtn) {
            actionBtn.innerText = S("btn_start_flow");
            actionBtn.style.background = "#fb7185";
        }
        setEarlierButton("btn_started_earlier", "text-rose-500", "dark:text-rose-300");
        if (orb) orb.classList.remove("status-hayd-pulse");
    } else {
        if (statusText) {
            statusText.innerText = S("status_hayd");
            statusText.className = "text-3xl font-black text-rose-500 dark:text-rose-300 transition-colors";
        }
        if (actionBtn) {
            actionBtn.innerText = S("btn_end_flow");
            actionBtn.style.background = "#10b981";
        }
        setEarlierButton("btn_ended_earlier", "text-emerald-600", "dark:text-emerald-300");
        if (orb) orb.classList.add("status-hayd-pulse");
    }
    updateFastingUI();

    const lastLogContainer = el("last-logged-info");
    const lastLogTime = el("last-logged-time");
    if (lastLogContainer && lastLogTime) {
        if (App.history.length > 0) {
            lastLogContainer.classList.remove("hidden");
            // formatDateTime is already available in your helpers!
            lastLogTime.innerText = formatDateTime(App.history[0].time);
        } else {
            lastLogContainer.classList.add("hidden");
        }
    }
}

function setEarlierButton(textKey, ...colorClasses) {
    const btn = el("earlierBtn");
    if (!btn) return;
    btn.textContent = S(textKey);
    btn.classList.remove("text-rose-500", "dark:text-rose-300", "text-emerald-600", "dark:text-emerald-300");
    btn.classList.add(...colorClasses);
}

export function updateLiveCounter() {
    const diff = Math.max(0, new Date() - new Date(App.lastChanged));
    const d = Math.floor(diff / 86400000), h = Math.floor((diff % 86400000) / 3600000),
        m = Math.floor((diff % 3600000) / 60000), s = Math.floor((diff % 60000) / 1000);
    const l = App.currentLang === 'ar' ? ['ي', 'س', 'د', 'ث'] : ['d', 'h', 'm', 's'];
    const elTimer = el("time-elapsed");
    if (elTimer) elTimer.innerText = `${d}${l[0]} ${h}${l[1]} ${m}${l[2]} ${s}${l[3]}`;
    updateContextMessage();
}
