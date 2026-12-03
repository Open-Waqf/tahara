/**
 * Tahara IndexedDB Manager
 * A lightweight wrapper for IndexedDB to handle sensitive health data.
 * Adheres to <500KB bundle size mandate.
 */

import { TaharaCrypto } from './crypto.js';

const DB_NAME = 'tahara_db';
const DB_VERSION = 1;
const LEGACY_SCHEMA_VERSION_KEY = 'tahara_schema_version';
const MIGRATION_VERIFIED_KEY = 'tahara_migration_verified';
const MIGRATION_STATE_KEY = 'tahara_migration_state';
const STORES = {
    HISTORY: 'history',
    LOGS: 'logs',
    FASTING: 'fasting',
    STATUS: 'status'
};

const LEGACY_KEYS = {
    HISTORY: 'tahara_history',
    LOGS: 'tahara_logs',
    FASTING: 'tahara_fasting',
    STATUS: 'tahara_status',
    LAST_CHANGED: 'tahara_last_changed'
};

function parseJSONOr(raw, fallback) {
    if (raw === null || raw === undefined) return fallback;
    try {
        const parsed = JSON.parse(raw);
        return parsed === null ? fallback : parsed;
    } catch {
        return fallback;
    }
}

function tryParseJSON(raw, fallback) {
    if (raw === null || raw === undefined) return {ok: true, value: fallback};
    try {
        const parsed = JSON.parse(raw);
        return {ok: true, value: parsed === null ? fallback : parsed};
    } catch {
        return {ok: false, value: fallback};
    }
}

function normalizeHistory(raw) {
    return Array.isArray(raw) ? raw : [];
}

function normalizeFasting(raw) {
    if (!raw || typeof raw !== 'object') return {missed: 0, paid: 0};
    return {
        missed: Number.isFinite(Number(raw.missed)) ? Number(raw.missed) : 0,
        paid: Number.isFinite(Number(raw.paid)) ? Number(raw.paid) : 0
    };
}

function normalizeLogs(raw) {
    return raw && typeof raw === 'object' ? raw : {};
}

function normalizeStatus(status, lastChanged, nowProvider) {
    const safeStatus = status === 'hayd' ? 'hayd' : 'purity';
    const safeLastChanged = typeof lastChanged === 'string' && !Number.isNaN(Date.parse(lastChanged))
        ? lastChanged
        : nowProvider();
    return {status: safeStatus, lastChanged: safeLastChanged};
}

function hasAnyLegacyData(storage) {
    return [
        LEGACY_KEYS.HISTORY,
        LEGACY_KEYS.LOGS,
        LEGACY_KEYS.FASTING,
        LEGACY_KEYS.STATUS,
        LEGACY_KEYS.LAST_CHANGED
    ].some((key) => storage.getItem(key) !== null);
}

function readMigrationState(storage) {
    return parseJSONOr(storage.getItem(MIGRATION_STATE_KEY), null);
}

function markMigrationState(storage, phase) {
    storage.setItem(MIGRATION_STATE_KEY, JSON.stringify({
        phase,
        at: new Date().toISOString()
    }));
}

function clearLegacyData(storage) {
    storage.removeItem(LEGACY_KEYS.HISTORY);
    storage.removeItem(LEGACY_KEYS.LOGS);
    storage.removeItem(LEGACY_KEYS.FASTING);
    storage.removeItem(LEGACY_KEYS.STATUS);
    storage.removeItem(LEGACY_KEYS.LAST_CHANGED);
}

function isValidStatusData(data) {
    return !!data
        && typeof data === 'object'
        && (data.status === 'purity' || data.status === 'hayd')
        && typeof data.lastChanged === 'string';
}

/**
 * Migrates legacy localStorage data into IndexedDB in a resume-safe manner.
 * - Never deletes legacy data unless IndexedDB verification succeeds.
 * - Supports interrupted runs by using a migration-state marker.
 * - Avoids overwriting valid IndexedDB stores with default values when legacy keys are already removed.
 */
