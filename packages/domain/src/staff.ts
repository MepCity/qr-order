/**
 * Staff roles and what each may do (docs/kimlik-ve-yonetim.md). This table is the single source:
 * the admin API and the panel ask `can`, and the database enforces the same table in its row
 * policies (identity.permits, last replaced in 0010_operations_api.sql; a schema test compares the two).
 */
export const STAFF_ROLES = ['OWNER', 'MANAGER', 'STAFF'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const STAFF_ACTIONS = [
  // Read the hierarchy, QR links, settings and the menu.
  'catalog.read',
  // Read visits, rounds and their lines, boards, bills and the live feed.
  'orders.read',
  // Accept and reject rounds, move tickets, answer calls, open and close visits, stop sales
  // (docs/operasyon.md).
  'orders.manage',
  // Void items and cancel rounds, force a busy visit closed.
  'orders.void',
  // Record a round as collected at the till, approve a room charge.
  'orders.settle',
  // Stations and their routes.
  'stations.write',
  // Brands, branches, areas, service points and QR links.
  'structure.write',
  // Settings documents.
  'settings.write',
  // Products, menus, sections, items, bindings and options.
  'menu.write',
  // Memberships and roles.
  'staff.manage',
  // The tenant's audit log.
  'audit.read',
  // Online payments, refunds, the day-end report and reconciliation findings (docs/tahsilat.md).
  'payments.read',
  // Request a refund through the provider, record one given back at the till.
  'payments.refund',
  // The tenant's payment account at a provider.
  'payments.configure',
] as const;
export type StaffAction = (typeof STAFF_ACTIONS)[number];

const PERMISSIONS: Readonly<Record<StaffRole, ReadonlySet<StaffAction>>> = Object.freeze({
  OWNER: new Set(STAFF_ACTIONS),
  MANAGER: new Set<StaffAction>([
    'catalog.read',
    'orders.read',
    'orders.manage',
    'orders.void',
    'orders.settle',
    'stations.write',
    'structure.write',
    'settings.write',
    'menu.write',
    'payments.read',
    'payments.refund',
  ]),
  // Staff run the floor (orders.manage); voids, money and setup stay with managers.
  STAFF: new Set<StaffAction>(['catalog.read', 'orders.read', 'orders.manage']),
});

export function isStaffRole(value: unknown): value is StaffRole {
  return typeof value === 'string' && (STAFF_ROLES as readonly string[]).includes(value);
}

/** Whether `role` may perform `action`. No role (no membership in the tenant) may do nothing. */
export function can(role: StaffRole | null | undefined, action: StaffAction): boolean {
  return role ? PERMISSIONS[role].has(action) : false;
}

/** Every action `role` may perform, in STAFF_ACTIONS order. */
export function permissionsOf(role: StaffRole | null | undefined): StaffAction[] {
  return STAFF_ACTIONS.filter((action) => can(role, action));
}
