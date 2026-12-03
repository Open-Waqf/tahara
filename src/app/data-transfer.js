/*
 * Backup, restore (with a preview first), diagnostics and "Reset All Data".
 */
import {normalizeBackupData} from '../lib/backup.js';
import {APP_LIMITS, APP_RETENTION, APP_TIMINGS} from '../lib/constants.js';
import {STORES, TaharaDB} from '../lib/db.js';
import {updateFastingUI} from './fasting.js';
import {NotificationManager} from './notifications.js';
import {updateSettingsUI} from './settings.js';
import {App, ErrorLog, S, el, formatDateTime} from './state.js';
import {syncStatusStateUI} from './status.js';
import {ALL_STORES, CURRENT_SCHEMA_VERSION, persist, runDataMigrations, setDataProblemBanner} from './storage.js';
import {showConfirmModal, showToast} from './ui.js';
import {VAULT_KEY_ALIAS, WEBAUTHN_ID_KEY} from './vault.js';

const safeDownloadJSON = async (dataObj, fileName) => {
    App.isAwaitingIntent = true;
    const jsonStr = JSON.stringify(dataObj, null, 2);

    // --- 1. CAPACITOR NATIVE ANDROID / IOS ---
    if (window.Capacitor && window.Capacitor.isNativePlatform()) {
        try {
            const {Filesystem, Share} = Capacitor.Plugins;

            // Write the file to the native device cache
            const writeResult = await Filesystem.writeFile({
                path: fileName,
                data: jsonStr,
                directory: 'CACHE', // Safest directory for temporary sharing
                encoding: 'utf8'
            });

            // Trigger the Native Share Sheet so the user can save to Google Drive or Local Files
            await Share.share({
                title: S("export_share_title"),
                url: writeResult.uri,
                dialogTitle: S("export_share_dialog_title")
            });
            return true;
        } catch (err) {
            console.error("Native Capacitor export failed", err);
            return false; // Show nothing if user cancelled
        }
    }

    // --- 2. STANDARD WEB PWA (Browser) ---
    // Try Web Share API for Mobile Browsers
    if (navigator.share && /mobile|android|iphone|ipad/i.test(navigator.userAgent)) {
        try {
            const file = new File([jsonStr], fileName, {type: "text/plain"});
            if (navigator.canShare && navigator.canShare({files: [file]})) {
                await navigator.share({files: [file]});
                return true;
            }
        } catch (err) {
            if (err.name === 'AbortError') return false;
        }
    }

    // Web Fallback: Standard DOM Download
    try {
        const blob = new Blob([jsonStr], {type: "application/json"});
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.style.display = "none";
        a.href = url;
        a.download = fileName;

        document.body.appendChild(a);
        a.click();

        setTimeout(() => {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }, APP_TIMINGS.DOWNLOAD_CLEANUP_MS);
        return true;
    } catch (e) {
        console.error("Web export failed", e);
        return false;
    }
};

export const exportDiagnostics = async () => {
    const diagnosticData = {
        app_version: el("appVersion")?.innerText || S("unknown_value"),
        platform: navigator.userAgent,
        language: App.currentLang,
        error_history: ErrorLog.logs,
        restore_audit: App.restoreAudit
    };
    const fileName = `tahara-diagnostics-${new Date().toISOString().split('T')[0]}.json`;
    const success = await safeDownloadJSON(diagnosticData, fileName);
    if (success) showToast("toast_diagnostic_exported", "neutral");
};

let pendingImportData = null;

function formatImportLimit(bytes) {
    return `${Math.round(bytes / (1024 * 1024))} MB`;
}

export function updateImportLimitHint() {
    const hint = el("importLimitHint");
    if (!hint) return;
    const template = S("import_limit_hint");
    hint.innerText = template.replace("%size%", formatImportLimit(APP_LIMITS.MAX_BACKUP_IMPORT_BYTES));
}

export async function exportData() {
    App.isAwaitingIntent = true;
    const data = {
        schema_version: CURRENT_SCHEMA_VERSION,
        tahara_status: App.status,
        tahara_last_changed: App.lastChanged,
        tahara_history: App.history,
        tahara_fasting: App.fasting,
        tahara_logs: App.dailyLogs,
        export_date: new Date().toISOString()
    };

    const fileName = `tahara-backup-${new Date().toISOString().split('T')[0]}.json`;
    const success = await safeDownloadJSON(data, fileName);

    if (success) {
        localStorage.setItem("tahara_last_backup", new Date().toISOString());
        updateSettingsUI();
        showToast("toast_backup_success", "success");
    }
}

