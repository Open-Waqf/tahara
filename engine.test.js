// engine.test.js
import {describe, expect, it} from 'vitest';
import {TaharaEngine} from './src/lib/engine.js';
import {FiqhRules} from './src/lib/rules.js';
import vectors from './tests/fiqh-vectors.json';

describe('TaharaEngine.calculateAverages', () => {
    it('returns 0 for empty or insufficient history', () => {
        const result1 = TaharaEngine.calculateAverages([]);
        const result2 = TaharaEngine.calculateAverages([{status: 'hayd', time: new Date().toISOString()}]);

        expect(result1.avgCycleLengthMs).toBe(0);
        expect(result2.avgCycleLengthMs).toBe(0);
    });

    it('calculates averages correctly for two full cycles', () => {
        const DAY_MS = 86400000;
        const now = new Date().getTime();

        // Mocking 2 cycles:
        // Cycle 1: 5 days Hayd, 20 days Purity (25 days total)
        // Cycle 2: 7 days Hayd, 21 days Purity (28 days total)
        const history = [
            {status: 'hayd', time: new Date(now).toISOString()}, // Current cycle start
            {status: 'purity', time: new Date(now - (21 * DAY_MS)).toISOString()},
            {status: 'hayd', time: new Date(now - (28 * DAY_MS)).toISOString()}, // Cycle 2 start
            {status: 'purity', time: new Date(now - (48 * DAY_MS)).toISOString()},
            {status: 'hayd', time: new Date(now - (53 * DAY_MS)).toISOString()}, // Cycle 1 start
        ];

        const result = TaharaEngine.calculateAverages(history);

        // Average Cycle = (28 + 25) / 2 = 26.5 days
        expect(result.avgCycleLengthMs).toBe(26.5 * DAY_MS);

        // Average Hayd = (7 + 5) / 2 = 6 days
        expect(result.avgHaydLengthMs).toBe(6 * DAY_MS);
    });

    it('ignores duplicate consecutive statuses when computing averages', () => {
        const DAY_MS = 86400000;
        const history = [
            {status: 'purity', time: new Date('2024-03-10T10:00:00Z').toISOString()},
            {status: 'hayd', time: new Date('2024-03-05T10:00:00Z').toISOString()},
            {status: 'hayd', time: new Date('2024-03-04T10:00:00Z').toISOString()},
            {status: 'purity', time: new Date('2024-02-28T10:00:00Z').toISOString()},
            {status: 'hayd', time: new Date('2024-02-20T10:00:00Z').toISOString()},
        ];

        const result = TaharaEngine.calculateAverages(history);
        expect(result.avgCycleLengthMs).toBe(14 * DAY_MS);
        expect(result.avgHaydLengthMs).toBe(6.5 * DAY_MS);
    });

    it('ignores cycle intervals shorter than minTuhr (overlap/irregular fragment)', () => {
        const DAY_MS = 86400000;
        const history = [
            {status: 'purity', time: '2026-04-03T00:00:00.000Z'},
            {status: 'hayd', time: '2026-03-30T00:00:00.000Z'},
            {status: 'purity', time: '2026-03-25T00:00:00.000Z'},
            {status: 'hayd', time: '2026-03-20T00:00:00.000Z'},
            {status: 'purity', time: '2026-03-01T00:00:00.000Z'},
            {status: 'hayd', time: '2026-02-20T00:00:00.000Z'}
        ];

        const result = TaharaEngine.calculateAverages(history, FiqhRules.shafi.rules);
        // Hayd starts: Mar30, Mar20, Feb20 => intervals 10d (invalid), 28d (valid)
        expect(result.avgCycleLengthMs).toBe(28 * DAY_MS);
    });
});

describe('TaharaEngine.predictNextCycle', () => {
    it('handles insufficient data safely (Test Case 1)', () => {
        const history = [{status: 'hayd', time: new Date().toISOString()}];
        const result = TaharaEngine.predictNextCycle(history, 0, 0);
        expect(result).toEqual({predStart: null, predEnd: null});
    });

    it('accurately projects future dates (Test Case 2)', () => {
        const DAY_MS = 86400000;
        const lastHaydTime = Date.now() - (20 * DAY_MS);
        const history = [{status: 'hayd', time: new Date(lastHaydTime).toISOString()}];
        
        const avgCycle = 28 * DAY_MS;
        const avgHayd = 6 * DAY_MS;
        
        const result = TaharaEngine.predictNextCycle(history, avgCycle, avgHayd);
        
        expect(result.predStart.getTime()).toBe(lastHaydTime + avgCycle);
        expect(result.predEnd.getTime()).toBe(lastHaydTime + avgCycle + avgHayd);
    });
});

describe('TaharaEngine.predictNextCycle with an unsorted history', () => {
    it('predicts from the newest hayd start, whatever the order of the list', () => {
        const day = 86400000;
        const history = [
            {status: 'hayd', time: '2026-01-01T08:00:00.000Z'},
            {status: 'purity', time: '2026-03-06T08:00:00.000Z'},
            {status: 'hayd', time: '2026-03-01T08:00:00.000Z'},
            {status: 'purity', time: '2026-01-06T08:00:00.000Z'}
        ];
        const {predStart} = TaharaEngine.predictNextCycle(history, 28 * day, 5 * day);
        expect(predStart.toISOString()).toBe('2026-03-29T08:00:00.000Z');
    });
});

