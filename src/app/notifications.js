/*
 * Reminders: the daily log reminder and the weekly fasting reminder (Android only).
 */
import {App, S, isNativePlatform, startedOnboarded} from './state.js';

// ==========================================
// NOTIFICATION MANAGER
// ==========================================
export const NotificationManager = {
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
