/**
 * Staff roles and what each may do (docs/kimlik-ve-yonetim.md). This table is the single source:
 * the admin API and the panel ask `can`, and the database enforces the same table in its row
 * policies (staff_permits in 0006_identity.sql; a schema test compares the two).
 */
export const STAFF_ROLES = ['OWNER', 'MANAGER', 'STAFF'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const STAFF_ACTIONS = [
  // Read the hierarchy, QR links, settings and the menu.
  'catalog.read',
  // Read visits, rounds and their lines.
  'orders.read',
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
] as const;
export type StaffAction = (typeof STAFF_ACTIONS)[number];

const PERMISSIONS: Readonly<Record<StaffRole, ReadonlySet<StaffAction>>> = Object.freeze({
  OWNER: new Set(STAFF_ACTIONS),
  MANAGER: new Set<StaffAction>([
    'catalog.read',
    'orders.read',
    'structure.write',
    'settings.write',
    'menu.write',
  ]),
  // Stage E adds order and bill handling; in stage D staff only read.
  STAFF: new Set<StaffAction>(['catalog.read', 'orders.read']),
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