export async function migrateLegacyLocalStorageToIndexedDB({
    dbManager,
    storage,
    currentSchemaVersion,
    logger = console,
    nowProvider = () => new Date().toISOString()
}) {
    if (!dbManager || !storage) return {migrated: false, verified: false};

    const migrationState = readMigrationState(storage);
    const shouldAttemptMigration = hasAnyLegacyData(storage) || !!migrationState;

    if (shouldAttemptMigration) {
        markMigrationState(storage, 'started');

        try {
            const hasLegacyHistory = storage.getItem(LEGACY_KEYS.HISTORY) !== null;
            const hasLegacyFasting = storage.getItem(LEGACY_KEYS.FASTING) !== null;
            const hasLegacyLogs = storage.getItem(LEGACY_KEYS.LOGS) !== null;
            const hasLegacyStatus = storage.getItem(LEGACY_KEYS.STATUS) !== null || storage.getItem(LEGACY_KEYS.LAST_CHANGED) !== null;
            let parseFailed = false;

            if (hasLegacyHistory) {
                const parsedHistory = tryParseJSON(storage.getItem(LEGACY_KEYS.HISTORY), []);
                parseFailed = parseFailed || !parsedHistory.ok;
                const history = normalizeHistory(parsedHistory.value);
                await dbManager.set(STORES.HISTORY, history);
            }
            if (hasLegacyFasting) {
                const parsedFasting = tryParseJSON(storage.getItem(LEGACY_KEYS.FASTING), {missed: 0, paid: 0});
                parseFailed = parseFailed || !parsedFasting.ok;
                const fasting = normalizeFasting(parsedFasting.value);
                await dbManager.set(STORES.FASTING, fasting);
            }
            if (hasLegacyLogs) {
                const parsedLogs = tryParseJSON(storage.getItem(LEGACY_KEYS.LOGS), {});
                parseFailed = parseFailed || !parsedLogs.ok;
                const logs = normalizeLogs(parsedLogs.value);
                await dbManager.set(STORES.LOGS, logs);
            }
            if (hasLegacyStatus) {
                const statusData = normalizeStatus(
                    storage.getItem(LEGACY_KEYS.STATUS),
                    storage.getItem(LEGACY_KEYS.LAST_CHANGED),
                    nowProvider
                );
                await dbManager.set(STORES.STATUS, statusData);
            }

            markMigrationState(storage, 'written');

            const [migratedHistory, migratedFasting, migratedLogs, migratedStatus] = await Promise.all([
                dbManager.get(STORES.HISTORY),
                dbManager.get(STORES.FASTING),
                dbManager.get(STORES.LOGS),
                dbManager.get(STORES.STATUS)
            ]);

            const historyVerified = hasLegacyHistory ? Array.isArray(migratedHistory) : true;
            const fastingVerified = hasLegacyFasting ? (!!migratedFasting && typeof migratedFasting === 'object') : true;
            const logsVerified = hasLegacyLogs ? (!!migratedLogs && typeof migratedLogs === 'object') : true;
            const statusVerified = hasLegacyStatus ? isValidStatusData(migratedStatus) : true;
            const verified = !parseFailed && historyVerified && fastingVerified && logsVerified && statusVerified;

            if (verified) {
                clearLegacyData(storage);
                storage.setItem(MIGRATION_VERIFIED_KEY, 'true');
                storage.removeItem(MIGRATION_STATE_KEY);
                if (logger && typeof logger.log === 'function') {
                    logger.log('Legacy migration to IndexedDB verified.');
                }
            } else {
                storage.setItem(MIGRATION_VERIFIED_KEY, 'failed');
                markMigrationState(storage, 'verification_failed');
                if (logger && typeof logger.error === 'function') {
                    logger.error('Migration verification failed. Legacy localStorage was preserved.');
                }
            }
        } catch (err) {
            storage.setItem(MIGRATION_VERIFIED_KEY, 'failed');
            markMigrationState(storage, 'error');
            if (logger && typeof logger.error === 'function') {
                logger.error('Migration execution failed. Legacy localStorage was preserved.', err);
            }
        }
    }

    storage.setItem(LEGACY_SCHEMA_VERSION_KEY, String(currentSchemaVersion));
    return {
        migrated: shouldAttemptMigration,
        verified: storage.getItem(MIGRATION_VERIFIED_KEY) === 'true'
    };
}

// A copy of what was stored before a restore replaced it (see setMany, keepCopy).
const COPY_KEY = 'before_restore';

