/*
 * Tahara: the app's entry point. esbuild bundles this file and everything it imports into
 * www/script.js (npm run build:js).
 *
 *   lib/   pure code with unit tests: the fiqh engine and rules, storage, encryption, backup
 *   app/   the screens and their actions; app/state.js holds the shared state
 *
 * This file starts the app: it loads the texts and the data, then binds the buttons.
 */
import {APP_TIMINGS, BUILTIN_FALLBACK_STRINGS} from './lib/constants.js';
import {changeMonth, selectDate, toggleLog} from './app/calendar.js';
import {clearAllData, exportData, exportDiagnostics, importData, showRestorePreview, updateImportLimitHint} from './app/data-transfer.js';
import {calculateStats} from './app/facts.js';
import {updateDebt, updatePaid} from './app/fasting.js';
import {deleteSpecificEntry} from './app/history.js';
import {checkInstall, checkVersion, dismissInstall, initServiceWorker} from './app/install.js';
import {NotificationManager} from './app/notifications.js';
import {markOnboardingSchool, nextOnboardingStep, startOnboarding, updateOnboardingUI} from './app/onboarding.js';
import {initNativeFeatures, setMadhhab, switchTab} from './app/settings.js';
import {App, S, el} from './app/state.js';
import {toggleStatus, updateLiveCounter, updateStatusUI} from './app/status.js';
import {markAppInitialized, runDataMigrations} from './app/storage.js';
import {closeTimeSheet, openTimeSheet, saveTimeSheet, timeSheetIndex, updateTimeSheetSummary} from './app/time-sheet.js';
import {showInfoModal, showToast} from './app/ui.js';
import {LifecycleManager, VaultManager} from './app/vault.js';

// Read by the browser tests (tests/tahara.spec.js), and handy in the console when debugging.
window.App = App;
window.calculateStats = calculateStats;
window.showRestorePreview = showRestorePreview;
window.switchTab = switchTab;

// The page title, description and address in the chosen language.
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
    markAppInitialized();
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
        // Both: theme-init.js puts the class on <html> at start, the styles read either.
        document.documentElement.classList.toggle("dark", App.isDark);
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