export function importData() {
    App.isAwaitingIntent = true;
    const input = document.createElement("input");
    input.type = "file";

    // THE MAGIC BULLET FOR ANDROID WEBVIEW FILE PICKERS:
    // Accepting '*/*' prevents Android from graying out .json files.
    // Our JavaScript try/catch block will protect us from invalid file types.
    input.accept = "*/*";

    input.onchange = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        if (file.size > APP_LIMITS.MAX_BACKUP_IMPORT_BYTES) {
            addRestoreAudit("restore_rejected_too_large", {size: file.size, max: APP_LIMITS.MAX_BACKUP_IMPORT_BYTES});
            showToast("import_too_large", "error");
            pendingImportData = null;
            return;
        }
        const reader = new FileReader();
        reader.onload = (event) => {
            try {
                // This parse will fail immediately if they select a photo or invalid file
                const data = JSON.parse(event.target.result);
                const normalized = normalizeBackupData(data);
                if (!normalized) {
                    addRestoreAudit("restore_rejected_invalid_payload", {reason: "normalize_failed"});
                    throw new Error("Invalid backup payload");
                }
                pendingImportData = normalized;
                showRestorePreview(normalized);
            } catch (err) {
                addRestoreAudit("restore_rejected_invalid_json", {reason: err?.message || "parse_failed"});
                showToast("import_error", "error");
                pendingImportData = null;
            }
        };
        reader.readAsText(file);
    };
    input.click();
}

function addRestoreAudit(event, detail = {}) {
    const entry = {time: new Date().toISOString(), event, detail};
    App.restoreAudit.push(entry);
    if (App.restoreAudit.length > APP_RETENTION.RESTORE_AUDIT_MAX_ENTRIES) {
        App.restoreAudit = App.restoreAudit.slice(-APP_RETENTION.RESTORE_AUDIT_MAX_ENTRIES);
    }
    try {
        localStorage.setItem("tahara_restore_audit", JSON.stringify(App.restoreAudit));
    } catch (e) {
        console.warn("Failed to persist restore audit", e);
    }
}

export const showRestorePreview = (data) => {
    if (el("restorePreviewContainer")) return;

    const normalized = normalizeBackupData(data);
    if (!normalized) {
        addRestoreAudit("restore_rejected_invalid_payload", {reason: "preview_normalize_failed"});
        showToast("import_error", "error");
        pendingImportData = null;
        return;
    }

    pendingImportData = normalized;
    const historyCount = normalized.tahara_history.length;
    const logCount = Object.keys(normalized.tahara_logs || {}).length;
    const date = normalized.export_date ? formatDateTime(normalized.export_date) : S("unknown_date");
    const incomingVersion = normalized.schema_version || 1;

    const container = document.createElement("div");
    const modal = document.createElement("div");
    modal.id = "restorePreviewContainer";
    modal.className = "fixed inset-0 flex items-center justify-center p-4";
    modal.style.zIndex = "99999";

    const backdrop = document.createElement("div");
    backdrop.className = "absolute inset-0 bg-slate-900/60 backdrop-blur-sm modal-backdrop";
    modal.appendChild(backdrop);

    const card = document.createElement("div");
    card.className = "relative w-full max-w-sm bg-white dark:bg-[#1a1617] rounded-3xl p-6 shadow-2xl animate-fade-in border border-rose-100 dark:border-rose-900/30";

    const title = document.createElement("h2");
    title.className = "text-xl font-serif italic text-rose-500 mb-2";
    title.textContent = S("preview_restore");
    card.appendChild(title);

    const warning = document.createElement("p");
    warning.className = "text-xs text-rose-400 mb-4 bg-rose-50 dark:bg-rose-900/20 p-2 rounded-lg border border-rose-100 dark:border-rose-900/30";
    warning.textContent = `⚠️ ${S("restore_warning")}`;
    card.appendChild(warning);

    const statsList = document.createElement("ul");
    statsList.className = "text-sm text-slate-600 dark:text-slate-300 space-y-2 mb-6 bg-slate-50 dark:bg-white/5 p-4 rounded-xl border border-slate-100 dark:border-white/5";
    const makeStatRow = (label, value, isLast = false) => {
        const row = document.createElement("li");
        row.className = isLast ? "flex justify-between pb-1" : "flex justify-between border-b border-slate-200 dark:border-white/10 pb-1";
        const left = document.createElement("span");
        left.className = "font-bold text-slate-400";
        left.textContent = label;
        const right = document.createElement("span");
        right.textContent = value;
        row.appendChild(left);
        row.appendChild(right);
        return row;
    };
    statsList.appendChild(makeStatRow(S("backup_date"), date));
    statsList.appendChild(makeStatRow(S("history_entries"), String(historyCount)));
    statsList.appendChild(makeStatRow(S("daily_logs"), String(logCount)));
    statsList.appendChild(makeStatRow(S("data_version"), `v${incomingVersion}`, true));
    card.appendChild(statsList);

    const btnRow = document.createElement("div");
    btnRow.className = "flex gap-3";
    const cancelBtn = document.createElement("button");
    cancelBtn.className = "modal-cancel-btn flex-1 py-3 text-xs text-slate-500 font-bold uppercase rounded-full border border-slate-200 dark:border-white/10 hover:bg-slate-50 dark:hover:bg-white/5";
    cancelBtn.textContent = S("btn_cancel");
    btnRow.appendChild(cancelBtn);

    const confirmBtn = document.createElement("button");
    confirmBtn.className = "modal-confirm-btn flex-1 py-3 text-xs text-white bg-rose-500 font-bold uppercase rounded-full shadow-lg shadow-rose-500/30";
    confirmBtn.textContent = S("btn_confirm_restore");
    btnRow.appendChild(confirmBtn);

    card.appendChild(btnRow);
    modal.appendChild(card);
    container.appendChild(modal);
    document.body.appendChild(container);

    // CSP Hardening: Bind events securely
    backdrop.addEventListener('click', cancelRestore);
    cancelBtn.addEventListener('click', cancelRestore);
    confirmBtn.addEventListener('click', confirmRestore);
}

