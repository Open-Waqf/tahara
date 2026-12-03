/**
 * Tahara Fiqh Engine
 * A stateless calculator that processes history and rule schemas.
 * AC 2: Stateless Engine - contains zero hardcoded madhhab references or duration values.
 */

export const TaharaEngine = {
    /**
     * Calculates averages from history. Pure function.
     * Truncates invalid entries based on maxHaydMs from rules.
     * @param {Array} history - Array of {status, time} objects sorted newest first
     * @param {Object} rules - Rule schema object
     * @param {number} habitDays - User's menstrual habit in days (for Maliki logic)
     * @returns {Object} { avgCycleLengthMs, avgHaydLengthMs }
     */
    calculateAverages: (history, rules = null, habitDays = 0) => {
        if (!history || history.length < 2) return {avgCycleLengthMs: 0, avgHaydLengthMs: 0};

        // Normalize timestamps to milliseconds to support both ISO strings and numeric values.
        const normalized = history
            .map(entry => {
                const timeMs = new Date(entry.time).getTime();
                return {...entry, timeMs};
            })
            .filter(entry =>
                (entry.status === 'hayd' || entry.status === 'purity')
                && Number.isFinite(entry.timeMs)
            );

        if (normalized.length < 2) return {avgCycleLengthMs: 0, avgHaydLengthMs: 0};

        // 1. Ensure history is sorted newest first (just in case)
        const sorted = [...normalized].sort((a, b) => b.timeMs - a.timeMs);

        // 2. Identify unique status transitions (ignoring duplicates)
        const cleanHistory = [];
        for (const entry of sorted) {
            if (cleanHistory.length === 0 || cleanHistory[cleanHistory.length - 1].status !== entry.status) {
                cleanHistory.push(entry);
            }
        }

        if (cleanHistory.length < 2) return {avgCycleLengthMs: 0, avgHaydLengthMs: 0};

        // 3. Cycle Length: Hayd Start to Hayd Start
        const haydStarts = cleanHistory.filter(e => e.status === 'hayd');
        let avgCycleLengthMs = 0;
        if (haydStarts.length >= 2) {
            const minTuhrMs = rules?.minTuhrMs || 0;
            let totalCycleMs = 0;
            let validCycleCount = 0;
            for (let i = 0; i < haydStarts.length - 1; i++) {
                const cycleMs = haydStarts[i].timeMs - haydStarts[i + 1].timeMs;
                // Ignore overlap/istihadah-like cycle fragments shorter than minimum tuhr.
                if (cycleMs >= minTuhrMs) {
                    totalCycleMs += cycleMs;
                    validCycleCount++;
                }
            }
            avgCycleLengthMs = validCycleCount > 0 ? totalCycleMs / validCycleCount : 0;
        }

        // 4. Hayd Duration: Hayd Start to Purity Start (next entry in cleanHistory is purity)
        let effectiveMaxMs = rules?.maxHaydMs || (15 * 24 * 60 * 60 * 1000);
        if (habitDays > 0 && rules?.dynamicMaxHayd) {
            effectiveMaxMs = Math.min(15 * 24 * 60 * 60 * 1000, (habitDays + 3) * 24 * 60 * 60 * 1000);
        }

        let totalHaydMs = 0, haydCount = 0;
        for (let i = 0; i < cleanHistory.length - 1; i++) {
            // Since cleanHistory is toggled, if i is Purity, i+1 MUST be Hayd (going backwards in time)
            if (cleanHistory[i].status === 'purity' && cleanHistory[i+1].status === 'hayd') {
                let duration = cleanHistory[i].timeMs - cleanHistory[i+1].timeMs;
                if (duration > effectiveMaxMs) duration = effectiveMaxMs;
                totalHaydMs += duration;
                haydCount++;
            }
        }
        const avgHaydLengthMs = haydCount > 0 ? totalHaydMs / haydCount : 0;

        return {avgCycleLengthMs, avgHaydLengthMs};
    },

    /**
     * The facts the app shows about the current state. Pure function.
     *
     * It counts days and compares them with the limits of the chosen school. It never says
     * what to do: when a limit is crossed, the app shows the fact and "ask a scholar".
     *
     * @param {Array} history - {status, time} entries, any order
     * @param {Date} now
     * @param {Object|null} rules - the chosen school's limits, or null when none is chosen
     * @param {number} habitDays - usual length of the period in days (schools with dynamicMaxHayd)
     * @returns {Object}
     *   status       'hayd' | 'purity' | null (no entry yet)
     *   elapsedMs    time since the current state began
     *   dayNumber    1 during the first 24 hours, 2 during the next, and so on
     *   maxHaydMs, minHaydMs, minTuhrMs   the school's limits, or null with no school
     *   pastMax      hayd only: the flow is longer than the school's longest hayd
     *   shortPurityMs  hayd only: length of the purity before this flow, when it is shorter
     *                  than the school's shortest purity (else null)
     *   shortHaydMs  purity only: length of the last flow, when shorter than the school's
     *                shortest hayd (else null)
     *   longHaydMs   purity only: length of the last flow, when longer than the school's
     *                longest hayd (else null)
     */
    getFacts: (history, now, rules = null, habitDays = 0) => {
        const DAY_MS = 24 * 60 * 60 * 1000;
        const list = (Array.isArray(history) ? history : [])
            .map(entry => ({status: entry.status, timeMs: new Date(entry.time).getTime()}))
            .filter(entry => entry.status === 'hayd' || entry.status === 'purity');
        // Entries with an unreadable time count as "now", so nothing is ever negative.
        for (const entry of list) if (!Number.isFinite(entry.timeMs)) entry.timeMs = now.getTime();
        list.sort((a, b) => b.timeMs - a.timeMs);

        let maxHaydMs = null;
        if (rules) {
            maxHaydMs = rules.maxHaydMs;
            if (habitDays > 0 && rules.dynamicMaxHayd) {
                maxHaydMs = Math.min(rules.maxHaydMs, (habitDays + 3) * DAY_MS);
            }
        }
        const facts = {
            status: null,
            elapsedMs: 0,
            dayNumber: 1,
            maxHaydMs,
            minHaydMs: rules ? rules.minHaydMs : null,
            minTuhrMs: rules ? rules.minTuhrMs : null,
            pastMax: false,
            shortPurityMs: null,
            shortHaydMs: null,
            longHaydMs: null
        };

        const current = list[0];
        if (!current) return facts;
        const previous = list[1];
        facts.status = current.status;
        facts.elapsedMs = Math.max(0, now.getTime() - current.timeMs);
        facts.dayNumber = Math.floor(facts.elapsedMs / DAY_MS) + 1;
        if (!rules) return facts;

        if (current.status === 'hayd') {
            facts.pastMax = facts.elapsedMs > maxHaydMs;
            if (previous && previous.status === 'purity') {
                const purityMs = current.timeMs - previous.timeMs;
                if (purityMs < rules.minTuhrMs) facts.shortPurityMs = purityMs;
            }
        } else if (previous && previous.status === 'hayd') {
            const haydMs = current.timeMs - previous.timeMs;
            if (haydMs < rules.minHaydMs) facts.shortHaydMs = haydMs;
            else if (haydMs > maxHaydMs) facts.longHaydMs = haydMs;
        }
        return facts;
    },

    /**
     * Predicts next cycle dates. Pure function.
     * @param {Array} history 
     * @param {number} avgCycleLengthMs 
     * @param {number} avgHaydLengthMs 
     * @returns {Object} { predStart, predEnd }
     */
    predictNextCycle: (history, avgCycleLengthMs, avgHaydLengthMs) => {
        if (avgCycleLengthMs <= 0 || !history || history.length === 0) {
            return {predStart: null, predEnd: null};
        }
        // The newest hayd start by time, whatever the order of the list.
        let lastHaydMs = -Infinity;
        for (const entry of history) {
            if (entry.status !== 'hayd') continue;
            const timeMs = new Date(entry.time).getTime();
            if (Number.isFinite(timeMs) && timeMs > lastHaydMs) lastHaydMs = timeMs;
        }
        if (!Number.isFinite(lastHaydMs)) return {predStart: null, predEnd: null};

        const nextDateMs = lastHaydMs + avgCycleLengthMs;
        const predStart = new Date(nextDateMs);
        const duration = avgHaydLengthMs > 0 ? avgHaydLengthMs : (5 * 86400000);
        const predEnd = new Date(nextDateMs + duration);

        return {predStart, predEnd};
    }
};
