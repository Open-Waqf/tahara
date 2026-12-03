/**
 * Rules for the time of an entry, when it is logged later or changed.
 * Pure functions, so they can be tested without a browser.
 *
 * The history is sorted newest first. Entries always keep their order: a time can only
 * move between its two neighbours, so the counts and averages stay true.
 */

/**
 * The allowed range for an entry's time.
 * @param {Array<{time: string}>} history - newest first
 * @param {number} index - the entry being changed, or -1 for a new entry
 * @param {Date} now
 * @returns {{min: Date|null, max: Date, maxIsNow: boolean}}
 *   min: the time must be after this (the entry before), or null when there is none
 *   max: the time must be before this (the entry after), or not after now
 */
export function entryTimeLimits(history, index, now) {
    const list = Array.isArray(history) ? history : [];
    const older = index === -1 ? list[0] : list[index + 1];
    const newer = index > 0 ? list[index - 1] : null;
    return {
        min: older ? new Date(older.time) : null,
        max: newer ? new Date(newer.time) : now,
        maxIsNow: !newer,
    };
}

/**
 * Checks a time against the limits.
 * @returns {'ok'|'empty'|'too_early'|'too_late'|'future'}
 */
export function checkEntryTime(date, limits) {
    if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return 'empty';
    if (limits.min && date.getTime() <= limits.min.getTime()) return 'too_early';
    if (limits.maxIsNow) {
        if (date.getTime() > limits.max.getTime()) return 'future';
    } else if (date.getTime() >= limits.max.getTime()) {
        return 'too_late';
    }
    return 'ok';
}

/** "2026-12-02" and "22:30" from the phone's pickers, read as local time. */
export function localDateTime(dateStr, timeStr) {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
    const t = /^(\d{2}):(\d{2})/.exec(timeStr || '');
    if (!d || !t) return null;
    const date = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]), 0, 0);
    return Number.isFinite(date.getTime()) ? date : null;
}

/** The values the date and time pickers expect, in local time. */
export function pickerValues(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return {
        date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
        time: `${pad(date.getHours())}:${pad(date.getMinutes())}`,
    };
}

/** How long ago, as a number and a unit for Intl.RelativeTimeFormat. */
export function agoParts(date, now) {
    const minutes = Math.max(0, Math.round((now.getTime() - date.getTime()) / 60000));
    if (minutes < 60) return {value: minutes, unit: 'minute'};
    const hours = Math.round(minutes / 60);
    if (hours < 48) return {value: hours, unit: 'hour'};
    return {value: Math.round(hours / 24), unit: 'day'};
}

/** 'today', 'yesterday' or 'other', by the local calendar day. */
export function dayWord(date, now) {
    const start = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((start(now) - start(date)) / 86400000);
    if (days === 0) return 'today';
    if (days === 1) return 'yesterday';
    return 'other';
}
