/**
 * Tenant-scoped detail routes: the record id in the path belongs to the previous tenant, so after
 * a tenant switch the user is sent to the matching list instead of a "not found" page.
 */
const DETAIL_ROUTES: readonly (readonly [RegExp, string])[] = [
  [/^\/yapi\/nokta\/[^/]+\/?$/, '/yapi'],
];

/** Returns where the panel should be after switching tenant from `pathname`. */
export function pathAfterTenantSwitch(pathname: string): string {
  for (const [pattern, listPath] of DETAIL_ROUTES) {
    if (pattern.test(pathname)) return listPath;
  }
  return pathname;
}

/**
 * React key for the authenticated content: changing tenant remounts every page component, so
 * lists, drafts, pagination cursors and in-flight requests of the previous tenant are discarded.
 */
export function tenantContentKey(tenantId: string | null | undefined): string {
  return tenantId ? `tenant:${tenantId}` : 'tenant:none';
}
