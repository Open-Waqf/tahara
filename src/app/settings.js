/*
 * The tabs, the settings screen, the school choice and the Android status bar.
 */
import {FiqhRules} from '../lib/rules.js';
import {renderCalendar, renderLogUI} from './calendar.js';
import {calculateStats, formatDays, sourceLine} from './facts.js';
import {updateFastingUI} from './fasting.js';
import {renderFullInsights} from './history.js';
import {NotificationManager} from './notifications.js';
import {App, S, el, getRules, isNativePlatform} from './state.js';
import {updateStatusUI} from './status.js';
import {closeConfirmModal, closeInfoModal, showToast} from './ui.js';

export const switchTab = (tabId) => {
    closeConfirmModal();
    closeInfoModal();
    // Hide all views
    document.querySelectorAll('.view-section').forEach(el => el.classList.add('hidden'));
    // Show target view
    const target = el(`view-${tabId}`);
    if (target) target.classList.remove('hidden');

    // Update Bottom Nav UI
    document.querySelectorAll('.nav-btn').forEach(btn => {
        if (btn.getAttribute('data-tab') === tabId) {
            btn.classList.remove('text-slate-400');
            btn.classList.add('text-rose-500', 'font-bold');
        } else {
            btn.classList.add('text-slate-400');
            btn.classList.remove('text-rose-500', 'font-bold');
        }
    });

    // Trigger specific renders based on tab
    if (tabId === 'calendar') {
        App.selectedDate = new Date();
        renderCalendar();
        renderLogUI();
    } else if (tabId === 'history') {
        renderFullInsights();
    } else if (tabId === 'fasting') {
        updateFastingUI(); // Fetch latest fasting data when opened
    } else if (tabId === 'settings') {
        updateSettingsUI();
    }
};

export function updateSettingsUI() {
    if (!el("reminderToggle")) return;

    el("reminderToggle").checked = App.reminderEnabled;
    el("reminderTime").value = App.reminderTime;
    if (App.reminderEnabled) el("reminderTimeContainer").classList.remove("hidden");

    const vaultToggle = el("vaultToggle");
    if (vaultToggle) vaultToggle.checked = App.vaultEnabled;
    // The vault is made only in the Android app. On the website, someone who turned it
    // on before 3.0 still sees the switch, to keep it or turn it off.
    const nativeRuntime = isNativePlatform();
    const showSwitch = nativeRuntime || App.vaultEnabled;
    el("vaultToggleRow")?.classList.toggle("hidden", !showSwitch);
    el("vaultNativeInfo")?.classList.toggle("hidden", !nativeRuntime);
    el("vaultWebOnly")?.classList.toggle("hidden", showSwitch);
    el("vaultWebOn")?.classList.toggle("hidden", nativeRuntime || !App.vaultEnabled);

    const madhhabSelect = el("madhhabSelect");
    if (madhhabSelect) madhhabSelect.value = App.madhhab;
    // The limits the app uses for the chosen school, with the book they are taken from.
    const madhhabLimits = el("madhhabLimits");
    if (madhhabLimits) {
        const rules = getRules();
        const lines = [];
        if (rules) {
            lines.push(rules.minHaydMs > 0
                ? S("limit_min_hayd").replace("%days%", formatDays(rules.minHaydMs))
                : S("limit_no_min_hayd"));
            lines.push(rules.dynamicMaxHayd
                ? S("limit_max_hayd_habit").replace("%max%", formatDays(rules.maxHaydMs))
                : S("limit_max_hayd").replace("%days%", formatDays(rules.maxHaydMs)));
            lines.push(S("limit_min_tuhr").replace("%days%", formatDays(rules.minTuhrMs)));
            lines.push(sourceLine());
        } else {
            lines.push(S("limit_none"));
        }
        madhhabLimits.textContent = lines.join("\n");
        madhhabLimits.classList.remove("hidden");
    }

    // Maliki Habit Input Visibility
    const habitContainer = el("habitContainer");
    const habitInput = el("habitInput");
    if (habitContainer && habitInput) {
        if (App.madhhab === "maliki") {
            habitContainer.classList.remove("hidden");
            habitInput.value = App.habitDays;
        } else {
            habitContainer.classList.add("hidden");
        }
    }

    // Set Warning Sign for Backup
    const lastBackupStr = localStorage.getItem("tahara_last_backup");
    let needsBackup = false;
    if (!lastBackupStr && App.history.length > 0) needsBackup = true;
    else if (lastBackupStr && (new Date() - new Date(lastBackupStr)) / 86400000 >= 30) needsBackup = true;

    const fastingToggle = el("fastingReminderToggle");
    if (fastingToggle) fastingToggle.checked = App.fastingReminderEnabled;

    const sign = el("settingsWarningSign");
    const navDot = el("settingsNavDot");
    if (sign) needsBackup ? sign.classList.remove("hidden") : sign.classList.add("hidden");
    // Also show a dot on the bottom nav icon so they know they need a backup!
    if (navDot) needsBackup ? navDot.classList.remove("hidden") : navDot.classList.add("hidden");

    updateFastingUI(); // Ensure fasting numbers are fresh
}

