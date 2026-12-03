/*
 * The vault: the data encrypted with a key kept in the phone's key store (Android only),
 * the lock screen, and locking again after the app was in the background.
 */
import {TaharaCrypto} from '../lib/crypto.js';
import {TaharaDB} from '../lib/db.js';
import {renderCalendar} from './calendar.js';
import {renderFullInsights} from './history.js';
import {NotificationManager} from './notifications.js';
import {updateSettingsUI} from './settings.js';
import {App, S, el, isNativePlatform} from './state.js';
import {updateStatusUI} from './status.js';
import {ALL_STORES, loadState, persist, runDataMigrations} from './storage.js';
import {showConfirmModal, showToast} from './ui.js';

// ==========================================
// PRIVACY VAULT LOGIC (VAULT-GCM-NATIVE)
// ==========================================
export const VAULT_KEY_ALIAS = "tahara_master_key";
export const WEBAUTHN_ID_KEY = "tahara_webauthn_id";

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

export const VaultManager = {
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

export const LifecycleManager = {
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
        // The user may have allowed or blocked notifications in Android's settings meanwhile.
        NotificationManager.onResume().catch((e) => console.warn("Reminder refresh failed", e));
        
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
