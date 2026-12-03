/*
 * The fasting tab: days to make up and days made up.
 */
import {STORES} from '../lib/db.js';
import {NotificationManager} from './notifications.js';
import {App, el} from './state.js';
import {commitChange} from './storage.js';

export function updateFastingUI() {
    const remaining = App.fasting.missed - App.fasting.paid;
    if (el("debtDisplay")) el("debtDisplay").innerText = remaining;
    if (el("totalMissed")) el("totalMissed").innerText = App.fasting.missed;
    if (el("totalPaid")) el("totalPaid").innerText = App.fasting.paid;
    const dot = el("debtDot");
    if (dot) (remaining > 0) ? dot.classList.remove("hidden") : dot.classList.add("hidden");
}

export const updateDebt = async (delta) => {
    const newVal = App.fasting.missed + delta;
    if (newVal >= 0) {
        const saved = await commitChange([STORES.FASTING], () => {
            App.fasting.missed = newVal;
        });
        updateFastingUI();
        if (saved) NotificationManager.scheduleFastingReminder();
    }
};
export const updatePaid = async (delta) => {
    const newVal = App.fasting.paid + delta;
    if (newVal >= 0 && newVal <= App.fasting.missed) {
        const saved = await commitChange([STORES.FASTING], () => {
            App.fasting.paid = newVal;
        });
        updateFastingUI();
        if (saved) NotificationManager.scheduleFastingReminder();
    }
};
