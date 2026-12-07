import { useState, useEffect, useRef, useCallback } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import { NewDateFilter } from '../date/NewDateFilter';
import { GSTRMonthYearPicker } from '../date/GSTRMonthYearPicker';
import { SalesHierarchyFilter } from '../utils/SalesHierarchyFilter';
import { GeographicalHierarchyFilter } from '../utils/GeographicalHierarchyFilter';
import { TopFilterBar } from '../components/TopFilterBar';
import { CompactCheckboxDropdown } from '../components/CompactCheckboxDropdown';
import { useHierarchyLoaders } from '../hooks/useHierarchyLoaders';
import { loadCustomFiltersForReport, isNewDistFilter } from '../services/mdmCustomFiltersService';
import { fetchFilterValues, fetchLocationUsers, fetchChildrenUsers } from '../services/reportsDataService';
import { defaultDistributorScope, withUserNameScope } from '../utils/distributorScope';
import { fetchDistributorMeta, filterDistributorsBySelections, fetchNewDistributorOptions } from '../services/distributorMetaService';
import { downloadReport, buildLocationFilters, buildUserFilters } from '../services/mdmReportsDownloadService';
import { getMaxDateFromCustomRange, type newReportConfig } from '../types/mdmReportsUtils';
import type { FilterOption, DrillDownPathItem, DistributorFeature } from '../services/types';
import { MdmReportsPreview } from './MdmReportsPreview';
import './MdmReportsFilter.css';

interface MdmReportsNewFilterProps {
  reportConfig: newReportConfig;
  onBack: () => void;
  reportCards?: newReportConfig[];
  onSelectReport?: (config: newReportConfig) => void;
}

function isNoPreviewReport(config: newReportConfig) {
  // A multi-report config downloads several datasets at once, so there is no
  // single result set to preview.
  const isMultiReport = (config.reportNames?.filter(n => n && n.trim()).length ?? 0) > 0;
  return config.isLiveReport || config.isGSTRReport || config.isPDFReport || config.customDownload || isMultiReport;
}

type DistributorSource = 'geographical' | 'sales';

// The last date range a user picked, shared by all reports in this browser, so a
// report opens on the range used last instead of a single day.
const LAST_DATE_RANGE_KEY = 'rui:lastDateRange';

