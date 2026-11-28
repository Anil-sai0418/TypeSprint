/**
 * Frontend utility functions for contribution graph
 * Adapts backend API responses for react-activity-grid and computes summary stats.
 */

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Adapt backend activityMap ({ 'YYYY-MM-DD': count }) into react-activity-grid records.
 * @param {Record<string, number>|null|undefined} activityMap
 * @returns {Array<{ date: string, count: number }>}
 */
export function adaptActivityMapToGridData(activityMap) {
  if (!activityMap || typeof activityMap !== 'object' || Array.isArray(activityMap)) {
    return [];
  }

  return Object.entries(activityMap)
    .filter(([date]) => ISO_DATE_REGEX.test(date))
    .map(([date, count]) => ({
      date,
      count: typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
    }));
}

/**
 * Calculate contribution statistics
 * @param {Record<string, number>} activityMap - Activity data
 * @returns {{ total: number, activeDays: number, maxDay: number, avgPerDay: number }|null}
 */
export function calculateStats(activityMap) {
  if (!activityMap || typeof activityMap !== 'object') return null;

  const entries = Object.entries(activityMap);
  if (entries.length === 0) return null;

  const counts = entries.map(([, count]) => count || 0);
  const total = counts.reduce((a, b) => a + b, 0);
  const activeDays = counts.filter(c => c > 0).length;
  const maxDay = Math.max(...counts);
  const avgPerDay = activeDays > 0 ? Math.round((total / activeDays) * 10) / 10 : 0;

  return { total, activeDays, maxDay, avgPerDay };
}

export default {
  adaptActivityMapToGridData,
  calculateStats
};