// ==========================================
// 2. NATIVE ANDROID FEATURES
// ==========================================
export async function initNativeFeatures() {
    if (typeof Capacitor === 'undefined') return;
    const {StatusBar, SystemBars} = Capacitor.Plugins;
    // The icons of the status bar (top) and of the navigation bar (bottom): dark on the
    // light theme, light on the dark one, whatever the phone's own theme is.
    // ("DARK" and "LIGHT" are the plugins' names for the theme behind the icons.)
    const style = App.isDark ? 'DARK' : 'LIGHT';
    try {
        await StatusBar.setStyle({style});
    } catch (e) {
        console.log("Status bar style failed", e);
    }
    try {
        await SystemBars.setStyle({style});
    } catch (e) {
        console.log("System bars style failed", e);
    }
    // Draw under the status bar. Android 15 and later always do; older ones need to be told.
    try {
        await StatusBar.setOverlaysWebView({overlay: true});
    } catch (e) {
        console.log("Status bar overlay failed", e);
    }
}

// Handle Reminder Toggle
el("reminderToggle").addEventListener("change", async (e) => {
    const isEnabled = e.target.checked;
    if (isEnabled) {
        const granted = await NotificationManager.requestPermission();
        if (!granted) {
            e.target.checked = false;
            showToast("notif_denied", "error");
            return;
        }
        el("reminderTimeContainer").classList.remove("hidden");
    } else {
        el("reminderTimeContainer").classList.add("hidden");
    }

    App.reminderEnabled = isEnabled;
    localStorage.setItem("tahara_reminder_enabled", isEnabled);
    NotificationManager.scheduleDaily();
});

// Handle Fasting Reminder Toggle
const fastingToggleEl = el("fastingReminderToggle");
if (fastingToggleEl) {
    fastingToggleEl.addEventListener("change", async (e) => {
        const isEnabled = e.target.checked;
        if (isEnabled) {
            const granted = await NotificationManager.requestPermission();
            if (!granted) {
                e.target.checked = false;
                showToast("notif_denied", "error");
                return;
            }
        }
        App.fastingReminderEnabled = isEnabled;
        localStorage.setItem("tahara_fasting_reminder", isEnabled);
        NotificationManager.scheduleFastingReminder(); // This will auto-cancel if debt is 0
    });
}

// Handle Reminder Time Change
el("reminderTime").addEventListener("change", (e) => {
    App.reminderTime = e.target.value;
    localStorage.setItem("tahara_reminder_time", App.reminderTime);
    NotificationManager.scheduleDaily();
});

// The school is chosen by the user, never set silently.
export function setMadhhab(value) {
    if (value !== "none" && !FiqhRules[value]) return;
    App.madhhab = value;
    localStorage.setItem("tahara_madhhab", value);
    updateSettingsUI();
    updateStatusUI();
    calculateStats();
    renderCalendar();
}