function readLastDateRange(): { from: Dayjs; to: Dayjs } | null {
  try {
    const raw = window.localStorage.getItem(LAST_DATE_RANGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { from?: string; to?: string };
    const from = dayjs(v.from);
    const to = dayjs(v.to);
    if (!from.isValid() || !to.isValid() || to.isBefore(from, 'day')) return null;
    return { from: from.startOf('day'), to: to.endOf('day') };
  } catch {
    return null;
  }
}

function saveLastDateRange(from: Dayjs, to: Dayjs) {
  try {
    window.localStorage.setItem(
      LAST_DATE_RANGE_KEY,
      JSON.stringify({ from: from.format('YYYY-MM-DD'), to: to.format('YYYY-MM-DD') })
    );
  } catch {
    // storage blocked: the report still opens on the default range
  }
}

/**
 * Starting range of a date-range report: the last range picked (when it still fits
 * the report's dateOffsetDays and dateRangeAllowed), else the last 7 selectable
 * days, else the latest selectable day alone (a report capped to one day).
 */
function defaultDateRange(report: newReportConfig, useSaved: boolean): { from: Dayjs; to: Dayjs } {
  const latest = dayjs().subtract(Math.max(0, Math.floor(report.dateOffsetDays ?? 0)), 'day');
  const end = latest.endOf('day');
  const spanCap = report.dateRangeAllowed?.trim() || '';
  const fits = (from: Dayjs, to: Dayjs) => {
    if (to.isAfter(end, 'day')) return false;
    const cap = spanCap ? getMaxDateFromCustomRange(spanCap, from.toDate()) : null;
    return !cap || !to.isAfter(dayjs(cap), 'day');
  };
  const saved = useSaved ? readLastDateRange() : null;
  if (saved && fits(saved.from, saved.to)) return saved;
  const week = { from: latest.subtract(6, 'day').startOf('day'), to: end };
  if (fits(week.from, week.to)) return week;
  return { from: latest.startOf('day'), to: end };
}

/** A message for a failed download that says what went wrong, not "status code 403". */
function downloadErrorMessage(err: unknown): string {
  const e = err as { response?: { status?: number; data?: unknown }; message?: string } | null;
  const status = e?.response?.status;
  if (status === 403) return "You don't have access to this report.";
  if (status === 401) return 'Your session has expired. Please sign in again.';
  const data = e?.response?.data as { message?: unknown; error?: unknown } | string | undefined;
  const serverMsg =
    typeof data === 'string' ? data : typeof data?.message === 'string' ? data.message : typeof data?.error === 'string' ? data.error : '';
  if (serverMsg && serverMsg.length <= 300) return `Download failed: ${serverMsg}`;
  if (err instanceof Error && err.message) return `Download failed: ${err.message}`;
  return 'Download failed. Please try again.';
}

const resolveDefaultDistributorSource = (report: newReportConfig): DistributorSource => {
  if (report.geographicalHierarchyFilter?.enabled) return 'geographical';
  if (report.salesHierarchyFilter?.enabled) return 'sales';
  return 'geographical';
};

export function MdmReportsNewFilter({ reportConfig, onBack, reportCards, onSelectReport }: MdmReportsNewFilterProps) {
  // ── Report switcher dropdown ──────────────────────────────────────────────
  const [reportDropdownOpen, setReportDropdownOpen] = useState(false);
  const [reportSearch, setReportSearch] = useState('');
  const reportDropdownRef = useRef<HTMLDivElement>(null);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  // ── Centralized state (matches original's pattern) ─────────────────────────
  const [filters, setFilters] = useState<Record<string, string[]>>({});
  const [optionsMap, setOptionsMap] = useState<Record<string, { label: string; value: string }[]>>({});
  const [loadingMap, setLoadingMap] = useState<Record<string, boolean>>({});
  const [salesDrillDownPath, setSalesDrillDownPath] = useState<DrillDownPathItem[]>([]);
  const [geoDrillDownPath, setGeoDrillDownPath] = useState<DrillDownPathItem[]>([]);
  const [geoHierarchyOrder, setGeoHierarchyOrder] = useState<string[]>([]);
  const [salesOptionsCache, setSalesOptionsCache] = useState<Record<string, { label: string; value: string }[]>>({});
  const [geoOptionsCache, setGeoOptionsCache] = useState<Record<string, { label: string; value: string }[]>>({});

  // Distributor
  const [distributorFeatures, setDistributorFeatures] = useState<DistributorFeature[]>([]);
  const [distributorSource, setDistributorSource] = useState<DistributorSource>(resolveDefaultDistributorSource(reportConfig));

  // Custom filters
  const [customFilters, setCustomFilters] = useState<FilterOption[]>([]);
  const [customFiltersLoading, setCustomFiltersLoading] = useState(false);
  const [customFilterSelectionOrder, setCustomFilterSelectionOrder] = useState<string[]>([]);
  // Controlled server-side search text per filter + debounce timers (interdependency)
  const [searchTextMap, setSearchTextMap] = useState<Record<string, string>>({});
  const timeoutRefs = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  // The query the options currently in optionsMap were loaded with (per key).
  // Non-empty means optionsMap[key] is narrowed by a search and must be refreshed
  // when the search is cleared. This is tracked in a ref because the controlled
  // searchText state gets reset to '' before the dropdown's close handler runs.
  const loadedQueryRef = useRef<Record<string, string>>({});

  // Date
  const [fromDate, setFromDate] = useState<Dayjs>(() => defaultDateRange(reportConfig, true).from);
  const [toDate, setToDate] = useState<Dayjs>(() => defaultDateRange(reportConfig, true).to);
  const [dateFilterKey, setDateFilterKey] = useState(0);
  // Set when the user picks dates, so only their own picks are remembered.
  const datePickedByUser = useRef(false);

  // UI
  const [showPreview, setShowPreview] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);
  const [notification, setNotification] = useState<{ msg: string; type: 'success' | 'error' | 'info' } | null>(null);
  const notificationTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isHierarchySyncing, setIsHierarchySyncing] = useState(false);
  const downloadMenuRef = useRef<HTMLDivElement>(null);
  const salesApplyJustClicked = useRef(false);
  const geoApplyJustClicked = useRef(false);

  const selectedReport = reportConfig;
  const noPreview = isNoPreviewReport(reportConfig);
  const salesConfig = reportConfig.salesHierarchyFilter;
  const geoConfig = reportConfig.geographicalHierarchyFilter;
  const distConfig = reportConfig.distributorFilter;
  const isDistributorView = reportConfig.isDistributorView;
  const distributorFieldKey = distConfig?.field;

  const geoEnabled = !!geoConfig?.enabled;
  const salesEnabled = !!salesConfig?.enabled;
  const showToggle = geoEnabled && salesEnabled;
  const isGeoActive = geoEnabled && (!showToggle || distributorSource === 'geographical');
  const isSalesActive = salesEnabled && (!showToggle || distributorSource === 'sales');

  // ── Hierarchy loaders (matches original's useHierarchyLoaders) ────────────
  const {
    loadSalesLevels,
    loadSalesValues,
    loadGeographicalLevels,
    loadGeographicalValues,
  } = useHierarchyLoaders({
    selectedReport,
    filters,
    setOptionsMap,
    setLoadingMap,
    salesDrillDownPath,
    geoDrillDownPath,
    geoHierarchyOrder,
    setGeoHierarchyOrder,
    salesOptionsCache,
    setSalesOptionsCache,
    geoOptionsCache,
    setGeoOptionsCache,
  });

  // ── Derived state ─────────────────────────────────────────────────────────
  const hasSalesDrillDown = salesDrillDownPath.length > 0;
  const hasGeoDrillDown = geoDrillDownPath.length > 0;
  const hasDirectDistributor = distributorFieldKey ? (filters[distributorFieldKey]?.length > 0) : false;
  const hasFilters = hasSalesDrillDown || hasGeoDrillDown || hasDirectDistributor || isDistributorView;
  const validationDisabled = reportConfig.disableValidation !== false;
  const isPreviewDisabled = validationDisabled ? false : !hasFilters;
  const isDownloadDisabled = validationDisabled ? false : !hasFilters;

  // Download format options for the generic flow. A report can pin the menu to a
  // single format with isExcelOnly / isCSVOnly; with neither set — or both, which
  // is contradictory — both formats are offered.
  // Month/year picker instead of a date range: GSTR reports always get it, and
  // any report can opt in with monthLevelFilter.
  const useMonthPicker = Boolean(reportConfig.isGSTRReport || reportConfig.monthLevelFilter);

  // Month-picker equivalent: this month minus monthOffsetCount (1 → last month).
  const latestSelectableMonth = dayjs().subtract(
    Math.max(0, Math.floor(reportConfig.monthOffsetCount ?? 0)), 'month'
  );

  const formatPinned = reportConfig.isExcelOnly !== reportConfig.isCSVOnly;
  const showCsvOption = !formatPinned || reportConfig.isCSVOnly === true;
  const showExcelOption = !formatPinned || reportConfig.isExcelOnly === true;

  // ── Load on mount ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (salesConfig?.enabled) loadSalesLevels();
  }, [salesConfig?.enabled, loadSalesLevels]);

  useEffect(() => {
    if (geoConfig?.enabled) loadGeographicalLevels();
  }, [geoConfig?.enabled, loadGeographicalLevels]);

  useEffect(() => {
    fetchDistributorMeta().then(meta => {
      setDistributorFeatures(meta.features);
      const typeOpts = meta.types.map(t => ({ label: t, value: t }));
      const divOpts = meta.divisions.map(d => ({ label: d, value: d }));
      setOptionsMap(prev => ({ ...prev, distributor_type: typeOpts, distributor_division: divOpts }));
    }).catch(console.error);
  }, []);

  useEffect(() => {
    const loadCustom = async () => {
      setCustomFiltersLoading(true);
      try {
        const cf = await loadCustomFiltersForReport(reportConfig);
        setCustomFilters(cf);
      } catch {
        setCustomFilters([]);
      } finally {
        setCustomFiltersLoading(false);
      }
    };
    loadCustom();
  }, [reportConfig]);

  // Reset date filters when switching reports. Month-picker reports start on the
  // current month so the dates match what the picker displays before it's touched.
  useEffect(() => {
    const monthPicker = Boolean(reportConfig.isGSTRReport || reportConfig.monthLevelFilter);
    // Honour the offsets so the default never starts out past what the picker
    // allows: monthOffsetCount for the month picker, dateOffsetDays otherwise.
    if (monthPicker) {
      const latestMonth = dayjs().subtract(
        Math.max(0, Math.floor(reportConfig.monthOffsetCount ?? 0)), 'month'
      );
      setFromDate(latestMonth.startOf('month'));
      setToDate(latestMonth.endOf('month'));
    } else {
      const range = defaultDateRange(reportConfig, true);
      setFromDate(range.from);
      setToDate(range.to);
    }
    datePickedByUser.current = false;
    setDateFilterKey(prev => prev + 1);
  }, [reportConfig]);

  // Remember a range the user picked for the next report they open.
  useEffect(() => {
    if (!datePickedByUser.current || useMonthPicker) return;
    saveLastDateRange(fromDate, toDate);
  }, [fromDate, toDate, useMonthPicker]);

  // Clear a pending message timer when the screen closes.
  useEffect(() => () => {
    if (notificationTimer.current) clearTimeout(notificationTimer.current);
  }, []);

  // Close report dropdown on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (reportDropdownRef.current && !reportDropdownRef.current.contains(e.target as Node)) {
        setReportDropdownOpen(false);
        setReportSearch('');
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Close download menu on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (downloadMenuRef.current && !downloadMenuRef.current.contains(e.target as Node)) setDownloadMenuOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Clear distributor when hierarchy/type/division changes
  useEffect(() => {
    if (distConfig?.enabled && distributorFieldKey) {
      setOptionsMap(prev => { const u = { ...prev }; delete u[distributorFieldKey]; return u; });
      setFilters(prev => { const u = { ...prev }; delete u[distributorFieldKey]; return u; });
    }
  }, [
    distConfig?.enabled,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    JSON.stringify(geoDrillDownPath),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    JSON.stringify(salesDrillDownPath),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    JSON.stringify(filters['distributor_type']),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    JSON.stringify(filters['distributor_division']),
    distributorSource,
  ]);

  // ── Helpers for clearing custom filters / distributor ────────────────────────
  const clearDistributorSelections = useCallback(() => {
    if (!distributorFieldKey) return;
    setFilters(prev => {
      const next = { ...prev };
      delete next[distributorFieldKey];
      return next;
    });
    setOptionsMap(prev => {
      const u = { ...prev };
      delete u[distributorFieldKey];
      return u;
    });
  }, [distributorFieldKey]);

  // ── Hierarchy handlers (matching original) ─────────────────────────────────

  const handleSalesLevelChange = useCallback((level: string | null) => {
    if (!salesConfig) return;
    const levelKey = salesConfig.levelFilterField;
    setFilters(prev => {
      const next = { ...prev };
      if (level) {
        next[levelKey] = [level];
      } else {
        delete next[levelKey];
      }
      return next;
    });
    if (level) loadSalesValues(level);
  }, [salesConfig, loadSalesValues]);

  const handleSalesValueChange = useCallback((values: string[]) => {
    if (!salesConfig) return;
    const currentLevel = filters[salesConfig.levelFilterField]?.[0];
    if (currentLevel) {
      setFilters(prev => ({ ...prev, [currentLevel]: values }));
    }
  }, [salesConfig, filters]);

  const handleSalesNextLevel = useCallback(() => {
    if (!salesConfig) return;
    const hierarchyOrder = salesConfig.hierarchyOrder || [];
    const levelKey = salesConfig.levelFilterField;
    const currentLevel = filters[levelKey]?.[0];
    if (!currentLevel) return;

    const currentValues = filters[currentLevel] || [];
    if (currentValues.length === 0) return;

    salesApplyJustClicked.current = true;
    setIsHierarchySyncing(true);

    // Build the full drill-down path up to current level
    const newPathItems: DrillDownPathItem[] = currentValues.map(v => ({ level: currentLevel, value: v }));
    const newPath = [...salesDrillDownPath.filter(p => p.level !== currentLevel), ...newPathItems];
    setSalesDrillDownPath(newPath);

    const currentIdx = hierarchyOrder.indexOf(currentLevel);
    const supplierLevel = hierarchyOrder[hierarchyOrder.length - 1] || 'supplier';
    const isSupplierLevelChange = currentLevel === supplierLevel;

    // Clear child level options/cache
    if (currentIdx !== -1) {
      setOptionsMap(prev => {
        const u = { ...prev };
        for (let i = currentIdx + 1; i < hierarchyOrder.length; i++) delete u[hierarchyOrder[i]];
        if (isSupplierLevelChange) customFilters.forEach(cf => delete u[cf.alias]);
        return u;
      });
      setSalesOptionsCache(prev => {
        const u = { ...prev };
        for (let i = currentIdx + 1; i < hierarchyOrder.length; i++) delete u[hierarchyOrder[i]];
        return u;
      });
      setFilters(prev => {
        const next = { ...prev };
        delete next[levelKey];
        delete next[currentLevel];
        for (let i = currentIdx + 1; i < hierarchyOrder.length; i++) delete next[hierarchyOrder[i]];
        if (isSupplierLevelChange) {
          customFilters.forEach(cf => delete next[cf.alias]);
          Object.keys(selectedReport.mergedFilters ?? {}).forEach(mf => {
            delete next[mf]; delete next[`${mf}_dynamic`];
          });
        }
        return next;
      });
      if (isSupplierLevelChange) setCustomFilterSelectionOrder([]);
    }

    // Move to next level
    const nextLevel = currentIdx >= 0 && currentIdx < hierarchyOrder.length - 2
      ? hierarchyOrder[currentIdx + 1]
      : null;

    if (nextLevel && nextLevel !== 'supplier') {
      setFilters(prev => ({ ...prev, [levelKey]: [nextLevel] }));
      loadSalesValues(nextLevel);
    }

    // Clear distributor selections on apply
    if (distributorSource === 'sales') clearDistributorSelections();

    setIsHierarchySyncing(false);
    loadSalesLevels();
  }, [salesConfig, filters, salesDrillDownPath, loadSalesValues, loadSalesLevels, customFilters, selectedReport, distributorSource, clearDistributorSelections]);

  // Revert uncommitted sales filter changes on dropdown close (matching original)
  const handleSalesDropdownClose = useCallback(() => {
    if (!salesConfig) return;
    if (salesApplyJustClicked.current) {
      salesApplyJustClicked.current = false;
      setIsHierarchySyncing(false);
      return;
    }
    const hierarchyOrder = salesConfig.hierarchyOrder || [];
    const levelKey = salesConfig.levelFilterField;
    const getValuesFromPath = (path: DrillDownPathItem[], level: string) =>
      path.filter(item => item.level === level).map(item => item.value);

    setFilters(prev => {
      const next = { ...prev };
      let changed = false;
      hierarchyOrder.forEach(level => {
        const filterValues = prev[level] || [];
        const committedValues = getValuesFromPath(salesDrillDownPath, level);
        if (filterValues.length > 0 && committedValues.length === 0) {
          delete next[level]; changed = true;
        } else if (filterValues.length > 0 && JSON.stringify([...filterValues].sort()) !== JSON.stringify([...committedValues].sort())) {
          if (committedValues.length > 0) { next[level] = [...committedValues]; } else { delete next[level]; }
          changed = true;
        }
      });
      if (salesDrillDownPath.length === 0 && next[levelKey]) { delete next[levelKey]; changed = true; }
      return changed ? next : prev;
    });
    setOptionsMap(prev => {
      const u = { ...prev }; let changed = false;
      hierarchyOrder.forEach(level => {
        if (getValuesFromPath(salesDrillDownPath, level).length === 0 && u[level]) { delete u[level]; changed = true; }
      });
      return changed ? u : prev;
    });
    setSalesOptionsCache(prev => {
      const u = { ...prev }; let changed = false;
      hierarchyOrder.forEach(level => {
        if (getValuesFromPath(salesDrillDownPath, level).length === 0 && u[level]) { delete u[level]; changed = true; }
      });
      return changed ? u : prev;
    });
    setIsHierarchySyncing(false);
  }, [salesConfig, salesDrillDownPath]);

  const handleSalesResetAll = useCallback(() => {
    if (!salesConfig) return;
    const levelKey = salesConfig.levelFilterField;
    const hierarchyOrder = salesConfig.hierarchyOrder || [];
    setFilters(prev => {
      const next = { ...prev };
      delete next[levelKey];
      hierarchyOrder.forEach(level => delete next[level]);
      // Also clear custom + merged filters
      customFilters.forEach(cf => delete next[cf.alias]);
      Object.keys(selectedReport.mergedFilters ?? {}).forEach(mf => {
        delete next[mf]; delete next[`${mf}_dynamic`];
      });
      return next;
    });
    setSalesDrillDownPath([]);
    setOptionsMap(prev => {
      const u = { ...prev };
      hierarchyOrder.forEach(level => delete u[level]);
      customFilters.forEach(cf => delete u[cf.alias]);
      Object.keys(selectedReport.mergedFilters ?? {}).forEach(mf => {
        delete u[mf];
        (selectedReport.mergedFilters?.[mf] || []).forEach(s => delete u[s.alias]);
      });
      return u;
    });
    setSalesOptionsCache({});
    setCustomFilterSelectionOrder([]);
    if (distributorSource === 'sales') clearDistributorSelections();
  }, [salesConfig, customFilters, selectedReport, distributorSource, clearDistributorSelections]);

  const handleGeoLevelChange = useCallback((level: string | null) => {
    if (!geoConfig) return;
    const levelKey = geoConfig.levelFilterField;
    setFilters(prev => {
      const next = { ...prev };
      if (level) {
        next[levelKey] = [level];
      } else {
        delete next[levelKey];
      }
      return next;
    });
    if (level) loadGeographicalValues(level);
  }, [geoConfig, loadGeographicalValues]);

  const handleGeoValueChange = useCallback((values: string[]) => {
    if (!geoConfig) return;
    const currentLevel = filters[geoConfig.levelFilterField]?.[0];
    if (currentLevel) {
      setFilters(prev => ({ ...prev, [currentLevel]: values }));
    }
  }, [geoConfig, filters]);

  const handleGeoNextLevel = useCallback(() => {
    if (!geoConfig) return;
    const levelKey = geoConfig.levelFilterField;
    const currentLevel = filters[levelKey]?.[0];
    if (!currentLevel) return;

    const currentValues = filters[currentLevel] || [];
    if (currentValues.length === 0) return;

    geoApplyJustClicked.current = true;
    setIsHierarchySyncing(true);

    // Add to drill-down path
    const newPathItems: DrillDownPathItem[] = currentValues.map(v => ({ level: currentLevel, value: v }));
    const newPath = [...geoDrillDownPath.filter(p => p.level !== currentLevel), ...newPathItems];
    setGeoDrillDownPath(newPath);

    const currentIdx = geoHierarchyOrder.indexOf(currentLevel);
    const isLastLevel = currentIdx === geoHierarchyOrder.length - 1;

    // Clear child level options/cache
    if (currentIdx !== -1) {
      setOptionsMap(prev => {
        const u = { ...prev };
        for (let i = currentIdx + 1; i < geoHierarchyOrder.length; i++) delete u[geoHierarchyOrder[i]];
        if (isLastLevel) customFilters.forEach(cf => delete u[cf.alias]);
        return u;
      });
      setGeoOptionsCache(prev => {
        const u = { ...prev };
        for (let i = currentIdx + 1; i < geoHierarchyOrder.length; i++) delete u[geoHierarchyOrder[i]];
        return u;
      });
      setFilters(prev => {
        const next = { ...prev };
        delete next[levelKey];
        delete next[currentLevel];
        for (let i = currentIdx + 1; i < geoHierarchyOrder.length; i++) delete next[geoHierarchyOrder[i]];
        if (isLastLevel) {
          customFilters.forEach(cf => delete next[cf.alias]);
          Object.keys(selectedReport.mergedFilters ?? {}).forEach(mf => {
            delete next[mf]; delete next[`${mf}_dynamic`];
          });
        }
        return next;
      });
      if (isLastLevel) setCustomFilterSelectionOrder([]);
    }

    // Move to next level
    const nextLevel = currentIdx >= 0 && currentIdx < geoHierarchyOrder.length - 1
      ? geoHierarchyOrder[currentIdx + 1]
      : null;

    if (nextLevel) {
      setFilters(prev => ({ ...prev, [levelKey]: [nextLevel] }));
      loadGeographicalValues(nextLevel);
    }

    // Clear distributor selections on apply
    if (distributorSource === 'geographical') clearDistributorSelections();

    setIsHierarchySyncing(false);
    loadGeographicalLevels();
  }, [geoConfig, filters, geoDrillDownPath, geoHierarchyOrder, loadGeographicalValues, loadGeographicalLevels, customFilters, selectedReport, distributorSource, clearDistributorSelections]);

  // Revert uncommitted geo filter changes on dropdown close (matching original)
  const handleGeoDropdownClose = useCallback(() => {
    if (!geoConfig) return;
    if (geoApplyJustClicked.current) {
      geoApplyJustClicked.current = false;
      setIsHierarchySyncing(false);
      return;
    }
    const levelKey = geoConfig.levelFilterField;
    const getValuesFromPath = (path: DrillDownPathItem[], level: string) =>
      path.filter(item => item.level === level).map(item => item.value);

    setFilters(prev => {
      const next = { ...prev };
      let changed = false;
      geoHierarchyOrder.forEach(level => {
        const filterValues = prev[level] || [];
        const committedValues = getValuesFromPath(geoDrillDownPath, level);
        if (filterValues.length > 0 && committedValues.length === 0) {
          delete next[level]; changed = true;
        } else if (filterValues.length > 0 && JSON.stringify([...filterValues].sort()) !== JSON.stringify([...committedValues].sort())) {
          if (committedValues.length > 0) { next[level] = [...committedValues]; } else { delete next[level]; }
          changed = true;
        }
      });
      if (geoDrillDownPath.length === 0 && next[levelKey]) { delete next[levelKey]; changed = true; }
      return changed ? next : prev;
    });
    setOptionsMap(prev => {
      const u = { ...prev }; let changed = false;
      geoHierarchyOrder.forEach(level => {
        if (getValuesFromPath(geoDrillDownPath, level).length === 0 && u[level]) { delete u[level]; changed = true; }
      });
      return changed ? u : prev;
    });
    setGeoOptionsCache(prev => {
      const u = { ...prev }; let changed = false;
      geoHierarchyOrder.forEach(level => {
        if (getValuesFromPath(geoDrillDownPath, level).length === 0 && u[level]) { delete u[level]; changed = true; }
      });
      return changed ? u : prev;
    });
    setIsHierarchySyncing(false);
  }, [geoConfig, geoDrillDownPath, geoHierarchyOrder]);

  const handleGeoResetAll = useCallback(() => {
    if (!geoConfig) return;
    const levelKey = geoConfig.levelFilterField;
    setFilters(prev => {
      const next = { ...prev };
      delete next[levelKey];
      geoHierarchyOrder.forEach(level => delete next[level]);
      // Also clear custom + merged filters
      customFilters.forEach(cf => delete next[cf.alias]);
      Object.keys(selectedReport.mergedFilters ?? {}).forEach(mf => {
        delete next[mf]; delete next[`${mf}_dynamic`];
      });
      return next;
    });
    setGeoDrillDownPath([]);
    setOptionsMap(prev => {
      const u = { ...prev };
      geoHierarchyOrder.forEach(level => delete u[level]);
      customFilters.forEach(cf => delete u[cf.alias]);
      Object.keys(selectedReport.mergedFilters ?? {}).forEach(mf => {
        delete u[mf];
        (selectedReport.mergedFilters?.[mf] || []).forEach(s => delete u[s.alias]);
      });
      return u;
    });
    setGeoOptionsCache({});
    setCustomFilterSelectionOrder([]);
    if (distributorSource === 'geographical') clearDistributorSelections();
  }, [geoConfig, geoHierarchyOrder, customFilters, selectedReport, distributorSource, clearDistributorSelections]);

  // ── Multi-filter change handler (with cascade logic matching original) ──────
  const handleMultiFilterChange = useCallback((key: string, values: string[]) => {
    const hierarchyOrder = salesConfig?.hierarchyOrder || [];
    const supplierLevel = hierarchyOrder.length > 0 ? hierarchyOrder[hierarchyOrder.length - 1] : 'supplier';

    const isCustomFilter = customFilters.some(cf => cf.alias === key);
    // distributor_type/division only act as a "distributor change" (which wipes all
    // other custom filters) when they come from the TopFilterBar. If the report
    // configures them AS custom filters, treat them like any other custom filter so
    // they only drive the normal interdependency cascade — not a blanket reset.
    const isDistributorChange = !isCustomFilter && (
      key === distributorFieldKey || key === supplierLevel
      || key === 'distributor_type' || key === 'distributor_division'
    );
    const hadSelections = filters[key]?.length > 0 && filters[key][0] !== '';
    const hasSelections = values.length > 0 && values[0] !== '';

    // Should clear distributor when type/division is emptied
    const shouldClearDistributor =
      (key === 'distributor_type' || key === 'distributor_division') &&
      values.length === 0 && distConfig?.enabled;

    // ── Custom filter selection order tracking ──────────────────────────────
    let updatedSelectionOrder = [...customFilterSelectionOrder];
    if (isCustomFilter) {
      if (!hasSelections && hadSelections) {
        updatedSelectionOrder = updatedSelectionOrder.filter(k => k !== key);
      } else if (hasSelections && !hadSelections) {
        if (!updatedSelectionOrder.includes(key)) updatedSelectionOrder.push(key);
      } else if (hasSelections && hadSelections) {
        if (!updatedSelectionOrder.includes(key)) updatedSelectionOrder.push(key);
      }
    }

    // ── Determine which downstream custom filters to clear ──────────────────
    const filtersToClear: string[] = [];
    if (isCustomFilter) {
      const currentIndex = customFilterSelectionOrder.indexOf(key);
      if (currentIndex !== -1) {
        filtersToClear.push(...customFilterSelectionOrder.slice(currentIndex + 1));
      }
    }

    setCustomFilterSelectionOrder(updatedSelectionOrder);

    // ── Update filters ──────────────────────────────────────────────────────
    setFilters(prev => {
      const next = { ...prev, [key]: values };

      // Clear distributor when type/division emptied
      if (shouldClearDistributor && distributorFieldKey) {
        delete next[distributorFieldKey];
      }

      // Distributor-level change → clear all custom + merged filters.
      // Never clear the key currently being changed — distributor_type/division
      // are themselves custom filters, so clearing them here would immediately
      // wipe the selection the user just made (the "resets on select" glitch).
      if (isDistributorChange) {
        customFilters.forEach(cf => { if (cf.alias !== key) delete next[cf.alias]; });
        Object.keys(selectedReport.mergedFilters ?? {}).forEach(mf => {
          delete next[mf]; delete next[`${mf}_dynamic`];
        });
      }

      // Custom filter cascade: clear downstream selections
      if (filtersToClear.length > 0) {
        filtersToClear.forEach(k => delete next[k]);
      }

      return next;
    });

    // Cascade: clear search text for downstream filters and distributor-cleared filters
    if (isDistributorChange || filtersToClear.length > 0 || shouldClearDistributor) {
      setSearchTextMap(prev => {
        const u = { ...prev };
        if (isDistributorChange) customFilters.forEach(cf => { if (cf.alias !== key) delete u[cf.alias]; });
        if (shouldClearDistributor && distributorFieldKey) delete u[distributorFieldKey];
        filtersToClear.forEach(k => delete u[k]);
        return u;
      });
    }

    // ── Clear options for affected keys ──────────────────────────────────────
    if (isDistributorChange) {
      setOptionsMap(prev => {
        const u = { ...prev };
        customFilters.forEach(cf => { if (cf.alias !== key) delete u[cf.alias]; });
        Object.keys(selectedReport.mergedFilters ?? {}).forEach(mf => {
          delete u[mf];
          (selectedReport.mergedFilters?.[mf] || []).forEach(s => delete u[s.alias]);
        });
        return u;
      });
      // Reset selection order, but keep the current key if it's a custom filter
      // that still has a selection (e.g. selecting distributor_type from the row).
      setCustomFilterSelectionOrder(
        isCustomFilter && hasSelections ? [key] : []
      );
    }

    if (shouldClearDistributor && distributorFieldKey) {
      setOptionsMap(prev => { const u = { ...prev }; delete u[distributorFieldKey]; return u; });
    }

    if (filtersToClear.length > 0) {
      setOptionsMap(prev => {
        const u = { ...prev };
        filtersToClear.forEach(k => delete u[k]);
        return u;
      });
    }

    // If a custom filter changed, invalidate other unselected custom filter options
    if (isCustomFilter) {
      const nextFilters = { ...filters, [key]: values };
      const filtersToInvalidate = customFilters
        .map(cf => cf.alias)
        .filter(alias => alias !== key)
        .filter(alias => {
          const vals = nextFilters[alias];
          return !vals || vals.length === 0 || vals[0] === '';
        });
      if (filtersToInvalidate.length > 0) {
        // Clear their selections + cached options + search so they reload with the
        // latest dependencies (the changed filter) the next time they're opened.
        setFilters(prev => {
          const u = { ...prev };
          filtersToInvalidate.forEach(alias => {
            if (u[alias] && u[alias].length > 0) delete u[alias];
          });
          return u;
        });
        setOptionsMap(prev => {
          const u = { ...prev };
          filtersToInvalidate.forEach(alias => delete u[alias]);
          return u;
        });
        setSearchTextMap(prev => {
          const u = { ...prev };
          filtersToInvalidate.forEach(alias => delete u[alias]);
          return u;
        });
      }
    }
  }, [filters, customFilters, customFilterSelectionOrder, salesConfig, distConfig, distributorFieldKey, selectedReport]);

  // ── Distributor source toggle ──────────────────────────────────────────────
  function handleDistributorSourceChange(source: DistributorSource) {
    if (source === distributorSource) return;
    if (source === 'geographical') {
      handleSalesResetAll();
    } else {
      handleGeoResetAll();
    }
    setDistributorSource(source);
  }

  // ── Load distributor options (matching original exactly) ───────────────────
  const loadDistributorOptions = useCallback(async (fieldKey: string) => {
    if (!selectedReport) return;
    setLoadingMap(prev => ({ ...prev, [fieldKey]: true }));
    try {
      let filterIds: string[] = [];
      let attemptedTargetedFetch = false;

      if (distributorSource === 'geographical' && geoConfig?.enabled && geoDrillDownPath.length > 0) {
        const level = geoDrillDownPath[geoDrillDownPath.length - 1].level;
        const values = geoDrillDownPath.filter(i => i.level === level).map(i => i.value);
        if (values.length > 0) {
          attemptedTargetedFetch = true;
          const results = await Promise.all(values.map(v => fetchLocationUsers(level, v, 'supplier')));
          filterIds = Array.from(new Set(results.flat().map(u => typeof u === 'string' ? u : u.loginId)));
        }
      }

      if (distributorSource === 'sales' && salesConfig?.enabled && salesDrillDownPath.length > 0) {
        const hierarchyOrder = salesConfig.hierarchyOrder || [];
        const supplierLevel = hierarchyOrder[hierarchyOrder.length - 1];
        const supplierSelections = salesDrillDownPath.filter(i => i.level === supplierLevel).map(i => i.value);

        if (supplierSelections.length > 0) {
          attemptedTargetedFetch = true;
          filterIds = supplierSelections;
        } else {
          const targetParent = [...salesDrillDownPath].reverse().find(item => {
            const li = hierarchyOrder.indexOf(item.level);
            const si = hierarchyOrder.indexOf(supplierLevel);
            return li !== -1 && si !== -1 && li < si;
          });
          if (targetParent) {
            attemptedTargetedFetch = true;
            const parentSelections = salesDrillDownPath.filter(i => i.level === targetParent.level).map(i => i.value);
            const results = await Promise.all(parentSelections.map(uid => fetchChildrenUsers(uid, supplierLevel)));
            filterIds = Array.from(new Set(results.flat().map(u => typeof u === 'string' ? u : u.loginId)));
          }
        }
      }

      if (filterIds.length === 0 && !attemptedTargetedFetch) {
        const loggedInUser = JSON.parse(localStorage.getItem('authContext') ?? '{}')?.user;
        const designation = loggedInUser?.designation || [];
        const userId = designation.some((d: string) => d.toLowerCase() === 'reportadmin')
          ? loggedInUser?.loginId
          : loggedInUser?.assignedHierarchy || loggedInUser?.loginId;
        if (userId) {
          const allSuppliers = await fetchChildrenUsers(userId, 'supplier');
          filterIds = allSuppliers.map(u => typeof u === 'string' ? u : u.loginId);
        }
      }

      const selectedTypes = filters['distributor_type'] || [];
      const selectedDivisions = filters['distributor_division'] || [];
      let filteredLoginIds: string[];
      if ((selectedTypes.length > 0 || selectedDivisions.length > 0) && distributorFeatures.length > 0) {
        filteredLoginIds = filterDistributorsBySelections(distributorFeatures, selectedTypes, selectedDivisions, filterIds.length > 0 ? filterIds : undefined);
      } else {
        filteredLoginIds = filterIds;
      }

      const opts = filteredLoginIds.map(u => ({ label: u, value: u }));
      setOptionsMap(prev => ({ ...prev, [fieldKey]: opts }));
    } catch {
      setOptionsMap(prev => ({ ...prev, [fieldKey]: [] }));
    } finally {
      setLoadingMap(prev => ({ ...prev, [fieldKey]: false }));
    }
  }, [selectedReport, geoConfig, salesConfig, distributorSource, geoDrillDownPath, salesDrillDownPath, filters, distributorFeatures]);

  // ── Custom filter interdependency ───────────────────────────────────────────
  // Build the dependency payload for loading `excludeKey`'s options: every OTHER
  // custom filter that currently has a selection constrains this filter's values.
  // This is what makes the custom filters interdependent — selecting filter A
  // narrows the options returned for filter B. Pass `overrideFilters` to build
  // from a synchronous snapshot (before setFilters has flushed).
  const buildCustomFilterDependencies = useCallback(
    (excludeKey?: string, overrideFilters?: Record<string, string[]>): Record<string, string[]> => {
      const sourceFilters = overrideFilters || filters;
      const dependencyFilters: Record<string, string[]> = {};
      customFilters.forEach(cf => {
        if (cf.alias === excludeKey) return;
        const vals = sourceFilters[cf.alias];
        if (vals && vals.length > 0 && vals[0] !== '') {
          dependencyFilters[cf.alias] = vals;
        }
      });
      return dependencyFilters;
    },
    [filters, customFilters]
  );

  // ── Custom filter options ──────────────────────────────────────────────────
  const loadFilterOptions = useCallback(async (key: string, q?: string, overrideFilters?: Record<string, string[]>) => {
    setLoadingMap(prev => ({ ...prev, [key]: true }));
    try {
      // newDistFilter's distributor list comes from the host /distributors
      // endpoint, not from this report's filter values, so it skips the
      // interdependency payload entirely.
      if (isNewDistFilter(key, reportConfig)) {
        // A scopeToUserDistributors report lists the same distributors its default scope uses.
        const opts = await fetchNewDistributorOptions(q, reportConfig.scopeToUserDistributors === true);
        loadedQueryRef.current[key] = q?.trim() || '';
        setOptionsMap(prev => ({ ...prev, [key]: opts }));
        return;
      }

      const locationFilters = buildLocationFilters(geoDrillDownPath);
      const userFilters = buildUserFilters(salesDrillDownPath, salesConfig?.hierarchyOrder || []);
      const distributorCodes = distributorFieldKey ? (filters[distributorFieldKey] || []) : [];

      const distributorFilterPayload = (locationFilters.length > 0 || userFilters.length > 0)
        ? { locationFilters: locationFilters.length > 0 ? locationFilters : undefined, userFilters: userFilters.length > 0 ? userFilters : undefined }
        : undefined;

      // A distributor-view report defaults to the session's own distributor when
      // the user has picked none, matching the download path — otherwise these
      // dropdowns offer values drawn from every distributor while the report
      // that eventually runs is scoped to one. A SUPERVISOR / MANAGER on a
      // scopeToUserDistributors report defaults to the distributors below them.
      const scopedCodes = distributorCodes.length > 0
        ? distributorCodes
        : await defaultDistributorScope(reportConfig);

      // distributor_code plus, when the report asks for it, the session's login
      // id — the dropdowns must be scoped the same way the report itself is.
      const scopeFilters: Record<string, string[]> = {};
      if (scopedCodes.length > 0) scopeFilters.distributor_code = scopedCodes;
      withUserNameScope(scopeFilters, reportConfig);
      const additionalFilters: Record<string, string[]> | undefined =
        Object.keys(scopeFilters).length > 0 ? scopeFilters : undefined;

      // Other selected custom filters constrain the values returned for `key`.
      const dependencyFilters = buildCustomFilterDependencies(key, overrideFilters);

      let since: string | undefined;
      let until: string | undefined;
      if (reportConfig.dateRangeFilter && fromDate && toDate) {
        since = new Date(Date.UTC(fromDate.year(), fromDate.month(), fromDate.date() - 1, 18, 30, 0)).toISOString().replace(/\.\d{3}Z$/, 'Z');
        until = new Date(Date.UTC(toDate.year(), toDate.month(), toDate.date(), 18, 29, 59)).toISOString().replace(/\.\d{3}Z$/, 'Z');
      }

      const requestPayload = {
        report: reportConfig.filterReportName ?? reportConfig.reportName,
        which: key,
        contains: q?.trim() || undefined,
        additionalFilters,
        filters: Object.keys(dependencyFilters).length > 0 ? dependencyFilters : undefined,
        sendCustomPayload: reportConfig.sendCustomPayload,
        since,
        until,
        distributorFilter: distributorFilterPayload,
      };
      const values = await fetchFilterValues(requestPayload);
      const opts = values.filter(v => v && String(v).trim() !== '').map(v => ({ label: String(v), value: String(v) }));
      // Remember which query these options were loaded with, so a later search-clear
      // knows whether they're narrowed and need a full refresh.
      loadedQueryRef.current[key] = q?.trim() || '';
      setOptionsMap(prev => ({ ...prev, [key]: opts }));
    } catch {
      setOptionsMap(prev => ({ ...prev, [key]: [] }));
    } finally {
      setLoadingMap(prev => ({ ...prev, [key]: false }));
    }
  }, [reportConfig, fromDate, toDate, geoDrillDownPath, salesDrillDownPath, salesConfig, filters, distributorFieldKey, buildCustomFilterDependencies]);

  const handleFilterOpen = useCallback((key: string) => {
    // The newDistFilter dropdown owns distributor_code even when it collides
    // with distributorFieldKey, so it must not be short-circuited here.
    if (key === distributorFieldKey && !isNewDistFilter(key, reportConfig)) return;
    // Only fetch when there are no options to show. If options are already loaded
    // we don't refetch (avoids the redundant call when reopening an untouched or
    // already-populated filter). But if options are missing — even when the filter
    // has selections — we must load so the list is visible and editable.
    const hasOpts = optionsMap[key]?.length > 0;
    if (!hasOpts) loadFilterOptions(key);
  }, [distributorFieldKey, optionsMap, loadFilterOptions, reportConfig]);

  // Debounced server-side search for custom filters (controlled search text).
  const handleFilterInputChange = useCallback((key: string, inputValue: string) => {
    if (key === distributorFieldKey && !isNewDistFilter(key, reportConfig)) return;

    const isSearchCleared = !inputValue || inputValue.trim() === '';
    // Are the options currently loaded for this key narrowed by a search query?
    // We read this from loadedQueryRef (a ref, NOT searchTextMap) because the
    // controlled searchText is already reset to '' by the time the dropdown's
    // close handler calls onSearchChange('') — so searchTextMap can't tell us.
    const optionsAreNarrowed = (loadedQueryRef.current[key] || '').trim() !== '';

    setSearchTextMap(prev => ({ ...prev, [key]: inputValue }));

    // Always cancel any pending debounced fetch first.
    if (timeoutRefs.current[key]) {
      clearTimeout(timeoutRefs.current[key]);
      delete timeoutRefs.current[key];
    }

    // Search cleared: if the loaded options are narrowed by a previous query,
    // reload the full unsearched list IMMEDIATELY (not debounced) so the stale,
    // search-narrowed options are refreshed before the dropdown can be reopened.
    // If they were NOT narrowed (empty→empty on initial open / close), do nothing —
    // this keeps a selected/full filter's options intact on reopen.
    if (isSearchCleared) {
      if (optionsAreNarrowed) {
        loadFilterOptions(key, '');
      }
      return;
    }

    // A real query was typed: debounce the server-side search.
    timeoutRefs.current[key] = setTimeout(() => {
      delete timeoutRefs.current[key];
      loadFilterOptions(key, inputValue);
    }, 350);
  }, [distributorFieldKey, loadFilterOptions, reportConfig]);

  // Clear ONLY the custom filter selections (used by the reset button rendered
  // inside the custom filter row when isDistributorView hides the TopFilterBar).
  const handleCustomFilterReset = useCallback(() => {
    if (customFilters.length === 0) return;
    const aliases = customFilters.map(cf => cf.alias);
    setFilters(prev => {
      const u = { ...prev };
      aliases.forEach(alias => delete u[alias]);
      return u;
    });
    setOptionsMap(prev => {
      const u = { ...prev };
      aliases.forEach(alias => delete u[alias]);
      return u;
    });
    setSearchTextMap(prev => {
      const u = { ...prev };
      aliases.forEach(alias => delete u[alias]);
      return u;
    });
    setCustomFilterSelectionOrder([]);
  }, [customFilters]);

  // ── Reset ──────────────────────────────────────────────────────────────────
  function handleReset() {
    setFilters({});
    setSalesDrillDownPath([]);
    setGeoDrillDownPath([]);
    setSalesOptionsCache({});
    setGeoOptionsCache({});
    setShowPreview(false);
    setSearchTextMap({});
    setCustomFilterSelectionOrder([]);
    // Reset goes back to the default range (last 7 days), not to the remembered one.
    const range = defaultDateRange(reportConfig, false);
    setFromDate(useMonthPicker ? latestSelectableMonth.startOf('month') : range.from);
    setToDate(useMonthPicker ? latestSelectableMonth.endOf('month') : range.to);
    datePickedByUser.current = false;
    setDateFilterKey(prev => prev + 1);
    // Re-populate type/division options
    setOptionsMap(prev => ({
      distributor_type: prev.distributor_type || [],
      distributor_division: prev.distributor_division || [],
    }));
  }

  // A success message stays 6 seconds; an error, or the "preparing" message while a
  // download runs, stays until it is replaced or closed. A new message cancels the
  // previous one's timer, so an old timer can't clear a newer message.
  function showNotif(msg: string, type: 'success' | 'error' | 'info') {
    if (notificationTimer.current) {
      clearTimeout(notificationTimer.current);
      notificationTimer.current = null;
    }
    setNotification({ msg, type });
    if (type === 'success') {
      notificationTimer.current = setTimeout(() => {
        setNotification(null);
        notificationTimer.current = null;
      }, 6000);
    }
  }

  function dismissNotif() {
    if (notificationTimer.current) {
      clearTimeout(notificationTimer.current);
      notificationTimer.current = null;
    }
    setNotification(null);
  }

  // ── Download ───────────────────────────────────────────────────────────────
  async function handleDownload(format: string) {
    setDownloading(true);
    setDownloadMenuOpen(false);
    showNotif('Preparing the report. It will download when ready.', 'info');
    try {
      // Build clean filters — only custom filter selections + distributor_code
      // Exclude all hierarchy-internal keys (levels, values, type, division)
      const excludeKeys = new Set<string>();
      if (salesConfig?.levelFilterField) excludeKeys.add(salesConfig.levelFilterField);
      if (salesConfig?.valueFilterField) excludeKeys.add(salesConfig.valueFilterField);
      if (geoConfig?.levelFilterField) excludeKeys.add(geoConfig.levelFilterField);
      if (geoConfig?.valueFilterField) excludeKeys.add(geoConfig.valueFilterField);
      (salesConfig?.hierarchyOrder || []).forEach(l => excludeKeys.add(l));
      geoHierarchyOrder.forEach(l => excludeKeys.add(l));
      excludeKeys.add('distributor_type');
      excludeKeys.add('distributor_division');

      const cleanFilters: Record<string, string[]> = {};
      for (const [key, values] of Object.entries(filters)) {
        if (excludeKeys.has(key)) continue;
        if (values && values.length > 0 && values[0] !== '') {
          cleanFilters[key] = values;
        }
      }

      // Resolve the selected distributor's display name for the {distName} token
      // in a report's downloadFilenameTemplate. The dropdown stores options as
      // "Name (code)"; strip the trailing "(code)" to get just the name.
      const distKey = reportConfig.newDistFilter ? 'distributor_code' : distributorFieldKey;
      const selectedDistCode = distKey ? cleanFilters[distKey]?.[0] : undefined;
      let distributorName: string | undefined;
      if (distKey && selectedDistCode) {
        const opt = optionsMap[distKey]?.find(o => o.value === selectedDistCode);
        if (opt) distributorName = opt.label.replace(/\s*\([^)]*\)\s*$/, '').trim();
      }

      await downloadReport({
        selectedReport: reportConfig,
        filters: cleanFilters,
        dateRangeType: 'daterange',
        fromDate,
        toDate,
        format,
        primaryFilter: null,
        customFilters: customFilters.map(f => f.alias),
        salesDrillDownPath,
        geoDrillDownPath,
        distributorName,
      });
      showNotif('Report downloaded.', 'success');
    } catch (err) {
      showNotif(downloadErrorMessage(err), 'error');
    } finally {
      setDownloading(false);
    }
  }

  // ── Filter chips ───────────────────────────────────────────────────────────
  type Chip = { key: string; label: string; value: string; count?: number; onRemove: () => void };
  const chips: Chip[] = [];

  if (filters['distributor_type']?.length > 0) {
    const v = filters['distributor_type'];
    chips.push({ key: 'distributor_type', label: 'Distributor type', value: v[0], count: v.length > 1 ? v.length - 1 : undefined, onRemove: () => handleMultiFilterChange('distributor_type', []) });
  }
  if (filters['distributor_division']?.length > 0) {
    const v = filters['distributor_division'];
    chips.push({ key: 'distributor_division', label: 'Distributor division', value: v[0], count: v.length > 1 ? v.length - 1 : undefined, onRemove: () => handleMultiFilterChange('distributor_division', []) });
  }
  if (distributorFieldKey && filters[distributorFieldKey]?.length > 0) {
    const v = filters[distributorFieldKey];
    chips.push({ key: 'distributor', label: 'Distributor', value: v[0], count: v.length > 1 ? v.length - 1 : undefined, onRemove: () => handleMultiFilterChange(distributorFieldKey, []) });
  }
  // Geo drill-down chips
  if (geoDrillDownPath.length > 0) {
    const levelGroups = new Map<string, string[]>();
    geoDrillDownPath.forEach(p => {
      const arr = levelGroups.get(p.level) || [];
      arr.push(p.value);
      levelGroups.set(p.level, arr);
    });
    levelGroups.forEach((values, level) => {
      chips.push({ key: `geo_${level}`, label: level, value: values[0], count: values.length > 1 ? values.length - 1 : undefined, onRemove: () => handleGeoResetAll() });
    });
  }

  // Sales drill-down chips
  if (salesDrillDownPath.length > 0) {
    const levelGroups = new Map<string, string[]>();
    salesDrillDownPath.forEach(p => {
      const arr = levelGroups.get(p.level) || [];
      arr.push(p.value);
      levelGroups.set(p.level, arr);
    });
    levelGroups.forEach((values, level) => {
      chips.push({ key: `sales_${level}`, label: level, value: values[0], count: values.length > 1 ? values.length - 1 : undefined, onRemove: () => handleSalesResetAll() });
    });
  }

  const noPreviewText =
    reportConfig.isLiveReport ? 'Live reports cannot be previewed. Kindly download the report to continue.'
    : reportConfig.isPDFReport ? 'PDF reports cannot be previewed. Kindly download the report to continue.'
    : reportConfig.isGSTRReport ? 'GSTR reports cannot be previewed. Kindly download the report to continue.'
    : (reportConfig.reportNames?.length ?? 0) > 0 ? 'Multi-report downloads cannot be previewed. Kindly download the reports to continue.'
    : 'This report cannot be previewed. Kindly download the report to continue.';

  return (
    <div className="sc-report-page">
      {notification && (
        <div
          className={`sc-notification ${notification.type}`}
          role={notification.type === 'error' ? 'alert' : 'status'}
        >
          <span className="sc-notification-msg">{notification.msg}</span>
          <button type="button" className="sc-notification-close" aria-label="Close message" onClick={dismissNotif}>
            ×
          </button>
        </div>
      )}

      {/* ── Row 1: Back + Title + Date picker ── */}
      <div className="sc-report-header">
        <div className="sc-report-header-left">
          <button className="sc-back-btn" onClick={onBack} title="Back">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>
            </svg>
          </button>
          <div className="sc-report-title-wrap" ref={reportDropdownRef}>
            <div className="sc-report-title" onClick={() => { if (reportCards?.length) { setReportDropdownOpen(v => !v); setReportSearch(''); } }}>
              <h1>{reportConfig.name}</h1>
              <span className={`sc-title-chevron${reportDropdownOpen ? ' open' : ''}`}>
                {reportDropdownOpen ? '▴' : '▾'}
              </span>
            </div>
            {reportDropdownOpen && reportCards && onSelectReport && (() => {
              const searchFiltered = reportSearch.trim()
                ? reportCards.filter(c => c.name.toLowerCase().includes(reportSearch.toLowerCase()))
                : reportCards;
              const groups = searchFiltered.reduce<Record<string, newReportConfig[]>>((acc, card) => {
                const type = card.type || 'Reports';
                if (!acc[type]) acc[type] = [];
                acc[type].push(card);
                return acc;
              }, {});
              return (
                <div className="sc-report-switcher">
                  <div className="sc-report-switcher-header">
                    <span className="sc-report-switcher-label">Reports – {reportConfig.name}</span>
                  </div>
                  <div className="sc-report-switcher-list">
                    {Object.entries(groups).map(([groupName, reports]) => {
                      const isExpanded = expandedGroups[groupName] !== false;
                      return (
                        <div key={groupName} className="sc-report-switcher-group">
                          <div className="sc-report-switcher-group-header" onClick={() => setExpandedGroups(prev => ({ ...prev, [groupName]: !isExpanded }))}>
                            <span className="sc-report-switcher-group-name">{groupName}</span>
                            <span className={`sc-report-switcher-group-chevron${isExpanded ? ' open' : ''}`}>
                              {isExpanded ? '▴' : '▾'}
                            </span>
                          </div>
                          {isExpanded && reports.map(r => (
                            <div
                              key={r.id}
                              className={`sc-report-switcher-item${r.id === reportConfig.id ? ' active' : ''}`}
                              onClick={() => { onSelectReport(r); setReportDropdownOpen(false); setReportSearch(''); }}
                            >
                              <span className="sc-report-switcher-dash">–</span>
                              <span>{r.name}</span>
                            </div>
                          ))}
                        </div>
                      );
                    })}
                    {Object.keys(groups).length === 0 && (
                      <div className="sc-report-switcher-empty">No reports found</div>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
        <div className="sc-report-header-right">
          {reportConfig.dateRangeFilter && (
            <div className="sc-date-wrap">
              <span className="sc-date-range-label">{useMonthPicker ? 'Month & Year' : 'Date Range'}</span>
              <span className="sc-date-range-asterisk">*</span>
              {useMonthPicker ? (
                <GSTRMonthYearPicker key={dateFilterKey}
                  selectedMonth={fromDate ? fromDate.month() : null}
                  selectedYear={fromDate ? fromDate.year() : null}
                  onChange={(m, y) => { setFromDate(dayjs().year(y).month(m).startOf('month')); setToDate(dayjs().year(y).month(m).endOf('month')); }}
                  yearsRange={reportConfig.gstrYearsRange ?? 3}
                  monthOffsetCount={reportConfig.monthOffsetCount} />
              ) : (
                <NewDateFilter key={dateFilterKey} fromDate={fromDate} toDate={toDate}
                  onFromChange={(d) => { datePickedByUser.current = true; setFromDate(d); }}
                  onToChange={(d) => { datePickedByUser.current = true; setToDate(d); }}
                  dateRangeAllowed={reportConfig.dateRangeAllowed}
                  dateOffsetDays={reportConfig.dateOffsetDays} />
              )}
            </div>
          )}
        </div>
      </div>

      {/* ── Row 2: TopFilterBar + Preview + Download ── */}
      <div className="sc-filter-bar-row">
        <div className="sc-filter-bar-flex">
          {!isDistributorView && (
            <TopFilterBar
              selectedReport={reportConfig}
              distributorTypeOptions={optionsMap['distributor_type'] || []}
              distributorDivisionOptions={optionsMap['distributor_division'] || []}
              selectedTypes={filters['distributor_type'] || []}
              selectedDivisions={filters['distributor_division'] || []}
              onTypeChange={values => handleMultiFilterChange('distributor_type', values)}
              onDivisionChange={values => handleMultiFilterChange('distributor_division', values)}
              distributorSource={distributorSource}
              onDistributorSourceChange={handleDistributorSourceChange}
              geoEnabled={geoEnabled}
              geoDisabled={!isGeoActive}
              geoChildren={
                <GeographicalHierarchyFilter
                  selectedReport={reportConfig}
                  filters={filters}
                  optionsMap={optionsMap}
                  loadingMap={loadingMap}
                  onLevelChange={handleGeoLevelChange}
                  onValueChange={handleGeoValueChange}
                  onLoadLevels={loadGeographicalLevels}
                  onNextLevel={handleGeoNextLevel}
                  onResetAll={handleGeoResetAll}
                />
              }
              isHierarchySyncing={isHierarchySyncing}
              salesEnabled={salesEnabled}
              salesDisabled={!isSalesActive}
              salesChildren={
                <SalesHierarchyFilter
                  selectedReport={reportConfig}
                  filters={filters}
                  optionsMap={optionsMap}
                  loadingMap={loadingMap}
                  onLevelChange={handleSalesLevelChange}
                  onValueChange={handleSalesValueChange}
                  onLoadLevels={loadSalesLevels}
                  onNextLevel={handleSalesNextLevel}
                  onResetAll={handleSalesResetAll}
                />
              }
              distributorOptions={distributorFieldKey ? (optionsMap[distributorFieldKey] || []) : []}
              selectedDistributors={distributorFieldKey ? (filters[distributorFieldKey] || []) : []}
              onDistributorChange={values => distributorFieldKey && handleMultiFilterChange(distributorFieldKey, values)}
              distributorLoading={distributorFieldKey ? (loadingMap[distributorFieldKey] || false) : false}
              onDistributorOpen={() => distributorFieldKey && loadDistributorOptions(distributorFieldKey)}
              showDistributorFilter={!!distConfig?.enabled && !isDistributorView && !reportConfig.newDistFilter}
              onGeoDropdownClose={handleGeoDropdownClose}
              onSalesDropdownClose={handleSalesDropdownClose}
              onReset={handleReset}
            />
          )}
        </div>
        <div className="sc-filter-actions">
          {!noPreview && (
            <button className="sc-btn-preview" onClick={() => setShowPreview(true)} disabled={isPreviewDisabled}>Preview</button>
          )}
          <div className="sc-download-wrap" ref={downloadMenuRef}>
            <button className="sc-btn-download" onClick={() => !downloading && setDownloadMenuOpen(v => !v)} disabled={downloading || isDownloadDisabled}>
              {downloading ? (<><span className="sc-download-spinner" />Downloading...</>) : (
                <><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>Download</>
              )}
            </button>
            {downloadMenuOpen && !downloading && (
              <div className="sc-download-menu">
                {reportConfig.isPDFReport ? (
                  <div className="sc-download-menu-item" onClick={() => handleDownload('pdf')}>PDF</div>
                ) : reportConfig.isGSTRReport || reportConfig.customDownload ? (
                  <div className="sc-download-menu-item" onClick={() => handleDownload('xlsx')}>XLS</div>
                ) : (<>
                  {showCsvOption && (
                    <div className="sc-download-menu-item" onClick={() => handleDownload('csv')}>CSV</div>
                  )}
                  {showExcelOption && (
                    <div className="sc-download-menu-item" onClick={() => handleDownload('xlsx')}>XLS</div>
                  )}
                </>)}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Row 3: Filter chips ── */}
      {chips.length > 0 && (
        <div className="sc-filter-chips">
          {chips.map(chip => (
            <span key={chip.key} className="sc-chip">
              <span className="sc-chip-key">{chip.label}: </span>
              <strong>{chip.value || '--'}</strong>
              {chip.count !== undefined && chip.count > 0 && ` +${chip.count}`}
              <span className="sc-chip-remove" onClick={chip.onRemove}>×</span>
            </span>
          ))}
        </div>
      )}

      {/* ── Row 4: Preview ── */}
      <div className="sc-report-content">
        <MdmReportsPreview
          reportConfig={reportConfig}
          filters={filters}
          fromDate={fromDate}
          toDate={toDate}
          salesDrillDownPath={salesDrillDownPath}
          geoDrillDownPath={geoDrillDownPath}
          primaryFilter={null}
          customFilters={customFilters}
          showPreview={showPreview && !noPreview}
          noPreviewText={noPreviewText}
          isNoPreviewReport={noPreview}
          optionsMap={optionsMap}
          loadingMap={loadingMap}
          onFilterChange={handleMultiFilterChange}
          onFilterOpen={handleFilterOpen}
          searchTextMap={searchTextMap}
          onFilterInputChange={handleFilterInputChange}
          showCustomFilterReset={isDistributorView}
          onCustomFilterReset={handleCustomFilterReset}
          customFiltersLoading={customFiltersLoading}
        />
      </div>
    </div>
  );
}
