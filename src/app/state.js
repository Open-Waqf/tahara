/*
 * The shared app state (App), the text lookup S() and small helpers.
 * This module imports nothing from the app, so every other module can use it at load time.
 */
import {BUILTIN_FALLBACK_STRINGS} from '../lib/constants.js';
import {FiqhRules} from '../lib/rules.js';

// ==========================================
// 1. APP STATE & HELPERS
// ==========================================
export const App = {
    uiStrings: BUILTIN_FALLBACK_STRINGS,
    defaultStrings: BUILTIN_FALLBACK_STRINGS,
    currentLang: localStorage.getItem("tahara_userLang") || (['ar', 'fr', 'es', 'it'].includes(navigator.language.split('-')[0]) ? navigator.language.split('-')[0] : 'en'),
    isDark: localStorage.getItem("tahara_darkMode") === "true",
    // "none" = "I am not sure": the days are tracked, no school's limits are shown.
    // Users who never chose (before 3.0) keep Hanafi, as before.
    madhhab: (() => {
        const saved = localStorage.getItem("tahara_madhhab");
        return saved === "none" || FiqhRules[saved] ? saved : "hanafi";
    })(),
    habitDays: parseInt(localStorage.getItem("tahara_habitDays")) || 6,
    status: "purity",
    lastChanged: new Date().toISOString(),
    history: [],
    fasting: {"missed": 0, "paid": 0},
    dailyLogs: {},
    selectedDate: new Date(),

    avgCycleLength: 0,
    avgHaydLength: 0,

    // Vault Properties
    vaultEnabled: localStorage.getItem("tahara_vault_enabled") === "true",
    isAwaitingIntent: false,
    vaultLocked: true,
    lastActive: Date.now(),
    pendingStatusOps: 0,
    restoreAudit: (() => {
        try {
            const raw = localStorage.getItem("tahara_restore_audit");
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    })()
};

// No rules when no school is chosen: the engine then shows no school limit.
export const getRules = () => FiqhRules[App.madhhab]?.rules || null;
// Read once at start: was the app already set up before this run?
export const startedOnboarded = localStorage.getItem("tahara_onboarded") === "true";
export const isNativePlatform = () => !!(window.Capacitor && window.Capacitor.isNativePlatform());

// E3: Local Error Logger
export const ErrorLog = {
    logs: [],
    add(err) {
        const entry = {time: new Date().toISOString(), message: err.message, stack: err.stack};
        this.logs.push(entry);
        // Keep only last 20 errors
        if (this.logs.length > 20) this.logs.shift();
        console.error("Tahara Error Catch:", err);
    }
};

// Catch global unhandled errors
window.onerror = (msg, url, line, col, error) => {
    ErrorLog.add(error || {message: msg});
    return false;
};

export const el = (id) => document.getElementById(id);
// RUN MIGRATIONS BEFORE ANYTHING ELSE (Moved to init)
// runDataMigrations();

export function S(key, fallback) {
    if (App.uiStrings[key]) return App.uiStrings[key];
    if (App.defaultStrings[key]) return App.defaultStrings[key];
    if (App.globalStrings && App.globalStrings[key]) return App.globalStrings[key];
    return fallback || "";
}

export function formatDateTime(isoString) {
    const d = new Date(isoString);
    return d.toLocaleString(App.currentLang, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
}

export function getIsoDate(dateObj) {
    const offset = dateObj.getTimezoneOffset();
    const local = new Date(dateObj.getTime() - (offset * 60 * 1000));
    return local.toISOString().split('T')[0];
}