const cancelRestore = () => {
    pendingImportData = null;
    const container = document.getElementById("restorePreviewContainer");
    if (container) container.remove();
};

const confirmRestore = async () => {
    console.log("Confirming restore...");
    if (!pendingImportData) {
        console.error("No pending import data");
        return;
    }

    const d = normalizeBackupData(pendingImportData);
    if (!d) {
        addRestoreAudit("restore_rejected_invalid_payload", {reason: "confirm_normalize_failed"});
        console.error("Invalid data format", d);
        showToast("import_error", "error");
        cancelRestore();
        return;
    }

    try {
        console.log("Writing to IndexedDB...");
        // Persist all restored data directly to IndexedDB first
        // One transaction: the whole backup is applied, or nothing changes. What was
        // stored before is kept as a copy next to the new data (key "before_restore"),
        // so a wrong file can never destroy the only copy of the earlier data.
        const written = await TaharaDB.setMany({
            [STORES.HISTORY]: d.tahara_history,
            [STORES.FASTING]: d.tahara_fasting || {missed: 0, paid: 0},
            [STORES.LOGS]: d.tahara_logs || {},
            [STORES.STATUS]: {status: d.tahara_status, lastChanged: d.tahara_last_changed}
        }, {force: true, keepCopy: true});
        if (!written) throw new Error("The backup could not be written");

        // Extra safety: wait for IndexedDB to breathe
        await new Promise(r => setTimeout(r, APP_TIMINGS.RESTORE_DB_SETTLE_MS));

        cancelRestore();
        
        console.log("Reloading data into App state...");
        // Re-load EVERYTHING into memory from the DB we just wrote to
        await runDataMigrations();
        
        // Explicitly force App status to match the loaded one
        const statusData = await TaharaDB.get(STORES.STATUS);
        if (statusData) {
            App.status = statusData.status;
            App.lastChanged = statusData.lastChanged;
        }

        syncStatusStateUI({includeHistory: true, includeSettings: true});
        addRestoreAudit("restore_applied", {history: d.tahara_history.length, logs: Object.keys(d.tahara_logs || {}).length});
        showToast("import_success", "success");

        console.log("Restore complete. Reloading for clean state...");
        setTimeout(() => location.reload(), APP_TIMINGS.RESTORE_RELOAD_MS);
    } catch (err) {
        addRestoreAudit("restore_failed", {reason: err?.message || "unknown"});
        console.error("Restore failed:", err);
        showToast("restore_failed", "error");
    }
};

export function clearAllData() {
    showConfirmModal(
        "clear_title",
        "clear_confirm",
        "clear_data",
        async () => {
            if (!(await TaharaDB.clearAll())) {
                showToast("toast_save_failed", "error", "Could not save. Please try again.");
                return;
            }
            // The vault stays as it is. With the vault on, new entries are still
            // encrypted, so the switch and the key must survive the reset: without
            // them the next start could not read what is logged from now on.
            const vaultKeys = ["tahara_vault_enabled", VAULT_KEY_ALIAS, WEBAUTHN_ID_KEY]
                .map((key) => [key, localStorage.getItem(key)]);
            localStorage.clear();
            for (const [key, value] of vaultKeys) {
                if (value !== null) localStorage.setItem(key, value);
            }
            App.history = [];
            App.fasting = {missed: 0, paid: 0};
            App.status = "purity";
            App.lastChanged = new Date().toISOString();
            App.dailyLogs = {};

            localStorage.setItem("tahara_schema_version", CURRENT_SCHEMA_VERSION.toString());
            localStorage.setItem("tahara_userLang", App.currentLang);
            localStorage.setItem("tahara_darkMode", App.isDark);

            // Explicitly save the new empty state to storage
            await persist(ALL_STORES);
            updateFastingUI();
            setDataProblemBanner(false);

            // Refresh the UI
            syncStatusStateUI({includeHistory: true, includeSettings: true}); // Ensure warning dots reset
            NotificationManager.scheduleFastingReminder();

            // Show the toast safely
            showToast("toast_data_cleared", "error");
        }
    );
}
