// Data safety of the storage layer, on a real (in-memory) IndexedDB.
// Rule: never delete or replace what could not be read; a save is all or nothing.
import {IDBFactory} from 'fake-indexeddb';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {TaharaCrypto} from './src/lib/crypto.js';
import {STORES, TaharaDB} from './src/lib/db.js';

globalThis.window ??= globalThis;

const ENTRY = {status: 'hayd', time: '2026-01-10T08:00:00.000Z'};

// Reads a record straight from IndexedDB, without the app's code.
function rawGet(storeName, key = 'data') {
    return new Promise((resolve, reject) => {
        const open = indexedDB.open('tahara_db');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            const request = db.transaction(storeName, 'readonly').objectStore(storeName).get(key);
            request.onsuccess = () => {
                db.close();
                resolve(request.result);
            };
            request.onerror = () => reject(request.error);
        };
    });
}

beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    TaharaDB.close();
    globalThis.indexedDB = new IDBFactory();
    TaharaDB.vaultKey = null;
    TaharaDB.isSupported = true;
    TaharaDB.unreadable?.clear();
    await TaharaDB.init();
});

describe('saved data that cannot be read is never replaced', () => {
    it('refuses to save over an encrypted record while there is no key', async () => {
        const key = await TaharaCrypto.generateKey();
        TaharaDB.setVaultKey(key);
        expect(await TaharaDB.set(STORES.HISTORY, [ENTRY])).toBe(true);

        // Next start: the vault switch was lost, so the app has no key.
        TaharaDB.setVaultKey(null);
        expect(await TaharaDB.get(STORES.HISTORY)).toBeNull();
        expect(await TaharaDB.set(STORES.HISTORY, [])).toBe(false);

        expect(await rawGet(STORES.HISTORY)).toBeInstanceOf(Uint8Array);
        TaharaDB.setVaultKey(key);
        expect(await TaharaDB.get(STORES.HISTORY)).toEqual([ENTRY]);
    });

    it('refuses even when the record was never read first', async () => {
        const key = await TaharaCrypto.generateKey();
        TaharaDB.setVaultKey(key);
        await TaharaDB.set(STORES.FASTING, {missed: 4, paid: 1});

        TaharaDB.setVaultKey(null);
        TaharaDB.unreadable?.clear();
        expect(await TaharaDB.set(STORES.FASTING, {missed: 0, paid: 0})).toBe(false);

        TaharaDB.setVaultKey(key);
        expect(await TaharaDB.get(STORES.FASTING)).toEqual({missed: 4, paid: 1});
    });

    it('refuses to save over a record the key could not open', async () => {
        const rightKey = await TaharaCrypto.generateKey();
        const wrongKey = await TaharaCrypto.generateKey();
        TaharaDB.setVaultKey(rightKey);
        await TaharaDB.set(STORES.HISTORY, [ENTRY]);

        TaharaDB.setVaultKey(wrongKey);
        expect(await TaharaDB.get(STORES.HISTORY)).toBeNull();
        expect(await TaharaDB.set(STORES.HISTORY, [])).toBe(false);

        TaharaDB.setVaultKey(rightKey);
        expect(await TaharaDB.get(STORES.HISTORY)).toEqual([ENTRY]);
    });

    it('read() tells "nothing stored" apart from "could not read"', async () => {
        expect(await TaharaDB.read(STORES.LOGS)).toEqual({ok: true, value: null});

        const key = await TaharaCrypto.generateKey();
        TaharaDB.setVaultKey(key);
        await TaharaDB.set(STORES.LOGS, {'2026-01-10': ['mood_calm']});
        TaharaDB.setVaultKey(null);
        expect(await TaharaDB.read(STORES.LOGS)).toEqual({ok: false, reason: 'locked'});
        expect(TaharaDB.unreadable.has(STORES.LOGS)).toBe(true);

        TaharaDB.setVaultKey(await TaharaCrypto.generateKey());
        expect(await TaharaDB.read(STORES.LOGS)).toEqual({ok: false, reason: 'decrypt'});

        TaharaDB.setVaultKey(key);
        expect(await TaharaDB.read(STORES.LOGS)).toEqual({ok: true, value: {'2026-01-10': ['mood_calm']}});
        expect(TaharaDB.unreadable.has(STORES.LOGS)).toBe(false);
    });

    it('an explicit decision (force) may replace it', async () => {
        const key = await TaharaCrypto.generateKey();
        TaharaDB.setVaultKey(key);
        await TaharaDB.set(STORES.HISTORY, [ENTRY]);
        TaharaDB.setVaultKey(null);

        expect(await TaharaDB.setMany({[STORES.HISTORY]: []}, {force: true})).toBe(true);
        expect(await TaharaDB.get(STORES.HISTORY)).toEqual([]);
    });
});

describe('saves are reliable', () => {
    it('saves after the connection was closed in the background', async () => {
        TaharaDB.close();
        expect(await TaharaDB.set(STORES.FASTING, {missed: 2, paid: 0})).toBe(true);
        expect(await rawGet(STORES.FASTING)).toEqual({missed: 2, paid: 0});
    });

    it('writes several stores together or not at all', async () => {
        await TaharaDB.set(STORES.HISTORY, [ENTRY]);
        await TaharaDB.set(STORES.STATUS, {status: 'hayd', lastChanged: ENTRY.time});

        // The second value cannot be stored (a function), so the first must not be either.
        const saved = await TaharaDB.setMany({
            [STORES.HISTORY]: [],
            [STORES.STATUS]: {status: 'purity', broken: () => {}}
        });

        expect(saved).toBe(false);
        expect(await rawGet(STORES.HISTORY)).toEqual([ENTRY]);
        expect(await rawGet(STORES.STATUS)).toEqual({status: 'hayd', lastChanged: ENTRY.time});
    });

    it('a restore keeps what was stored before as a copy', async () => {
        await TaharaDB.set(STORES.HISTORY, [ENTRY]);

        const restored = [{status: 'purity', time: '2025-12-01T08:00:00.000Z'}];
        expect(await TaharaDB.setMany({[STORES.HISTORY]: restored}, {force: true, keepCopy: true})).toBe(true);

        expect(await rawGet(STORES.HISTORY)).toEqual(restored);
        expect(await rawGet(STORES.HISTORY, 'before_restore')).toEqual([ENTRY]);
    });

    it('turning the vault on or off drops that copy, and a reset clears it', async () => {
        await TaharaDB.set(STORES.HISTORY, [ENTRY]);
        await TaharaDB.setMany({[STORES.HISTORY]: []}, {force: true, keepCopy: true});
        expect(await rawGet(STORES.HISTORY, 'before_restore')).toEqual([ENTRY]);

        await TaharaDB.setMany({[STORES.HISTORY]: []}, {dropCopy: true});
        expect(await rawGet(STORES.HISTORY, 'before_restore')).toBeUndefined();

        await TaharaDB.setMany({[STORES.HISTORY]: [ENTRY]}, {force: true, keepCopy: true});
        expect(await TaharaDB.clearAll()).toBe(true);
        expect(await rawGet(STORES.HISTORY)).toBeUndefined();
        expect(await rawGet(STORES.HISTORY, 'before_restore')).toBeUndefined();
    });
});
