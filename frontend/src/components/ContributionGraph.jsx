import React, { useMemo } from 'react';
import { Activity, AlertCircle } from 'lucide-react';
import { ActivityGrid } from 'react-activity-grid';
import 'react-activity-grid/styles.css';
import { Skeleton } from '@/components/ui/skeleton';
import { useContributionActivityQuery } from '../hooks/useQueries';
import { adaptActivityMapToGridData, calculateStats } from '../lib/contributionUtils';

function ContributionGraph({ email, token, isDark = false, selectedYear = 'rolling' }) {
  const isSpecificYear = selectedYear !== 'rolling' && /^\d{4}$/.test(String(selectedYear));

  const daysToFetch = useMemo(() => {
    if (!isSpecificYear) return 365;
    const yearStart = new Date(Number(selectedYear), 0, 1);
    const now = new Date();
    const diffDays = Math.ceil((now.getTime() - yearStart.getTime()) / (1000 * 60 * 60 * 24)) + 1;
    return Math.max(365, Math.min(730, diffDays));
  }, [isSpecificYear, selectedYear]);

  const { data: activityRes, isLoading: loading, error: queryError } = useContributionActivityQuery(
    email,
    daysToFetch,
    token
  );

  const activityMap = useMemo(() => {
    const rawMap = activityRes?.success ? (activityRes.data?.activityMap || {}) : {};
    if (!isSpecificYear) return rawMap;

    const prefix = `${selectedYear}-`;
    return Object.fromEntries(
      Object.entries(rawMap).filter(([date]) => date.startsWith(prefix))
    );
  }, [activityRes, isSpecificYear, selectedYear]);

  const gridData = useMemo(() => {
    return adaptActivityMapToGridData(activityMap);
  }, [activityMap]);

  const dateRange = activityRes?.success ? activityRes.data?.dateRange : null;

  const error = queryError?.message || (activityRes && !activityRes.success ? activityRes.message : null);

  const stats = useMemo(() => calculateStats(activityMap), [activityMap]);

  if (loading) {
    return <LoadingState isDark={isDark} />;
  }

  if (error) {
    return <ErrorState error={error} isDark={isDark} />;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className={`text-lg font-semibold flex items-center gap-2 ${isDark ? 'text-gray-100' : 'text-gray-900'}`}>
          <Activity size={20} />
          Contribution Activity
        </h3>
      </div>

      {stats && (
        <div className={`grid grid-cols-2 sm:grid-cols-4 gap-3 p-4 rounded-lg border ${isDark ? 'bg-gray-800/50 border-gray-700' : 'bg-gray-50 border-gray-200'}`}>
          <StatCard label="Completed Tests" value={stats.total} isDark={isDark} />
          <StatCard label="Active Days" value={stats.activeDays} isDark={isDark} />
          <StatCard label="Most/Day" value={stats.maxDay} isDark={isDark} />
          <StatCard label="Avg/Day" value={stats.avgPerDay} isDark={isDark} />
        </div>
      )}

      <div className={`p-6 rounded-lg border overflow-x-auto ${isDark ? 'border-gray-700 bg-gray-800' : 'border-gray-200 bg-white'}`}>
        <ActivityGrid
          data={gridData}
          year={isSpecificYear ? Number(selectedYear) : undefined}
          startDate={!isSpecificYear ? dateRange?.startDate : undefined}
          endDate={!isSpecificYear ? dateRange?.endDate : undefined}
          thresholds={[1, 3, 5, 7]}
          cellSize={14}
          cellGap={4}
          cellRadius={2}
          showTooltips
          showLegend
          renderTooltip={(day) => `${day.date}: ${day.count} ${day.count === 1 ? 'test' : 'tests'}`}
          className={isDark ? 'typevex-activity-grid typevex-activity-grid--dark' : 'typevex-activity-grid'}
        />
      </div>
    </div>
  );
}

function StatCard({ label, value, isDark }) {
  return (
    <div className={`p-3 rounded-md ${isDark ? 'bg-gray-700' : 'bg-white border border-gray-300'}`}>
      <p className={`text-xs ${isDark ? 'text-gray-400' : 'text-gray-600'}`}>{label}</p>
      <p className={`text-2xl font-bold ${isDark ? 'text-gray-100' : 'text-gray-900'}`}>
        {typeof value === 'number' && value % 1 !== 0 ? value.toFixed(1) : value}
      </p>
    </div>
  );
}

function LoadingState({ isDark }) {
  return (
    <div className={`space-y-4 p-6 rounded-lg border ${isDark ? 'border-gray-700 bg-gray-800' : 'border-gray-200 bg-white'}`}>
      <Skeleton className="h-6 w-48" />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[1, 2, 3, 4].map(i => (
          <Skeleton key={i} className="h-20 w-full" />
        ))}
      </div>
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

function ErrorState({ error, isDark }) {
  return (
    <div className={`p-6 rounded-lg border border-red-300 ${isDark ? 'bg-red-900/20' : 'bg-red-50'}`}>
      <div className="flex items-start gap-3">
        <AlertCircle className={`shrink-0 ${isDark ? 'text-red-400' : 'text-red-500'}`} size={20} />
        <div>
          <p className={`font-semibold ${isDark ? 'text-red-100' : 'text-red-900'}`}>Failed to load</p>
          <p className={`text-sm ${isDark ? 'text-red-300' : 'text-red-700'}`}>{error}</p>
        </div>
      </div>
    </div>
  );
}

export default ContributionGraph;
