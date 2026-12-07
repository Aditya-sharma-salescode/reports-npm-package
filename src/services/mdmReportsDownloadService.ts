import dayjs, { type Dayjs } from 'dayjs';
import {
  submitLiveReportAsync,
  submitSnapshotReportAsync,
  pollAsyncReport,
  fetchLocationUsers,
  fetchChildrenUsers,
  appendFilename,
} from './reportsDataService';
import { hostGet, hostPost, fetchAndDownloadReport } from './networkService';
import { getAuthContext, getTenantId } from '../config/auth';
import { defaultDistributorScope, isUserDistributorScoped, withUserNameScope } from '../utils/distributorScope';
import { applyCustomPayloadToMap, buildDownloadFilename } from '../types/mdmReportsUtils';
import type { DownloadParams, DrillDownPathItem } from './types';

// ─── Date conversion helpers ───────────────────────────────────────────────────

function toUtcDateString(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

function convertDayjsStartDateToUtcString(date: Dayjs): string {
  const localStart = new Date(date.year(), date.month(), date.date(), 0, 0, 0);
  return toUtcDateString(localStart);
}

function convertDayjsEndDateToUtcString(date: Dayjs): string {
  const localEnd = new Date(date.year(), date.month(), date.date(), 23, 59, 59);
  return toUtcDateString(localEnd);
}

// Snapshot downloads expect the ISO "T...Z" boundary (e.g. 2026-03-23T18:30:00Z)
// instead of the space-separated "YYYY-MM-DD HH:mm:ss" the other download types use.
// Same local-day → UTC conversion as above, only the output format differs.
function toUtcIsoString(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function convertDayjsStartDateToUtcIsoString(date: Dayjs): string {
  const localStart = new Date(date.year(), date.month(), date.date(), 0, 0, 0);
  return toUtcIsoString(localStart);
}

function convertDayjsEndDateToUtcIsoString(date: Dayjs): string {
  const localEnd = new Date(date.year(), date.month(), date.date(), 23, 59, 59);
  return toUtcIsoString(localEnd);
}

// ─── Browser download trigger ──────────────────────────────────────────────────

function triggerBrowserDownload(blob: Blob, reportName: string, format: string, filename?: string) {
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename ?? `${reportName}_${dayjs().format('YYYY-MM-DD')}.${format.toLowerCase()}`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.URL.revokeObjectURL(url);
}

// ─── Task-based download polling ───────────────────────────────────────────────

const TASK_POLL_INTERVAL_MS = 5000;
const TASK_POLL_TIMEOUT_MS = 20 * 60 * 1000;

async function pollTaskAndDownload(taskId: string): Promise<void> {
  const startedAt = Date.now();

  while (true) {
    if (Date.now() - startedAt > TASK_POLL_TIMEOUT_MS) {
      throw new Error('Report generation timed out');
    }

    const response = await hostGet(`/tasks/${taskId}`);
    const feature = response.data?.features?.[0];
    const status: string = (feature?.status ?? '').toLowerCase();
    const fileKeys: string[] = feature?.attributes?.fileKeys ?? [];

    if (status === 'success') {
      for (const fileKey of fileKeys) {
        await fetchAndDownloadReport(fileKey);
      }
      return;
    }
    if (status === 'failure') {
      throw new Error('Report generation failed');
    }

    await new Promise(r => setTimeout(r, TASK_POLL_INTERVAL_MS));
  }
}

// ─── Filter / location / user builders ────────────────────────────────────────

export function buildLocationFilters(
  geoDrillDownPath: DrillDownPathItem[]
): { level: string; value: string }[] {
  const map = new Map<string, string>();
  for (const item of geoDrillDownPath) {
    map.set(item.level, item.value);
  }
  return Array.from(map.entries()).map(([level, value]) => ({ level, value }));
}

export function buildUserFilters(
  salesDrillDownPath: DrillDownPathItem[],
  hierarchyOrder: string[]
): { userId: string; direct: boolean }[] {
  const supplierLevel = hierarchyOrder[hierarchyOrder.length - 1];
  return salesDrillDownPath.map((item) => ({
    userId: item.value,
    direct: item.level === supplierLevel,
  }));
}

async function collectDistributorCodes(params: DownloadParams): Promise<string[]> {
  const { selectedReport, filters, primaryFilter, salesDrillDownPath, geoDrillDownPath } = params;

  // newDistFilter: the single-select Distributor dropdown is an explicit user
  // choice, so it wins over any hierarchy-derived codes regardless of
  // primaryFilter. Empty selection falls through to the normal logic below.
  if (selectedReport.newDistFilter) {
    const picked = filters['distributor_code'] ?? [];
    if (picked.length > 0 && picked[0] !== '') return picked;
  }

  // No primary filter set — fall back to direct distributor selection or the
  // session's own default scope (shared with the preview and filter-value paths).
  if (!primaryFilter) {
    const directCodes = filters['distributor_code'] ?? [];
    if (directCodes.length > 0) return directCodes;
    return await defaultDistributorScope(selectedReport);
  }

  if (primaryFilter === 'distributor') {
    return filters['distributor_code'] ?? [];
  }

  if (primaryFilter === 'sales' && salesDrillDownPath && salesDrillDownPath.length > 0) {
    const hierarchyOrder = selectedReport.salesHierarchyFilter?.hierarchyOrder ?? [];
    const supplierLevel = hierarchyOrder[hierarchyOrder.length - 1];
    const deepest = salesDrillDownPath[salesDrillDownPath.length - 1];
    if (!deepest) return [];

    if (deepest.level === supplierLevel) {
      return [deepest.value];
    }

    // Fetch children at supplier level
    const children = await fetchChildrenUsers(deepest.value, supplierLevel);
    return children.map((u) => u.loginId);
  }

  if (primaryFilter === 'geographical' && geoDrillDownPath && geoDrillDownPath.length > 0) {
    const deepest = geoDrillDownPath[geoDrillDownPath.length - 1];
    if (!deepest) return [];
    const users = await fetchLocationUsers(deepest.level, deepest.value, 'supplier');
    return users.map((u) => u.loginId);
  }

  return [];
}

function buildFiltersMap(
  params: DownloadParams,
  distributorCodes: string[]
): Record<string, string[]> {
  const { selectedReport, filters } = params;
  const map: Record<string, string[]> = {};

  if (distributorCodes.length > 0) {
    // newDistFilter reports expect the camelCase key in the download payload;
    // every other report keeps the snake_case key its API already accepts.
    const distributorKey = selectedReport.newDistFilter ? 'distributorCode' : 'distributor_code';
    map[distributorKey] = distributorCodes;
  }

  // Keys to exclude: hierarchy level fields, all hierarchy level names, distributor field
  const excludeKeys = new Set<string>();

  // Exclude level filter field keys
  if (selectedReport.salesHierarchyFilter?.levelFilterField)
    excludeKeys.add(selectedReport.salesHierarchyFilter.levelFilterField);
  if (selectedReport.salesHierarchyFilter?.valueFilterField)
    excludeKeys.add(selectedReport.salesHierarchyFilter.valueFilterField);
  if (selectedReport.geographicalHierarchyFilter?.levelFilterField)
    excludeKeys.add(selectedReport.geographicalHierarchyFilter.levelFilterField);
  if (selectedReport.geographicalHierarchyFilter?.valueFilterField)
    excludeKeys.add(selectedReport.geographicalHierarchyFilter.valueFilterField);

  // Exclude all individual hierarchy level names (e.g., saleshead, nsm, rsm, etc.)
  if (selectedReport.salesHierarchyFilter?.hierarchyOrder) {
    selectedReport.salesHierarchyFilter.hierarchyOrder.forEach(level => excludeKeys.add(level));
  }
  // Exclude geo hierarchy level names (dynamic — from API)
  if (selectedReport.geographicalHierarchyFilter?.hierarchyOrder) {
    selectedReport.geographicalHierarchyFilter.hierarchyOrder.forEach(level => excludeKeys.add(level));
  }

  // Exclude distributor field key (handled separately as distributor_code above)
  if (selectedReport.distributorFilter?.field)
    excludeKeys.add(selectedReport.distributorFilter.field);

  // Exclude distributor_type and distributor_division (internal filter state)
  excludeKeys.add('distributor_type');
  excludeKeys.add('distributor_division');
  excludeKeys.add('distributor_code');
  excludeKeys.add('distributorCode');

  // Exclude merged filter source aliases
  for (const sources of Object.values(selectedReport.mergedFilters ?? {})) {
    for (const src of sources) {
      excludeKeys.add(src.alias);
    }
  }

  // Only include custom filter selections and relevant non-hierarchy keys
  for (const [key, values] of Object.entries(filters)) {
    if (excludeKeys.has(key)) continue;
    if (values && values.length > 0 && values[0] !== '') {
      map[key] = values;
    }
  }

  // Hardcoded values from config — injected regardless of exclusion rules
  applyCustomPayloadToMap(map, selectedReport.sendCustomPayload);

  // The session's login id, when the report asks for it — applied here so every
  // download branch (live, snapshot, PDF, GSTR, custom) carries it.
  withUserNameScope(map, selectedReport);

  return map;
}

// ─── Main download orchestrator ────────────────────────────────────────────────

export async function downloadReport(params: DownloadParams): Promise<void> {
  const { selectedReport, dateRangeType, fromDate, toDate, period, year, format } = params;
  const { loginId } = getAuthContext();
  const lob = getTenantId();

  // Only send a date range when the report has the date filter enabled.
  // When dateRangeFilter is false/absent, no date picker is shown and the
  // dates default to today — sending that would apply an unintended filter.
  const includeDateRange = selectedReport.dateRangeFilter === true;
  const startDate = includeDateRange ? convertDayjsStartDateToUtcString(fromDate) : undefined;
  const endDate = includeDateRange ? convertDayjsEndDateToUtcString(toDate) : undefined;
  // Snapshot download uses the ISO "T...Z" boundary format; other types keep the
  // space-separated strings above.
  const snapshotStartDate = includeDateRange ? convertDayjsStartDateToUtcIsoString(fromDate) : undefined;
  const snapshotEndDate = includeDateRange ? convertDayjsEndDateToUtcIsoString(toDate) : undefined;

  let distributorCodes = await collectDistributorCodes(params);
  // A session scoped to its own distributors never downloads unscoped, whichever primary filter
  // left the codes empty.
  if (distributorCodes.length === 0 && isUserDistributorScoped(params.selectedReport)) {
    distributorCodes = await defaultDistributorScope(params.selectedReport);
  }
  const filtersMap = buildFiltersMap(params, distributorCodes);

  // Config-driven download filename. Only produced when the report defines a
  // downloadFilenameTemplate; otherwise undefined and every request keeps its
  // existing URL / default browser filename. Month & year come from the selected
  // period (fromDate), distId from the picked distributor code, distName from the
  // resolved display name passed by the UI.
  const desiredFilename =
    buildDownloadFilename(
      selectedReport.downloadFilenameTemplate,
      {
        month: fromDate.format('MMMM'),
        monthNum: fromDate.format('MM'),
        year: fromDate.format('YYYY'),
        distId: distributorCodes[0],
        distName: params.distributorName,
      },
      format
    ) ?? undefined;

  // When isDistributorView + disableValidation, suppress filtersMap unless custom filters have values.
  // Never for a session scoped to its own distributors: that would drop the scope and download
  // every distributor's rows.
  const hasCustomFilterValues = params.customFilters.some(
    alias => (params.filters[alias]?.length ?? 0) > 0
  );
  const hasCustomPayload = (selectedReport.sendCustomPayload?.length ?? 0) > 0;
  const suppressFilters =
    !isUserDistributorScoped(selectedReport) &&
    selectedReport.isDistributorView === true &&
    selectedReport.disableValidation === true &&
    !hasCustomFilterValues &&
    !hasCustomPayload;
  const effectiveFiltersMap = suppressFilters ? undefined : filtersMap;

  // Build distributor filter for hierarchy-based filtering (when no direct distributor_code)
  const useHierarchyDistributorFilter =
    (params.primaryFilter === 'sales' || params.primaryFilter === 'geographical') &&
    distributorCodes.length === 0;

  const locationFilters =
    params.geoDrillDownPath && params.geoDrillDownPath.length > 0
      ? buildLocationFilters(params.geoDrillDownPath)
      : undefined;

  const hierarchyOrder = selectedReport.salesHierarchyFilter?.hierarchyOrder ?? [];
  const userFilters =
    params.salesDrillDownPath && params.salesDrillDownPath.length > 0
      ? buildUserFilters(params.salesDrillDownPath, hierarchyOrder)
      : undefined;

  const distributorFilter =
    useHierarchyDistributorFilter && (locationFilters?.length || userFilters?.length)
      ? {
          ...(locationFilters?.length ? { locationFilters } : {}),
          ...(userFilters?.length ? { userFilters } : {}),
        }
      : undefined;

  // A report can name several datasets to pull in one request. When it does the
  // payload carries `reportNames` in place of the single-report key.
  const reportNames = selectedReport.reportNames?.filter(n => n && n.trim()) ?? [];
  const isMultiReport = reportNames.length > 0;

  // ── Live report ──────────────────────────────────────────────────────────────
  if (selectedReport.isLiveReport) {
    const livePayload = {
      ...(isMultiReport
        ? { reportNames }
        : { configName: selectedReport.reportName }),
      dateRange:
        startDate && endDate && dateRangeType === 'daterange'
          ? { startDate, endDate }
          : undefined,
      period: dateRangeType === 'period' ? period : undefined,
      year: dateRangeType === 'period' ? year : undefined,
      ...(effectiveFiltersMap !== undefined ? { filters: { map: effectiveFiltersMap, ...(params.pf ? { pf: params.pf } : {}) } } : {}),
      ...(distributorFilter ? { distributorFilter } : {}),
      ...(selectedReport.multiSheet === true ? { multiSheet: true } : {}),
      ...(selectedReport.fullAllow === true ? { fullAllow: true } : {}),
      format,
    };
    const runId = await submitLiveReportAsync(livePayload, desiredFilename);
    const blob = await pollAsyncReport(runId);
    triggerBrowserDownload(blob, selectedReport.reportName, format, desiredFilename);
    return;
  }

  // ── PDF report ───────────────────────────────────────────────────────────────
  if (selectedReport.isPDFReport) {
    const payload = {
      attributes: {
        name: selectedReport.reportName,
        format,
        loggedInUserName: loginId,
        ...(startDate && endDate ? { fromDate: startDate, toDate: endDate } : {}),
        ...(effectiveFiltersMap !== undefined ? { filters: { map: effectiveFiltersMap } } : {}),
      },
      lob,
    };
    const response = await hostPost(
      appendFilename('/tasks/types/batchInvoicePdf/execute', desiredFilename),
      payload
    );
    const taskId: string = response.data?.features?.[0]?.id;
    if (!taskId) throw new Error('Task ID not returned');
    await pollTaskAndDownload(taskId);
    return;
  }

  // ── Custom download ──────────────────────────────────────────────────────────
  if (selectedReport.customDownload) {
    const metadata: Record<string, string> = {};
    if (selectedReport.sendMetadata && selectedReport.metadataFields) {
      for (const field of selectedReport.metadataFields) {
        if (params.optionsMap?.[field]) {
          metadata[field] = params.optionsMap[field]
            .map((o) => o.value)
            .join(',');
        }
      }
    }

    const payload = {
      attributes: {
        name: selectedReport.reportName,
        format,
        ...(effectiveFiltersMap !== undefined ? { filters: { map: effectiveFiltersMap } } : {}),
        ...(startDate && endDate ? { fromDate: startDate, toDate: endDate } : {}),
        ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
      },
      lob,
    };
    const response = await hostPost(
      appendFilename('/tasks/types/ExcelerExecutor/execute?source=portal', desiredFilename),
      payload
    );
    const taskId: string = response.data?.features?.[0]?.id;
    if (!taskId) throw new Error('Task ID not returned');
    await pollTaskAndDownload(taskId);
    return;
  }

  // ── Snapshot report (default) ─────────────────────────────────────────────────
  // When a filters map is sent, it scopes the download — fullAllow is omitted.
  // Otherwise (no filters) request the full dataset via fullAllow.
  const hasFiltersMap =
    effectiveFiltersMap !== undefined && Object.keys(effectiveFiltersMap).length > 0;
  const snapshotPayload = {
    ...(isMultiReport
      ? { reportNames }
      : { reportName: selectedReport.reportName }),
    ...(hasFiltersMap ? { filters: { map: effectiveFiltersMap, ...(params.pf ? { pf: params.pf } : {}) } } : {}),
    ...(snapshotStartDate && snapshotEndDate
      ? { dateRange: { startDate: snapshotStartDate, endDate: snapshotEndDate } }
      : {}),
    format,
    ...(distributorFilter ? { distributorFilter } : {}),
    ...(selectedReport.multiSheet === true ? { multiSheet: true } : {}),
    ...(hasFiltersMap ? {} : { fullAllow: true }),
  };
  const runId = await submitSnapshotReportAsync(snapshotPayload, desiredFilename);
  const blob = await pollAsyncReport(runId);
  triggerBrowserDownload(blob, selectedReport.reportName, format, desiredFilename);
}
