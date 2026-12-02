import axios from 'axios';
import { getMarketplaceBaseUrl } from '../config/urls';
import { getOrgType, getTenantId } from '../config/auth';
import type { newReportConfig } from '../types/mdmReportsUtils';

interface MarketplaceFeature {
  domainName: string;
  domainType: string;
  domainValues: unknown[];
}

interface MarketplaceResponse {
  features: MarketplaceFeature[];
}

/**
 * Build-time environment suffix appended to the runtime tenant for the
 * config-fetch API only.
 *
 * The parent portal sets the same ACCOUNT_ID (e.g. "zydus") across environments,
 * so the runtime tenant alone can't tell one config bucket from another. The
 * standalone app is built per-environment (codemagic ENVIRONMENT), so each build
 * sets VITE_CONFIG_TENANT_SUFFIX and any tenant "zydus" becomes "zydus<suffix>":
 *   PROD  → "-prod"  ("zydus-prod")
 *   DEMO  → "-stg"   ("zydus-stg")   // staging
 *   UAT   → ""       ("zydus")
 * This is tenant-agnostic — the tenant name itself stays runtime-derived from the
 * cookie, nothing tenant-specific is baked into the build.
 *
 * Empty for UAT and in the npm-library build → unchanged behavior.
 */
const CONFIG_TENANT_SUFFIX = (import.meta.env.VITE_CONFIG_TENANT_SUFFIX ?? '').trim();

/** Org types that read the distributor report set. */
const DISTRIBUTOR_ORG_TYPES = ['distributor', 'supplier'];

export const DISTRIBUTOR_REPORT_CONFIG = 'distributor_report_configuration';
export const ADMIN_REPORT_CONFIG = 'admin_report_configuration';

/**
 * Marketplace `domainType` holding the report configs for a given org type.
 *
 * Reports are configured per org type, so a distributor and an admin user on the
 * same tenant get different report sets out of the same marketplace response.
 * Distributor-tier sessions (DISTRIBUTOR, and SUPPLIER which is the same tier
 * under another name) read the distributor set; everything else, including a
 * session with no org type at all, reads the admin set. A host can ask for the
 * distributor set whatever the org type (see `getRequestedReportSet`).
 *
 * The mapping is an explicit allowlist rather than a key derived from the org
 * type, so a new or unexpected org type lands on the admin set instead of
 * silently requesting a bucket the marketplace has never heard of.
 */
export function getReportConfigDomainType(
  orgType = getOrgType(),
  requestedSet = getRequestedReportSet(),
): string {
  if (requestedSet === DISTRIBUTOR_REPORT_SET) return DISTRIBUTOR_REPORT_CONFIG;
  return isDistributorTier(orgType) ? DISTRIBUTOR_REPORT_CONFIG : ADMIN_REPORT_CONFIG;
}

function isDistributorTier(orgType: string): boolean {
  return DISTRIBUTOR_ORG_TYPES.includes(orgType.trim().toLowerCase());
}

/** The only `reportSet` value a host may ask for; any other value is ignored. */
const DISTRIBUTOR_REPORT_SET = 'distributor';

/**
 * The report set the embedding host asked for with `?reportSet=` on the portal URL.
 *
 * The DMS portal frames this app for an approver (an ASM, RSM or RCE: a MANAGER or
 * SUPERVISOR session) and passes `reportSet=distributor` so the approver gets the
 * reports its distributors get instead of the admin set. Those reports reach only
 * the approver's own distributors when they also set `scopeToUserDistributors`;
 * without it an `isDistributorView` report is scoped to the approver's login id,
 * which matches no distributor, so it comes back empty rather than unscoped.
 *
 * The app has no router, so the frame URL keeps the parameter for the whole visit.
 */
function getRequestedReportSet(): string {
  if (typeof window === 'undefined') return '';
  return (new URLSearchParams(window.location.search).get('reportSet') ?? '').trim().toLowerCase();
}

/**
 * Fetches report configurations from the marketplace config API.
 * Looks for domainName='clientconfig' and the domainType matching this
 * session's org type (see `getReportConfigDomainType`).
 * domainValues is directly the array of report config objects.
 */
export async function fetchReportConfigs(): Promise<newReportConfig[]> {
  const tenant = getTenantId();
  if (!tenant) return [];
  const lob = tenant + CONFIG_TENANT_SUFFIX;

  const url = `${getMarketplaceBaseUrl()}/configuration/fetch`;
  // Marketplace responds with Access-Control-Allow-Origin: *, which is incompatible
  // with the global withCredentials=true default. Disable credentials on this call.
  const response = await axios.get<MarketplaceResponse>(url, {
    headers: { lob },
    withCredentials: false,
  });

  const features = response.data?.features ?? [];
  const domainType = getReportConfigDomainType();
  const configFeature = features.find(
    f => f.domainName === 'clientconfig' && f.domainType === domainType
  );

  if (!configFeature?.domainValues?.length) return [];

  const reports = configFeature.domainValues as newReportConfig[];
  // A session outside the distributor tier reads the distributor set only when a host
  // asked for it (an approver in DMS). It gets just the reports that scope it to its own
  // distributors: a report without `scopeToUserDistributors` and without
  // `isDistributorView` would show it every distributor's rows.
  if (domainType === DISTRIBUTOR_REPORT_CONFIG && !isDistributorTier(getOrgType())) {
    return reports.filter(r => r.scopeToUserDistributors === true);
  }
  return reports;
}
