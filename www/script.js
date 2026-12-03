import {TaharaEngine} from './engine.js';
import {TaharaDB, STORES, migrateLegacyLocalStorageToIndexedDB} from './db.js';
import {TaharaCrypto} from './crypto.js';
import {FiqhRules} from './rules.js';
import {normalizeBackupData} from './backup.js';
import {APP_LIMITS, APP_RETENTION, APP_TIMINGS, BUILTIN_FALLBACK_STRINGS} from './constants.js';
import {agoParts, checkEntryTime, dayWord, entryTimeLimits, localDateTime, pickerValues} from './entry-time.js';

(() => {
    // ==========================================
    // 1. APP STATE & HELPERS
    // ==========================================
    const App = {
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

    window.App = App;

    // No rules when no school is chosen: the engine then shows no school limit.
    const getRules = () => FiqhRules[App.madhhab]?.rules || null;
    // Read once at start: was the app already set up before this run?
    const startedOnboarded = localStorage.getItem("tahara_onboarded") === "true";
    const isNativePlatform = () => !!(window.Capacitor && window.Capacitor.isNativePlatform());


    // E3: Local Error Logger
    const ErrorLog = {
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

    // ==========================================
    // PRIVACY VAULT LOGIC (VAULT-GCM-NATIVE)
    // ==========================================
    const VAULT_KEY_ALIAS = "tahara_master_key";
    const WEBAUTHN_ID_KEY = "tahara_webauthn_id";

    // Removes the stored vault key. A failure here only leaves an unused key behind.
    async function forgetVaultKey() {
        if (isNativePlatform()) {
            try {
                const { NativeBiometric } = Capacitor.Plugins;
                await NativeBiometric.deleteCredentials({ server: VAULT_KEY_ALIAS });
            } catch (e) {
                console.error("Could not delete the vault key:", e);
            }
        }
        localStorage.removeItem(VAULT_KEY_ALIAS);
        localStorage.removeItem(WEBAUTHN_ID_KEY);
    }

    const VaultManager = {
        async init() {
            if (!App.vaultEnabled) {
                App.vaultLocked = false;
                return;
            }
            this.showLockScreen();
        },

        showLockScreen() {
            App.vaultLocked = true;
            const lockScreen = el("vaultLockScreen");
            if (lockScreen) {
                lockScreen.classList.remove("hidden");
                // Native Vault has no PIN UI
                el("vaultPinContainer")?.classList.add("hidden");
            }
        },

        // Used only by website users who turned the vault on before 3.0: they can still
        // unlock it and turn it off. A new vault can only be made in the Android app,
        // because a website keeps the key next to the data.
        async _webAuthnVerify() {
            const storedIdBase64 = localStorage.getItem(WEBAUTHN_ID_KEY);
            if (!storedIdBase64) return false;
            const storedId = Uint8Array.from(atob(storedIdBase64), c => c.charCodeAt(0));
            const challenge = new Uint8Array(32);
            window.crypto.getRandomValues(challenge);
            const credential = await navigator.credentials.get({
                publicKey: {
                    challenge,
                    allowCredentials: [{
                        id: storedId.buffer,
                        type: "public-key"
                    }],
                    userVerification: "required"
                }
            });
            return !!credential;
        },

        async handleUnlock() {
            try {
                // 1. VERIFY IDENTITY (Triggers OS prompt)
                if (window.Capacitor && window.Capacitor.isNativePlatform()) {
                    const { NativeBiometric } = Capacitor.Plugins;
                    await NativeBiometric.verifyIdentity({
                        reason: S("vault_unlock_btn"),
                        title: S("vault_lock_title")
                    });
                } else if (window.PublicKeyCredential) {
                    const ok = await this._webAuthnVerify();
                    if (!ok) throw new Error("Verification failed");
                }

                // 2. RETRIEVE KEY
                let rawKeyBase64 = null;
                if (window.Capacitor && window.Capacitor.isNativePlatform()) {
                    const { NativeBiometric } = Capacitor.Plugins;
                    const credentials = await NativeBiometric.getCredentials({
                        server: VAULT_KEY_ALIAS
                    });
                    rawKeyBase64 = credentials.password;
                } else {
                    rawKeyBase64 = localStorage.getItem(VAULT_KEY_ALIAS);
                }

                if (!rawKeyBase64) throw new Error("No key found");

                // 3. IMPORT AND ACTIVATE
                const rawKey = Uint8Array.from(atob(rawKeyBase64), c => c.charCodeAt(0));
                const key = await TaharaCrypto.importKey(rawKey);
                
                TaharaDB.setVaultKey(key);
                this.unlockUI();
            } catch (e) {
                console.error("Auth failed:", e);
                if (e.message !== "User canceled" && e.name !== "NotAllowedError") {
                    showToast("vault_auth_failed", "error");
                }
            }
        },

        unlockUI() {
            App.vaultLocked = false;
            App.lastActive = Date.now();
            el("vaultLockScreen").classList.add("hidden");
            
            runDataMigrations().then(() => {
                updateStatusUI();
                renderCalendar();
                NotificationManager.refresh();
                if (el("view-history") && !el("view-history").classList.contains("hidden")) {
                    renderFullInsights();
                }
            });
        },

        async toggleVault(enabled) {
            try {
                // ALWAYS Verify identity before changing vault state
                if (window.Capacitor && window.Capacitor.isNativePlatform()) {
                    const { NativeBiometric } = Capacitor.Plugins;
                    const availability = await NativeBiometric.isAvailable();
                    if (!availability.isAvailable) {
                        showToast("vault_biometrics_unavailable", "error");
                        el("vaultToggle").checked = false;
                        return;
                    }
                    await NativeBiometric.verifyIdentity({
                        reason: S("section_vault"),
                        title: S("vault_toggle")
                    });
                } else if (enabled) {
                    el("vaultToggle").checked = false;
                    updateSettingsUI();
                    return;
                } else if (window.PublicKeyCredential && localStorage.getItem(WEBAUTHN_ID_KEY)) {
                    const success = await this._webAuthnVerify();
                    if (!success) throw new Error("Verification failed");
                }

                if (enabled) {
                    // Never make a new key while saved data cannot be read: the key that is
                    // already stored may still open it, and a new key would replace it.
                    if (TaharaDB.unreadable.size > 0) throw new Error("Saved data is unreadable");

                    const key = await TaharaCrypto.generateKey();
                    const rawKey = await TaharaCrypto.exportKey(key);
                    const rawKeyBase64 = btoa(String.fromCharCode(...rawKey));

                    if (window.Capacitor && window.Capacitor.isNativePlatform()) {
                        const { NativeBiometric } = Capacitor.Plugins;
                        await NativeBiometric.setCredentials({
                            server: VAULT_KEY_ALIAS,
                            username: "tahara_user",
                            password: rawKeyBase64
                        });
                    } else {
                        localStorage.setItem(VAULT_KEY_ALIAS, rawKeyBase64);
                    }

                    // The key is stored before the switch is on, and the switch is on before
                    // anything is encrypted: killed at any point, the next start can read
                    // the data (plain data needs no key, encrypted data finds its key).
                    localStorage.setItem("tahara_vault_enabled", "true");
                    App.vaultEnabled = true;
                    TaharaDB.setVaultKey(key);
                    const saved = await persist(ALL_STORES, {dropCopy: true});
                    if (!saved) {
                        // Nothing was encrypted (one transaction): go back to "vault off".
                        TaharaDB.setVaultKey(null);
                        localStorage.setItem("tahara_vault_enabled", "false");
                        App.vaultEnabled = false;
                        await forgetVaultKey();
                        throw new Error("Could not encrypt the data");
                    }
                    showToast("toast_vault_enabled", "success");
                } else {
                    // 1. Everything must be readable with the current key before it is given up.
                    const loaded = await loadState();
                    if (!loaded) throw new Error("Saved data is unreadable");

                    // 2. Rewrite every store as plain data, all together or not at all.
                    const key = TaharaDB.vaultKey;
                    TaharaDB.setVaultKey(null);
                    const saved = await persist(ALL_STORES, {force: true, dropCopy: true});
                    if (!saved) {
                        TaharaDB.setVaultKey(key);
                        throw new Error("Could not decrypt the data");
                    }

                    // 3. Only now is the key forgotten. Killed before this line, the data is
                    //    plain and the vault still looks on: unlocking works, nothing is lost.
                    localStorage.setItem("tahara_vault_enabled", "false");
                    App.vaultEnabled = false;
                    await forgetVaultKey();
                    showToast("toast_vault_disabled", "neutral");
                    updateSettingsUI();
                }
            } catch (e) {
                console.error("Toggle Vault Error:", e);
                el("vaultToggle").checked = App.vaultEnabled;
                if (e.name !== "NotAllowedError" && e.message !== "User canceled") {
                    showToast("vault_auth_failed", "error");
                }
            }
        },

        async panicWipe() {
            // Two confirmations: this deletes everything and cannot be undone.
            showConfirmModal("vault_panic_btn", "clear_confirm", "clear_data", () => {
                showConfirmModal("wipe_title", "wipe_confirm", "btn_erase", () => this.wipeEverything());
            });
        },

        async wipeEverything() {
            // 1. Destroy IndexedDB
            let dbDeleted = false;
            try {
                dbDeleted = await TaharaDB.deleteDatabase();
            } catch (e) {
                dbDeleted = false;
            }
            if (!dbDeleted) {
                // Fallback path for blocked delete requests (e.g., stale open connection in another context).
                await TaharaDB.init();
                await TaharaDB.clearAll();
            }
            
            // 2. Clear Secure Storage
            if (window.Capacitor && window.Capacitor.isNativePlatform()) {
                const { NativeBiometric } = Capacitor.Plugins;
                try {
                    await NativeBiometric.deleteCredentials({ server: VAULT_KEY_ALIAS });
                } catch(e) {}
            }
            
            // 3. Clear all LocalStorage
            localStorage.clear();
            
            // 4. Force reload to Onboarding
            window.location.href = window.location.pathname;
        }
    };

    const LifecycleManager = {
        init() {
            document.addEventListener("visibilitychange", () => {
                if (document.visibilityState === "visible") {
                    this.handleForeground();
                } else {
                    this.handleBackground();
                }
            });

            // Capacitor App State
            if (window.Capacitor && window.Capacitor.isNativePlatform()) {
                const { App: CapApp } = Capacitor.Plugins;
                CapApp.addListener('appStateChange', ({ isActive }) => {
                    if (isActive) this.handleForeground();
                    else this.handleBackground();
                });
            }
        },

        handleBackground() {
            App.lastActive = Date.now();
            TaharaDB.close(); // Destroy DB connection to free memory on Android Go
        },

        async handleForeground() {
            await TaharaDB.init(); // Re-establish DB connection
            
            if (!App.vaultEnabled || App.vaultLocked) return;
            
            // Grace Period: 60 seconds
            const now = Date.now();
            const elapsed = (now - App.lastActive) / 1000;
            
            if (App.isAwaitingIntent) {
                App.isAwaitingIntent = false; // OS Intent exception
                return;
            }

            if (elapsed > 60) {
                VaultManager.showLockScreen();
            }
        }
    };

    window.safeDownloadJSON = async (dataObj, fileName) => {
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

    window.exportDiagnostics = async () => {
        const diagnosticData = {
            app_version: el("appVersion")?.innerText || S("unknown_value"),
            platform: navigator.userAgent,
            language: App.currentLang,
            error_history: ErrorLog.logs,
            restore_audit: App.restoreAudit
        };
        const fileName = `tahara-diagnostics-${new Date().toISOString().split('T')[0]}.json`;
        const success = await window.safeDownloadJSON(diagnosticData, fileName);
        if (success) showToast("toast_diagnostic_exported", "neutral");
    };

    // ==========================================
    // MICRO-INTERACTIONS & TOASTS (B6)
    // ==========================================
    window.showToast = (messageKey, type = 'success', fallback = "") => {
        const container = el("toast-container");
        if (!container) return;

        const toast = document.createElement("div");
        const bgClass = type === 'success' ? 'bg-emerald-500' : (type === 'error' ? 'bg-rose-500' : 'bg-slate-800 dark:bg-slate-200');
        const textClass = type === 'neutral' ? 'text-white dark:text-slate-900' : 'text-white';

        toast.className = `px-4 py-2 rounded-full shadow-lg text-xs font-bold tracking-wide animate-fade-in ${bgClass} ${textClass}`;
        toast.textContent = S(messageKey, fallback);

        container.appendChild(toast);

        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateY(10px)';
            toast.style.transition = 'all 0.3s ease';
            setTimeout(() => toast.remove(), APP_TIMINGS.TOAST_FADE_MS);
        }, APP_TIMINGS.TOAST_VISIBLE_MS);
    };

    let pendingImportData = null;

    const el = (id) => document.getElementById(id);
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

    // Accessibility: Announce to screen readers
    window.announce = (msg) => {
        const announcerNode = el("sr-announcer");
        if (announcerNode) {
            announcerNode.innerText = ""; // Clear
            setTimeout(() => announcerNode.innerText = msg, APP_TIMINGS.ANNOUNCER_UPDATE_MS); // Force re-read
        }
    };

    // ==========================================
    // DATA SCHEMA & MIGRATIONS (A2)
    // ==========================================
    const CURRENT_SCHEMA_VERSION = 1;

    async function runDataMigrations() {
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

    const ALL_STORES = [STORES.HISTORY, STORES.STATUS, STORES.FASTING, STORES.LOGS];
    let appInitialized = false;

    /**
     * Loads the saved data into App. Resolves true when every store could be read.
     * A store that exists but cannot be read (vault locked, wrong key, damaged record) shows
     * as empty and is listed in TaharaDB.unreadable: saves to it are refused until it can be
     * read again, so the real data is never replaced by this empty state.
     */
    async function loadState() {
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
    function persist(stores, options) {
        const values = {};
        for (const store of stores) values[store] = STORE_VALUES[store]();
        return TaharaDB.setMany(values, options);
    }

    /**
     * Changes the data and saves it. If the save fails, the change is taken back and the
     * user is told, so the screen never shows something that is not stored.
     */
    async function commitChange(stores, change) {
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
    function setDataProblemBanner(show) {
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

    // RUN MIGRATIONS BEFORE ANYTHING ELSE (Moved to init)
    // runDataMigrations();

    function S(key, fallback) {
        if (App.uiStrings[key]) return App.uiStrings[key];
        if (App.defaultStrings[key]) return App.defaultStrings[key];
        if (App.globalStrings && App.globalStrings[key]) return App.globalStrings[key];
        return fallback || "";
    }

    function formatImportLimit(bytes) {
        return `${Math.round(bytes / (1024 * 1024))} MB`;
    }

    function updateImportLimitHint() {
        const hint = el("importLimitHint");
        if (!hint) return;
        const template = S("import_limit_hint");
        hint.innerText = template.replace("%size%", formatImportLimit(APP_LIMITS.MAX_BACKUP_IMPORT_BYTES));
    }

    function formatDateTime(isoString) {
        const d = new Date(isoString);
        return d.toLocaleString(App.currentLang, {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
    }

    function getIsoDate(dateObj) {
        const offset = dateObj.getTimezoneOffset();
        const local = new Date(dateObj.getTime() - (offset * 60 * 1000));
        return local.toISOString().split('T')[0];
    }

    window.switchTab = (tabId) => {
        window.closeConfirmModal();
        window.closeInfoModal();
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

    function updateSettingsUI() {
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
    async function initNativeFeatures() {
        if (typeof Capacitor === 'undefined') return;
        const {App: CapApp} = Capacitor.Plugins;
        const {StatusBar, Style} = Capacitor.Plugins;
        try {
            await StatusBar.setOverlaysWebView({overlay: true});

            if (App.isDark) {
                await StatusBar.setStyle({style: Style.Dark});
            } else {
                await StatusBar.setStyle({style: Style.Light});
            }
        } catch (e) {
            console.log("Status bar config failed", e);
        }
    }

    // ==========================================
    // NOTIFICATION MANAGER
    // ==========================================
    const NotificationManager = {
        async init() {
            App.reminderEnabled = localStorage.getItem("tahara_reminder_enabled") === "true";
            App.reminderTime = localStorage.getItem("tahara_reminder_time") || "20:00";

            // Off for new users. Users from before 3.0 who never touched the switch had it
            // on by default: they keep it on.
            if (localStorage.getItem("tahara_fasting_reminder") === null) {
                localStorage.setItem("tahara_fasting_reminder", startedOnboarded ? "true" : "false");
            }
            App.fastingReminderEnabled = localStorage.getItem("tahara_fasting_reminder") === "true";
        },

        // Whether notifications are allowed, without asking. Only a switch the user turns on
        // asks for permission, never a reminder being set up in the background.
        async hasPermission() {
            if (!isNativePlatform()) return false;
            try {
                const {LocalNotifications} = Capacitor.Plugins;
                const status = await LocalNotifications.checkPermissions();
                return status.display === 'granted';
            } catch (e) {
                return false;
            }
        },

        // Sets up both reminders again, so their text is always the current one.
        async refresh() {
            if (App.reminderEnabled === undefined) return; // init() has not run yet
            if (!isNativePlatform() || !(await this.hasPermission())) return;
            await this.scheduleDaily();
            if (!App.vaultLocked) await this.scheduleFastingReminder();
        },

        async requestPermission() {
            if (typeof Capacitor !== 'undefined' && Capacitor.isNativePlatform()) {
                const {LocalNotifications} = Capacitor.Plugins;
                const permStatus = await LocalNotifications.requestPermissions();
                return permStatus.display === 'granted';
            } else if ("Notification" in window) {
                const permission = await Notification.requestPermission();
                return permission === "granted";
            }
            return false;
        },

        async scheduleDaily() {
            if (!App.reminderEnabled) return this.cancelDaily();
            const [hours, minutes] = App.reminderTime.split(':').map(Number);
            if (typeof Capacitor !== 'undefined' && Capacitor.isNativePlatform()) {
                const {LocalNotifications} = Capacitor.Plugins;
                if (!(await this.hasPermission())) return;
                await LocalNotifications.cancel({notifications: [{id: 1}]});
                await LocalNotifications.schedule({
                    notifications: [{
                        title: S("notif_title"),
                        body: S("notif_body"),
                        id: 1,
                        schedule: {on: {hour: hours, minute: minutes}, repeats: true},
                        sound: null
                    }]
                });
            }
        },

        // --- NEW: FASTING REMINDER LOGIC ---
        async scheduleFastingReminder() {
            const debt = App.fasting.missed - App.fasting.paid;

            // If no debt or user disabled it, destroy the notification
            if (debt <= 0 || !App.fastingReminderEnabled) {
                return this.cancelFastingReminder();
            }

            if (typeof Capacitor !== 'undefined' && Capacitor.isNativePlatform()) {
                const {LocalNotifications} = Capacitor.Plugins;
                if (!(await this.hasPermission())) return;
                await LocalNotifications.cancel({notifications: [{id: 2}]}); // Clear old one

                // Shown on the lock screen: it never says what it is about, nor a number.
                await LocalNotifications.schedule({
                    notifications: [{
                        title: S("notif_fasting_title"),
                        body: S("notif_fasting_body"),
                        id: 2,
                        // Capacitor Weekday: 1 = Sunday, 2 = Monday, 7 = Saturday
                        // Scheduled for Sunday at 6:00 PM (18:00)
                        schedule: {on: {weekday: 1, hour: 18, minute: 0}, repeats: true},
                        sound: null
                    }]
                });
            }
        },

        async cancelFastingReminder() {
            if (typeof Capacitor !== 'undefined' && Capacitor.isNativePlatform()) {
                const {LocalNotifications} = Capacitor.Plugins;
                await LocalNotifications.cancel({notifications: [{id: 2}]});
            }
        },

        // Only the daily one: turning it off must not stop the fasting reminder.
        async cancelDaily() {
            if (typeof Capacitor !== 'undefined' && Capacitor.isNativePlatform()) {
                const {LocalNotifications} = Capacitor.Plugins;
                await LocalNotifications.cancel({notifications: [{id: 1}]});
            }
        },

        checkWebFallback() {
            // ... (keep your existing checkWebFallback logic here exactly as it is) ...
            if (typeof Capacitor !== 'undefined' && Capacitor.isNativePlatform()) return;
            if (!App.reminderEnabled || !("Notification" in window) || Notification.permission !== "granted") return;

            const now = new Date();
            const [hours, minutes] = App.reminderTime.split(':').map(Number);
            const lastFired = localStorage.getItem("tahara_last_notif_date");
            const todayDate = now.toDateString();

            if (now.getHours() === hours && now.getMinutes() >= minutes && lastFired !== todayDate) {
                new Notification(S("notif_title"), {
                    body: S("notif_body"),
                    icon: "./img/favicon-96x96.png"
                });
                localStorage.setItem("tahara_last_notif_date", todayDate);
            }
        }
    };

    // ==========================================
    // 3. CORE LOGIC (Stats & Context)
    // ==========================================
    function calculateStats() {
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
                window.announce(`${S("next_period")}: ${rangeStr}. ${S("prediction_disclaimer")}`);
            } else {
                if (el("nextPeriodText")) el("nextPeriodText").innerText = "--";
            }
        }
    }
    window.calculateStats = calculateStats;

    // "10 days", "1 day", "18 hours", in the app language.
    function formatUnit(value, unit) {
        try {
            return new Intl.NumberFormat(App.currentLang, {style: 'unit', unit, unitDisplay: 'long'}).format(value);
        } catch {
            return `${value} ${unit}`;
        }
    }

    const DAY_MS = 86400000;
    const formatDays = (ms) => formatUnit(Math.round(ms / DAY_MS), 'day');
    // A measured length, never rounded up: 2 days and 20 hours is "2 days".
    const formatLength = (ms) => ms >= DAY_MS
        ? formatUnit(Math.floor(ms / DAY_MS), 'day')
        : formatUnit(Math.floor(ms / 3600000), 'hour');

    const schoolName = () => S(`madhhab_${App.madhhab}`);
    const sourceLine = () => `${S("fiqh_source_label")} ${S(FiqhRules[App.madhhab].sourceKey)}.`;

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
    function updateContextMessage() {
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

    // ==========================================
    // 4. CALENDAR UI & LOGGING
    // ==========================================
    window.changeMonth = (delta) => {
        calDate.setMonth(calDate.getMonth() + delta);
        renderCalendar();
    };

    function getStateForDate(dateObj) {
        const entry = App.history.find(e => new Date(e.time) <= dateObj);
        return entry ? entry.status : 'purity';
    }

    function renderCalendar() {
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

    window.selectDate = (dateStr) => {
        App.selectedDate = new Date(dateStr);
        const offset = App.selectedDate.getTimezoneOffset();
        App.selectedDate = new Date(App.selectedDate.getTime() + (offset * 60 * 1000));
        renderCalendar();
        renderLogUI();
    };

    function renderLogUI() {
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
    window.toggleLog = async (tagKey) => {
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

    function renderFullInsights() {
        const fullList = el("fullHistoryList");
        if (!fullList) return;

        if (App.history.length === 0) {
            fullList.replaceChildren();
            const empty = document.createElement("div");
            empty.className = "text-center text-slate-400 text-sm py-12 italic";
            empty.textContent = S("no_history");
            fullList.appendChild(empty);
            return;
        }

        const fragment = document.createDocumentFragment();
        App.history.forEach((entry, index) => {
            const label = entry.status === 'hayd' ? S("status_hayd") : S("status_purity");
            const color = entry.status === 'hayd' ? 'text-rose-600 dark:text-rose-200' : 'text-amber-700 dark:text-amber-100';
            const bgClass = entry.status === 'hayd' ? 'bg-rose-50 dark:bg-rose-900/10 border-rose-100 dark:border-rose-900/20' : 'bg-amber-50 dark:bg-amber-900/10 border-amber-100 dark:border-amber-900/20';

            const row = document.createElement("div");
            row.className = `p-4 rounded-3xl ${bgClass} border flex justify-between items-center animate-fade-in mb-2 group`;

            const left = document.createElement("div");
            left.className = "flex flex-col";

            const status = document.createElement("span");
            status.className = `text-sm font-bold ${color}`;
            status.textContent = label;
            left.appendChild(status);

            const when = document.createElement("span");
            when.className = "text-xs text-slate-500 dark:text-slate-400 font-medium";
            when.textContent = formatDateTime(entry.time);
            left.appendChild(when);

            // Two labelled buttons, 44 px: change the time, or delete.
            const entryName = `${label}, ${formatDateTime(entry.time)}`;
            const makeButton = (attr, iconText, ariaKey) => {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "w-11 h-11 flex items-center justify-center rounded-full bg-white/70 dark:bg-white/5 border border-slate-200 dark:border-white/10 text-slate-500 dark:text-slate-300 hover:text-rose-500 transition-all";
                btn.setAttribute(attr, String(index));
                btn.setAttribute("aria-label", S(ariaKey).replace("%entry%", entryName));
                const icon = document.createElement("span");
                icon.setAttribute("aria-hidden", "true");
                icon.className = "text-base";
                icon.textContent = iconText;
                btn.appendChild(icon);
                return btn;
            };
            const buttons = document.createElement("div");
            buttons.className = "flex gap-2 shrink-0";
            buttons.appendChild(makeButton("data-edit-index", "✎", "aria_change_time"));
            buttons.appendChild(makeButton("data-delete-index", "🗑️", "aria_delete_entry"));

            row.appendChild(left);
            row.appendChild(buttons);
            fragment.appendChild(row);
        });
        fullList.replaceChildren(fragment);
    }

    async function deleteSpecificEntry(index) {
        showConfirmModal("delete_title", "delete_confirm", "btn_delete", async () => {
            const saved = await commitChange([STORES.HISTORY, STORES.STATUS], () => {
                App.history.splice(index, 1);

                // If we deleted the "active" status (index 0), update current app state
                if (index === 0) {
                    if (App.history.length > 0) {
                        App.status = App.history[0].status;
                        App.lastChanged = App.history[0].time;
                    } else {
                        App.status = "purity";
                        App.lastChanged = new Date().toISOString();
                    }
                }
            });
            syncStatusStateUI({includeHistory: true});
            if (saved) showToast("toast_entry_deleted", "neutral");
        });
    }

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

    function syncStatusStateUI({includeHistory = false, includeSettings = false} = {}) {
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
        window.announce(`${S("announce_status")} ${statusLabel}`);
        showToast("toast_status_saved", "success");
    }

    async function toggleStatus(time) {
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

    function updateStatusUI() {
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

    // ==========================================
    // TIME SHEET: log a change that happened earlier, or change the time of an entry
    // ==========================================
    let timeSheetIndex = null; // -1 = a new entry, otherwise the index in App.history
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
    function updateTimeSheetSummary() {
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

    function openTimeSheet(index) {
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

    function closeTimeSheet() {
        timeSheetIndex = null;
        el("timeSheet")?.classList.add("hidden");
    }

    async function saveTimeSheet() {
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

    function updateFastingUI() {
        const remaining = App.fasting.missed - App.fasting.paid;
        if (el("debtDisplay")) el("debtDisplay").innerText = remaining;
        if (el("totalMissed")) el("totalMissed").innerText = App.fasting.missed;
        if (el("totalPaid")) el("totalPaid").innerText = App.fasting.paid;
        const dot = el("debtDot");
        if (dot) (remaining > 0) ? dot.classList.remove("hidden") : dot.classList.add("hidden");
    }

    window.updateDebt = async (delta) => {
        const newVal = App.fasting.missed + delta;
        if (newVal >= 0) {
            const saved = await commitChange([STORES.FASTING], () => {
                App.fasting.missed = newVal;
            });
            updateFastingUI();
            if (saved) NotificationManager.scheduleFastingReminder();
        }
    };
    window.updatePaid = async (delta) => {
        const newVal = App.fasting.paid + delta;
        if (newVal >= 0 && newVal <= App.fasting.missed) {
            const saved = await commitChange([STORES.FASTING], () => {
                App.fasting.paid = newVal;
            });
            updateFastingUI();
            if (saved) NotificationManager.scheduleFastingReminder();
        }
    };

    async function exportData() {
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
        const success = await window.safeDownloadJSON(data, fileName);

        if (success) {
            localStorage.setItem("tahara_last_backup", new Date().toISOString());
            updateSettingsUI();
            showToast("toast_backup_success", "success");
        }
    }

    function importData() {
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

    window.showInfoModal = (titleKey, messageKey) => {
        const container = document.createElement("div");
        const modal = document.createElement("div");
        modal.id = "customInfoModal";
        modal.className = "fixed inset-0 flex items-center justify-center p-4 animate-fade-in";
        modal.style.zIndex = "99999";

        const backdrop = document.createElement("div");
        backdrop.className = "absolute inset-0 bg-slate-900/60 backdrop-blur-sm modal-backdrop";
        modal.appendChild(backdrop);

        const card = document.createElement("div");
        card.className = "relative w-full max-w-sm bg-white dark:bg-[#1a1617] rounded-3xl p-6 shadow-2xl border border-rose-100 dark:border-rose-900/30 text-center";

        const icon = document.createElement("div");
        icon.className = "w-10 h-10 bg-slate-50 dark:bg-white/5 text-slate-400 rounded-full flex items-center justify-center mx-auto mb-4 text-lg";
        icon.textContent = "ℹ️";
        card.appendChild(icon);

        const title = document.createElement("h3");
        title.className = "text-lg font-bold text-slate-700 dark:text-slate-200 mb-2";
        title.textContent = S(titleKey);
        card.appendChild(title);

        const message = document.createElement("p");
        message.className = "text-xs text-slate-500 dark:text-slate-400 mb-6 leading-relaxed";
        message.textContent = S(messageKey);
        card.appendChild(message);

        const closeBtn = document.createElement("button");
        closeBtn.className = "modal-close-btn w-full py-3 text-xs text-white bg-rose-500 font-bold uppercase rounded-full shadow-lg shadow-rose-500/30 active:scale-95 transition-transform";
        closeBtn.setAttribute("data-i18n-aria", "aria_close");
        closeBtn.textContent = S("btn_close");
        card.appendChild(closeBtn);

        modal.appendChild(card);
        container.appendChild(modal);
        document.body.appendChild(container);

        // Bind events after adding to DOM
        backdrop.addEventListener('click', window.closeInfoModal);
        closeBtn.addEventListener('click', window.closeInfoModal);
    };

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

    window.closeInfoModal = () => {
        const modal = document.getElementById("customInfoModal");
        if (modal) modal.parentElement.remove();
    };

    window.showConfirmModal = (titleKey, messageKey, confirmBtnKey, onConfirmCallback) => {
        if (el("customConfirmModal")) return;

        const container = document.createElement("div");
        const modal = document.createElement("div");
        modal.id = "customConfirmModal";
        modal.className = "fixed inset-0 flex items-center justify-center p-4 animate-fade-in";
        // Above the lock screen (100000): "Emergency Reset" asks from there.
        modal.style.zIndex = "100001";

        const backdrop = document.createElement("div");
        backdrop.className = "absolute inset-0 bg-slate-900/60 backdrop-blur-sm modal-backdrop";
        modal.appendChild(backdrop);

        const card = document.createElement("div");
        card.className = "relative w-full max-w-sm bg-white dark:bg-[#1a1617] rounded-3xl p-6 shadow-2xl border border-rose-100 dark:border-rose-900/30 text-center";

        const icon = document.createElement("div");
        icon.className = "w-12 h-12 bg-rose-50 dark:bg-rose-900/20 text-rose-500 rounded-full flex items-center justify-center mx-auto mb-4 text-xl";
        icon.textContent = "⚠️";
        card.appendChild(icon);

        const title = document.createElement("h3");
        title.className = "text-lg font-bold text-slate-700 dark:text-slate-200 mb-2";
        title.textContent = S(titleKey);
        card.appendChild(title);

        const message = document.createElement("p");
        message.className = "text-xs text-slate-500 dark:text-slate-400 mb-6 leading-relaxed";
        message.textContent = S(messageKey);
        card.appendChild(message);

        const btnRow = document.createElement("div");
        btnRow.className = "flex gap-2";

        const cancelBtn = document.createElement("button");
        cancelBtn.className = "modal-cancel-btn flex-1 py-3 text-xs text-slate-500 font-bold uppercase rounded-full border border-slate-200 dark:border-white/10 hover:bg-slate-50 dark:hover:bg-white/5 transition-colors";
        cancelBtn.setAttribute("data-i18n-aria", "aria_close");
        cancelBtn.textContent = S("btn_cancel");
        btnRow.appendChild(cancelBtn);

        const confirmBtn = document.createElement("button");
        confirmBtn.className = "modal-confirm-btn flex-1 py-3 text-xs text-white bg-rose-500 font-bold uppercase rounded-full shadow-lg shadow-rose-500/30 transition-transform active:scale-95";
        confirmBtn.textContent = S(confirmBtnKey);
        btnRow.appendChild(confirmBtn);

        card.appendChild(btnRow);
        modal.appendChild(card);
        container.appendChild(modal);
        document.body.appendChild(container);

        // Bind events
        backdrop.addEventListener('click', window.closeConfirmModal);
        cancelBtn.addEventListener('click', window.closeConfirmModal);
        confirmBtn.addEventListener('click', () => {
            window.closeConfirmModal();
            onConfirmCallback();
        });
    };

    window.closeConfirmModal = () => {
        const modal = document.getElementById("customConfirmModal");
        if (modal) modal.parentElement.remove();
    };

    window.showRestorePreview = (data) => {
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
        backdrop.addEventListener('click', window.cancelRestore);
        cancelBtn.addEventListener('click', window.cancelRestore);
        confirmBtn.addEventListener('click', window.confirmRestore);
    }

    window.cancelRestore = () => {
        pendingImportData = null;
        const container = document.getElementById("restorePreviewContainer");
        if (container) container.remove();
    };

    window.confirmRestore = async () => {
        console.log("Confirming restore...");
        window.restoreComplete = false; // Reset flag at start
        if (!pendingImportData) {
            console.error("No pending import data");
            return;
        }

        const d = normalizeBackupData(pendingImportData);
        if (!d) {
            addRestoreAudit("restore_rejected_invalid_payload", {reason: "confirm_normalize_failed"});
            console.error("Invalid data format", d);
            showToast("import_error", "error");
            window.cancelRestore();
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

            window.cancelRestore();
            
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
            window.restoreComplete = true; // Still set to prevent timeout
        }
    };

    function clearAllData() {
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

    function updateLiveCounter() {
        const diff = Math.max(0, new Date() - new Date(App.lastChanged));
        const d = Math.floor(diff / 86400000), h = Math.floor((diff % 86400000) / 3600000),
            m = Math.floor((diff % 3600000) / 60000), s = Math.floor((diff % 60000) / 1000);
        const l = App.currentLang === 'ar' ? ['ي', 'س', 'د', 'ث'] : ['d', 'h', 'm', 's'];
        const elTimer = el("time-elapsed");
        if (elTimer) elTimer.innerText = `${d}${l[0]} ${h}${l[1]} ${m}${l[2]} ${s}${l[3]}`;
        updateContextMessage();
    }

    // ==========================================
    // 8. INSTALL & INIT
    // ==========================================
    let deferredPrompt;

    function checkInstall() {
        if (window.Capacitor && window.Capacitor.isNativePlatform()) return;
        if (window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true) return;
        const lastDismiss = localStorage.getItem("tahara_install_dismissed");
        if (lastDismiss && (new Date() - new Date(lastDismiss)) < (7 * 24 * 60 * 60 * 1000)) return;
        const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
        if (isIOS) showInstallBanner("ios");
    }

    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredPrompt = e;
        showInstallBanner("android");
    });

    function showInstallBanner(platform) {
        const banner = el("installBanner");
        const iosText = el("iosInstallText");
        const androidBtn = el("androidInstallBtn");
        if (!banner) return;
        if (platform === "ios") {
            iosText.classList.remove("hidden");
            const rawText = S("install_ios_desc");
            iosText.replaceChildren();
            const parts = rawText.split(/(%share_icon%|%plus_icon%)/g);
            for (const part of parts) {
                if (!part) continue;
                if (part === "%share_icon%") {
                    const shareIcon = document.createElement("span");
                    shareIcon.className = "text-blue-500 text-base";
                    shareIcon.textContent = "⎋";
                    iosText.appendChild(shareIcon);
                    continue;
                }
                if (part === "%plus_icon%") {
                    const plusIcon = document.createElement("span");
                    plusIcon.className = "text-slate-700 dark:text-slate-300 font-bold text-base";
                    plusIcon.textContent = "⊞";
                    iosText.appendChild(plusIcon);
                    continue;
                }
                iosText.appendChild(document.createTextNode(part));
            }
        } else {
            androidBtn.classList.remove("hidden");
            androidBtn.onclick = async () => {
                if (deferredPrompt) {
                    deferredPrompt.prompt();
                    const {outcome} = await deferredPrompt.userChoice;
                    if (outcome === 'accepted') dismissInstall();
                    deferredPrompt = null;
                }
            };
        }
        banner.classList.remove("hidden");
        setTimeout(() => banner.classList.remove("translate-y-20"), APP_TIMINGS.INSTALL_BANNER_ANIMATE_MS);
    }

    window.dismissInstall = () => {
        const banner = el("installBanner");
        banner.classList.add("translate-y-20");
        setTimeout(() => banner.classList.add("hidden"), APP_TIMINGS.INSTALL_BANNER_HIDE_MS);
        localStorage.setItem("tahara_install_dismissed", new Date().toISOString());
    };

    async function checkVersion() {
        try {
            const swRes = await fetch("sw.js");
            const text = await swRes.text();
            const match = text.match(/CACHE_NAME\s*=\s*["']([^"']+)["']/);
            const ver = match ? match[1].replace("tahara-", "") : "Dev";
            const vEl = el("appVersion");
            if (vEl) vEl.innerText = ver;
        } catch (e) {
        }
    }

    // 1. NEW: SEO Updater Function
    function updateSEO() {
        document.title = S("app_title");

        const descMeta = document.querySelector('meta[name="description"]');
        if (descMeta) descMeta.setAttribute("content", S("app_desc"));

        const keysMeta = document.querySelector('meta[name="keywords"]');
        if (keysMeta) keysMeta.setAttribute("content", S("app_keywords"));

        document.documentElement.lang = App.currentLang;
        document.documentElement.dir = App.currentLang === "ar" ? "rtl" : "ltr";

        // Update Canonical URL dynamically
        const canonicalUrl = el("canonicalUrl");
        if (canonicalUrl) {
            const baseUrl = "https://tahara.open-waqf.org/";
            canonicalUrl.href = App.currentLang === "en" ? baseUrl : `${baseUrl}?lang=${App.currentLang}`;
        }

        // NEW: Inject Structured Data securely (Fixes CSP error)
        let ldJson = el("structured-data-script");
        if (!ldJson) {
            ldJson = document.createElement('script');
            ldJson.type = 'application/ld+json';
            ldJson.id = 'structured-data-script';
            document.head.appendChild(ldJson);
        }

        ldJson.textContent = JSON.stringify({
            "@context": "https://schema.org",
            "@type": "SoftwareApplication",
            "name": S("app_title"),
            "applicationCategory": "HealthApplication",
            "operatingSystem": "Android, iOS, Web",
            "offers": {
                "@type": "Offer",
                "price": "0",
                "priceCurrency": "USD"
            },
            "description": S("app_desc"),
            "author": {
                "@type": "Organization",
                "name": "Open Waqf"
            }
        });
    }

    // ==========================================
    // ONBOARDING LOGIC (B2)
    // ==========================================
    let currentOnbStep = 1;

    // The school is chosen by the user, never set silently.
    function setMadhhab(value) {
        if (value !== "none" && !FiqhRules[value]) return;
        App.madhhab = value;
        localStorage.setItem("tahara_madhhab", value);
        updateSettingsUI();
        updateStatusUI();
        calculateStats();
        renderCalendar();
    }

    // A school counts as chosen only once the user picked it (or picked it before).
    const schoolChosen = () => localStorage.getItem("tahara_madhhab") !== null;

    function markOnboardingSchool() {
        document.querySelectorAll("#onbSchools [data-madhhab]").forEach((option) => {
            const checked = schoolChosen() && option.getAttribute("data-madhhab") === App.madhhab;
            option.setAttribute("aria-checked", String(checked));
        });
    }

    window.startOnboarding = () => {
        currentOnbStep = 1;
        markOnboardingSchool();
        updateOnboardingUI();
        const modal = el("onboardingModal");
        if (modal) {
            modal.classList.remove("hidden");
            // Tiny delay to allow display block to apply before animating opacity
            setTimeout(() => modal.classList.remove("opacity-0"), APP_TIMINGS.ONBOARDING_FADE_IN_DELAY_MS);
        }
    };

    window.nextOnboardingStep = () => {
        if (currentOnbStep === 2 && !schoolChosen()) return;
        if (currentOnbStep < 3) {
            currentOnbStep++;
            updateOnboardingUI();
            const title = document.querySelector(`#onb-step-${currentOnbStep} h2`);
            if (title) {
                title.setAttribute("tabindex", "-1");
                title.focus();
            }
        } else {
            finishOnboarding();
        }
    };

    function finishOnboarding() {
        localStorage.setItem("tahara_onboarded", "true");
        const modal = el("onboardingModal");
        if (modal) {
            modal.classList.add("opacity-0");
            setTimeout(() => modal.classList.add("hidden"), APP_TIMINGS.ONBOARDING_HIDE_MS);
        }
    }

    function updateOnboardingUI() {
        // Hide all steps
        document.querySelectorAll(".onb-step").forEach(s => s.classList.add("hidden"));
        // Show current step
        const step = el(`onb-step-${currentOnbStep}`);
        if (step) step.classList.remove("hidden");

        // Update indicator dots
        const dots = document.querySelectorAll(".onb-dot");
        dots.forEach((d, i) => {
            if (i === currentOnbStep - 1) {
                d.classList.remove("bg-slate-200", "dark:bg-white/10");
                d.classList.add("bg-rose-500");
            } else {
                d.classList.add("bg-slate-200", "dark:bg-white/10");
                d.classList.remove("bg-rose-500");
            }
        });

        // On the school step, "Next" waits for a choice.
        const waiting = currentOnbStep === 2 && !schoolChosen();
        el("onbChooseHint")?.classList.toggle("hidden", !waiting);
        const btn = el("onbNextBtn");
        if (btn) {
            btn.disabled = waiting;
            btn.innerText = currentOnbStep === 3 ? S("onb_start") : S("onb_next");
        }
    }

    async function init() {
        // --- 1. CRITICAL PATH (Blocks UI until done) ---
        try {
            const res = await fetch("strings.json");
            const raw = await res.json();
            if (!raw || typeof raw !== "object" || !raw.en || typeof raw.en !== "object") {
                throw new Error("Invalid strings.json payload");
            }
            App.globalStrings = raw['default'] || {};

            // Check URL for language param first
            const urlParams = new URLSearchParams(window.location.search);
            const urlLang = urlParams.get('lang');
            if (urlLang && ['en', 'ar', 'fr', 'es', 'it'].includes(urlLang)) {
                App.currentLang = urlLang;
                localStorage.setItem("tahara_userLang", urlLang);
            }

            App.uiStrings = (raw[App.currentLang] && typeof raw[App.currentLang] === "object")
                ? raw[App.currentLang]
                : raw['en'];
            App.defaultStrings = raw['en'];
        } catch (e) {
            console.error("Failed to load strings", e);
            App.globalStrings = {};
            App.uiStrings = BUILTIN_FALLBACK_STRINGS;
            App.defaultStrings = BUILTIN_FALLBACK_STRINGS;
        } finally {
            requestAnimationFrame(() => {
                document.documentElement.style.opacity = '1';
            });
        }

        // --- 2. DATA INITIALIZATION ---
        await runDataMigrations();
        await VaultManager.init();
        appInitialized = true;
        LifecycleManager.init();

        // Apply Direction & Theme immediately
        document.documentElement.dir = App.currentLang === "ar" ? "rtl" : "ltr";
        document.documentElement.lang = App.currentLang;
        document.body.classList.toggle("dark", App.isDark);
        document.querySelector('meta[name="theme-color"]').setAttribute('content', App.isDark ? '#1a1617' : '#fff1f2');

        const langSel = el("langSelect");
        if (langSel) langSel.value = App.currentLang;

        // Translate UI
        const translateUI = () => {
            document.querySelectorAll("[data-i18n]").forEach(node => {
                const key = node.getAttribute("data-i18n");
                const translation = S(key);
                if (translation && node.innerText !== translation) {
                    node.innerText = translation;
                }
            });
            document.querySelectorAll("[data-i18n-aria]").forEach(node => {
                const key = node.getAttribute("data-i18n-aria");
                const translation = S(key);
                if (translation) node.setAttribute("aria-label", translation);
            });
            updateImportLimitHint();
        };
        translateUI();

        initServiceWorker();

        // Render just the Home Tab
        switchTab('home');
        updateStatusUI();
        updateLiveCounter();

        // --- EVENT LISTENERS ---
        // Core Actions
        const bindClick = (id, fn) => {
            const e = el(id);
            if (e) e.addEventListener('click', fn);
        };

        // The lock screen is the first thing a vault user sees: its buttons work at once.
        bindClick("vaultUnlockBtn", () => VaultManager.handleUnlock());
        bindClick("vaultPanicBtn", () => VaultManager.panicWipe());
        bindClick("mainActionBtn", () => toggleStatus());
        bindClick("earlierBtn", () => openTimeSheet(-1));
        bindClick("changeLastBtn", () => openTimeSheet(0));
        bindClick("timeSheetSave", saveTimeSheet);
        bindClick("timeSheetCancel", closeTimeSheet);
        bindClick("timeSheetBackdrop", closeTimeSheet);
        el("timeSheetDate")?.addEventListener("input", updateTimeSheetSummary);
        el("timeSheetTime")?.addEventListener("input", updateTimeSheetSummary);
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && timeSheetIndex !== null) closeTimeSheet();
        });
        bindClick("themeToggle", () => {
            App.isDark = !App.isDark;
            localStorage.setItem("tahara_darkMode", App.isDark);
            document.body.classList.toggle("dark", App.isDark);
            document.querySelector('meta[name="theme-color"]').setAttribute('content', App.isDark ? '#1a1617' : '#fff1f2');
            initNativeFeatures();
        });

        // Bottom Navigation
        document.querySelectorAll('.nav-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const target = e.currentTarget.getAttribute('data-target');
                if (target) switchTab(target);
            });
        });

        // Fasting Buttons
        bindClick("btnMissedAdd", () => updateDebt(1));
        bindClick("btnMissedSub", () => updateDebt(-1));
        bindClick("btnPaidAdd", () => updatePaid(1));
        bindClick("btnPaidSub", () => updatePaid(-1));

        // Calendar Controls
        bindClick("btnPrevMonth", () => changeMonth(-1));
        bindClick("btnNextMonth", () => changeMonth(1));
        bindClick("btnInfoCycle", () => showInfoModal('avg_cycle', 'explainer_cycle'));
        bindClick("btnInfoPurity", () => showInfoModal('avg_purity', 'explainer_purity'));

        // Overlays & Settings
        bindClick("btnDismissInstall", dismissInstall);
        el("onbSchools")?.addEventListener('click', (e) => {
            const option = e.target.closest('[data-madhhab]');
            if (!option) return;
            setMadhhab(option.getAttribute('data-madhhab'));
            markOnboardingSchool();
            updateOnboardingUI();
        });
        bindClick("onbNextBtn", nextOnboardingStep);
        bindClick("btnReplayOnboarding", startOnboarding);

        // --- Dynamic Event Delegation (Calendar & Logs) ---
        if (el("calendarDays")) {
            el("calendarDays").addEventListener('click', (e) => {
                const dayEl = e.target.closest('[data-date]');
                if (dayEl) selectDate(dayEl.getAttribute('data-date'));
            });
        }

        // Bind the delete buttons (Event Delegation)
        if (el("fullHistoryList")) {
            el("fullHistoryList").addEventListener('click', (e) => {
                const editBtn = e.target.closest('[data-edit-index]');
                if (editBtn) {
                    openTimeSheet(parseInt(editBtn.getAttribute('data-edit-index')));
                    return;
                }
                const btn = e.target.closest('[data-delete-index]');
                if (btn) {
                    const index = parseInt(btn.getAttribute('data-delete-index'));
                    deleteSpecificEntry(index);
                }
            });
        }

        const handleLogClick = (e) => {
            const btn = e.target.closest('[data-log]');
            if (btn) toggleLog(btn.getAttribute('data-log'));
        };
        if (el("moodOptions")) el("moodOptions").addEventListener('click', handleLogClick);
        if (el("fiqhOptions")) el("fiqhOptions").addEventListener('click', handleLogClick);
        if (el("wellbeingOptions")) el("wellbeingOptions").addEventListener('click', handleLogClick);

        if (langSel) langSel.onchange = (e) => {
            const newLang = e.target.value;
            localStorage.setItem("tahara_userLang", newLang);
            const newUrl = new URL(window.location);
            newUrl.searchParams.set('lang', newLang);
            window.history.pushState({}, '', newUrl);
            location.reload();
        };

        // --- 2. DEFERRED PATH (Run in background to free up main thread) ---
        setTimeout(async () => {
            // Check onboarding
            if (localStorage.getItem("tahara_onboarded") !== "true") {
                startOnboarding();
            }
            // Bind Settings buttons
            if (el("settingsBackupBtn")) el("settingsBackupBtn").onclick = exportData;
            if (el("settingsRestoreBtn")) el("settingsRestoreBtn").onclick = importData;
            if (el("settingsResetBtn")) el("settingsResetBtn").onclick = clearAllData;
            if (el("settingsDiagnosticBtn")) el("settingsDiagnosticBtn").onclick = exportDiagnostics;

            // Vault Bindings
            const vaultToggle = el("vaultToggle");
            if (vaultToggle) vaultToggle.onchange = (e) => VaultManager.toggleVault(e.target.checked);
            

            // Madhhab Binding
            const madhhabSelect = el("madhhabSelect");
            if (madhhabSelect) {
                madhhabSelect.value = App.madhhab;
                madhhabSelect.onchange = (e) => {
                    setMadhhab(e.target.value);
                    showToast("toast_rules_updated", "success");
                };
            }

            // Maliki Habit Binding
            const habitInput = el("habitInput");
            if (habitInput) {
                habitInput.onchange = (e) => {
                    App.habitDays = parseInt(e.target.value) || 6;
                    localStorage.setItem("tahara_habitDays", App.habitDays);
                    calculateStats();
                    updateStatusUI();
                    showToast("toast_habit_updated", "success");
                };
            }

            // Bind Contact button
            const contactBtn = el("contactBtn");
            if (contactBtn) {
                const mailtoUrl = `mailto:${S("contact_email")}`;
                contactBtn.href = mailtoUrl;
                contactBtn.onclick = (e) => {
                    if (typeof Capacitor !== 'undefined') {
                        e.preventDefault();
                        window.open(mailtoUrl, '_system');
                    }
                };
            }

            // Set up Play Store link
            const playBtn = el("playStoreBtn");
            if (playBtn) {
                const platform = (typeof Capacitor !== 'undefined') ? Capacitor.getPlatform() : 'web';
                if (platform !== 'ios') {
                    playBtn.classList.remove("hidden");
                    playBtn.href = S("play_store_url");
                    playBtn.innerText = ((typeof Capacitor !== 'undefined') && Capacitor.isNativePlatform())
                        ? S("play_store_rate_label") : S("play_store_get_label");
                }
            }

            // Start background intervals and init APIs
            setInterval(() => {
                updateLiveCounter();
                NotificationManager.checkWebFallback();
            }, APP_TIMINGS.LIVE_COUNTER_INTERVAL_MS);

            await NotificationManager.init();
            NotificationManager.refresh();
            initNativeFeatures();
            updateSEO();
            checkVersion();

            // Wait a few seconds before prompting for install
            setTimeout(checkInstall, APP_TIMINGS.INSTALL_PROMPT_DELAY_MS);

        }, APP_TIMINGS.INIT_DEFERRED_MS); // Small delay lets the browser paint the UI first.
    }

    window.addEventListener('load', init);
    /* =========================================
   SERVICE WORKER SETUP (Updates & Offline)
   ========================================= */

    // 1. Define the function
    let userApprovedRefresh = false;

    function initServiceWorker() {
        if (!("serviceWorker" in navigator)) return;
        // Don't run SW on native Capacitor (it handles its own caching)
        if (window.Capacitor && window.Capacitor.isNativePlatform()) return;

        navigator.serviceWorker.register("sw.js").then((reg) => {
            console.log("✅ SW Registered");

            // 1. If a worker is already waiting (user refreshed but didn't click update before)
            if (reg.waiting) {
                showUpdateToast(reg);
            }

            // 2. If a new worker is discovered
            reg.addEventListener("updatefound", () => {
                const newWorker = reg.installing;
                newWorker.addEventListener("statechange", () => {
                    if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
                        showUpdateToast(reg);
                    }
                });
            });
        });

        // 3. The actual reload trigger
        navigator.serviceWorker.addEventListener("controllerchange", () => {
            if (userApprovedRefresh) {
                window.location.reload();
            }
        });
    }

    function showUpdateToast(reg) {
        const container = el("toast-container");
        if (!container || el("update-toast")) return;

        const toast = document.createElement("div");
        toast.id = "update-toast";

        toast.className = "w-full max-w-sm p-4 rounded-2xl shadow-2xl flex justify-between items-center pointer-events-auto bg-white dark:bg-[#2d2426] text-slate-700 dark:text-rose-100 border border-slate-200 dark:border-white/10 animate-fade-in";
        const content = document.createElement("div");
        content.className = "flex flex-col";
        const appName = document.createElement("span");
        appName.className = "text-xs uppercase tracking-widest opacity-70";
        appName.textContent = S("app_title");
        const updateLabel = document.createElement("span");
        updateLabel.className = "text-xs font-bold";
        updateLabel.textContent = S("update_available");
        content.appendChild(appName);
        content.appendChild(updateLabel);
        toast.appendChild(content);

        const refreshBtn = document.createElement("button");
        refreshBtn.id = "execRefresh";
        refreshBtn.className = "bg-rose-500 hover:bg-rose-600 text-white px-6 py-2 rounded-full text-xs font-black shadow-lg active:scale-95 transition-all";
        refreshBtn.textContent = S("btn_refresh");
        toast.appendChild(refreshBtn);
        container.appendChild(toast);

        const btn = el("execRefresh");
        btn.onclick = (e) => {
            e.stopPropagation(); // Prevent the click from bubbling up
            userApprovedRefresh = true;

            const worker = reg.waiting || reg.installing || reg.active;
            if (worker) {
                worker.postMessage({type: 'SKIP_WAITING'});
                // Force reload if SW is stubborn
                setTimeout(() => window.location.reload(), APP_TIMINGS.SW_RELOAD_FALLBACK_MS);
            } else {
                window.location.reload();
            }
        };
    }
})();