export const TaharaDB = {
    db: null,
    isSupported: true,
    vaultKey: null, // The CryptoKey used for encryption

    /**
     * Stores whose saved record exists but could not be read: the vault is locked, the key is
     * wrong, the record is damaged, or the database failed. A normal save to such a store is
     * refused, so defaults can never be written over data the app failed to read.
     */
    unreadable: new Set(),

    /**
     * Sets the vault key for encryption/decryption.
     * @param {CryptoKey} key 
     */
    setVaultKey(key) {
        this.vaultKey = key;
    },

    /**
     * Initializes the IndexedDB database.
     * Maps schema versions to IndexedDB versions.
     */
    init() {
        return new Promise((resolve) => {
            if (this.db) return resolve(this.db);
            
            // Check if IndexedDB is available (e.g., restricted in some Private modes)
            if (typeof indexedDB === 'undefined' || !indexedDB) {
                console.warn("IndexedDB not supported/available");
                this.isSupported = false;
                return resolve(null);
            }

            try {
                const request = indexedDB.open(DB_NAME, DB_VERSION);

                request.onupgradeneeded = (event) => {
                    const db = event.target.result;
                    const oldVersion = event.oldVersion;

                    // Version 1 initialization
                    if (oldVersion < 1) {
                        if (!db.objectStoreNames.contains(STORES.HISTORY)) {
                            db.createObjectStore(STORES.HISTORY);
                        }
                        if (!db.objectStoreNames.contains(STORES.LOGS)) {
                            db.createObjectStore(STORES.LOGS);
                        }
                        if (!db.objectStoreNames.contains(STORES.FASTING)) {
                            db.createObjectStore(STORES.FASTING);
                        }
                        if (!db.objectStoreNames.contains(STORES.STATUS)) {
                            db.createObjectStore(STORES.STATUS);
                        }
                    }
                };

                request.onsuccess = (event) => {
                    this.db = event.target.result;
                    resolve(this.db);
                };

                request.onerror = (event) => {
                    console.error("IndexedDB open error:", event.target.error);
                    // Handle private mode restrictions where open might fail
                    this.isSupported = false;
                    resolve(null);
                };
            } catch (e) {
                console.error("IndexedDB init exception:", e);
                this.isSupported = false;
                resolve(null);
            }
        });
    },

    /**
     * Reads one record and says whether the read worked.
     * Resolves {ok: true, value} (value is null when nothing is stored), or
     * {ok: false, reason}:
     *   'locked'       the record is encrypted and there is no key yet
     *   'decrypt'      the record is encrypted and the key could not open it
     *   'unavailable'  the database could not be opened or read
     * "Nothing stored" and "could not read" must never be mixed up: the first may be replaced
     * by defaults, the second must be left alone (see `unreadable`).
     */
    read(storeName, key = 'data') {
        return new Promise((resolve) => {
            const done = (result) => {
                if (key === 'data') {
                    if (result.ok) this.unreadable.delete(storeName);
                    else this.unreadable.add(storeName);
                }
                resolve(result);
            };
            (async () => {
                // The connection is closed while the app is in the background: reopen it.
                if (!this.db) await this.init();
                if (!this.db) return done({ok: false, reason: 'unavailable'});
                try {
                    const transaction = this.db.transaction(storeName, 'readonly');
                    const store = transaction.objectStore(storeName);
                    const request = store.get(key);

                    request.onsuccess = async () => {
                        const raw = request.result;
                        if (!(raw instanceof Uint8Array)) {
                            return done({ok: true, value: raw === undefined ? null : raw});
                        }
                        if (!this.vaultKey) {
                            // Vault is enabled but still locked; avoid leaking encrypted blobs into app state.
                            return done({ok: false, reason: 'locked'});
                        }
                        try {
                            done({ok: true, value: await TaharaCrypto.decrypt(raw, this.vaultKey)});
                        } catch (e) {
                            console.error("Decryption failed:", e);
                            done({ok: false, reason: 'decrypt'});
                        }
                    };
                    request.onerror = () => {
                        console.error("Get error:", request.error);
                        done({ok: false, reason: 'unavailable'});
                    };
                } catch (e) {
                    console.error("Get transaction error:", e);
                    done({ok: false, reason: 'unavailable'});
                }
            })();
        });
    },

    /**
     * Generic get method: the value, or null when nothing is stored or it could not be read.
     * Use read() when the difference matters.
     */
    async get(storeName, key = 'data') {
        const result = await this.read(storeName, key);
        return result.ok ? result.value : null;
    },

    /**
     * Saves several stores together: all of them are written, or none (one transaction).
     * Resolves true only when the data is safely stored.
     *
     * Refused (false, nothing written) when a store holds a record that could not be read,
     * or an encrypted record while there is no key. Options:
     *   force     write anyway. Only for an explicit user decision (restore, turning the
     *             vault off after everything was decrypted).
     *   keepCopy  keep what was stored before as a copy next to the new data (restore).
     *   dropCopy  delete that copy (when the vault is turned on or off: the copy would
     *             otherwise stay in the old form).
     * @param {Object} values - {storeName: value}
     */
    async setMany(values, {force = false, keepCopy = false, dropCopy = false} = {}) {
        const names = Object.keys(values);
        if (names.length === 0) return true;
        if (!force) {
            const blocked = names.filter((name) => this.unreadable.has(name));
            if (blocked.length > 0) {
                console.error("Save refused: saved data could not be read earlier:", blocked.join(", "));
                return false;
            }
        }
        // The connection is closed while the app is in the background: reopen it.
        if (!this.db) await this.init();
        if (!this.db) return false;

        try {
            // Encrypt first: a transaction cannot wait for anything but its own requests.
            const finalValues = {};
            for (const name of names) {
                finalValues[name] = this.vaultKey
                    ? await TaharaCrypto.encrypt(values[name], this.vaultKey)
                    : values[name];
            }
            const hasKey = !!this.vaultKey;

            const saved = await new Promise((resolve) => {
                const transaction = this.db.transaction(names, 'readwrite');
                transaction.oncomplete = () => resolve(true);
                transaction.onabort = () => resolve(false);
                transaction.onerror = (event) => {
                    console.error("Set error:", event.target?.error);
                };
                for (const name of names) {
                    const store = transaction.objectStore(name);
                    const previous = store.get('data');
                    previous.onsuccess = () => {
                        try {
                            const raw = previous.result;
                            if (!force && !hasKey && raw instanceof Uint8Array) {
                                console.error("Save refused: encrypted data and no key:", name);
                                transaction.abort();
                                return;
                            }
                            if (keepCopy && raw !== undefined) store.put(raw, COPY_KEY);
                            if (dropCopy) store.delete(COPY_KEY);
                            store.put(finalValues[name], 'data');
                        } catch (e) {
                            console.error("Set transaction error:", e);
                            try {
                                transaction.abort();
                            } catch {
                                // Already ended.
                            }
                        }
                    };
                }
            });
            if (saved) for (const name of names) this.unreadable.delete(name);
            return saved;
        } catch (e) {
            console.error("Set transaction error:", e);
            return false;
        }
    },

    /**
     * Generic set method (one store). See setMany.
     */
    set(storeName, value, options) {
        return this.setMany({[storeName]: value}, options);
    },

    /**
     * Clears all sensitive data from IndexedDB, in one transaction: everything or nothing.
     * Resolves true when everything was cleared.
     */
    async clearAll() {
        if (!this.db) await this.init();
        if (!this.db) return false;

        const cleared = await new Promise((resolve) => {
            try {
                const names = Object.values(STORES);
                const transaction = this.db.transaction(names, 'readwrite');
                transaction.oncomplete = () => resolve(true);
                transaction.onabort = () => resolve(false);
                for (const name of names) transaction.objectStore(name).clear();
            } catch (e) {
                console.error("Clear error:", e);
                resolve(false);
            }
        });
        if (cleared) this.unreadable.clear();
        return cleared;
    },

    /**
     * Completely destroys the IndexedDB database.
     */
    async deleteDatabase() {
        if (this.db) {
            this.db.close();
            this.db = null;
        }
        return new Promise((resolve) => {
            const request = indexedDB.deleteDatabase(DB_NAME);
            request.onsuccess = () => {
                this.unreadable.clear();
                resolve(true);
            };
            request.onerror = () => resolve(false);
            request.onblocked = () => resolve(false);
        });
    },

    /**
     * Closes the database connection to free up memory.
     */
    close() {
        if (this.db) {
            this.db.close();
            this.db = null;
        }
    }
};

export { STORES, COPY_KEY };
