import { getOrgType, getSessionRoles } from '../config/auth';
import type { newReportConfig } from '../types/mdmReportsUtils';

/**
 * The report config with the session's `orgTypeOverrides` entry laid over it.
 *
 * Keys match the session's roles first (e.g. TENANT_ADMIN), then its org type
 * (SUPERVISOR, SALESREP, SYSTEM…), case ignored; the first match wins. Every key
 * the entry names replaces the base value whole (a list is replaced, not merged).
 * No `orgTypeOverrides` or no match returns the config unchanged.
 */
export function applyOrgTypeOverrides(config: newReportConfig): newReportConfig {
  const overrides = config.orgTypeOverrides;
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return config;

  const byKey = new Map(Object.entries(overrides).map(([k, v]) => [k.trim().toLowerCase(), v]));
  const sessionKeys = [...getSessionRoles(), getOrgType()].map(k => k.trim().toLowerCase()).filter(Boolean);
  for (const key of sessionKeys) {
    const entry = byKey.get(key);
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    // Identity stays the base report's, so favourites and the report switcher still find it.
    return { ...config, ...entry, id: config.id, reportName: config.reportName, orgTypeOverrides: overrides };
  }
  return config;
}
