import { getAccessToken, getAuthContext, getOrgType } from '../config/auth';
import { fetchNewDistributorOptions } from '../services/distributorMetaService';

/** The filter key every distributor-scoped request is keyed on. */
export const DISTRIBUTOR_FILTER_KEY = 'distributor_code';

/**
 * Sent as the scope of a SUPERVISOR / MANAGER who has no distributors. It
 * matches no row, so the report comes back empty instead of unscoped.
 */
export const NO_DISTRIBUTOR = '__no_distributor__';

/** Session org types a report can scope to the distributors below them. */
const HIERARCHY_ORG_TYPES = ['supervisor', 'manager'];

/** The parts of a report config that decide whether its data is scoped to one distributor. */
export interface DistributorScopeConfig {
  /** The report is shown to a distributor, who may only see their own rows. */
  isDistributorView?: boolean;
  /** Opts the report out of distributor scoping entirely. */
  disableValidation?: boolean;
  /** Scopes a SUPERVISOR / MANAGER session to the distributors below it. */
  scopeToUserDistributors?: boolean;
  /**
   * Sends the session's login id as a filter on every search, preview,
   * filter-value and download request. The value IS the API field name the id
   * is sent under — e.g. "supervisor" sends `supervisor: ["<loginId>"]`.
   * Absent or empty sends nothing.
   *
   * The field name doubles as the switch, so a report can never ask for the
   * value without saying which key it belongs under.
   */
  sendUserName?: string;
  /**
   * Session org types `sendUserName` applies to, e.g. ["SUPERVISOR"]; any other
   * session (an admin) sends no login id. Absent or empty: every session sends it.
   */
  sendUserNameOrgTypes?: string[];
}

/**
 * The filter key a report's `sendUserName` asks for, or '' when it is off or
 * the session's org type is not one of `sendUserNameOrgTypes`.
 */
export function userNameFilterKey(config: DistributorScopeConfig): string {
  const key = (config.sendUserName ?? '').trim();
  if (!key) return '';
  const orgTypes = (Array.isArray(config.sendUserNameOrgTypes) ? config.sendUserNameOrgTypes : [])
    .filter((t): t is string => typeof t === 'string' && t.trim() !== '')
    .map(t => t.trim().toLowerCase());
  if (orgTypes.length === 0) return key;
  return orgTypes.includes(getOrgType().trim().toLowerCase()) ? key : '';
}

/**
 * Applies the session's login id to a filter map under the key the report's
 * `sendUserName` asks for, leaving an explicit selection alone.
 *
 * Mutates and returns `filters`, matching {@link withDefaultDistributorScope},
 * so every request path can apply it the same way while building its payload.
 */
export function withUserNameScope(
  filters: Record<string, string[]>,
  config: DistributorScopeConfig,
): Record<string, string[]> {
  const key = userNameFilterKey(config);
  if (!key) return filters;

  const existing = filters[key];
  if (existing && existing.length > 0 && existing[0] !== '') return filters;

  const loginId = (getAuthContext().loginId ?? '').trim();
  if (loginId) filters[key] = [loginId];
  return filters;
}

/**
 * True when the report opts in with `scopeToUserDistributors` and the session
 * is a SUPERVISOR or MANAGER: its requests are then scoped to the session's own
 * distributor list.
 */
export function isUserDistributorScoped(config: DistributorScopeConfig): boolean {
  return (
    config.scopeToUserDistributors === true &&
    HIERARCHY_ORG_TYPES.includes(getOrgType().toLowerCase())
  );
}

let userCodes: { token: string; codes: Promise<string[]> } | null = null;

/**
 * The distributor codes the host `/distributors` endpoint returns for this
 * session, fetched once per access token. A failed fetch is not kept and is
 * rethrown, so the request that needed it fails instead of running unscoped.
 */
function userDistributorCodes(): Promise<string[]> {
  const token = getAccessToken();
  if (!userCodes || userCodes.token !== token) {
    const codes = fetchNewDistributorOptions(undefined, true).then(opts => opts.map(o => o.value));
    userCodes = { token, codes };
    codes.catch(() => {
      if (userCodes?.codes === codes) userCodes = null;
    });
  }
  return userCodes.codes;
}

/**
 * The distributor codes a report defaults to when the user has picked no
 * distributor of their own:
 *
 * - a SUPERVISOR / MANAGER session on a `scopeToUserDistributors` report: the
 *   distributors below that user, or {@link NO_DISTRIBUTOR} when there are none,
 *   whatever `disableValidation` says;
 * - a distributor-view report: the logged-in user's own login id, which the
 *   datastream matches against `distributor_code`.
 *
 * Returns [] when the report is not distributor-scoped, when it opts out via
 * `disableValidation`, or when the session carries no login id. Callers treat
 * that as "no default scope" and send nothing, rather than sending a blank
 * value that would match no rows.
 *
 * Every request that returns report data has to apply this the same way. The
 * download path did and the preview and filter-value paths did not, so one
 * session could download rows scoped to itself while the preview showed none
 * and the filter dropdowns offered every distributor's values.
 */
export async function defaultDistributorScope(config: DistributorScopeConfig): Promise<string[]> {
  if (isUserDistributorScoped(config)) {
    const codes = await userDistributorCodes();
    return codes.length > 0 ? codes : [NO_DISTRIBUTOR];
  }
  if (!config.isDistributorView) return [];
  if (config.disableValidation === true) return [];
  const { loginId } = getAuthContext();
  const trimmed = (loginId ?? '').trim();
  return trimmed ? [trimmed] : [];
}

/**
 * Applies {@link defaultDistributorScope} to a filter map, leaving an explicit
 * selection alone.
 *
 * Mutates and returns `filters` so callers can use it inline while building a
 * payload.
 */
export async function withDefaultDistributorScope(
  filters: Record<string, string[]>,
  config: DistributorScopeConfig,
): Promise<Record<string, string[]>> {
  const existing = filters[DISTRIBUTOR_FILTER_KEY];
  if (existing && existing.length > 0 && existing[0] !== '') return filters;

  const scope = await defaultDistributorScope(config);
  if (scope.length > 0) filters[DISTRIBUTOR_FILTER_KEY] = scope;
  return filters;
}