describe('Fiqh Vector Corpus Tests', () => {
    vectors.forEach((vector) => {
        it(`${vector.id}: ${vector.description}`, () => {
            const now = new Date(vector.now || Date.now());
            const history = vector.history;

            if (vector.expected) {
                Object.keys(vector.expected).forEach(madhhab => {
                    const rules = FiqhRules[madhhab].rules;
                    const habitDays = vector.habitDays || 6;
                    const facts = TaharaEngine.getFacts(history, now, rules, habitDays);
                    const want = vector.expected[madhhab];

                    expect(facts.pastMax, `${madhhab}: pastMax`).toBe(want.pastMax);
                    expect(facts.shortPurityMs !== null, `${madhhab}: shortPurity`).toBe(want.shortPurity);
                    expect(facts.shortHaydMs !== null, `${madhhab}: shortHayd`).toBe(want.shortHayd);
                    expect(facts.longHaydMs !== null, `${madhhab}: longHayd`).toBe(want.longHayd);
                    if (want.dayNumber !== undefined) {
                        expect(facts.dayNumber, `${madhhab}: dayNumber`).toBe(want.dayNumber);
                    }
                });
            }

            if (vector.expected_averages) {
                Object.keys(vector.expected_averages).forEach(madhhab => {
                    const rules = FiqhRules[madhhab].rules;
                    const habitDays = vector.habitDays || 6;
                    const avg = TaharaEngine.calculateAverages(history, rules, habitDays);
                    expect(avg.avgHaydLengthMs, `Madhhab: ${madhhab}`).toBe(vector.expected_averages[madhhab].avgHaydLengthMs);
                });
            }
        });
    });
});

describe('TaharaEngine.getFacts', () => {
    const DAY = 86400000;
    const now = new Date('2026-03-12T19:00:00.000Z');

    it('does not depend on the time of day: only on how long the state has lasted', () => {
        // The old code named prayers from the clock at reading time. No such output exists now.
        const history = [{status: 'purity', time: '2026-03-12T06:30:00.000Z'}];
        const morning = TaharaEngine.getFacts(history, new Date('2026-03-12T07:00:00.000Z'), FiqhRules.hanafi.rules);
        const evening = TaharaEngine.getFacts(history, now, FiqhRules.hanafi.rules);
        expect(Object.keys(morning).sort()).toEqual(Object.keys(evening).sort());
        expect({...morning, elapsedMs: 0}).toEqual({...evening, elapsedMs: 0});
        expect(JSON.stringify(morning)).not.toMatch(/pray|fajr|zuhr|asr|maghrib|isha|msg_/i);
    });

    it('gives the same kind of answer for every school: facts, never an instruction', () => {
        const history = [{status: 'hayd', time: new Date(now.getTime() - 20 * DAY).toISOString()}];
        for (const madhhab of Object.keys(FiqhRules)) {
            const facts = TaharaEngine.getFacts(history, now, FiqhRules[madhhab].rules, 6);
            expect(facts.pastMax, madhhab).toBe(true);
            expect(facts.dayNumber, madhhab).toBe(21);
        }
    });

    it('with no school chosen it only counts the days', () => {
        const history = [{status: 'hayd', time: new Date(now.getTime() - 20 * DAY).toISOString()}];
        const facts = TaharaEngine.getFacts(history, now, null);
        expect(facts).toMatchObject({
            status: 'hayd', dayNumber: 21, pastMax: false,
            maxHaydMs: null, minHaydMs: null, minTuhrMs: null,
            shortPurityMs: null, shortHaydMs: null, longHaydMs: null
        });
    });

    it('with no entry yet there is no status', () => {
        expect(TaharaEngine.getFacts([], now, FiqhRules.hanafi.rules).status).toBeNull();
    });

    it('reads the newest entry by time, whatever the order of the list', () => {
        const history = [
            {status: 'hayd', time: '2026-03-01T10:00:00.000Z'},
            {status: 'purity', time: '2026-03-06T10:00:00.000Z'}
        ];
        expect(TaharaEngine.getFacts(history, now, FiqhRules.hanafi.rules).status).toBe('purity');
    });

    it('never goes negative when the phone clock is behind the last entry', () => {
        const history = [{status: 'purity', time: '2026-03-15T10:00:00.000Z'}];
        const facts = TaharaEngine.getFacts(history, now, FiqhRules.hanafi.rules);
        expect(facts.elapsedMs).toBe(0);
        expect(facts.dayNumber).toBe(1);
    });

    it('survives an entry with an unreadable time', () => {
        const facts = TaharaEngine.getFacts([{status: 'hayd', time: 'not-a-date'}], now, FiqhRules.hanafi.rules);
        expect(facts).toMatchObject({status: 'hayd', dayNumber: 1, pastMax: false});
    });
});
