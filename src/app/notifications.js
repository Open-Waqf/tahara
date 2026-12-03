/*
 * Reminders: the daily log reminder and the weekly fasting reminder (Android app only).
 *
 * - The text on the lock screen never says what the reminder is about.
 * - Alarms are not "exact": an exact alarm makes Android open its "Alarms & reminders"
 *   settings screen when the phone does not allow them. A reminder may come a few minutes
 *   late instead, and the app needs one permission less.
 * - Permission is asked only when the user turns a switch on, never in the background.
 * - A switch never shows "on" while Android blocks the notifications.
 */
import {updateSettingsUI} from './settings.js';
import {App, S, isNativePlatform, startedOnboarded} from './state.js';
import {showConfirmModal, showToast} from './ui.js';

const DAILY_ID = 1;
const FASTING_ID = 2;
const plugin = () => Capacitor.Plugins.LocalNotifications;

function saveSwitch(kind, on) {
    if (kind === "daily") {
        App.reminderEnabled = on;
        localStorage.setItem("tahara_reminder_enabled", on);
    } else {
        App.fastingReminderEnabled = on;
        localStorage.setItem("tahara_fasting_reminder", on);
    }
}

export const NotificationManager = {
    // The switch the user tried to turn on before going to Android's settings.
    enableOnReturn: null,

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

    // 'granted', 'blocked', or 'unknown' when the phone could not tell. Never asks.
    async permissionState() {
        if (!isNativePlatform()) return 'blocked';
        try {
            return (await plugin().checkPermissions()).display === 'granted' ? 'granted' : 'blocked';
        } catch (e) {
            return 'unknown';
        }
    },

    async hasPermission() {
        return (await this.permissionState()) === 'granted';
    },

    // Asks the phone, once the user turned a switch on.
    async requestPermission() {
        if (!isNativePlatform()) return false;
        try {
            if (await this.hasPermission()) return true;
            return (await plugin().requestPermissions()).display === 'granted';
        } catch (e) {
            return false;
        }
    },

    /**
     * A reminder switch was moved. Resolves to the state the switch must show.
     * @param {'daily'|'fasting'} kind
     */
    async setEnabled(kind, on) {
        if (on && !(await this.requestPermission())) {
            this.explainBlocked(kind);
            return false;
        }
        saveSwitch(kind, on);
        await (kind === "daily" ? this.scheduleDaily() : this.scheduleFastingReminder());
        return on;
    },

    // Notifications refused. After two refusals Android stops asking, so say where to
    // turn them on, with a button to the app's notification settings.
    explainBlocked(kind) {
        const settings = Capacitor.Plugins.AppSettings;
        if (typeof settings?.openNotificationSettings !== "function") {
            showToast("notif_denied", "error");
            return;
        }
        showConfirmModal("notif_blocked_title", "notif_blocked_desc", "btn_open_settings", () => {
            this.enableOnReturn = kind; // see onResume
            settings.openNotificationSettings().catch((e) => {
                this.enableOnReturn = null;
                console.warn("Could not open the settings", e);
            });
        });
    },

    // Back from the background. If the user went to Android's settings from our button
    // and allowed notifications there, turn on the reminder she wanted.
    async onResume() {
        const kind = this.enableOnReturn;
        this.enableOnReturn = null;
        if (kind && (await this.hasPermission())) {
            saveSwitch(kind, true);
            updateSettingsUI();
            showToast("toast_reminder_on", "success", "Reminder turned on.");
        }
        await this.refresh();
    },

    // Sets up both reminders again, so their text is always the current one. If Android
    // blocks notifications (blocked in its settings, or a phone restored from a backup),
    // nothing could fire: the switches go off instead of promising a reminder that never
    // comes. Turning one on again asks for the permission.
    async refresh() {
        if (App.reminderEnabled === undefined) return; // init() has not run yet
        if (!isNativePlatform()) return;
        const state = await this.permissionState();
        if (state === 'unknown') return; // cannot tell: keep the user's choice
        if (state === 'blocked') {
            if (App.reminderEnabled || App.fastingReminderEnabled) {
                saveSwitch("daily", false);
                saveSwitch("fasting", false);
                updateSettingsUI();
                await this.cancel(DAILY_ID);
                await this.cancel(FASTING_ID);
            }
            return;
        }
        await this.scheduleDaily();
        if (!App.vaultLocked) await this.scheduleFastingReminder();
    },

    async book(id, on) {
        await plugin().cancel({notifications: [{id}]});
        await plugin().schedule({
            notifications: [{
                id,
                // Shown on the lock screen: never what it is about, nor a number.
                title: S(id === DAILY_ID ? "notif_title" : "notif_fasting_title"),
                body: S(id === DAILY_ID ? "notif_body" : "notif_fasting_body"),
                schedule: {on, repeats: true},
                isExactNotification: false,
                sound: null
            }]
        });
    },

    async scheduleDaily() {
        if (!isNativePlatform()) return;
        if (!App.reminderEnabled) return this.cancel(DAILY_ID);
        if (!(await this.hasPermission())) return;
        const [hour, minute] = App.reminderTime.split(':').map(Number);
        await this.book(DAILY_ID, {hour, minute});
    },

    async scheduleFastingReminder() {
        if (!isNativePlatform()) return;
        const debt = App.fasting.missed - App.fasting.paid;
        // Nothing to make up, or turned off: no reminder.
        if (debt <= 0 || !App.fastingReminderEnabled) return this.cancel(FASTING_ID);
        if (!(await this.hasPermission())) return;
        // Sunday (weekday 1) at 18:00.
        await this.book(FASTING_ID, {weekday: 1, hour: 18, minute: 0});
    },

    // One reminder only: turning one off must not stop the other.
    async cancel(id) {
        if (!isNativePlatform()) return;
        await plugin().cancel({notifications: [{id}]});
    }
};
