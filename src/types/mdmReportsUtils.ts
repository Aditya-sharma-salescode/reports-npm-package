// ─── Core config type — one entry per report card ─────────────────────────────

export interface newReportConfig {
  reportDesignation?: string;
  filterReportName?: string;
  id: string;
  name: string;
  type?: string;
  getAPI: string;
  reportName: string;
  /**
   * Download several reports in one request. When set (non-empty), the snapshot
   * and live download payloads send `reportNames: [...]` instead of the single
   * `reportName` / `configName`, and the Preview button is hidden — a preview
   * can only render one report's rows.
   */
  reportNames?: string[];
  description: string;
  /**
   * Render `description` under the report name on its tile. Off by default —
   * the description has always been search-only, so showing it everywhere would
   * change the look of existing dashboards.
   */
  showDescription?: boolean;
  templateUrl: string;
  filterConfiguration?: ReportTableConfiguration;
  salesHierarchyFilter?: SalesHierarchyFilter;
  geographicalHierarchyFilter?: GeographicalHierarchyFilter;
  distributorFilter?: DistributorFilterConfig;
  mandatory?: boolean;
  dateRangeFilter?: boolean;
  newDateFormat?: boolean;
  periodFilter?: boolean;
  isDistributorView: boolean;
  showDistributorType?: boolean;
  showDistributorDivision?: boolean;
  shouldShowCustomFilters?: boolean;
  /**
   * Show the rows-per-page selector under the preview table. Defaults to true;
   * set false to pin the preview to its default page size and hide the control
   * (a kill switch if the per-page fetching misbehaves for a report).
   */
  showRowsPerPage?: boolean;
  columnsToHide?: string[];
  filtersToHide?: string[];
  /**
   * Custom filter aliases that should only allow one option at a time, e.g.
   * ["distributor_code", "state"]. Listed filters render as radios instead of
   * checkboxes and picking an option replaces the previous selection. The value
   * is still carried as a one-element array, so payloads are unchanged.
   */
  singleSelectFilters?: string[];
  /**
   * When true, a single-select Distributor dropdown is shown alongside the
   * report's custom filters, sourced from the host `/distributors` endpoint
   * (all distributors, not just parent DTs — see EMAMI-2054). Its selection is
   * sent as `distributor_code` like any other custom filter.
   */
  newDistFilter?: boolean;
  isLiveReport?: boolean;
  mergedFilters?: Record<string, MergedFilterSource[]>;
  showLast7DaysFilter?: boolean;
  showLast3MonthsFilter?: boolean;
  shouldShowCustomDateFilter?: boolean;
  isPDFReport?: boolean;
  /** e.g. "1 week" | "4 days" | "5 months" | "1 year" */
  dateRangeAllowed?: string;
  /**
   * Latest selectable day, counted back from today. 0 (or absent) allows today;
   * 1 stops at yesterday (n-1), 2 at the day before, and so on. Use this for
   * reports whose data is only complete once the day has closed.
   */
  dateOffsetDays?: number;
  isGSTRReport?: boolean;
  /**
   * Restricts the generic download menu to a single format. When neither is set
   * (or both are), both CSV and XLS are offered. Reports with their own forced
   * format — isPDFReport, isGSTRReport, customDownload — ignore both flags.
   */
  isExcelOnly?: boolean;
  isCSVOnly?: boolean;
  gstrYearsRange?: number;
  /**
   * Shows the month/year picker instead of the date-range picker, the same UI
   * GSTR reports get, without any of isGSTRReport's other behaviour (no-preview,
   * forced XLS, single-select distributor). The selected month is still sent as
   * a from/to date range covering that whole month.
   */
  monthLevelFilter?: boolean;
  /**
   * Latest selectable month in the month/year picker, counted back from the
   * current month. 0 (or absent) allows the current month; 1 stops at last
   * month — for reports whose data is only complete once the month has closed.
   * Mirrors `dateOffsetDays` on the date-range filter.
   */
  monthOffsetCount?: number;
  customDownload?: boolean;
  customDateRangeAllowed?: string;
  showAdditionalFilters?: boolean;
  sendMetadata?: boolean;
  metadataFields?: string[];
  disableValidation?: boolean;
  /**
   * Scopes the report to the signed-in user's own distributors when the session
   * is a SUPERVISOR or MANAGER (ASO / ASM / RSM). The list is the host
   * `/distributors` response, which the backend narrows to the distributors
   * below that user in the sales hierarchy. With no distributor picked, every
   * preview, filter-values and download request carries that list as
   * `distributor_code`, and a user with no distributors gets no rows rather than
   * every distributor's. Takes precedence over `disableValidation` for those
   * sessions; other sessions are unaffected. Set it only on reports whose data
   * has a `distributor_code` filter field: the datastream rejects unknown keys.
   */
  scopeToUserDistributors?: boolean;
  /**
   * Sends the signed-in user's login id with every search, preview,
   * filter-values and download request, the same way `distributor_code` is
   * sent. The value IS the API field name the id is sent under — e.g.
   * `"supervisor"` sends `supervisor: ["<loginId>"]`. Absent or empty sends
   * nothing.
   *
   * The field name doubles as the switch, so a report can never ask for the
   * value without saying which key it belongs under.
   *
   * The login id is whatever the session resolves to — the host's authContext,
   * the LOGIN_ID cookie, or the access token's `username` claim. Set it only on
   * reports whose data has that filter field: the datastream rejects unknown
   * keys.
   */
  sendUserName?: string;
  /**
   * Limits `sendUserName` to sessions of these org types (case ignored), e.g.
   * `["SUPERVISOR"]`: a supervisor's requests carry its login id, an admin's
   * (SYSTEM) carry none and see every row. Absent or empty keeps the old
   * behaviour: every session sends it. The org type is the session's own
   * (`getOrgType`: the token's `org_type` first).
   */
  sendUserNameOrgTypes?: string[];
  /**
   * Per-session overrides of this report's config, keyed by a session role
   * (e.g. "TENANT_ADMIN") or org type ("SUPERVISOR", "SALESREP", "SYSTEM"…),
   * case ignored; roles are tried before the org type and the first match wins.
   * Each key an entry names replaces the base value whole — a list such as
   * `columnsToHide` is replaced, not merged. A session that matches no key gets
   * the report exactly as configured above.
   *   e.g. { "SUPERVISOR": { "sendUserName": "supervisor", "columnsToHide": ["margin"] } }
   */
  orgTypeOverrides?: Record<string, Partial<Omit<newReportConfig, 'id' | 'reportName' | 'orgTypeOverrides'>>>;
  fullAllow?: boolean;
  /**
   * When true, `multiSheet: true` is sent in the download payload, asking the
   * backend to split the report across multiple sheets in the generated file.
   */
  multiSheet?: boolean;
  /**
   * Hardcoded filter values injected into every search, preview, filter-values
   * and download request for this report. Each entry names the API field and
   * the value(s) to send.
   *   e.g. [{ field: "company", values: ["britannia"] }]
   * On search/preview/filter-values these go in as top-level comma-separated
   * keys (`company: "britannia"`); on download they go into `filters.map`
   * (`company: ["britannia"]`).
   */
  sendCustomPayload?: CustomPayloadEntry[];
  /**
   * When true, the `x-parent-tenant-id` header is sent on this report's
   * datastream requests (search, filter-values, preview, download), using
   * `parentHeaderValue` as its value. When false/absent, the header is omitted.
   */
  sendParentHeader?: boolean;
  /** Value for the `x-parent-tenant-id` header, e.g. "digivyapar". Only used when sendParentHeader is true. */
  parentHeaderValue?: string;
  /**
   * When set, the download request appends `?filename=<name>` so the backend
   * names the generated file (and the browser saves it under the same name).
   * The template is filled in at download time from these tokens:
   *   {month}    → full month name of the selected period, e.g. "September"
   *   {monthNum} → 2-digit month number, e.g. "09"
   *   {year}     → 4-digit year, e.g. "2026"
   *   {distId}   → selected distributor code, e.g. "AUT_DIST_CCD"
   *   {distName} → selected distributor display name, e.g. "AUT Outlet Dual"
   * Unknown tokens resolve to empty. The chosen format's extension is appended
   * automatically, so the template should NOT include it.
   *   "GSTR1_{month}_{distId}"           → "GSTR1_September_AUT_DIST_CCD.xlsx"
   *   "GSTR2_{month}_{distId}"           → "GSTR2_September_AUT_DIST_CCD.xlsx"
   *   "GSTR3B_{distName}_{month}_{year}" → "GSTR3B_AUT Outlet Dual_September_2026.xlsx"
   */
  downloadFilenameTemplate?: string;
}

