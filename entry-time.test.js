import {describe, expect, it} from 'vitest';
import {agoParts, checkEntryTime, dayWord, entryTimeLimits, localDateTime, pickerValues} from './src/lib/entry-time.js';

const now = new Date(2026, 11, 3, 15, 0);
const history = [
    {status: 'hayd', time: new Date(2026, 11, 2, 22, 30).toISOString()},
    {status: 'purity', time: new Date(2026, 10, 21, 8, 15).toISOString()},
    {status: 'hayd', time: new Date(2026, 10, 15, 6, 40).toISOString()},
];

describe('entryTimeLimits', () => {
    it('a new entry goes after the newest one and not after now', () => {
        const l = entryTimeLimits(history, -1, now);
        expect(l.min.getTime()).toBe(new Date(history[0].time).getTime());
        expect(l.max).toBe(now);
        expect(l.maxIsNow).toBe(true);
    });

    it('the first entry ever has no lower limit', () => {
        expect(entryTimeLimits([], -1, now).min).toBeNull();
    });

    it('the newest entry moves between the one before it and now', () => {
        const l = entryTimeLimits(history, 0, now);
        expect(l.min.getTime()).toBe(new Date(history[1].time).getTime());
        expect(l.maxIsNow).toBe(true);
    });

    it('a middle entry stays between its two neighbours', () => {
        const l = entryTimeLimits(history, 1, now);
        expect(l.min.getTime()).toBe(new Date(history[2].time).getTime());
        expect(l.max.getTime()).toBe(new Date(history[0].time).getTime());
        expect(l.maxIsNow).toBe(false);
    });

    it('the oldest entry has no lower limit', () => {
        expect(entryTimeLimits(history, 2, now).min).toBeNull();
    });
});

describe('checkEntryTime', () => {
    const newLimits = entryTimeLimits(history, -1, now);
    const midLimits = entryTimeLimits(history, 1, now);

    it('accepts a time between the limits', () => {
        expect(checkEntryTime(new Date(2026, 11, 3, 9, 0), newLimits)).toBe('ok');
        expect(checkEntryTime(now, newLimits)).toBe('ok');
    });

    it('refuses a time in the future', () => {
        expect(checkEntryTime(new Date(2026, 11, 3, 15, 1), newLimits)).toBe('future');
    });

    it('refuses a time at or before the entry before', () => {
        expect(checkEntryTime(new Date(history[0].time), newLimits)).toBe('too_early');
        expect(checkEntryTime(new Date(2026, 11, 1), newLimits)).toBe('too_early');
    });

    it('refuses a time at or after the entry after', () => {
        expect(checkEntryTime(new Date(history[0].time), midLimits)).toBe('too_late');
        expect(checkEntryTime(new Date(2026, 11, 3, 9, 0), midLimits)).toBe('too_late');
    });

    it('refuses an empty or broken date', () => {
        expect(checkEntryTime(null, newLimits)).toBe('empty');
        expect(checkEntryTime(new Date('nope'), newLimits)).toBe('empty');
    });
});

describe('picker values', () => {
    it('reads the pickers as local time and writes them back the same', () => {
        const d = localDateTime('2026-12-02', '22:30');
        expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 11, 2, 22, 30]);
        expect(pickerValues(d)).toEqual({date: '2026-12-02', time: '22:30'});
    });

    it('returns null when a picker is empty', () => {
        expect(localDateTime('', '22:30')).toBeNull();
        expect(localDateTime('2026-12-02', '')).toBeNull();
    });
});

describe('words for the summary line', () => {
    it('says today, yesterday or other by the calendar day', () => {
        expect(dayWord(new Date(2026, 11, 3, 0, 5), now)).toBe('today');
        expect(dayWord(new Date(2026, 11, 2, 23, 59), now)).toBe('yesterday');
        expect(dayWord(new Date(2026, 10, 30), now)).toBe('other');
    });

    it('gives minutes, then hours, then days', () => {
        expect(agoParts(new Date(2026, 11, 3, 14, 20), now)).toEqual({value: 40, unit: 'minute'});
        expect(agoParts(new Date(2026, 11, 2, 22, 30), now)).toEqual({value: 17, unit: 'hour'});
        expect(agoParts(new Date(2026, 10, 21, 8, 15), now)).toEqual({value: 12, unit: 'day'});
    });
});
