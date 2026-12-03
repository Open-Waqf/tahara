/*
 * Loading and saving the data (IndexedDB through lib/db.js), and the data migrations.
 * A save either stores every listed part or none, and a failed save is taken back on screen.
 */
import {STORES, TaharaDB, migrateLegacyLocalStorageToIndexedDB} from '../lib/db.js';
import {App, S, el} from './state.js';
import {showToast} from './ui.js';
import {VaultManager} from './vault.js';

// ==========================================
// DATA SCHEMA & MIGRATIONS (A2)
// ==========================================
export const CURRENT_SCHEMA_VERSION = 1;

export async function runDataMigrations() {
    // Initialize TaharaDB first
    await TaharaDB.init();
    await migrateLegacyLocalStorageToIndexedDB({
        dbManager: TaharaDB,
        storage: localStorage,
        currentSchemaVersion: CURRENT_SCHEMA_VERSION,
        logger: console
    });

    const loaded = await loadState();

    // Encrypted data but the vault switch is off (the switch was lost, for example by
    // "Reset All Data" in version 2.3): the vault is on. Ask for the key instead of
    // showing an empty app whose next save would replace the data.
    if (!App.vaultEnabled && App.unreadableReasons.includes("locked")) {
        localStorage.setItem("tahara_vault_enabled", "true");
        App.vaultEnabled = true;
        if (appInitialized) VaultManager.showLockScreen();
    }
    const waitingForKey = App.vaultEnabled && !TaharaDB.vaultKey;
    setDataProblemBanner(!loaded && !waitingForKey);
}

export const ALL_STORES = [STORES.HISTORY, STORES.STATUS, STORES.FASTING, STORES.LOGS];
let appInitialized = false;

// Set once the first start is done: later, a locked vault shows the lock screen at once.
export function markAppInitialized() {
    appInitialized = true;
}

/**
 * Loads the saved data into App. Resolves true when every store could be read.
 * A store that exists but cannot be read (vault locked, wrong key, damaged record) shows
 * as empty and is listed in TaharaDB.unreadable: saves to it are refused until it can be
 * read again, so the real data is never replaced by this empty state.
 */
export async function loadState() {
    const [history, fasting, logs, status] = await Promise.all([
        TaharaDB.read(STORES.HISTORY),
        TaharaDB.read(STORES.FASTING),
        TaharaDB.read(STORES.LOGS),
        TaharaDB.read(STORES.STATUS)
    ]);

    App.history = history.ok && Array.isArray(history.value) ? history.value : [];
    // The newest entry is always first: the rest of the app reads history[0] as "now".
    App.history.sort((a, b) => new Date(b.time) - new Date(a.time));
    App.fasting = (fasting.ok && fasting.value) || {"missed": 0, "paid": 0};
    App.dailyLogs = (logs.ok && logs.value) || {};
    const statusData = (status.ok && status.value) || {status: "purity", lastChanged: new Date().toISOString()};
    App.status = statusData.status;
    App.lastChanged = statusData.lastChanged;

    App.unreadableReasons = [history, fasting, logs, status].filter(r => !r.ok).map(r => r.reason);
    return App.unreadableReasons.length === 0;
}

// What each store holds, taken from App.
const STORE_VALUES = {
    [STORES.HISTORY]: () => App.history,
    [STORES.STATUS]: () => ({status: App.status, lastChanged: App.lastChanged}),
    [STORES.FASTING]: () => App.fasting,
    [STORES.LOGS]: () => App.dailyLogs
};

// Saves the listed stores together (all or none). Resolves true when the data is stored.
export function persist(stores, options) {
    const values = {};
    for (const store of stores) values[store] = STORE_VALUES[store]();
    return TaharaDB.setMany(values, options);
}

/**
 * Changes the data and saves it. If the save fails, the change is taken back and the
 * user is told, so the screen never shows something that is not stored.
 */
export async function commitChange(stores, change) {
    const before = JSON.stringify({
        history: App.history,
        status: App.status,
        lastChanged: App.lastChanged,
        fasting: App.fasting,
        dailyLogs: App.dailyLogs
    });
    change();
    if (await persist(stores)) return true;
    Object.assign(App, JSON.parse(before));
    showToast("toast_save_failed", "error", "Could not save. Please try again.");
    return false;
}

// A fixed notice while saved data cannot be read. Nothing is saved over it meanwhile.
export function setDataProblemBanner(show) {
    let banner = el("dataProblemBanner");
    if (!show) {
        if (banner) banner.remove();
        return;
    }
    if (!banner) {
        banner = document.createElement("div");
        banner.id = "dataProblemBanner";
        banner.setAttribute("role", "alert");
        banner.className = "fixed top-0 left-0 right-0 bg-rose-600 text-white text-xs font-bold text-center p-3";
        banner.style.zIndex = "99998";
        banner.style.paddingTop = "calc(0.75rem + env(safe-area-inset-top))";
        document.body.appendChild(banner);
    }
    banner.textContent = S("data_unreadable", "Your saved data could not be read. Nothing was changed or deleted. Close the app and open it again.");
}