export interface CustomPayloadEntry {
  /** Target API field name, e.g. "company" */
  field: string;
  /** Hardcoded value(s) for the field, e.g. ["britannia"] */
  values: string[];
}

// ─── Custom payload helpers ────────────────────────────────────────────────────

/**
 * Apply hardcoded `sendCustomPayload` entries onto a filters map as arrays.
 * Used by the download path (`filters.map`) and the filter-values path.
 * Mutates and returns `map`. Entries with empty values are skipped.
 */
export function applyCustomPayloadToMap(
  map: Record<string, string[]>,
  entries?: CustomPayloadEntry[]
): Record<string, string[]> {
  if (!entries) return map;
  for (const { field, values } of entries) {
    if (field && values && values.length > 0) {
      map[field] = values;
    }
  }
  return map;
}

/**
 * Apply hardcoded `sendCustomPayload` entries as top-level comma-separated
 * keys. Used by the search/preview path (`{ company: "britannia" }`).
 * Mutates and returns `target`. Entries with empty values are skipped.
 */
export function applyCustomPayloadCommaSeparated(
  target: Record<string, string>,
  entries?: CustomPayloadEntry[]
): Record<string, string> {
  if (!entries) return target;
  for (const { field, values } of entries) {
    if (field && values && values.length > 0) {
      target[field] = values.join(',');
    }
  }
  return target;
}

// ─── Download filename template ────────────────────────────────────────────────

export interface DownloadFilenameTokens {
  /** Full month name, e.g. "September" */
  month?: string;
  /** 2-digit month number, e.g. "09" */
  monthNum?: string;
  /** 4-digit year, e.g. "2026" */
  year?: string;
  /** Selected distributor code, e.g. "AUT_DIST_CCD" */
  distId?: string;
  /** Selected distributor display name, e.g. "AUT Outlet Dual" */
  distName?: string;
}

/**
 * Fills a `downloadFilenameTemplate` with the given tokens and appends the
 * format extension (e.g. ".xlsx"). Unknown tokens resolve to empty strings.
 * Returns null when the template is empty/absent. The result is NOT URL-encoded
 * — callers append it to `?filename=` and must encode it there.
 */
export function buildDownloadFilename(
  template: string | undefined,
  tokens: DownloadFilenameTokens,
  format: string
): string | null {
  if (!template) return null;
  const filled = template
    .replace(/\{month\}/g, tokens.month ?? '')
    .replace(/\{monthNum\}/g, tokens.monthNum ?? '')
    .replace(/\{year\}/g, tokens.year ?? '')
    .replace(/\{distId\}/g, tokens.distId ?? '')
    .replace(/\{distName\}/g, tokens.distName ?? '');
  const ext = format ? format.toLowerCase() : '';
  return ext ? `${filled}.${ext}` : filled;
}

// ─── Filter & column configuration ────────────────────────────────────────────

export interface ReportColumnConfig {
  columnName: string;
  id: string;
  label: string;
  mandatory: boolean;
  showInTable: boolean;
  tableField: string;
}

export interface ReportTableConfiguration {
  columns: ReportColumnConfig[];
}

// ─── Hierarchy filter configs ──────────────────────────────────────────────────

export interface SalesHierarchyFilter {
  enabled: boolean;
  levelFilterLabel: string;
  levelFilterField: string;
  valueFilterLabel: string;
  valueFilterField: string;
  /** e.g. ["saleshead", "nsm", "asm", "rsm", "ase", "sde", "supplier"] */
  hierarchyOrder?: string[];
  hierarchyMap?: Record<string, string[]>;
  rootLevels?: string[];
}

export interface GeographicalHierarchyFilter {
  enabled: boolean;
  levelFilterLabel: string;
  levelFilterField: string;
  valueFilterLabel: string;
  valueFilterField: string;
  /** e.g. ["country", "region", "state", "district", "city"] */
  hierarchyOrder?: string[];
  hierarchyMap?: Record<string, string[]>;
  rootLevels?: string[];
}

export interface DistributorFilterConfig {
  enabled: boolean;
  label: string;
  /** API field name, e.g. "distributor" */
  field: string;
}

// ─── Merged filters ────────────────────────────────────────────────────────────

export interface MergedFilterSource {
  /** Source filter alias (e.g., "field1") */
  alias: string;
  /** Option value (e.g., "612") */
  value: string;
}

// ─── Custom filter config ──────────────────────────────────────────────────────

export interface FilterConfig {
  id: string;
  label: string;
  type: 'select' | 'autocomplete' | 'multiselect';
  options?: { label: string; value: string }[];
  placeholder?: string;
  required?: boolean;
  dependency?: string;
}

// ─── Date range ────────────────────────────────────────────────────────────────

export interface DateRangeOption {
  id: string;
  label: string;
  fromDate: string;
  toDate: string;
}

// ─── Full report config (composed) ────────────────────────────────────────────

export interface MdmReportsConfig {
  dateRangeOptions: DateRangeOption[];
  geographicalFilters: FilterConfig[];
  distributorFilter: FilterConfig;
  salesHierarchyFilters: FilterConfig[];
  filterConfiguration: ReportColumnConfig[];
}

// ─── Date range allowed ────────────────────────────────────────────────────────

export type DateRangeAllowedUnit =
  | 'day'
  | 'days'
  | 'week'
  | 'weeks'
  | 'month'
  | 'months'
  | 'year'
  | 'years';

export type DateRangeAllowed = `${number} ${DateRangeAllowedUnit}`;

// ─── Date range utility functions ──────────────────────────────────────────────

type NormalizedUnit = 'day' | 'week' | 'month' | 'year';

function normalizeUnit(unit: string): NormalizedUnit | null {
  const u = unit.toLowerCase();
  if (u === 'day' || u === 'days') return 'day';
  if (u === 'week' || u === 'weeks') return 'week';
  if (u === 'month' || u === 'months') return 'month';
  if (u === 'year' || u === 'years') return 'year';
  return null;
}

export function parseDateRangeAllowed(
  input: string
): { amount: number; unit: NormalizedUnit } | null {
  const parts = input.trim().split(/\s+/);
  if (parts.length !== 2) return null;
  const amount = parseInt(parts[0], 10);
  const unit = normalizeUnit(parts[1]);
  if (isNaN(amount) || !unit) return null;
  return { amount, unit };
}

export function getDateRangeFromAllowed(
  allowed: string,
  now: Date = new Date()
): { start: Date; end: Date } | null {
  const parsed = parseDateRangeAllowed(allowed);
  if (!parsed) return null;

  const end = new Date(now);
  const start = new Date(now);

  switch (parsed.unit) {
    case 'day':
      start.setDate(start.getDate() - parsed.amount);
      break;
    case 'week':
      start.setDate(start.getDate() - parsed.amount * 7);
      break;
    case 'month':
      start.setMonth(start.getMonth() - parsed.amount);
      break;
    case 'year':
      start.setFullYear(start.getFullYear() - parsed.amount);
      break;
  }

  return { start, end };
}

export function getLabelFromAllowed(allowed: string): string {
  const parsed = parseDateRangeAllowed(allowed);
  if (!parsed) return allowed;
  const unitLabel =
    parsed.unit === 'day'
      ? parsed.amount === 1 ? 'Day' : 'Days'
      : parsed.unit === 'week'
      ? parsed.amount === 1 ? 'Week' : 'Weeks'
      : parsed.unit === 'month'
      ? parsed.amount === 1 ? 'Month' : 'Months'
      : parsed.amount === 1 ? 'Year' : 'Years';
  return `Last ${parsed.amount} ${unitLabel}`;
}

export function getMaxDateFromCustomRange(
  allowed: string,
  startDate: Date
): Date | null {
  const parsed = parseDateRangeAllowed(allowed);
  if (!parsed) return null;

  const max = new Date(startDate);
  switch (parsed.unit) {
    case 'day':
      max.setDate(max.getDate() + parsed.amount - 1);
      break;
    case 'week':
      max.setDate(max.getDate() + parsed.amount * 7 - 1);
      break;
    case 'month':
      max.setMonth(max.getMonth() + parsed.amount);
      max.setDate(max.getDate() - 1);
      break;
    case 'year':
      max.setFullYear(max.getFullYear() + parsed.amount);
      max.setDate(max.getDate() - 1);
      break;
  }
  return max;
}
